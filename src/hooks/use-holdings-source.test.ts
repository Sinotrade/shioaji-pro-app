import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TradingState } from '../lib/trading-state';
import { useHoldingsSource } from './use-holdings-source';

const stock = { account_type: 'S', broker_id: '9A95', account_id: '1234567', signed: true };
const intl = { ...stock, account_type: 'H' };
const accounts = { accounts: [stock, intl], loaded: true, loadError: false };
const us = { positions: [{ account: intl, code: 'AAPL', quantity: '1' }], positionsStatus: 'error' };
const retryUs = vi.fn();
const retryTw = vi.fn();
vi.mock('../lib/account-store', () => ({ useAccounts: () => accounts }));
vi.mock('../lib/account-tradable', () => ({ canTrade: () => true }));
vi.mock('../lib/server-identity', () => ({ serverReadsReady: () => true, subscribeServerIdentity: () => () => {} }));
vi.mock('../lib/us/us-trading-state', () => ({
    subscribeUsTradingState: () => () => {}, getUsTradingState: () => us, refreshUsPositions: () => retryUs(),
}));
vi.mock('../lib/trading-state', () => ({ retryPositions: () => retryTw() }));

let result: ReturnType<typeof useHoldingsSource>;
let root: ReactTestRenderer;
function Probe({ reasons = [] }: { reasons?: string[] }) {
    result = useHoldingsSource({ positions: [], queries: { positions: { updatedAt: 1, reasons } },
        positionStatusByAccount: { 'S:9A95:1234567': 'ready' } } as unknown as TradingState);
    return null;
}
const data = new Map<string, string>();
beforeEach(() => {
    vi.clearAllMocks();
    accounts.accounts = [stock, intl];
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
    expect(result.phase).toBe('error');
    await act(async () => { await result.retry(); });
    expect(retryTw).toHaveBeenCalledTimes(1);
    expect(retryUs).not.toHaveBeenCalled();
});
