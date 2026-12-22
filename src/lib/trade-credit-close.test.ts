// #263 融資／融券持倉平倉：沿用該筆的信用條件、只送整張、確認與風控同現股平倉
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
vi.stubGlobal('window', new EventTarget());
const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
const m = vi.hoisted(() => ({ confirm: vi.fn(), post: vi.fn(), accounts: [] as Account[], state: null as unknown }));
vi.mock('./runtime', async orig => ({ ...await orig<object>(), getApiBase: () => 'fixture' }));
vi.mock('./account-store', () => ({ accountFor: () => m.accounts[0], getAccountState: () => ({ accounts: m.accounts, selectedStock: m.accounts[0] }), subscribeAccounts: () => () => undefined }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: () => 'acct' }));
vi.mock('./stream', () => ({ getStreamStatus: () => 'live' }));
vi.mock('./api', async orig => ({ ...await orig<object>(), apiPost: m.post }));
vi.mock('./trading-state', () => ({ getTradingState: () => m.state, observeTradeResponse: (t: unknown) => t }));
const { placeQuickOrder, placeStockExitByShares } = await import('./trade');
const { placeStockOrder } = await import('./shioaji');
const { CREDIT_TEXT } = await import('./odd-lot');
const { resetManualExitHolds } = await import('./conditional/exit-intent');
const { reportDailyPnl, setRiskSettings } = await import('./risk');
const { beginServerInfoRequest, forgetServerInfo, observeServerInfo } = await import('./server-info-store');
const S = { account_type: 'S', broker_id: 'b', account_id: '1234567', signed: true, person_id: '', username: '' };
const STK = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null, limit_down: 90, limit_up: 110 } as ContractBase & { limit_down: number; limit_up: number };
const held = (cond: string, quantity: number, direction = cond === 'ShortSelling' ? 'Sell' : 'Buy') => {
    const q = { updatedAt: 1, needsReconcile: false, error: null, reasons: [] };
    return { positions: quantity ? [{ account: S, code: '2330', yd_quantity: 0, cond, quantity, direction }] : [], trades: [], positionIssues: [], queries: { positions: q, orders: q, account: q } };
};
const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
const sent = () => m.post.mock.calls.map(c => (c[1] as { stock_order: Record<string, unknown> }).stock_order);
const LONG = ['MarginTrading', 'Sell', '融資'] as const;
const SHORT = ['ShortSelling', 'Buy', '融券'] as const;

beforeEach(() => {
    vi.clearAllMocks(); forgetServerInfo('fixture'); mode(false); resetManualExitHolds();
    m.accounts = [S]; m.confirm.mockResolvedValue(true);
    m.post.mockImplementation(async (_p: string, _b: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); return { order: { id: 'o' }, status: { status: 'Submitted' } }; });
    setRiskSettings({ enabled: false, locked: false, maxQty: 0, maxDailyLoss: 0, confirmManualOrders: true });
});
afterEach(() => { reportDailyPnl(0); });

