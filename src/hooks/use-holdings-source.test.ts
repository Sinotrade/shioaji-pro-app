import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TradingState } from '../lib/trading-state';
import { useHoldingsSource } from './use-holdings-source';

const stock = { account_type: 'S', broker_id: '9A95', account_id: '1234567', signed: true };
const intl = { ...stock, account_type: 'H' };
const accounts = { accounts: [stock, intl], loaded: true, loadError: false };
const initialUs = { positions: [{ account: intl, code: 'AAPL', quantity: '1' }], positionsStatus: 'error', positionsVersion: 1 };
let us: typeof initialUs & { positionStatusByAccount?: Record<string, string>; trades?: unknown[]; positionsMissed?: number } = initialUs;
const usListeners = new Set<() => void>();
const retryUs = vi.fn();
const retryTw = vi.fn();
const askMode = vi.fn(async () => {});
vi.mock('../lib/protection-env', () => ({ refreshProtectionEnv: () => askMode() }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => accounts }));
vi.mock('../lib/account-tradable', () => ({ canTrade: () => true }));
vi.mock('../lib/server-identity', () => ({ serverReadsReady: () => true, subscribeServerIdentity: () => () => {} }));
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
function Probe({ reasons = [], positions = [], status = 'ready' }: { reasons?: string[]; positions?: unknown[]; status?: string }) {
    renders += 1;
    result = useHoldingsSource({ positions, queries: { positions: { updatedAt: 1, reasons } },
        positionStatusByAccount: { 'S:9A95:1234567': status } } as unknown as TradingState);
    return null;
}
const data = new Map<string, string>();
beforeEach(() => {
    vi.clearAllMocks();
    usListeners.clear();
    accounts.accounts = [stock, intl];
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
