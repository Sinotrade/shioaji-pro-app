import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TradingState } from '../lib/trading-state';
import { useHoldingsSource } from './use-holdings-source';

const stock = { account_type: 'S', broker_id: '9A95', account_id: '1234567', signed: true };
const intl = { ...stock, account_type: 'H' };
let accounts = { accounts: [stock, intl], loaded: true, loadError: false };
const accountListeners = new Set<() => void>();
const setAccounts = (next: typeof accounts) => { accounts = next; accountListeners.forEach(l => l()); };
const readAccounts = vi.fn(async () => {});
const initialUs = { positions: [{ account: intl, code: 'AAPL', quantity: '1' }], positionsStatus: 'error', positionsVersion: 1 };
let us: typeof initialUs & { positionStatusByAccount?: Record<string, string>; trades?: unknown[]; positionsMissed?: number } = initialUs;
const usListeners = new Set<() => void>();
const retryUs = vi.fn();
const retryTw = vi.fn();
const askMode = vi.fn(async () => {});
vi.mock('../lib/protection-env', () => ({ refreshProtectionEnv: () => askMode() }));
vi.mock('../lib/account-store', async () => {
    const { useSyncExternalStore } = await import('react');
    return {
        useAccounts: () => useSyncExternalStore(l => { accountListeners.add(l); return () => accountListeners.delete(l); }, () => accounts),
        getAccountState: () => accounts, refreshAccounts: () => readAccounts(),
    };
});
vi.mock('../lib/account-tradable', () => ({ canTrade: () => true }));
let ready = true;
const readyListeners = new Set<() => void>();
vi.mock('../lib/server-identity', () => ({ serverReadsReady: () => ready,
    subscribeServerIdentity: (l: () => void) => { readyListeners.add(l); return () => readyListeners.delete(l); } }));
vi.mock('../lib/us/us-trading-state', () => ({
    subscribeUsTradingState: (l: () => void) => { usListeners.add(l); return () => usListeners.delete(l); }, getUsTradingState: () => us, refreshUsPositions: () => retryUs(),
}));
let rowsCurrent = true;
let rowsUnconfirmed = false;
let stream = 'live';
const streamListeners = new Set<() => void>();
vi.mock('../lib/trading-state', () => ({ retryPositions: () => retryTw(), positionRowsCurrent: () => rowsCurrent,
    positionRowsUnconfirmed: () => rowsUnconfirmed }));
vi.mock('../lib/stream', () => ({ getStreamStatus: () => stream, subscribeStatusStore: (l: () => void) => { streamListeners.add(l); return () => streamListeners.delete(l); } }));

let renders = 0;
let result: ReturnType<typeof useHoldingsSource>;
let root: ReactTestRenderer;
function Probe({ reasons = [], positions = [], status = 'ready', query = { updatedAt: 1 } }: { reasons?: string[]; positions?: unknown[]; status?: string; query?: object }) {
    renders += 1;
    result = useHoldingsSource({ positions, queries: { positions: { ...query, reasons } },
        positionStatusByAccount: { 'S:9A95:1234567': status } } as unknown as TradingState);
    return null;
}
const data = new Map<string, string>();
beforeEach(() => {
    vi.clearAllMocks();
    usListeners.clear();
    accounts = { accounts: [stock, intl], loaded: true, loadError: false };
    readAccounts.mockReset().mockResolvedValue(undefined);
    ready = true;
    us = initialUs;
    rowsCurrent = true;
    rowsUnconfirmed = false;
    stream = 'live';
    data.clear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k), setItem: (k: string, v: string) => data.set(k, v),
        removeItem: (k: string) => data.delete(k) });
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

it('restores a masked filter across remounts, retries only failed markets and falls back when an account disappears', async () => {
    act(() => { root = create(createElement(Probe)); });
    expect(result.phase).toBe('partial');
    expect(result.keys).toEqual(['US:AAPL']);
    expect(retryUs).not.toHaveBeenCalled();
    await act(async () => { await result.retry(); });
    expect(retryUs).toHaveBeenCalledTimes(1);
    expect(retryTw).not.toHaveBeenCalled();
    const value = result.options[1]!.value;
    act(() => result.select(value));
    expect(result.phase).toBe('error');
    expect(JSON.stringify([...data])).not.toContain(stock.account_id);
    act(() => root.unmount());
    accounts.accounts = [intl, stock];
    act(() => { root = create(createElement(Probe)); });
    expect(result.selected).toBe(value);
    accounts.accounts = [stock];
    act(() => root.update(createElement(Probe)));
    expect(result).toMatchObject({ selected: '', keys: [], phase: 'empty' });
    // 帳號可能只是暫時不在清單（例如還沒得知模擬／正式模式）：回來時還原原本的選擇
    accounts.accounts = [stock, intl];
    act(() => root.update(createElement(Probe)));
    expect(result.selected).toBe(value);
    act(() => result.select(''));
    expect(data.size).toBe(0);
});

