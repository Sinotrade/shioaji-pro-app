// @vitest-environment happy-dom
// 自動拆單在 placeQuickOrder：呼叫端明確打開才拆。券商 I/O 全部是假的，沒有送出委託。
import '../test/server-mode-confirmed';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
const m = vi.hoisted(() => ({ confirm: vi.fn(), future: vi.fn(), stock: vi.fn(), live: true, accounts: [] as Account[] }));
vi.mock('./runtime', () => ({ getApiBase: () => 'fixture' }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts, selectedStock: undefined, selectedFutures: m.accounts[0] }) }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => a.account_id }));
vi.mock('./risk', () => ({ dailyLossLimitReached: () => false, checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: true }) }));
vi.mock('./stream', () => ({ getStreamStatus: () => m.live ? 'live' : 'reconnecting', getQuote: () => undefined }));
vi.mock('./trading-mirror-lease', () => ({ getTradingMirrorFresh: () => true }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: [], positions: [], queries: {} }), subscribeTradingState: () => () => undefined, reconcileOrdersOnce: async () => undefined }));
vi.mock('./shioaji', () => ({ placeStockOrder: m.stock, placeFuturesOrder: m.future, fetchTrades: vi.fn(), cancelOrders: vi.fn() }));
import { getSplitRecords, stopSplits } from './order-split';
import { placeQuickOrder } from './trade';

const account = { account_type: 'F', account_id: 'a', broker_id: 'b', signed: true, person_id: '', username: '' } as Account;
const fut = { code: 'TXFR1', target_code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I', root: 'TXF' } as ContractBase;
const DAY = '2026-12-22T10:00:00+08:00';
const NIGHT = '2026-12-22T21:00:00+08:00';
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    localStorage.clear();
    vi.clearAllMocks();
    m.accounts = [account];
    m.live = true;
    m.confirm.mockResolvedValue(true);
    let n = 0;
    m.future.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); return { order: { id: `o${++n}` }, status: { status: 'PendingSubmit' } }; });
});
afterEach(() => { vi.useRealTimers(); });

const lots = () => m.future.mock.calls.map(c => (c[1] as { quantity: number }).quantity);

it('splits a market order of 12 lots at night: asked once, sent 5, 5, 2 one after another', async () => {
    at(NIGHT);
    const seen: number[] = [];
    const r = await placeQuickOrder(fut, 'Buy', null, 12, { account, split: {}, beforeSend: part => { seen.push(part); } });
    expect(lots()).toEqual([5, 5, 2]);
    expect(seen).toEqual([0, 1, 2]);
    expect(m.confirm).toHaveBeenCalledOnce();
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ quantity: 12, plan: { steps: [{ label: '買進', parts: [5, 5, 2] }], type: '市價' } });
    expect(r.split).toMatchObject({ parts: 3, sent: 12, unsent: 0 });
    expect(getSplitRecords().at(-1)).toMatchObject({ state: 'done', sent: 12, orderIds: ['o1', 'o2', 'o3'] });
});

it('refuses the whole order where the caller cannot follow several orders, and with the switch off', async () => {
    at(NIGHT);
    await expect(placeQuickOrder(fut, 'Buy', null, 12, { account })).rejects.toMatchObject({ mutationNotStarted: true });
    localStorage.setItem('sj-pro-order-auto-split', '0');
    await expect(placeQuickOrder(fut, 'Buy', null, 12, { account, split: {} })).rejects.toThrow('自動拆單');
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
});

it('does not send parts other than those shown before the call', async () => {
    at(DAY);
    await expect(placeQuickOrder(fut, 'Sell', null, 12, { account, split: { parts: [5, 5, 2] } })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('拆單的筆數和剛才顯示的不同') });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
});

it('does not send parts other than those confirmed', async () => {
    at('2026-12-22T13:44:50+08:00');
    m.confirm.mockImplementation(async () => { at('2026-12-22T15:00:05+08:00'); return true; });
    await expect(placeQuickOrder(fut, 'Sell', null, 12, { account, split: {} })).rejects.toThrow('重新確認');
    expect(m.future).not.toHaveBeenCalled();
});

it('nothing more goes out after 刪單, and what was not sent is told', async () => {
    at(NIGHT);
    m.future.mockImplementationOnce(async () => { stopSplits({ account }, '已按全部刪單'); return { order: { id: 'o1' }, status: { status: 'PendingSubmit' } }; });
    const r = await placeQuickOrder(fut, 'Buy', null, 12, { account, split: {} });
    expect(lots()).toEqual([5]);
    expect(r.split).toMatchObject({ sent: 5, unsent: 7, stopped: '已按全部刪單' });
});

it('the connection is checked before every part: lost after the first, nothing more goes out', async () => {
    at(NIGHT);
    let sent = 0;
    m.future.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); m.live = false; return { order: { id: `o${++sent}` }, status: { status: 'PendingSubmit' } }; });
    const r = await placeQuickOrder(fut, 'Buy', null, 12, { account, split: {} });
    expect(sent).toBe(1);
    expect(r.split).toMatchObject({ sent: 5, unknown: 0, unsent: 7, stopped: expect.stringContaining('行情非 LIVE') });
    expect(getSplitRecords().at(-1)).toMatchObject({ state: 'stopped', sent: 5, unknown: 0 });
});

it('an unknown first part throws as unknown and sends nothing more', async () => {
    at(NIGHT);
    m.future.mockReset().mockRejectedValue(Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true }));
    await expect(placeQuickOrder(fut, 'Buy', null, 12, { account, split: {} })).rejects.toMatchObject({ mutationOutcomeUnknown: true, message: expect.stringContaining('其餘 7 口沒有送出') });
    expect(m.future).toHaveBeenCalledOnce();
    expect(getSplitRecords().at(-1)).toMatchObject({ state: 'stopped', sent: 0, unknown: 5 });
});
