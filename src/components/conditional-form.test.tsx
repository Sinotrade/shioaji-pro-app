// src/components/conditional-form.test.tsx — 新增條件單 (#226): the trigger
// and 二擇一 forms build exactly the request the engine gets.

import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const F = { account_type: 'F', broker_id: 'b', account_id: '9804567', person_id: '', signed: true, username: '' };
const TXF = { code: 'TXFJ6', name: '臺股期貨', security_type: 'FUT', exchange: 'TAIFEX', tick: 1, target_code: 'TXFJ6', multiplier: 200 };

const S = { ...F, account_type: 'S', account_id: '1234567' };
const STK = { code: '2330', name: '台積電', security_type: 'STK', exchange: 'TSE', tick: 5, target_code: null };
const m = vi.hoisted(() => ({ add: vi.fn(), group: vi.fn(), bracket: vi.fn(), snapshots: vi.fn(async (): Promise<unknown[]> => []), contract: null as unknown, state: null as unknown, quote: { tick: { close: 48212 } } as unknown }));
vi.mock('../lib/trigger-engine', () => ({ addTrigger: m.add, addTriggerGroup: m.group }));
vi.mock('../lib/contracts-cache', () => ({ useContract: (c: string | null) => c ? (m.contract ?? TXF) : undefined, ensureContract: async () => m.contract ?? TXF }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ accounts: [F, S], selectedFutures: F, selectedStock: S }) }));
vi.mock('../lib/account-tradable', () => ({ canTrade: () => true }));
vi.mock('../lib/privacy', () => ({ usePrivacyMode: () => true, usePrivacyMoney: () => false, maskMoney: (t: string) => t,
    maskAccountId: (id: string) => `•••••${id.slice(-2)}` }));
vi.mock('../lib/stream', () => ({ getQuote: () => m.quote, subscribeQuoteStore: () => () => undefined }));
vi.mock('../lib/shioaji', async orig => ({ ...(await orig<typeof import('../lib/shioaji')>()), fetchSnapshots: m.snapshots }));
vi.mock('../hooks/use-esc-close', () => ({ useEscClose: () => undefined }));
// #403 the positions / orders a panel order is classified against (entry or exit)
vi.mock('../lib/trading-state', () => ({ getTradingState: () => m.state }));
vi.mock('../lib/conditional/panel-bracket', () => ({ placePanelBracket: m.bracket, derivedPriceProblem: () => null }));

const { beginServerInfoRequest, observeServerInfo } = await import('../lib/server-info-store');
const { NewConditionalDialog } = await import('./conditional-form');
const { WARRANT_FLASH_TEXT } = await import('../lib/warrant-rules');
await import('../lib/conditional/exit-intent');

function render(contract: unknown = TXF) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    m.contract = contract;
    let r!: ReactTestRenderer;
    act(() => { r = create(createElement(NewConditionalDialog, { contract: contract as never, onClose: () => undefined })); });
    return r;
}
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const button = (r: ReactTestRenderer, label: string) => r.root.findAllByType('button').find(b => text(b) === label)!;
const input = (r: ReactTestRenderer, label: string) => r.root.findAll(n => n.type === 'input' && n.props['aria-label'] === label)[0]!;
const type = async (r: ReactTestRenderer, label: string, value: string) => {
    await act(async () => { input(r, label).props.onChange({ target: { value } }); });
};
// 建立 loads the entry / exit classification on use (#403): let it settle
const click = async (r: ReactTestRenderer, label: string) => {
    await act(async () => { button(r, label).props.onClick(); await new Promise(res => setTimeout(res, 0)); });
};

beforeEach(() => {
    m.add.mockReset().mockResolvedValue({ id: 'x' });
    m.group.mockReset().mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    m.bracket.mockReset().mockResolvedValue('placed');
    m.state = tradingState();
});

// #403 trading state: confirmed positions / orders (null: never read)
function tradingState(o: { positions?: unknown[]; trades?: unknown[]; positionsAt?: number | null; ordersAt?: number | null } = {}) {
    return { positions: o.positions ?? [], trades: o.trades ?? [],
        queries: { positions: { updatedAt: o.positionsAt ?? null, needsReconcile: false, error: null },
            orders: { updatedAt: o.ordersAt ?? null, needsReconcile: false, error: null } } };
}
const held = (shares: number, cond = 'Cash') => ({ account: S, code: '2330', direction: 'Buy', quantity: shares, cond });
// today's 現股當沖先賣 of `qty` 張, filled a minute ago
const dayShort = (qty: number) => ({ account: S, contract: { code: '2330' },
    order: { id: `ds-${qty}`, action: 'Sell', price: 1000, quantity: qty, order_cond: 'Cash', daytrade_short: true },
    status: { status: 'Filled', order_ts: Date.now() / 1000 - 60, deal_quantity: qty, cancel_quantity: 0,
        deals: [{ seq: 'd', price: 1000, quantity: qty, ts: Date.now() / 1000 - 60 }] } });
