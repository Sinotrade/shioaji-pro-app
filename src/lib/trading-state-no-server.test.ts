// src/lib/trading-state-no-server.test.ts — while boot has not confirmed a
// healthy server (not started, stopped, still warming up) the trading store
// sends no subscription or query and reports no stream gap; once boot
// confirms the server the first read runs as before.

import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    status: 'connecting',
    verified: false,
    statusChanged: null as (() => void) | null,
    identityChanged: null as (() => void) | null,
    positions: vi.fn(), trades: vi.fn(), balance: vi.fn(), margin: vi.fn(), subscribe: vi.fn(), health: vi.fn(),
    account: { account_type: 'S', broker_id: 'fixture', account_id: 'a', person_id: 'fixture', signed: true, username: 'fixture' },
}));
vi.mock('./account-store', () => ({ useAccounts: () => ({ accounts: [mocks.account], selectedStock: mocks.account, selectedFutures: null }), getAccountState: () => ({ accounts: [mocks.account] }), refreshAccounts: vi.fn(), subscribeAccounts: () => () => undefined }));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://fixture.invalid', isTauri: true }));
vi.mock('./server-identity', () => ({
    serverIdentityVerified: () => mocks.verified,
    subscribeServerIdentity: (cb: () => void) => { mocks.identityChanged = cb; return vi.fn(); },
}));
vi.mock('./boot', () => ({ subscribeTradeReports: mocks.subscribe }));
vi.mock('./trade-observations', () => ({ onTradeResponse: () => vi.fn() }));
vi.mock('./contracts-cache', () => ({ ensureContract: vi.fn(), getCachedContract: vi.fn() }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => vi.fn() }));
vi.mock('./shioaji', () => ({ fetchPositions: mocks.positions, fetchTrades: mocks.trades, fetchAccountBalance: mocks.balance, fetchMargin: mocks.margin, fetchTradeCacheHealth: mocks.health }));
vi.mock('./stream', () => ({ ensureStream: vi.fn(), getStreamStatus: () => mocks.status, isStreamOwner: () => false,
    onOrderEvent: () => vi.fn(), onAnyTick: () => vi.fn(), onOddLotTick: () => vi.fn(), onAnyBidAsk: () => vi.fn(),
    subscribeStatusStore: (cb: () => void) => { mocks.statusChanged = cb; return vi.fn(); },
}));

let root: ReactTestRenderer | undefined;
let store: typeof import('./trading-state');
async function settle() { await act(async () => { await vi.advanceTimersByTimeAsync(50); }); }
async function setStream(status: string) { mocks.status = status; await act(async () => { mocks.statusChanged!(); }); await settle(); }
const reads = () => mocks.subscribe.mock.calls.length + mocks.positions.mock.calls.length + mocks.trades.mock.calls.length
    + mocks.balance.mock.calls.length + mocks.margin.mock.calls.length + mocks.health.mock.calls.length;
const reasons = () => Object.values(store.getTradingState().queries).flatMap(q => q.reasons);

beforeEach(async () => {
    vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(1789200000 * 1000);
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, callback: (lock: object) => unknown) => callback({}) } });
    vi.stubGlobal('BroadcastChannel', undefined); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mocks.status = 'connecting'; mocks.verified = false; mocks.statusChanged = null; mocks.identityChanged = null;
    mocks.positions.mockReset().mockResolvedValue([]);
    mocks.trades.mockReset().mockResolvedValue([]);
    mocks.balance.mockReset().mockResolvedValue({ acc_balance: 100, date: '2026-12-10', errmsg: '' });
    mocks.margin.mockReset().mockResolvedValue({});
    mocks.subscribe.mockReset().mockResolvedValue(undefined);
    mocks.health.mockReset().mockResolvedValue({ state: 'Healthy', reasons: [] });
    store = await import('./trading-state');
    function Consumer() { store.useTradingState(); return null; }
    await act(async () => { root = create(createElement(Consumer)); });
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = undefined; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('trading state without a confirmed server', () => {
    it('server not running: no subscription, no query, no problem — even on a manual refresh', async () => {
        await setStream('down');
        await act(async () => { await store.refreshTradingState('positions'); await store.refreshTradingState(); });
        await act(async () => { await store.checkTradeCacheHealth('manual'); });
        expect(reads()).toBe(0);
        expect(reasons()).toEqual([]);
    });

    it('server warming up: a live stream starts no read and its drop is not a report gap', async () => {
        await setStream('live');
        expect(reads()).toBe(0);
        await setStream('down');
        await setStream('live'); // reconnect: no trade-cache health read either
        await setStream('down');
        expect(reads()).toBe(0);
        expect(reasons()).toEqual([]);
    });

    it('boot confirming the server runs the first subscription and queries as before', async () => {
        await setStream('live');
        expect(mocks.subscribe).not.toHaveBeenCalled();
        mocks.verified = true;
        await act(async () => { mocks.identityChanged!(); });
        await settle();
        expect(mocks.subscribe).toHaveBeenCalledOnce();
        expect(mocks.positions).toHaveBeenCalled();
        expect(mocks.trades).toHaveBeenCalled();
    });

    it('confirmed server: a stream drop still marks every tab for reconciliation', async () => {
        mocks.verified = true;
        await setStream('live');
        expect(mocks.subscribe).toHaveBeenCalledOnce();
        await setStream('down');
        for (const q of Object.values(store.getTradingState().queries)) expect(q.reasons).toContain('disconnect');
    });

    it('confirmed server: a failed subscription is still reported on the panels', async () => {
        mocks.verified = true;
        mocks.subscribe.mockRejectedValue(new Error('boom'));
        await setStream('live');
        expect(store.getTradingState().queries.positions.reasons).toContain('not-subscribed');
    });
});
