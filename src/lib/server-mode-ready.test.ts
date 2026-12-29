import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
import type { ServerInfo } from './shioaji';

// /info is a fake; nothing here reaches a server
const m = vi.hoisted(() => ({ info: vi.fn(), stock: vi.fn(), confirm: vi.fn(), confirms: false, base: 'fixture' }));
vi.mock('./runtime', () => ({ getApiBase: () => m.base }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: [account], selectedStock: account }) }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: () => 'a' }));
vi.mock('./risk', () => ({ dailyLossLimitReached: () => false, checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: m.confirms }) }));
vi.mock('./stream', () => ({ getStreamStatus: () => 'live' }));
vi.mock('./shioaji', async () => {
    const store = await import('./server-info-store');
    return {
        placeStockOrder: m.stock, placeFuturesOrder: vi.fn(), fetchTrades: vi.fn(), cancelOrders: vi.fn(),
        fetchInfo: () => {
            const request = store.beginServerInfoRequest();
            return m.info().then((info: ServerInfo) => { store.observeServerInfo(request, info); return info; },
                (e: unknown) => { store.observeServerInfo(request, undefined); throw e; });
        },
    };
});
import { captureServerMode, forgetServerInfo, observeServerInfo, beginServerInfoRequest } from './server-info-store';
import { ensureServerMode, MODE_CONFIRM_MS } from './server-mode-ready';
import { placeQuickOrder, placeStockExitByShares } from './trade';

const account = { account_type: 'S', account_id: 'a', broker_id: 'b', signed: true, person_id: '', username: '' } as Account;
const contract = { code: '2330', security_type: 'STK', exchange: 'TSE', limit_down: 90, limit_up: 110 } as ContractBase & { limit_down: number; limit_up: number };
const known = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);
let n = 0;
/** Last confirmed as `simulation` (undefined: never confirmed), unknown now. */
const reconnecting = (simulation?: boolean) => {
    m.base = `fixture-${++n}`; // a server never seen before
    if (simulation !== undefined) known(simulation);
    forgetServerInfo(m.base);
};
const buy = (opts = {}) => placeQuickOrder(contract, 'Buy', 100, 1, opts);

beforeEach(() => {
    vi.clearAllMocks();
    m.confirms = false;
    m.stock.mockImplementation(async (_c, _o, _a, opts) => { opts?.beforeDispatch?.(); return { order: { id: '1' } }; });
    m.confirm.mockResolvedValue(true);
});
afterEach(() => vi.useRealTimers());

describe('a manual order pressed while the mode is unknown', () => {
    it.each([true, false])('is sent once /info confirms the same mode (simulation: %s)', async simulation => {
        reconnecting(simulation);
        m.info.mockResolvedValue({ simulation });
        await buy();
        expect(m.info).toHaveBeenCalledOnce();
        expect(m.stock).toHaveBeenCalledOnce();
    });
    it.each([true, false])('is not sent when the server came back in the other mode (before: simulation %s)', async simulation => {
        reconnecting(simulation);
        m.info.mockResolvedValue({ simulation: !simulation });
        await expect(buy()).rejects.toMatchObject({ mutationNotStarted: true, message: `伺服器目前是${simulation ? '正式' : '模擬'}環境，這筆沒有送出；確認後請重新操作` });
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('is not sent as a first order to a production server never shown before', async () => {
        reconnecting();
        m.info.mockResolvedValue({ simulation: false });
        await expect(buy()).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('is not sent when /info fails', async () => {
        reconnecting(true);
        m.info.mockRejectedValue(new Error('offline'));
        await expect(buy()).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('無法確認伺服器是模擬還是正式環境') });
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('gives up after about a second, and a late answer sends nothing', async () => {
        vi.useFakeTimers();
        reconnecting(true);
        let answer!: (info: { simulation: boolean }) => void;
        m.info.mockReturnValue(new Promise(resolve => { answer = resolve; }));
        const refused = expect(buy()).rejects.toMatchObject({ mutationNotStarted: true });
        await vi.advanceTimersByTimeAsync(MODE_CONFIRM_MS);
        await refused;
        answer({ simulation: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('closing by shares asks before either leg', async () => {
        reconnecting(true);
        m.info.mockRejectedValue(new Error('offline'));
        await expect(placeStockExitByShares(contract, 'Sell', 1200, account)).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.stock).not.toHaveBeenCalled();
        m.info.mockResolvedValue({ simulation: true });
        await placeStockExitByShares(contract, 'Sell', 1200, account);
        expect(m.stock).toHaveBeenCalledTimes(2);
    });
    // 平倉的數量來自按下時那個模式的持倉：有開確認視窗也不能帶到另一個模式
    it('a close is refused in the other mode even with the order confirmation on', async () => {
        m.confirms = true;
        reconnecting(true);
        m.info.mockResolvedValue({ simulation: false });
        await expect(buy({ ocType: 'Cover' })).rejects.toMatchObject({ mutationNotStarted: true });
        reconnecting(true);
        await expect(placeStockExitByShares(contract, 'Sell', 1200, account)).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.confirm).not.toHaveBeenCalled();
        expect(m.stock).not.toHaveBeenCalled();
    });
    // the first /info says simulation, the one of the confirmation production
    it.each([
        ['平 futures', () => buy({ ocType: 'Cover' })],
        ['平 shares', () => placeStockExitByShares(contract, 'Sell', 1200, account)],
        ['反', async () => {
            const serverMode = captureServerMode();
            await ensureServerMode(serverMode); // as the positions dock does, before the Auto order
            await buy({ ocType: 'Auto', serverMode });
        }],
    ])('%s confirmed in simulation is not sent when the dialog finds production', async (_name, close) => {
        m.confirms = true;
        reconnecting(true);
        m.info.mockResolvedValue({ simulation: true });
        m.confirm.mockImplementation(async (_order, opts) => { // like the real dialog: approval adopts the mode it shows
            known(false);
            opts?.serverMode?.rebaseTo(captureServerMode().snapshot());
            return true;
        });
        await expect(close()).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.confirm).toHaveBeenCalledOnce();
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('a guard taken before the switch is refused also when the new mode is already known', async () => {
        reconnecting(true);
        known(true);
        const same = captureServerMode();
        known(false);
        await expect(ensureServerMode(same)).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.info).not.toHaveBeenCalled();
    });
    it('with the order confirmation on, the dialog is what shows a newly learned mode', async () => {
        m.confirms = true;
        reconnecting(true);
        m.info.mockResolvedValue({ simulation: false });
        // this fake dialog approves without adopting the shown mode: the caller's gate still refuses
        await expect(buy()).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.confirm).toHaveBeenCalledOnce();
        expect(m.stock).not.toHaveBeenCalled();
    });
});

it('a known mode costs no request', async () => {
    reconnecting();
    known(false);
    await buy();
    expect(m.info).not.toHaveBeenCalled();
    expect(m.stock).toHaveBeenCalledOnce();
});

it('an automatic order is neither held nor asked for here', async () => {
    reconnecting(true);
    await buy({ source: 'auto' });
    expect(m.info).not.toHaveBeenCalled();
    expect(m.stock).toHaveBeenCalledOnce();
});

it('a mode lost and learned twice is not "unchanged"', async () => {
    reconnecting(true);
    const same = captureServerMode();
    known(true);
    expect(same()).toBe(true);
    forgetServerInfo(m.base);
    m.info.mockResolvedValue({ simulation: true });
    await expect(ensureServerMode(same)).rejects.toMatchObject({ mutationNotStarted: true });
});