it('shows loading during a user retry and retains the rows while the request is pending', async () => {
    let finish!: () => void;
    retryUs.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    act(() => { root = create(createElement(Probe)); });
    act(() => { void result.retry(); });
    expect(result.phase).toBe('loading');
    expect(result.keys).toEqual(['US:AAPL']);
    await act(async () => finish());
    expect(result.phase).toBe('partial');
});

it('ignores cost estimates for membership but treats a gap in the reports as unconfirmed', async () => {
    accounts.accounts = [stock];
    act(() => { root = create(createElement(Probe, { reasons: ['cost-estimate'] })); });
    expect(result.phase).toBe('empty');
    act(() => root.update(createElement(Probe, { reasons: ['disconnect'] })));
    expect(result).toMatchObject({ phase: 'error', reconcile: true });
    await act(async () => { await result.retry(); });
    expect(retryTw).toHaveBeenCalledTimes(1);
    expect(retryUs).not.toHaveBeenCalled();
});

it('a US tick, order report or background re-read does not re-render the main window', () => {
    us = { ...initialUs, positionsStatus: 'ready', positionStatusByAccount: { 'H:9A95:1234567': 'ready' } };
    act(() => { root = create(createElement(Probe)); });
    expect(result.phase).toBe('ready');
    const before = renders;
    act(() => { us = { ...us, positions: us.positions.map(p => ({ ...p })), trades: [] }; usListeners.forEach(l => l()); });
    expect(renders).toBe(before);
    act(() => { us = { ...us, positions: [], positionsVersion: 2 }; usListeners.forEach(l => l()); });
    expect(result).toMatchObject({ phase: 'empty', keys: [] });
});

it('shows a failed US read as loading while it is read again, and only the query failure as a failure', () => {
    us = { ...initialUs, positionStatusByAccount: { 'H:9A95:1234567': 'error' } };
    act(() => { root = create(createElement(Probe)); });
    expect(result).toMatchObject({ phase: 'partial', reconcile: false });
    act(() => { us = { ...us, positionsStatus: 'loading' }; usListeners.forEach(l => l()); });
    expect(result).toMatchObject({ phase: 'loading', keys: ['US:AAPL'] });
});

it('reports US holdings nobody has read yet, and reads only that market, even during a manual retry', async () => {
    us = { ...initialUs, positions: [], positionsStatus: 'idle' };
    act(() => { root = create(createElement(Probe, { reasons: ['disconnect'] })); });
    expect(result.unread).not.toBe(0);
    expect(retryUs).not.toHaveBeenCalled();
    retryUs.mockResolvedValue(undefined);
    let finish!: () => void;
    retryTw.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    act(() => { void result.retry(); });
    retryUs.mockClear();
    act(() => result.read());
    expect(retryUs).toHaveBeenCalledTimes(1);
    expect(retryTw).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    act(() => result.select(result.options[0]!.value));
    expect(result.unread).toBe(0);
});

it('possibly missed US fills need a new read before an empty result is confirmed, once per gap', () => {
    us = { ...initialUs, positions: [], positionsStatus: 'ready', positionStatusByAccount: { 'H:9A95:1234567': 'ready' } };
    act(() => { root = create(createElement(Probe)); });
    expect(result).toMatchObject({ phase: 'empty', unread: 0 });
    for (const gap of [1, 2]) {
        act(() => { us = { ...us, positionsMissed: gap }; usListeners.forEach(l => l()); });
        expect(result).toMatchObject({ phase: 'loading', unread: gap });
    }
    act(() => { us = { ...us, positionsMissed: 0 }; usListeners.forEach(l => l()); });
    expect(result).toMatchObject({ phase: 'empty', unread: 0 });
});

it('US holdings wait for reconciliation while the stream is down, without reading on their own', () => {
    us = { ...initialUs, positions: [], positionsStatus: 'ready', positionsMissed: 3, positionStatusByAccount: { 'H:9A95:1234567': 'ready' } };
    stream = 'down';
    act(() => { root = create(createElement(Probe)); });
    expect(result).toMatchObject({ phase: 'partial', reconcile: true, unread: 0 });
    act(() => { stream = 'live'; streamListeners.forEach(l => l()); });
    expect(result).toMatchObject({ phase: 'loading', reconcile: false, unread: 3 });
});

it('a plain query failure retries without asking the server mode again', async () => {
    accounts.accounts = [stock];
    act(() => { root = create(createElement(Probe, { status: 'error' })); });
    await act(async () => { await result.retry(); });
    expect(retryTw).toHaveBeenCalledTimes(1);
    expect(askMode).not.toHaveBeenCalled();
});

it('never lists TW rows left from another server mode', () => {
    accounts.accounts = [stock];
    const positions = [{ account: stock, code: '2330', quantity: 1 }];
    rowsCurrent = false;
    act(() => { root = create(createElement(Probe, { positions, status: 'error' })); });
    expect(result).toMatchObject({ phase: 'error', keys: [], retained: false });
});

it('excluded TW rows are never a confirmed empty result', () => {
    accounts.accounts = [stock];
    rowsCurrent = false;
    act(() => { root = create(createElement(Probe, { positions: [{ account: stock, code: '2330', quantity: 1 }] })); });
    expect(result).toMatchObject({ phase: 'loading', keys: [] });
});

