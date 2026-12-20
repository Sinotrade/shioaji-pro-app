// src/lib/conditional/manual-exit.test.ts — #478 a manual order that only
// closes what is held passes the daily-loss limit; everything else (and
// anything unknown) is an entry, with a reason the block message explains.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', new EventTarget());
const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
const { holdManualExit, manualExitCheck } = await import('./exit-intent');
const { checkOrderAllowed, reportDailyPnl, setRiskSettings } = await import('../risk');
const { plainText } = await import('../privacy');
type State = Parameters<typeof manualExitCheck>[1];

const F = { account_type: 'F', broker_id: 'b', account_id: '9804567' };
const S = { account_type: 'S', broker_id: 'b', account_id: '1234567' };
const now = Date.now();

function state(o: { positions?: unknown[]; trades?: unknown[]; positionsAt?: number | null; ordersAt?: number | null; issues?: unknown[] } = {}): State {
    return { positions: o.positions ?? [], trades: o.trades ?? [], positionIssues: o.issues ?? [],
        queries: { positions: { updatedAt: o.positionsAt === undefined ? 1 : o.positionsAt, needsReconcile: false, error: null, reasons: [] },
            orders: { updatedAt: o.ordersAt === undefined ? 1 : o.ordersAt, needsReconcile: false, error: null, reasons: [] },
            account: { updatedAt: 1, needsReconcile: false, error: null, reasons: [] } } } as unknown as State;
}
const fut = (direction: 'Buy' | 'Sell', quantity: number, code = 'TXFL6') => ({ account: F, code, direction, quantity });
const stock = (shares: number, cond = 'Cash', direction: 'Buy' | 'Sell' = 'Buy') => ({ account: S, code: '2330', direction, quantity: shares, cond });
const working = (account: typeof F | typeof S, code: string, action: 'Buy' | 'Sell', quantity: number, extra: Record<string, unknown> = {}) => ({
    account, contract: { code },
    order: { id: `w-${code}-${action}-${quantity}`, action, price: 1, quantity, ...extra },
    status: { status: 'Submitted', order_ts: now / 1000 - 30, deal_quantity: 0, cancel_quantity: 0, deals: [] } });
// today's 現股當沖先賣 of `qty` 張, filled a minute ago
const dayShort = (qty: number) => ({ account: S, contract: { code: '2330' },
    order: { id: `ds-${qty}`, action: 'Sell', price: 1000, quantity: qty, order_cond: 'Cash', daytrade_short: true },
    status: { status: 'Filled', order_ts: now / 1000 - 60, deal_quantity: qty, cancel_quantity: 0,
        deals: [{ seq: 'd', price: 1000, quantity: qty, ts: now / 1000 - 60 }] } });

const futOrder = (action: 'Buy' | 'Sell', quantity: number, octype?: 'Auto' | 'New' | 'Cover' | 'DayTrade') =>
    ({ account: F, orderCode: 'TXFL6', action, quantity, ...(octype ? { octype } : {}) });
const stkOrder = (action: 'Buy' | 'Sell', quantity: number, more: Record<string, unknown> = {}) =>
    ({ account: S, orderCode: '2330', action, quantity, ...more });