afterEach(() => { vi.unstubAllGlobals(); });

describe('NewConditionalDialog', () => {
    it('opened on a US product: says it is unavailable, creates nothing, and takes a Taiwan code', async () => {
        const r = render({ ...STK, code: 'AAPL', name: 'Apple', region: 'US', exchange: 'NASDAQ' });
        const note = () => r.root.findAll(n => n.props['data-testid'] === 'cond-us-note');
        expect(note().map(text)).toEqual(['美股暫不支援條件單，請輸入台股或期權代碼']);
        expect(input(r, '商品代碼').props.value).toBe('');
        expect(button(r, '建立').props.disabled).toBe(true);
        m.contract = TXF;
        await type(r, '商品代碼', 'TXFJ6');
        await act(async () => { input(r, '商品代碼').props.onKeyDown({ key: 'Enter', target: { value: 'TXFJ6' } }); });
        expect(note()).toHaveLength(0);
        await type(r, '觸發價', '47900');
        await click(r, '建立');
        expect(m.add).toHaveBeenCalledTimes(1);
        expect(m.add.mock.calls[0]![0]).toMatchObject({ code: 'TXFJ6' });
    });

    it('a typed US key is refused, not looked up', async () => {
        const r = render();
        m.contract = { ...STK, code: 'AAPL', region: 'US' };
        await type(r, '觸發價', '47900');
        await type(r, '商品代碼', 'us:aapl');
        await act(async () => { input(r, '商品代碼').props.onBlur({ target: { value: 'us:aapl' } }); });
        expect(text(r.root)).toContain('美股暫不支援條件單');
        expect(button(r, '建立').props.disabled).toBe(true);
    });

    it('觸價單: 下穿, 限價 −2 檔, 本盤 — one entry trigger; the summary reads as a sentence', async () => {
        const r = render();
        await type(r, '觸發價', '47900');
        await click(r, '下穿');
        await click(r, '限價');
        expect(text(r.root)).toContain('賣出 1 口 限價 47,898');
        expect(text(r.root)).toContain('按「建立」即核可這筆下單');
        await click(r, '建立');
        expect(m.add).toHaveBeenCalledTimes(1);
        const [req, , opts] = m.add.mock.calls[0]!;
        expect(req).toMatchObject({ code: 'TXFJ6', condition: 'below', price: 47900, action: 'Sell', quantity: 1, kind: 'stop',
            role: 'entry', cross: true, send: { type: 'LMT', ticks: -2 }, validity: { type: 'session' } });
        expect(req.validity.until).toBeGreaterThan(Date.now());
        expect(opts.account.account_id).toBe('9804567');
    });

    it('觸價單 限價 before the user types ticks: 2 檔 on the filling side of the trigger, whichever way the side is switched', async () => {
        const r = render();
        await type(r, '觸發價', '47900');
        await click(r, '限價');
        expect(text(r.root)).toContain('賣出 1 口 限價 47,898');
        await click(r, '買進');
        expect(input(r, '限價檔數').props.value).toBe('+2');
        expect(text(r.root)).toContain('買進 1 口 限價 47,902');
        await click(r, '賣出');
        expect(text(r.root)).toContain('賣出 1 口 限價 47,898');
        await click(r, '買進');
        await click(r, '建立');
        expect(m.add.mock.calls[0]![0]).toMatchObject({ action: 'Buy', price: 47900, send: { type: 'LMT', ticks: 2 } });
    });

    it('觸價單 限價: ticks the user typed stay when the side is switched', async () => {
        const r = render();
        await type(r, '觸發價', '47900');
        await click(r, '限價');
        await type(r, '限價檔數', '-3');
        await click(r, '買進');
        expect(input(r, '限價檔數').props.value).toBe('-3');
        await click(r, '市價');
        await click(r, '限價');
        await click(r, '建立');
        expect(m.add.mock.calls[0]![0]).toMatchObject({ action: 'Buy', send: { type: 'LMT', ticks: -3 } });
    });

    it('觸價單 限價 outside today\'s 漲跌停: said at once, the limit price is offered, the typed ticks change only on that click', async () => {
        const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
        const r = render({ ...STK, reference: 1000, limit_up: 1100, limit_down: 900, update_date: today });
        const row = () => r.root.findAll(n => n.props['data-testid'] === 'cond-outside-limit');
        await type(r, '觸發價', '902');
        await click(r, '限價');
        await type(r, '限價檔數', '-5');
        expect(row()).toHaveLength(1);
        expect(text(row()[0]!)).toContain('限價 897 低於今天跌停 900，今天觸發時不會送出');
        expect(input(r, '限價檔數').props.value).toBe('-5');
        expect(button(r, '建立').props.disabled).toBe(false); // a notice, not a refusal
        await click(r, '改用跌停價 900');
        expect(input(r, '限價檔數').props.value).toBe('−2');
        expect(row()).toHaveLength(0);
        await click(r, '建立');
        expect(m.add.mock.calls[0]![0]).toMatchObject({ price: 902, send: { type: 'LMT', ticks: -2 } });
    });

    it('an option at night: a price far from every live price is pointed out next to the field, never refused (#659)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-22T21:00:00+08:00'));
        const quote = m.quote;
        const when = { date: '2026-12-22', time: '20:59:00' };
        m.quote = { tick: { close: '10', ...when }, bidask: { bid_price: ['118'], ask_price: ['122'], ...when } };
        try {
            const r = render({ ...TXF, code: 'TXO38000A7', security_type: 'OPT', reference: 500, limit_up: 4300, limit_down: 0.1, update_date: '2026-12-22' });
            const warned = () => r.root.findAll(n => n.type === 'div' && n.props['data-testid'] === 'cond-far-price').map(text);
            await type(r, '觸發價', '130'); // 離很久以前的成交很遠，但就在買賣價旁邊
            expect(warned()).toEqual([]);
            await type(r, '觸發價', '1300');
            expect(warned()).toEqual(['觸發價 1,300 離現價 122 很遠，請確認有沒有打錯']);
            expect(button(r, '建立').props.disabled).toBe(false);
            await click(r, '建立');
            expect(m.add.mock.calls[0]![0]).toMatchObject({ price: 1300 });
            await click(r, '二擇一');
            await type(r, '上方價', '1300');
            await type(r, '下方價', '5');
            expect(warned()).toEqual(['上方價 1,300 離現價 122 很遠，請確認有沒有打錯']);
        } finally { m.quote = quote; vi.useRealTimers(); }
    });

    it('a price off the tick grid or a bad quantity cannot be created', async () => {
        const r = render();
        await type(r, '觸發價', '47900.5');
        expect(button(r, '建立').props.disabled).toBe(true);
        expect(text(r.root)).toContain('不在跳動點上');
        await type(r, '觸發價', '47900');
        await type(r, '數量', '0');
        expect(button(r, '建立').props.disabled).toBe(true);
    });

    it('二擇一: both sides in one request, 成交後刪對應口數; refuses upper ≤ lower', async () => {
        const r = render();
        await click(r, '二擇一');
        await type(r, '上方價', '47800');
        await type(r, '下方價', '47900');
        expect(text(r.root)).toContain('上方價必須高於下方價');
        await type(r, '上方價', '48400');
        await click(r, '成交後刪對應口數');
        expect(text(r.root)).toContain('另一邊就扣掉多少口數');
        await click(r, '建立');
        expect(m.group).toHaveBeenCalledTimes(1);
        const legs = m.group.mock.calls[0]![0] as Record<string, unknown>[];
        expect(legs.map(l => [l.condition, l.price, l.action, l.ocoMode])).toEqual([['above', 48400, 'Buy', 'fill'], ['below', 47900, 'Sell', 'fill']]);
        expect(legs[0]!.group).toBe(legs[1]!.group);
        expect(legs[0]!.send).toEqual({ type: 'MKP' });
    });

    it('括號單: tiers must add up; stop / tiers / 移動停損 / 保本 go out as one plan', async () => {
        const r = render();
        await click(r, '括號單');
        await type(r, '進場限價', '48150');
        await type(r, '停損檔數', '40');
        expect(text(r.root)).toContain('≈ 48,110');
        expect(text(r.root)).toContain('每口風險');
        await type(r, '第 1 層停利檔數', '30');
        await type(r, '第 1 層數量', '1');
        expect(text(r.root)).toContain('各層數量合計 1，要等於進場 3 口');
        await click(r, '加一層');
        await type(r, '第 2 層停利檔數', '80');
        await click(r, '加一層');
        await type(r, '第 3 層數量', '1');
        await act(async () => { r.root.findAll(n => n.type === 'input' && n.props.type === 'checkbox')[2]!.props.onChange({ target: { checked: true } }); });
        expect(text(r.root)).toContain('移動停損的啟動、距離與移動檔數要填正整數'); // never pre-filled
        await type(r, '移動停損啟動檔數', '20');
        await type(r, '移動停損距離檔數', '15');
        await type(r, '移動停損步長檔數', '5');
        await act(async () => { r.root.findAll(n => n.props.role === 'switch' && n.props['aria-label'] === '保本')[0]!.props.onClick(); });
        await click(r, '建立');
        expect(m.bracket).toHaveBeenCalledTimes(1);
        const req = m.bracket.mock.calls[0]![0];
        expect(req).toMatchObject({ action: 'Buy', entry: { type: 'LMT', price: 48150 }, refPrice: 48150, plan: {
            stopTicks: 40, tiers: [{ quantity: 1, takeTicks: 30 }, { quantity: 1, takeTicks: 80 }, { quantity: 1, takeTicks: null }],
            trail: { activateTicks: 20, distanceTicks: 15, stepTicks: 5 }, breakeven: { afterTier: 1, offsetTicks: 0 } } });
    });

    // #677 觸價進場的方向：不用上一個時段的價，也不自己猜
    describe('括號單觸價進場', () => {
        const quote = m.quote;
        beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T15:05:00+08:00')); });
        afterEach(() => { m.quote = quote; m.snapshots.mockReset().mockResolvedValue([]); vi.useRealTimers(); });
        const old = { tick: { close: '48000', date: '2026-12-22', time: '13:44:00' } };
        const make = async () => {
            const r = render();
            await click(r, '括號單');
            await click(r, '觸價');
            await type(r, '進場觸發價', '48150');
            await type(r, '停損檔數', '40');
            await type(r, '第 1 層停利檔數', '30');
            await click(r, '建立');
            return r;
        };
        it('舊的即時價加新的快照：用快照', async () => {
            m.quote = old;
            m.snapshots.mockResolvedValue([{ code: 'TXFJ6', datetime: '2026-12-22T15:04:00', close: 48300 }]);
            await make();
            expect(m.bracket.mock.calls[0]![0].entry).toMatchObject({ type: 'touch', price: 48150, condition: 'below' });
        });
        it('已經開盤、還沒有成交：說明原因，不建立', async () => {
            m.snapshots.mockResolvedValue([{ code: 'TXFJ6', datetime: '2026-12-22T13:44:59', close: 48000 }]);
            m.quote = { ...old, bidask: { date: '2026-12-22', time: '15:04:00', bid_price: ['48299'], ask_price: ['48300'] } };
            const r = await make();
            expect(m.bracket).not.toHaveBeenCalled();
            expect(text(r.root)).toContain('這個時段還沒有成交價');
        });
        it.each([['切換模擬／正式', '模式已切換'], ['改了價格', '改了內容'], ['關閉表單', null], ['什麼都沒改', undefined]])('等現價的時候%s', async (what, said) => {
            m.quote = old;
            const setMode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as never);
            setMode(true);
            let answer!: (v: unknown[]) => void;
            m.snapshots.mockReturnValue(new Promise(r => { answer = r; }));
            const r = await make();
            expect(m.bracket).not.toHaveBeenCalled();
            if (what === '切換模擬／正式') await act(async () => setMode(false));
            if (what === '改了價格') await type(r, '進場觸發價', '48250');
            if (what === '關閉表單') act(() => r.unmount());
            await act(async () => { answer([{ code: 'TXFJ6', datetime: '2026-12-22T15:04:00', close: 48300 }]); await new Promise(res => setTimeout(res, 0)); });
            expect(m.bracket).toHaveBeenCalledTimes(what === '什麼都沒改' ? 1 : 0);
            if (said) expect(text(r.root)).toContain(said);
            // 送出前再比對的也是按下當時的模式
            if (what === '什麼都沒改') {
                const guard = m.bracket.mock.calls[0]![0].order.serverMode;
                expect(guard()).toBe(true);
                setMode(false);
                expect(guard()).toBe(false);
            }
        });
    });

    it('括號單移動停損：保留「每 N 檔移動」，另可選「每跳動點」（stepTicks 1）；賣出寫距最低', async () => {
        const r = render();
        await click(r, '括號單');
        await click(r, '賣出');
        await type(r, '進場限價', '48150');
        await type(r, '停損檔數', '40');
        await act(async () => { r.root.findAll(n => n.type === 'input' && n.props.type === 'checkbox')[0]!.props.onChange({ target: { checked: true } }); });
        await type(r, '第 1 層數量', '3');
        await type(r, '移動停損啟動檔數', '20');
        await type(r, '移動停損距離檔數', '15');
        // 預設仍是每 N 檔：要填檔數
        expect(input(r, '移動停損步長檔數')).toBeDefined();
        expect(text(r.root)).toContain('距最低');
        expect(text(r.root)).not.toContain('最高');
        await click(r, '每跳動點');
        expect(r.root.findAll(n => n.type === 'input' && n.props['aria-label'] === '移動停損步長檔數')).toHaveLength(0);
        expect(text(r.root)).toContain('距最低 15 檔、每跳動點都調整');
        await click(r, '建立');
        expect(m.bracket.mock.calls[0]![0]).toMatchObject({ action: 'Sell', plan: { trail: { activateTicks: 20, distanceTicks: 15, stepTicks: 1 } } });
    });

    it('括號單 時間出場: 成交後 N 分鐘 goes out with the plan; the summary says it in one sentence', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-08T02:00:00Z')); // Thu 10:00 台北
        const r = render();
        await click(r, '括號單');
        await type(r, '進場限價', '48150');
        await type(r, '停損檔數', '40');
        await type(r, '第 1 層停利檔數', '30');
        await act(async () => { r.root.findAll(n => n.props.role === 'switch' && n.props['aria-label'] === '時間出場')[0]!.props.onClick(); });
        expect(text(r.root)).toContain('請輸入時間出場的時間');
        await click(r, '成交後');
        await type(r, '成交後幾分鐘出場', '0');
        expect(text(r.root)).toContain('時間出場要填成交後 1～1440 分鐘');
        await type(r, '成交後幾分鐘出場', '30');
        expect(text(r.root)).toContain('成交後 30 分鐘還沒出場的部分以市價出場');
        expect(text(r.root)).toContain('還沒成交完的進場限價單不會自動刪除，之後再成交的部位沒有停損停利，請記得刪單');
        await click(r, '建立');
        expect(m.bracket).toHaveBeenCalledTimes(1);
        expect(m.bracket.mock.calls[0]![0].plan).toMatchObject({ stopTicks: 40, timeExit: { afterMin: 30 } });
        vi.useRealTimers();
    });

    it('括號單 時間出場: a time that takes no market order cannot be created, with the reason', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-08T02:00:00Z')); // Thu 10:00 台北
        const r = render();
        await click(r, '括號單');
        await type(r, '進場限價', '48150');
        await type(r, '停損檔數', '40');
        await type(r, '第 1 層停利檔數', '30');
        await act(async () => { r.root.findAll(n => n.props.role === 'switch' && n.props['aria-label'] === '時間出場')[0]!.props.onClick(); });
        await type(r, '時間出場的時間', '13:50');
        expect(text(r.root)).toContain('不在交易時段');
        expect(button(r, '建立').props.disabled).toBe(true);
        await type(r, '時間出場的時間', '13:40');
        expect(button(r, '建立').props.disabled).toBe(false);
        vi.useRealTimers();
    });

    it('stocks: 整股／盤中零股 like the order ticket; 盤後零股 and 融資券 say why they are not offered (QA 10/12)', async () => {
        const r = render(STK);
        const all = text(r.root);
        expect(all).toContain('整股');
        expect(button(r, '盤後零股').props.disabled).toBe(true);
        expect(button(r, '融資').props.disabled).toBe(true);
        expect(button(r, '融券').props.disabled).toBe(true);
        expect(button(r, '融資').props.title).toContain('下單面板');
        await type(r, '觸發價', '1000');
        expect(text(r.root)).toContain('賣出 1 張');
        await click(r, '盤中零股');
        expect(text(r.root)).toContain('賣出 1 股（零股，漲跌停價限價）');
        // 零股: the send style is fixed, the price source is the last trade
        expect(r.root.findAll(n => n.props['aria-label'] === '觸發後')).toHaveLength(0);
        await type(r, '數量', '1000');
        expect(button(r, '建立').props.disabled).toBe(true);
        expect(text(r.root)).toContain('零股數量須為 1～999 股');
        await type(r, '數量', '300');
        await click(r, '建立');
        const [req, , opts] = m.add.mock.calls[0]!;
        expect(req).toMatchObject({ code: '2330', quantity: 300, orderLot: 'IntradayOdd', role: 'entry' });
        expect(req.send).toBeUndefined();
        expect(req.source).toBeUndefined();
        expect(opts.account.account_type).toBe('S');
    });

    it('stocks 二擇一 in 盤中零股: both legs carry the odd lot', async () => {
        const r = render(STK);
        await click(r, '二擇一');
        await click(r, '盤中零股');
        await type(r, '上方價', '1100');
        await type(r, '下方價', '900');
        await type(r, '上方數量', '5');
        await type(r, '下方數量', '5');
        await click(r, '建立');
        const legs = m.group.mock.calls[0]![0];
        expect(legs.map((l: { orderLot?: string; quantity: number }) => [l.orderLot, l.quantity])).toEqual([['IntradayOdd', 5], ['IntradayOdd', 5]]);
    });

    it('stocks: 括號單 in 盤中零股 is refused with the reason (整股 only)', async () => {
        const r = render(STK);
        await click(r, '盤中零股');
        await click(r, '括號單');
        expect(button(r, '建立').props.disabled).toBe(true);
        expect(text(r.root)).toContain('括號單目前只支援整股');
    });

    it('stocks: 收盤前平倉 says 整股市價、零股限價', async () => {
        const r = render(STK);
        await click(r, '時間');
        expect(text(r.root)).toContain('整股市價、零股限價');
    });

    it('futures 收盤前平倉 on the last trading day: 13:30 only for what TAIFEX closes then', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-21T02:00:00Z')); // 10:00 台北
        try {
            for (const [code, kind, shown] of [['TXFJ6', 'I', '最後交易日收盤 13:30'], ['CDFJ6', 'S', '最後交易日收盤 13:30'], ['UDFJ6', 'I', '日盤 13:45（今天最後交易）']] as const) {
                const r = render({ ...TXF, code, target_code: undefined, underlying_kind: kind, last_trading_date: '2026-10-21' } as unknown as typeof TXF);
                await click(r, '時間');
                expect(text(r.root)).toContain(shown);
                expect(text(r.root)).not.toContain('夜盤 05:00');
            }
        } finally { vi.useRealTimers(); }
    });

    it('stocks 指定時間送單: 限價 then 盤中零股 is not blocked by the hidden send style (review)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-12T01:00:00Z')); // 09:00 台北
        try {
            const r = render(STK);
            await click(r, '時間');
            await click(r, '指定時間');
            await type(r, '送單時間', '12:00');
            await click(r, '限價');
            expect(text(r.root)).toContain('指定時間送單沒有觸發價');
            await click(r, '盤中零股');
            expect(text(r.root)).not.toContain('指定時間送單沒有觸發價');
            expect(button(r, '建立').props.disabled).toBe(false);
        } finally { vi.useRealTimers(); }
    });

    it('stocks 二擇一 成交後刪對應口數 in 盤中零股: the summary says ROD and that the other side waits (engine rule)', async () => {
        const r = render(STK);
        await click(r, '二擇一');
        await click(r, '盤中零股');
        await click(r, '成交後刪對應口數');
        await type(r, '上方價', '1100');
        await type(r, '下方價', '900');
        const all = text(r.root);
        expect(all).toContain('零股以漲跌停價限價（ROD）送出');
        expect(all).not.toContain('IOC');
    });

    describe('warrants (WRT, private engine #217)', () => {
        const WRT = { code: '030392', name: '台積電群益64購09', security_type: 'WRT', exchange: 'TSE', target_code: null, reference: 12 };
        const FOREIGN = { ...WRT, code: '03001F', name: '外國標的購' };

        it('a native WRT contract creates a whole-lot trigger on the securities account', async () => {
            const r = render(WRT);
            expect(button(r, '盤中零股')).toBeUndefined();
            expect(text(r.root.findAll(n => n.props['data-testid'] === 'cond-warrant-note')[0]!)).toContain('權證只能整張現股');
            await click(r, '限價');
            await type(r, '觸發價', '12.05'); // the 10–50 warrant band steps 0.1
            expect(text(r.root)).toContain('不在跳動點上');
            await type(r, '觸發價', '12.1');
            await click(r, '建立');
            const [req, c, opts] = m.add.mock.calls[0]!;
            expect(req).toMatchObject({ code: '030392', price: 12.1, quantity: 1 });
            expect(req.orderLot).toBeUndefined();
            expect(c).toMatchObject({ security_type: 'WRT' });
            expect(opts.account.account_type).toBe('S');
        });

        it('a market trigger price is never sent: off the warrant grid is fine at 市價, refused at 限價 (trigger and 二擇一)', async () => {
            const r = render(WRT);
            await type(r, '觸發價', '12.05');
            expect(text(r.root)).not.toContain('不在跳動點上');
            await click(r, '建立');
            expect(m.add.mock.calls[0]![0]).toMatchObject({ price: 12.05 });
            expect(m.add.mock.calls[0]![0].send).toBeUndefined();
            await click(r, '限價');
            expect(button(r, '建立').props.disabled).toBe(true);
            expect(text(r.root)).toContain('不在跳動點上');

            const o = render(WRT);
            await click(o, '二擇一');
            await type(o, '上方價', '12.25');
            await type(o, '下方價', '11.95');
            expect(button(o, '建立').props.disabled).toBeFalsy();
            await click(o, '限價');
            expect(button(o, '建立').props.disabled).toBe(true);
            expect(text(o.root)).toContain('不在跳動點上');
        });

        it('a foreign WRT time order cannot be created (always a market order), with the reason', async () => {
            const r = render(FOREIGN);
            await click(r, '時間');
            expect(button(r, '建立').props.disabled).toBe(true);
            expect(text(r.root)).toContain('外國標的權證不能用時間條件');
        });

        it.each(['觸價單', '二擇一'])('a foreign WRT %s: 市價 is disabled with the reason', async (form) => {
            const r = render(FOREIGN);
            if (form !== '觸價單') await click(r, form);
            const mkt = r.root.findAll(n => n.type === 'button' && text(n) === '市價')[0]!;
            expect(mkt.props.disabled).toBe(true);
            expect(mkt.props.title).toBe(WARRANT_FLASH_TEXT.foreignTriggerMenu);
            expect(r.root.findAll(n => n.props['data-testid'] === 'cond-warrant-market' && typeof n.type === 'string')).toHaveLength(1);
        });

        it('a foreign WRT whose send is market anyway (stale state) cannot be created', async () => {
            const r = render(FOREIGN);
            await type(r, '觸發價', '3.5');
            expect(button(r, '建立').props.disabled).toBeFalsy();
            // the disabled button's own handler (as if it were reached anyway)
            const mkt = r.root.findAll(n => n.type === 'button' && text(n) === '市價')[0]!;
            await act(async () => { mkt.props.onClick(); });
            expect(button(r, '建立').props.disabled).toBe(true);
            expect(text(r.root)).toContain(WARRANT_FLASH_TEXT.foreignTrigger);
        });

        it('a domestic WRT bracket can be created', async () => {
            const r = render(WRT);
            await click(r, '括號單');
            expect(text(r.root)).not.toContain(WARRANT_FLASH_TEXT.foreignProtect);
        });

        it('a foreign WRT: 觸發後 starts at 限價, says why; no bracket', async () => {
            const r = render(FOREIGN);
            expect(text(r.root.findAll(n => n.props['data-testid'] === 'cond-warrant-note')[0]!)).toContain(WARRANT_FLASH_TEXT.foreignTriggerMenu);
            await type(r, '觸發價', '3.5');
            await click(r, '建立');
            expect(m.add.mock.calls[0]![0].send).toMatchObject({ type: 'LMT' });
            await click(r, '括號單');
            expect(button(r, '建立').props.disabled).toBe(true);
            expect(text(r.root)).toContain(WARRANT_FLASH_TEXT.foreignProtect);
        });
    });

    // #403 an order that only closes what is held now is an exit (no role:
    // no opening risk checks such as 當日虧損上限), as on the flash ladder;
    // more than can be closed, or unknown holdings, stay entries
    describe('stocks: closing orders are exits (#403)', () => {
        const roleOf = (call = 0) => (m.add.mock.calls[call]![0] as { role?: string }).role;
        const trigger = async (action: '買進' | '賣出', qty: string, odd = false) => {
            const r = render(STK);
            if (odd) await click(r, '盤中零股');
            await type(r, '觸發價', '990');
            await click(r, action);
            await type(r, '數量', qty);
            await click(r, '建立');
        };

        it('觸價單 selling within the 現股 held (7 張): exit; more than held: entry', async () => {
            m.state = tradingState({ positions: [held(7000)], positionsAt: 1 });
            await trigger('賣出', '1');
            expect(roleOf(0)).toBeUndefined();
            await trigger('賣出', '7');
            expect(roleOf(1)).toBeUndefined();
            await trigger('賣出', '8');
            expect(roleOf(2)).toBe('entry');
        });

        it('觸價單 in 盤中零股 selling shares held: exit', async () => {
            m.state = tradingState({ positions: [held(7000)], positionsAt: 1 });
            await trigger('賣出', '300', true);
            expect(m.add.mock.calls[0]![0]).toMatchObject({ orderLot: 'IntradayOdd', quantity: 300 });
            expect(roleOf()).toBeUndefined();
        });

        it('觸價單 buying back today\'s 現股當沖先賣: exit within what is still to cover, entry beyond it', async () => {
            m.state = tradingState({ trades: [dayShort(2)], ordersAt: 1 });
            await trigger('買進', '2');
            expect(roleOf(0)).toBeUndefined();
            await trigger('買進', '3');
            expect(roleOf(1)).toBe('entry');
        });

        it('unknown positions / orders, 融資 holdings, or a buy with nothing short: entry', async () => {
            await trigger('賣出', '1'); // positions never read
            expect(roleOf(0)).toBe('entry');
            m.state = tradingState({ positions: [held(7000, 'MarginTrading')], positionsAt: 1 });
            await trigger('賣出', '1'); // a 現股 sell does not close a 融資 long
            expect(roleOf(1)).toBe('entry');
            m.state = tradingState({ positions: [held(7000)], positionsAt: 1, ordersAt: 1 });
            await trigger('買進', '1'); // adds to the long
            expect(roleOf(2)).toBe('entry');
            m.state = tradingState({ trades: [dayShort(2)] }); // orders never read
            await trigger('買進', '1');
            expect(roleOf(3)).toBe('entry');
        });

        it('二擇一: each leg on its own — 停利／停損 sells of shares held are exits, a breakout buy stays an entry', async () => {
            m.state = tradingState({ positions: [held(7000)], positionsAt: 1, ordersAt: 1 });
            const r = render(STK);
            await click(r, '二擇一');
            await type(r, '上方價', '1100');
            await type(r, '下方價', '900');
            await click(r, '建立'); // 上方 買進 1 (突破), 下方 賣出 1 (跌破)
            const legs = m.group.mock.calls[0]![0] as { action: string; role?: string }[];
            expect(legs.map(l => [l.action, l.role])).toEqual([['Buy', 'entry'], ['Sell', undefined]]);
            const o = render(STK);
            await click(o, '二擇一');
            await type(o, '上方價', '1100');
            await type(o, '下方價', '900');
            const upSell = o.root.findAll(n => n.props['aria-label'] === '上方買賣' && typeof n.type === 'string')[0]!
                .findAll(n => n.type === 'button' && text(n) === '賣出')[0]!;
            await act(async () => { upSell.props.onClick(); });
            await type(o, '下方數量', '7');
            await click(o, '建立');
            const both = m.group.mock.calls[1]![0] as { action: string; quantity: number; role?: string }[];
            expect(both.map(l => [l.action, l.quantity, l.role])).toEqual([['Sell', 1, undefined], ['Sell', 7, undefined]]);
        });

        it('指定時間送單 selling shares held: exit; beyond the holding: entry', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date('2026-10-12T01:00:00Z')); // 09:00 台北
            try {
                m.state = tradingState({ positions: [held(7000)], positionsAt: 1 });
                const r = render(STK);
                await click(r, '時間');
                await click(r, '指定時間');
                await type(r, '送單時間', '12:00');
                await type(r, '數量', '2');
                await click(r, '建立');
                expect(m.add.mock.calls[0]![0]).toMatchObject({ action: 'Sell', quantity: 2, time: { kind: 'send' } });
                expect(roleOf(0)).toBeUndefined();
                await type(r, '數量', '9');
                await click(r, '建立');
                expect(roleOf(1)).toBe('entry');
            } finally { vi.useRealTimers(); }
        });

        it('futures stay entries (unchanged)', async () => {
            m.state = tradingState({ positions: [{ account: F, code: 'TXFJ6', direction: 'Buy', quantity: 3 }], positionsAt: 1 });
            const r = render();
            await type(r, '觸發價', '47900');
            await click(r, '建立');
            expect(roleOf()).toBe('entry');
        });
    });
});