it.each(['ready', 'error'])('TW rows read before the mode was confirmed are listed as needing reconciliation (%s)', async status => {
    accounts.accounts = [stock];
    rowsUnconfirmed = true;
    const positions = [{ account: stock, code: '2330', quantity: 1 }];
    act(() => { root = create(createElement(Probe, { positions, status })); });
    expect(result).toMatchObject({ phase: 'error', reconcile: true, keys: ['2330'], retained: true });
    // 只重查持倉還是不知道模式：先問模式再查
    await act(async () => { await result.retry(); });
    expect(retryTw).toHaveBeenCalledTimes(1);
    expect(askMode.mock.invocationCallOrder[0]).toBeLessThan(retryTw.mock.invocationCallOrder[0]!);
    act(() => root.update(createElement(Probe, { positions, status: 'loading' })));
    expect(result).toMatchObject({ phase: 'loading', reconcile: false });
});

describe('帳號清單讀取失敗', () => {
    const none = { accounts: [] as typeof accounts.accounts, loaded: false, loadError: false };
    const failed = { ...none, loaded: true, loadError: true };
    const unread = { query: { updatedAt: null, error: 'x' }, status: 'error' };
    beforeEach(() => { vi.useFakeTimers(); accounts = none; });
    afterEach(() => { vi.useRealTimers(); });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    it('沒有人讀過帳號時自己讀，失敗顯示錯誤與重試，間隔拉長重試三次就停', async () => {
        readAccounts.mockImplementation(async () => setAccounts(failed));
        await act(async () => { root = create(createElement(Probe, unread)); });
        expect(readAccounts).toHaveBeenCalledTimes(1);
        expect(result.phase).toBe('error');
        await wait(5_000);
        expect(readAccounts).toHaveBeenCalledTimes(2);
        await wait(10_000);
        expect(readAccounts).toHaveBeenCalledTimes(2);
        await wait(60 * 60_000);
        expect(readAccounts).toHaveBeenCalledTimes(4);
        expect(result.phase).toBe('error');
        readAccounts.mockImplementation(async () => setAccounts({ ...none, accounts: [stock], loaded: true }));
        await act(async () => { await result.retry(); });
        expect(readAccounts).toHaveBeenCalledTimes(5);
        expect(retryTw).toHaveBeenCalled();
    });

    it('伺服器恢復後自己補讀帳號，從來沒讀成功的持倉也補讀一次', async () => {
        readAccounts.mockImplementationOnce(async () => setAccounts(failed))
            .mockImplementation(async () => setAccounts({ ...none, accounts: [stock], loaded: true }));
        await act(async () => { root = create(createElement(Probe, unread)); });
        await wait(5_000);
        expect(readAccounts).toHaveBeenCalledTimes(2);
        expect(retryTw).toHaveBeenCalledTimes(1);
        await wait(60 * 60_000);
        expect(readAccounts).toHaveBeenCalledTimes(2);
        expect(retryTw).toHaveBeenCalledTimes(1);
    });

    it('等重試時別處已讀到空的清單：停止重試，不把未登入改成錯誤', async () => {
        readAccounts.mockImplementation(async () => setAccounts(failed));
        await act(async () => { root = create(createElement(Probe, unread)); });
        await act(async () => setAccounts({ ...none, loaded: true }));
        await wait(60 * 60_000);
        expect(readAccounts).toHaveBeenCalledTimes(1);
        expect(result.phase).toBe('signedOut');
    });

    it('重新連上時立刻再試；斷線期間不追加', async () => {
        readAccounts.mockImplementation(async () => setAccounts(failed));
        await act(async () => { root = create(createElement(Probe, unread)); });
        await wait(60 * 60_000);
        readAccounts.mockClear();
        await act(async () => { stream = 'down'; streamListeners.forEach(l => l()); });
        await wait(60 * 60_000);
        expect(readAccounts).not.toHaveBeenCalled();
        await act(async () => { stream = 'live'; streamListeners.forEach(l => l()); });
        expect(readAccounts).toHaveBeenCalledTimes(1);
    });

    it('伺服器確認前不讀；確認後才讀。真的沒有帳號、或正常開啟時不多讀', async () => {
        ready = false;
        await act(async () => { root = create(createElement(Probe)); });
        expect(readAccounts).not.toHaveBeenCalled();
        readAccounts.mockImplementation(async () => setAccounts({ ...none, loaded: true }));
        await act(async () => { ready = true; readyListeners.forEach(l => l()); });
        await wait(60 * 60_000);
        expect(readAccounts).toHaveBeenCalledTimes(1);
        expect(result.phase).toBe('signedOut');
        act(() => root.unmount());
        readAccounts.mockClear();
        accounts = { accounts: [stock], loaded: true, loadError: false };
        await act(async () => { root = create(createElement(Probe)); });
        expect(readAccounts).not.toHaveBeenCalled();
        expect(retryTw).not.toHaveBeenCalled();
    });
});
