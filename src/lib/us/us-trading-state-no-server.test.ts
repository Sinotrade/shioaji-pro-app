// src/lib/us/us-trading-state-no-server.test.ts — US trading state while boot
// has not confirmed a server: no trades/positions query and no reconnect
// hint; once boot confirms the server the first queries run.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    accounts: [] as unknown[],
    status: 'connecting',
    ready: false,
    statusChanged: null as (() => void) | null,
    identityChanged: null as (() => void) | null,
    fetchUsTrades: vi.fn(), fetchUsPositions: vi.fn(), fetchUsTradeCacheHealth: vi.fn(), apiGet: vi.fn(),
}));
vi.mock('../account-store', () => ({
    getAccountState: () => ({ accounts: m.accounts }),
    subscribeAccounts: () => () => undefined,
}));
vi.mock('../account-tradable', () => ({ canTrade: () => true }));
vi.mock('../server-identity', () => ({
    serverReadsReady: () => m.ready,
    subscribeServerIdentity: (fn: () => void) => { m.identityChanged = fn; return () => undefined; },
}));
vi.mock('../stream', () => ({
    ensureStream: vi.fn(), getStreamStatus: () => m.status,
    onOrderEvent: () => () => undefined, onAnyTick: () => () => undefined, onUsTickStreamReset: () => () => undefined,
    subscribeStatusStore: (fn: () => void) => { m.statusChanged = fn; return () => undefined; },
}));
vi.mock('../quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./us-api', () => ({ fetchUsTrades: m.fetchUsTrades, fetchUsTradeCacheHealth: m.fetchUsTradeCacheHealth, fetchUsPositions: m.fetchUsPositions }));
vi.mock('../api', () => ({ apiGet: m.apiGet }));

const H = { account_type: 'H', person_id: 'P', broker_id: '9A95', account_id: '0000001', signed: true, username: 'u' };
let us: typeof import('./us-trading-state');
const reads = () => m.fetchUsTrades.mock.calls.length + m.fetchUsPositions.mock.calls.length + m.apiGet.mock.calls.length;
async function setStream(status: string) { m.status = status; m.statusChanged!(); await vi.waitFor(() => undefined); }

beforeEach(async () => {
    vi.resetModules();
    m.accounts = [H];
    m.status = 'connecting'; m.ready = false; m.statusChanged = null; m.identityChanged = null;
    m.fetchUsTrades.mockReset().mockResolvedValue([]);
    m.fetchUsPositions.mockReset().mockResolvedValue([]);
    m.fetchUsTradeCacheHealth.mockReset().mockResolvedValue({ state: 'Healthy', reasons: [] });
    m.apiGet.mockReset().mockResolvedValue({ paths: { '/api/v1/portfolio/list_dividends': {} } });
    us = await import('./us-trading-state');
    us.startUsTradingState();
});

describe('US trading state without a confirmed server', () => {
    it('server not running or warming up: no query, no hint, positions stay idle — even on a manual refresh', async () => {
        await setStream('live');
        await setStream('down');
        await setStream('live');
        await us.refreshUsPositions();
        await us.refreshUsTrades();
        expect(reads()).toBe(0);
        expect(us.getUsTradingState()).toMatchObject({ hint: null, error: null, positionsStatus: 'idle', positionsError: null });
    });

    it('boot confirming the server runs the first trades and positions queries', async () => {
        await setStream('live');
        expect(reads()).toBe(0);
        m.ready = true;
        m.identityChanged!();
        await vi.waitFor(() => expect(us.getUsTradingState().positionsStatus).toBe('ready'));
        expect(m.fetchUsTrades).toHaveBeenCalledOnce();
        expect(m.fetchUsPositions).toHaveBeenCalledOnce();
        expect(us.getUsTradingState().hint).toBeNull();
    });
});