describe('manualExitCheck — futures', () => {
    it('自動 or 平倉 opposite the position, within it: a close', () => {
        const s = state({ positions: [fut('Buy', 3)] });
        expect(manualExitCheck(futOrder('Sell', 3), s, now)).toEqual({ role: 'exit', room: 3, unit: '口' });
        expect(manualExitCheck(futOrder('Sell', 1, 'Cover'), s, now).role).toBe('exit');
        expect(manualExitCheck(futOrder('Buy', 2), state({ positions: [fut('Sell', 2)] }), now).role).toBe('exit');
    });
    it('a reverse (more than held) is an entry as a whole and names what can be closed', () => {
        expect(manualExitCheck(futOrder('Sell', 6), state({ positions: [fut('Buy', 3)] }), now))
            .toEqual({ role: 'entry', reason: 'over', room: 3, working: 0, unit: '口' });
        // a Cover beyond the position too: never shrunk to fit
        expect(manualExitCheck(futOrder('Sell', 4, 'Cover'), state({ positions: [fut('Buy', 3)] }), now).reason).toBe('over');
    });
    it('same side as the position, or nothing held: an entry', () => {
        expect(manualExitCheck(futOrder('Buy', 1), state({ positions: [fut('Buy', 3)] }), now)).toMatchObject({ role: 'entry', reason: 'none' });
        expect(manualExitCheck(futOrder('Sell', 1), state(), now)).toMatchObject({ role: 'entry', reason: 'none' });
        // another month is another contract
        expect(manualExitCheck(futOrder('Sell', 1), state({ positions: [fut('Buy', 3, 'TXFA7')] }), now).reason).toBe('none');
    });
    it('新倉 and 當沖 are entries whatever is held', () => {
        const s = state({ positions: [fut('Buy', 3)] });
        expect(manualExitCheck(futOrder('Sell', 1, 'New'), s, now)).toMatchObject({ role: 'entry', reason: 'octype' });
        expect(manualExitCheck(futOrder('Sell', 1, 'DayTrade'), s, now)).toMatchObject({ role: 'entry', reason: 'octype' });
    });
    it('working orders of the same side take their part of the position first', () => {
        const s = state({ positions: [fut('Buy', 3)], trades: [working(F, 'TXFL6', 'Sell', 2)] });
        expect(manualExitCheck(futOrder('Sell', 1), s, now)).toEqual({ role: 'exit', room: 1, unit: '口' });
        expect(manualExitCheck(futOrder('Sell', 2), s, now)).toEqual({ role: 'entry', reason: 'over', room: 1, working: 2, unit: '口' });
        // a working buy does not take a sell's room; another account's sell does not either
        const other = state({ positions: [fut('Buy', 3)], trades: [working(F, 'TXFL6', 'Buy', 2), working({ ...F, account_id: 'x' }, 'TXFL6', 'Sell', 3)] });
        expect(manualExitCheck(futOrder('Sell', 3), other, now).role).toBe('exit');
    });
    it('positions or orders not confirmed (or the position under reconciliation): an entry, reason unknown', () => {
        expect(manualExitCheck(futOrder('Sell', 1), state({ positions: [fut('Buy', 3)], positionsAt: null }), now).reason).toBe('unknown');
        expect(manualExitCheck(futOrder('Sell', 1), state({ positions: [fut('Buy', 3)], ordersAt: null }), now).reason).toBe('unknown');
        expect(manualExitCheck(futOrder('Sell', 1), state({ positions: [{ ...fut('Buy', 3), reconcileReason: 'x' }] }), now).reason).toBe('unknown');
        expect(manualExitCheck(futOrder('Sell', 1), state({ positions: [fut('Buy', 3)], issues: [{ account: F, code: 'TXFL6' }] }), now).reason).toBe('unknown');
        const s = state({ positions: [fut('Buy', 3)] });
        s!.queries.positions.needsReconcile = true;
        expect(manualExitCheck(futOrder('Sell', 1), s, now).reason).toBe('unknown');
    });
});

describe('manualExitCheck — stocks', () => {
    it('a 現股 sell within the cash shares held: a close (整股 and 零股)', () => {
        const s = state({ positions: [stock(2500)] });
        expect(manualExitCheck(stkOrder('Sell', 2), s, now)).toEqual({ role: 'exit', room: 2, unit: '張' });
        expect(manualExitCheck(stkOrder('Sell', 2500, { orderLot: 'IntradayOdd' }), s, now)).toEqual({ role: 'exit', room: 2500, unit: '股' });
        expect(manualExitCheck(stkOrder('Sell', 3), s, now)).toMatchObject({ role: 'entry', reason: 'over', room: 2 });
    });
    it('working sells (整股 or 零股) take their shares first', () => {
        const s = state({ positions: [stock(2500)], trades: [working(S, '2330', 'Sell', 1, { order_lot: 'Common' }), working(S, '2330', 'Sell', 500, { order_lot: 'IntradayOdd' })] });
        expect(manualExitCheck(stkOrder('Sell', 1), s, now)).toEqual({ role: 'exit', room: 1, unit: '張' });
        expect(manualExitCheck(stkOrder('Sell', 2), s, now)).toMatchObject({ role: 'entry', reason: 'over', room: 1, working: 2 });
        expect(manualExitCheck(stkOrder('Sell', 1000, { orderLot: 'IntradayOdd' }), s, now).role).toBe('exit');
    });
    it('a buy within today\'s 當沖先賣 still to cover: a close; beyond it an entry', () => {
        const s = state({ trades: [dayShort(2)] });
        expect(manualExitCheck(stkOrder('Buy', 2), s, now)).toEqual({ role: 'exit', room: 2, unit: '張' });
        expect(manualExitCheck(stkOrder('Buy', 3), s, now)).toMatchObject({ role: 'entry', reason: 'over', room: 2 });
        expect(manualExitCheck(stkOrder('Buy', 1), state(), now)).toMatchObject({ role: 'entry', reason: 'none' });
        expect(manualExitCheck(stkOrder('Buy', 1), state({ trades: [dayShort(2)], ordersAt: null }), now).reason).toBe('unknown');
        // positions not confirmed either: kept blocked
        expect(manualExitCheck(stkOrder('Buy', 1), state({ trades: [dayShort(2)], positionsAt: null }), now).reason).toBe('unknown');
    });
    it('融資／融券／當沖先賣 are entries; a sell with no position or mixed rows too', () => {
        const s = state({ positions: [stock(5000)] });
        expect(manualExitCheck(stkOrder('Sell', 1, { orderCond: 'MarginTrading' }), s, now).reason).toBe('credit');
        expect(manualExitCheck(stkOrder('Sell', 1, { daytradeShort: true }), s, now).reason).toBe('credit');
        expect(manualExitCheck(stkOrder('Sell', 1), state(), now).reason).toBe('none');
        expect(manualExitCheck(stkOrder('Sell', 1), state({ positions: [stock(5000), stock(1000, 'MarginTrading')] }), now).reason).toBe('mixed');
        expect(manualExitCheck(stkOrder('Sell', 1), state({ positions: [stock(5000)], positionsAt: null }), now).reason).toBe('unknown');
    });
});

