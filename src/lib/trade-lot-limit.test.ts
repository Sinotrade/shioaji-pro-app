// 期交所每筆委託口數上限（市價單：日盤 10 口、夜盤 5 口；限價與範圍市價 100／200／499）：
// placeQuickOrder 在確認視窗之前就檢查，確認期間換盤也不送。券商 I/O 全部是假的，沒有送出委託。
import '../test/server-mode-confirmed';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
const m = vi.hoisted(() => ({ confirm: vi.fn(), future: vi.fn(), stock: vi.fn(), accounts: [] as Account[] }));
vi.mock('./runtime', () => ({ getApiBase: () => 'fixture' }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts, selectedStock: undefined, selectedFutures: m.accounts[0] }) }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => a.account_id }));
vi.mock('./risk', () => ({ dailyLossLimitReached: () => false, checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: true }) }));
vi.mock('./stream', () => ({ getStreamStatus: () => 'live' }));
vi.mock('./trading-mirror-lease', () => ({ getTradingMirrorFresh: () => true }));
vi.mock('./shioaji', () => ({ placeStockOrder: m.stock, placeFuturesOrder: m.future, fetchTrades: vi.fn(), cancelOrders: vi.fn() }));
import { placeQuickOrder } from './trade';

const account = { account_type: 'F', account_id: 'a', broker_id: 'b', signed: true, person_id: '', username: '' } as Account;
const fut = { code: 'TXFR1', target_code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I', root: 'TXF' } as ContractBase;
const opt = { ...fut, code: 'TXO20000A7', target_code: null, security_type: 'OPT', root: 'TXO' } as ContractBase;
const stockFut = { ...fut, code: 'CDFA7', target_code: null, underlying_kind: 'S', root: 'CDF' } as ContractBase;
const DAY = '2026-12-22T10:00:00+08:00';
const NIGHT = '2026-12-22T21:00:00+08:00';
const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.clearAllMocks();
    m.accounts = [account];
    m.confirm.mockResolvedValue(true);
    m.future.mockResolvedValue({ order: { id: '1' }, status: { status: 'PendingSubmit' } });
});
afterEach(() => { vi.useRealTimers(); });

it.each([
    ['日盤 10 口市價', DAY, fut, null, 10, {}],
    ['夜盤 5 口市價', NIGHT, fut, null, 5, {}],
    ['夜盤 8 口範圍市價', NIGHT, fut, null, 8, { futuresPriceType: 'MKP' }],
    ['100 口限價', DAY, fut, 20000, 100, {}],
    ['選擇權 200 口限價', DAY, opt, 100, 200, {}],
    ['股票期貨 499 口限價', DAY, stockFut, 900, 499, {}],
] as const)('sends %s', async (_name, time, contract, price, qty, opts) => {
    at(time);
    await placeQuickOrder(contract, 'Buy', price, qty, { account, ...opts });
    expect(m.future).toHaveBeenCalledOnce();
});

it.each([
    ['日盤 11 口', DAY, 11, '10 口'],
    ['夜盤 6 口', NIGHT, 6, '5 口'],
] as const)('stops a market order of %s before the confirmation and offers 範圍市價', async (_name, time, qty, limit) => {
    at(time);
    const sent = placeQuickOrder(fut, 'Buy', null, qty, { account });
    await expect(sent).rejects.toMatchObject({ mutationNotStarted: true });
    await expect(sent).rejects.toThrow(limit);
    await expect(sent).rejects.toThrow('範圍市價');
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
});

it.each([
    ['期貨 101 口', fut, 101, '100 口'],
    ['選擇權 201 口', opt, 201, '200 口'],
    ['股票期貨 500 口', stockFut, 500, '499 口'],
] as const)('refuses a limit order of %s', async (_name, contract, qty, limit) => {
    at(DAY);
    const sent = placeQuickOrder(contract, 'Buy', 900, qty, { account });
    await expect(sent).rejects.toMatchObject({ mutationNotStarted: true });
    await expect(sent).rejects.toThrow(limit);
    expect(m.future).not.toHaveBeenCalled();
});

it('does not send a market order confirmed by day once the night limit applies', async () => {
    at('2026-12-22T13:44:50+08:00');
    m.confirm.mockImplementation(async () => { at('2026-12-22T15:00:05+08:00'); return true; });
    const sent = placeQuickOrder(fut, 'Sell', null, 8, { account });
    await expect(sent).rejects.toMatchObject({ mutationNotStarted: true });
    await expect(sent).rejects.toThrow('重新確認');
    expect(m.confirm).toHaveBeenCalledOnce();
    expect(m.future).not.toHaveBeenCalled();
});
