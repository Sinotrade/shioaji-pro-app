// K 線圖右鍵的觸價買賣：選單寫的和建立的是同一份（chartTouchPlan）
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TradingState } from './trading-state';

const m = vi.hoisted(() => ({ coverRoom: 0 }));
vi.mock('./flash-order-totals', () => ({ accountCoverRoom: () => m.coverRoom }));
vi.mock('./trading-state', () => ({ getTradingState: () => { throw new Error('state is passed in') } }));

import { normalizeChartOrder } from './chart-order-settings';
import { chartTouchPlan, type ChartTouchRequest } from './chart-touch';

const S = { account_type: 'S', broker_id: 'B', account_id: '1' } as never;
const F = { account_type: 'F', broker_id: 'B', account_id: '3' } as never;
const STK = { code: '2330', security_type: 'STK', exchange: 'TSE', limit_up: 110, limit_down: 90 } as never;
const FUT = { code: 'TXFR1', target_code: 'TXFJ6', security_type: 'FUT', exchange: 'TAIFEX', tick: 1 } as never;
const ok = { updatedAt: 1, needsReconcile: false, error: null, reasons: [] };
const state = (positions: unknown[] = []): TradingState => ({ queries: { positions: ok, orders: ok, account: ok }, positions: positions as TradingState['positions'],
    positionIssues: [], trades: [], updatedAt: 1, loading: false, needsReconcile: false, error: null });
const stk = (over: Partial<ChartTouchRequest> = {}, set: object = {}): ChartTouchRequest => ({ contract: STK, market: 'S', settings: normalizeChartOrder({ qty: 1, ...set } as never, 'S'),
    account: S, action: 'Buy', price: 102, ref: 100, ...over });
const fut = (over: Partial<ChartTouchRequest> = {}, set: object = {}): ChartTouchRequest => ({ contract: FUT, market: 'F', settings: normalizeChartOrder({ qty: 1, ...set } as never, 'F'),
    account: F, action: 'Buy', price: 102, ref: 100, ...over });
const held = (account: unknown, code: string, quantity: number, direction = 'Buy') => ({ id: 1, code, direction, quantity, price: 100, last_price: 0, pnl: 0, yd_quantity: 0, cond: 'Cash', account });

beforeEach(() => { m.coverRoom = 0; });

describe('chartTouchPlan', () => {
    it('方向由現價決定：在上方是漲到、在下方是跌到；買賣都可以', () => {
        expect(chartTouchPlan(stk(), state())).toMatchObject({ ok: true, label: '觸價買進 1 張', text: '漲到 102.00 時市價買進',
            order: { code: '2330', condition: 'above', price: 102, action: 'Buy', quantity: 1, role: 'entry' } });
        expect(chartTouchPlan(stk({ price: 98 }), state())).toMatchObject({ text: '跌到 98.00 時市價買進', order: { condition: 'below' } });
        expect(chartTouchPlan(fut({ action: 'Sell', price: 98 }, { qty: 3 }), state())).toMatchObject({ label: '觸價賣出 3 口', text: '跌到 98.00 時市價賣出',
            order: { condition: 'below', action: 'Sell', quantity: 3, role: 'entry' } });
    });

    it('會平掉持倉的那一邊寫明平倉，不當成進場', () => {
        const sell = chartTouchPlan(stk({ action: 'Sell' }), state([held(S, '2330', 1000)]));
        expect(sell).toMatchObject({ ok: true, text: '漲到 102.00 時市價賣出（平倉）' });
        expect(sell.ok && sell.order.role).toBeUndefined();
        const cover = chartTouchPlan(fut({ action: 'Sell' }), state([held(F, 'TXFJ6', 1)]));
        expect(cover).toMatchObject({ ok: true, text: '漲到 102.00 時市價賣出（平倉）' });
        expect(cover.ok && cover.order.role).toBeUndefined();
        // 同方向是加碼
        expect(chartTouchPlan(fut(), state([held(F, 'TXFJ6', 1)]))).toMatchObject({ text: '漲到 102.00 時市價買進', order: { role: 'entry' } });
    });

    it('零股以漲跌停價送出、數量是股', () => {
        expect(chartTouchPlan(stk({}, { lot: 'IntradayOdd', qty: 50 }), state())).toMatchObject({ label: '觸價買進 50 股', text: '漲到 102.00 時以漲跌停價買進',
            order: { orderLot: 'IntradayOdd', quantity: 50 } });
    });

    it('信用條件寫在動作上，也帶進單子', () => {
        expect(chartTouchPlan(stk({}, { credit: { cond: 'MarginTrading', daytradeShort: false } }), state()))
            .toMatchObject({ label: '觸價融資買進 1 張', order: { orderCond: 'MarginTrading' } });
    });

    it('不能掛的寫出原因', () => {
        const reason = (r: ChartTouchRequest) => { const p = chartTouchPlan(r, state()); return p.ok ? null : p.reason; };
        expect(reason(stk({ price: 110.5 }))).toBe('超出漲停價 110.00');
        expect(reason(stk({ price: 89.9 }))).toBe('超出跌停價 90.00');
        expect(reason(stk({ price: 100 }))).toBe('和現價相同，會立刻觸發');
        expect(reason(stk({ ref: null }))).toBe('尚未收到即時成交價');
        expect(reason(stk({ account: undefined }))).toBe('沒有可用的下單帳號');
        expect(reason(stk({ blocked: '融券不能買進' }))).toBe('融券不能買進');
        expect(reason(stk({}, { credit: { cond: 'SBLShort', daytradeShort: false } }))).toContain('借券');
        // 外國標的權證不收市價單
        expect(reason({ ...stk(), contract: { ...(STK as object), code: '03001F', security_type: 'WRT' } as never })).toContain('權證');
        expect(reason({ ...stk(), contract: { ...(STK as object), code: '030012', security_type: 'WRT' } as never })).toBeNull();
    });
});