describe('checkOrderAllowed with the daily-loss limit reached (#478)', () => {
    afterEach(() => { reportDailyPnl(0); setRiskSettings({ enabled: false, maxDailyLoss: 0, maxQty: 0, locked: false }); });
    const reached = () => { setRiskSettings({ enabled: true, maxDailyLoss: 1 }); reportDailyPnl(-500); };
    const msg = (exit: ReturnType<typeof manualExitCheck> | null) => { const r = checkOrderAllowed(1, undefined, () => exit); return r === null ? null : plainText(r); };

    it('a close goes out; an entry is blocked and the message says how to close', () => {
        reached();
        expect(msg({ role: 'exit', room: 3, unit: '口' })).toBeNull();
        const none = msg({ role: 'entry', reason: 'none', room: 0, unit: '口' })!;
        expect(none).toMatch(/^當日虧損 -500 已達上限 -1，新倉下單封鎖。/);
        expect(none).toContain('平倉不受此限：期貨反向或平倉、賣出持有的現股、買進回補今日當沖先賣，數量不超過可平倉量即可送出');
        // without a classification (組合單, 網格): an entry, pointing at the panels that can close
        expect(plainText(checkOrderAllowed(1)!)).toContain('請用下單面板、閃電下單或持倉的平倉鈕');
    });
    it('explains each reason', () => {
        reached();
        expect(msg({ role: 'entry', reason: 'unknown', unit: '口' })).toContain('持倉或委託尚未確認，無法判斷這筆是否為平倉，暫不放行');
        expect(msg({ role: 'entry', reason: 'credit', unit: '張' })).toContain('融資、融券與當沖先賣不算平倉');
        expect(msg({ role: 'entry', reason: 'octype', unit: '口' })).toContain('倉別「新倉」「當沖」不算平倉');
        expect(msg({ role: 'entry', reason: 'mixed', unit: '張' })).toContain('含信用部位或多空並存');
        expect(plainText(checkOrderAllowed(6, undefined, () => ({ role: 'entry', reason: 'over', room: 3, working: 0, unit: '口' }))!))
            .toContain('本筆 6 口 超過可平倉量 3 口，整筆視為新倉；把數量改成 3 口 以內即可平倉');
        expect(plainText(checkOrderAllowed(2, undefined, () => ({ role: 'entry', reason: 'over', room: 1, working: 2, unit: '張' }))!))
            .toContain('（已扣掉在場上同方向委託 2 張）');
        expect(msg({ role: 'entry', reason: 'over', room: 0, working: 3, unit: '口' })).toContain('可平倉量已被在場上同方向的委託（3 口）佔用');
    });
    it('the kill switch and the per-order cap still apply to a close; the exit is read only when the limit is reached', () => {
        const exit = vi.fn(() => ({ role: 'exit' as const, unit: '口' as const }));
        setRiskSettings({ enabled: true, maxDailyLoss: 1000 });
        reportDailyPnl(-10);
        expect(checkOrderAllowed(1, undefined, exit)).toBeNull();
        expect(exit).not.toHaveBeenCalled();
        setRiskSettings({ maxQty: 2 });
        reportDailyPnl(-5000);
        expect(checkOrderAllowed(3, undefined, exit)).toContain('超過單筆上限');
        setRiskSettings({ locked: true });
        expect(checkOrderAllowed(1, undefined, exit)).toContain('風控鎖');
    });
});

it('#561 a cover already sent still counts when only another account lists an order with its id', () => {
    const s = state({ trades: [dayShort(1)] });
    expect(manualExitCheck(stkOrder('Buy', 1), s).role).toBe('exit');
    const settle = holdManualExit(stkOrder('Buy', 1) as Parameters<typeof holdManualExit>[0], s);
    settle('same');
    const other = { ...working({ ...S, account_id: '7654321' }, '2330', 'Buy', 1, { id: 'same' }) };
    expect(manualExitCheck(stkOrder('Buy', 1), state({ trades: [dayShort(1), other] })).role).toBe('entry');
});