it.each([LONG, SHORT])('%s: whole lots go out once with the row’s own condition; the remainder is not sent and the confirmation says so', async (cond, action, name) => {
    m.state = held(cond, 2300);
    await placeStockExitByShares(STK, action, 2300, S, { creditCond: cond });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ action, order_cond: cond, quantity: 2, order_lot: 'Common', price_type: 'MKT', order_type: 'IOC' });
    expect(m.confirm).toHaveBeenCalledTimes(1);
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ action, quantity: 2, unit: '張', credit: name, note: expect.stringMatching(/不足一張的 300 股不送/) });
});
it.each([LONG, SHORT])('%s under one lot: nothing is sent, no confirmation', async (cond, action) => {
    m.state = held(cond, 999);
    await expect(placeStockExitByShares(STK, action, 999, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('整張') });
    expect(m.confirm).not.toHaveBeenCalled(); expect(m.post).not.toHaveBeenCalled();
});
it.each([['MarginTrading', 'Buy'], ['ShortSelling', 'Sell']] as const)('%s with %s would open: refused', async (cond, action) => {
    m.state = held(cond, 2000);
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.post).not.toHaveBeenCalled();
});
it.each([LONG, SHORT])('%s: the holding gone while confirming sends nothing', async (cond, action) => {
    m.state = held(cond, 2000);
    m.confirm.mockImplementation(async () => { m.state = held(cond, 0); return true; });
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.post).not.toHaveBeenCalled();
});
it.each([LONG, SHORT])('%s: cancel, kill switch and the size limit block as for cash', async (cond, action) => {
    m.state = held(cond, 2000);
    const go = () => placeStockExitByShares(STK, action, 2000, S, { creditCond: cond });
    m.confirm.mockResolvedValueOnce(false);
    await expect(go()).rejects.toThrow('已取消下單');
    setRiskSettings({ locked: true }); await expect(go()).rejects.toThrow('風控鎖');
    setRiskSettings({ locked: false, enabled: true, maxQty: 1 }); await expect(go()).rejects.toThrow('超過單筆上限');
    expect(m.post).not.toHaveBeenCalled();
});
it.each([LONG, SHORT])('%s: passes the daily-loss limit as a cash close does, only within the holding', async (cond, action) => {
    m.state = held(cond, 2000);
    setRiskSettings({ enabled: true, maxDailyLoss: 1 }); reportDailyPnl(-500);
    await placeStockExitByShares(STK, action, 2000, S, { creditCond: cond });
    expect(sent()).toHaveLength(1);
    // sent, not in the position view yet: the same holding is not closed twice
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(sent()).toHaveLength(1);
});
it.each([LONG, SHORT])('%s in simulation: refused, no credit books there', async (cond, action) => {
    mode(true); m.state = held(cond, 2000);
    await expect(placeStockExitByShares(STK, action, 2000, S, { creditCond: cond })).rejects.toThrow('模擬環境');
    expect(m.post).not.toHaveBeenCalled();
});
it('a cash close is unchanged: no condition, whole lots plus the odd remainder', async () => {
    m.state = held('Cash', 1200);
    await placeStockExitByShares(STK, 'Sell', 1200, S);
    expect(sent().map(o => [o.quantity, o.order_lot, o.order_cond])).toEqual([[1, 'Common', undefined], [200, 'IntradayOdd', undefined]]);
});
it('every other path still refuses 融券買進, even with a 融券 holding', async () => {
    m.state = held('ShortSelling', 2000);
    await expect(placeQuickOrder(STK, 'Buy', 100, 1, { account: S, orderCond: 'ShortSelling' })).rejects.toMatchObject({ mutationNotStarted: true, message: CREDIT_TEXT.shortBuy });
    const order = { action: 'Buy', price: 100, quantity: 1, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common', order_cond: 'ShortSelling' } as const;
    await expect(placeStockOrder(STK, order, S)).rejects.toMatchObject({ mutationNotStarted: true, message: CREDIT_TEXT.shortBuy });
    await expect(placeStockOrder(STK, { ...order, order_cond: 'SBLShort' }, S, { shortCover: () => null })).rejects.toThrow(CREDIT_TEXT.shortBuy);
    await expect(placeStockOrder(STK, { ...order, order_lot: 'IntradayOdd' }, S, { shortCover: () => null })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.post).not.toHaveBeenCalled();
});
it('placeStockOrder asks the cover check again right before the request', async () => {
    const order = { action: 'Buy', price: 100, quantity: 1, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common', order_cond: 'ShortSelling' } as const;
    await expect(placeStockOrder(STK, order, S, { shortCover: () => '沒有融券' })).rejects.toThrow('沒有融券');
    const shortCover = vi.fn<() => string | null>().mockReturnValueOnce(null).mockReturnValue('剛被平掉');
    await expect(placeStockOrder(STK, order, S, { shortCover })).rejects.toMatchObject({ mutationNotStarted: true, message: '剛被平掉' });
    await placeStockOrder(STK, order, S, { shortCover: () => null });
    expect(sent().at(-1)).toMatchObject({ action: 'Buy', order_cond: 'ShortSelling' });
    expect(sent().at(-1)).not.toHaveProperty('shortCover');
});
