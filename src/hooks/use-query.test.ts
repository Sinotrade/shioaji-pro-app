import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQuery } from './use-query';
import type { Account } from '../lib/types/portfolio';
import { beginServerInfoRequest, forgetServerInfo, knownServerInfo, observeServerInfo } from '../lib/server-info-store';

const api = vi.hoisted(() => ({ base: 'http://fixture', accounts: [] as Account[] }));
vi.mock('../lib/runtime', () => ({ getApiBase: () => api.base }));
vi.mock('../lib/account-store', () => ({ getAccountState: () => ({ accounts: api.accounts }) }));
type Snapshot = ReturnType<typeof useQuery<string>>;
const roots: ReactTestRenderer[] = [];
let counter = 0;
function deferred() { let resolve!: (v: string) => void; let reject!: (e: Error) => void; const promise = new Promise<string>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function Probe({ fetcher, scope, receive, enabled = true, accounts }: { fetcher: () => Promise<string>; scope: string; receive: (v: Snapshot) => void; enabled?: boolean; accounts?: Account[] }) {
    receive(useQuery(fetcher, scope, enabled, accounts));
    return null;
}
async function mount(props: Parameters<typeof Probe>[0]) { let root!: ReactTestRenderer; await act(async () => { root = create(createElement(Probe, props)); }); roots.push(root); return root; }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1789200000000); api.base = `http://fixture-${++counter}`; vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(async () => { await act(async () => { for (const root of roots.splice(0)) root.unmount(); }); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('session shared query', () => {
    it.each(['unknown', 'removed'] as const)('discards a buffered account report after %s changes while another read waits', async change => {
        const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('../lib/shioaji').ServerInfo);
        mode(true);
        api.accounts = ['a', 'b'].map(account_id => ({ account_type: 'S', broker_id: 'fixture', account_id, signed: false, username: '', person_id: '' }));
        let value!: Snapshot;
        const pending = deferred();
        const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('previous').mockImplementationOnce(async () => {
            const firstAccount = await Promise.resolve('buffered');
            const secondAccount = await pending.promise;
            return firstAccount + secondAccount;
        });
        await mount({ fetcher, scope: 'accounts', accounts: api.accounts, receive: v => { value = v; } });
        const updatedAt = value.updatedAt;
        let run!: Promise<void>;
        await act(async () => { vi.advanceTimersByTime(1600); run = value.refresh(); });
        if (change === 'removed') api.accounts = api.accounts.slice(1);
        else forgetServerInfo(api.base);
        await act(async () => { pending.resolve('late'); await run; });
        expect(value).toMatchObject({ data: 'previous', updatedAt, loading: false, error: expect.stringContaining('已丟棄回應') });
    });

    describe('server comes back in the other mode', () => {
        const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('../lib/shioaji').ServerInfo);
        const account: Account = { account_type: 'S', broker_id: 'fixture', account_id: 'a', signed: true, username: '', person_id: '' };
        beforeEach(() => { api.accounts = [account]; mode(true); });

        it.each([['with accounts', true], ['without accounts', false]] as const)('drops the figures and reads again, never showing the old ones (%s)', async (_name, scoped) => {
            const next = deferred(); const seen: { mode?: boolean; data?: string }[] = [];
            const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('simulated').mockReturnValueOnce(next.promise);
            const receive = (v: Snapshot) => { seen.push({ mode: knownServerInfo()?.simulation, data: v.data }); };
            await mount({ fetcher, scope: 'pnl', accounts: scoped ? api.accounts : undefined, receive });
            expect(seen.at(-1)).toEqual({ mode: true, data: 'simulated' });
            await act(async () => { forgetServerInfo(api.base); });
            await act(async () => { mode(false); });
            expect(fetcher).toHaveBeenCalledTimes(2);
            expect(seen.at(-1)).toEqual({ mode: false, data: undefined });
            await act(async () => { next.resolve('production'); });
            expect(seen.at(-1)!.data).toBe('production');
            expect(seen.filter(v => v.mode === false && v.data === 'simulated')).toEqual([]);
        });
        it('an unmounted panel finds nothing of the old mode when it opens again', async () => {
            let value!: Snapshot; const receive = (v: Snapshot) => { value = v; };
            const root = await mount({ fetcher: async () => 'simulated', scope: 'pnl', receive });
            await act(async () => { root.unmount(); });
            mode(false);
            const next = deferred();
            await mount({ fetcher: () => next.promise, scope: 'pnl', receive });
            expect(value.data).toBeUndefined();
            await act(async () => { next.resolve('production'); });
            expect(value.data).toBe('production');
        });
        it.each(['production', 'roundtrip'] as const)('a read under way during the switch is never shown (%s)', async change => {
            const old = deferred(); const seen: Snapshot[] = [];
            const fetcher = vi.fn<() => Promise<string>>().mockResolvedValue('fresh').mockReturnValueOnce(old.promise);
            await mount({ fetcher, scope: 'pnl', receive: v => { seen.push(v); } });
            await act(async () => { mode(false); if (change === 'roundtrip') mode(true); });
            await act(async () => { old.resolve('late'); });
            expect(seen.at(-1)).toMatchObject({ data: 'fresh', error: null, loading: false });
            expect(seen.some(v => v.data === 'late')).toBe(false);
        });
        it('a reconnect in the same mode keeps the figures without another query', async () => {
            let value!: Snapshot; const fetcher = vi.fn(async () => 'simulated');
            await mount({ fetcher, scope: 'pnl', accounts: api.accounts, receive: v => { value = v; } });
            await act(async () => { forgetServerInfo(api.base); });
            await act(async () => { mode(true); });
            expect(value.data).toBe('simulated');
            expect(fetcher).toHaveBeenCalledTimes(1);
        });
    });

    describe('mode learned while the first query is running (page start)', () => {
        const account = (account_id: string): Account => ({ account_type: 'S', broker_id: 'fixture', account_id, signed: true, username: '', person_id: '' });
        const info = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('../lib/shioaji').ServerInfo);
        /** first read waits, later reads answer at once */
        const start = async (props: Partial<Parameters<typeof Probe>[0]> = {}) => {
            api.accounts = [account('a')];
            const first = deferred(); const seen: Snapshot[] = [];
            const fetcher = vi.fn<() => Promise<string>>().mockResolvedValue('reread').mockReturnValueOnce(first.promise);
            await mount({ fetcher, scope: 'start', accounts: api.accounts, receive: v => { seen.push(v); }, ...props });
            return { first, fetcher, seen, last: () => seen.at(-1)! };
        };

        it.each([true, false])('drops the early answer and reads again without an error (simulation %s)', async simulation => {
            const q = await start();
            info(simulation);
            await act(async () => { q.first.resolve('early'); });
            expect(q.last()).toMatchObject({ data: 'reread', error: null, loading: false });
            expect(q.fetcher).toHaveBeenCalledTimes(2);
            expect(q.seen.some(v => v.error !== null || v.data === 'early')).toBe(false);
        });
        it('also reads again when the mode was forgotten once more (stream connecting) and is still unknown', async () => {
            const q = await start();
            forgetServerInfo(api.base);
            await act(async () => { q.first.resolve('early'); });
            expect(q.last()).toMatchObject({ data: 'reread', error: null });
        });
        it('covers fetchers that guard the mode themselves', async () => {
            const q = await start({ accounts: undefined });
            info(true);
            await act(async () => { q.first.reject(new Error('查詢期間伺服器模式已變更，已丟棄回應；請重新更新')); });
            expect(q.last()).toMatchObject({ data: 'reread', error: null });
        });
        it('a real switch during the second read still discards the answer', async () => {
            const q = await start(); const second = deferred();
            q.fetcher.mockReturnValueOnce(second.promise);
            info(true);
            await act(async () => { q.first.resolve('early'); });
            expect(q.last().loading).toBe(true);
            await act(async () => { info(false); });
            await act(async () => { second.resolve('simulation'); });
            // the production read replaces it
            expect(q.last()).toMatchObject({ data: 'reread', error: null, loading: false });
            expect(q.fetcher).toHaveBeenCalledTimes(3);
            expect(q.seen.some(v => v.data === 'simulation')).toBe(false);
        });
        it('stops after three silent rereads and shows the error', async () => {
            const q = await start();
            q.fetcher.mockImplementation(async () => { forgetServerInfo(api.base); return 'never current'; });
            forgetServerInfo(api.base);
            await act(async () => { q.first.resolve('early'); await q.last().refresh(); });
            expect(q.fetcher).toHaveBeenCalledTimes(4);
            expect(q.last()).toMatchObject({ error: expect.stringContaining('已丟棄回應'), loading: false });
            expect(q.last().data).toBeUndefined();
        });
        it('another server is never read into this scope', async () => {
            const q = await start();
            api.base = 'http://another-server';
            info(true);
            await act(async () => { q.first.resolve('early'); });
            // the discarded read, then the new server's own scope; nothing more
            expect(q.fetcher).toHaveBeenCalledTimes(2);
        });
        it('a broker failure is reported, not repeated', async () => {
            const q = await start();
            info(true);
            await act(async () => { q.first.reject(new Error('500 broker')); });
            expect(q.last()).toMatchObject({ error: '500 broker', loading: false });
            expect(q.last().data).toBeUndefined();
            expect(q.fetcher).toHaveBeenCalledTimes(1);
        });
    });

    it('loads once with no idle polling, and reuses its snapshot after remount', async () => {
        const fetcher = vi.fn(async () => 'snapshot'); let value!: Snapshot;
        const root = await mount({ fetcher, scope: 'same', receive: v => { value = v; } });
        expect(value.data).toBe('snapshot');
        await act(async () => { vi.advanceTimersByTime(3_600_000); });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        await act(async () => { root.unmount(); });
        await mount({ fetcher, scope: 'same', receive: v => { value = v; } });
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(value.data).toBe('snapshot');
    });
    it('coalesces components and manual clicks, with no trailing request after completion', async () => {
        const pending = deferred(); const fetcher = vi.fn(() => pending.promise); let a!: Snapshot; let b!: Snapshot;
        await mount({ fetcher, scope: 'same', receive: v => { a = v; } });
        await mount({ fetcher, scope: 'same', receive: v => { b = v; } });
        expect(fetcher).toHaveBeenCalledTimes(1);
        let first!: Promise<void>; let second!: Promise<void>;
        await act(async () => { first = a.refresh(); second = b.refresh(); });
        expect(first).toBe(second);
        await act(async () => { pending.resolve('shared'); await first; });
        expect(a.data).toBe('shared'); expect(b.data).toBe('shared');
        await act(async () => { await a.refresh(); vi.advanceTimersByTime(1500); });
        expect(fetcher).toHaveBeenCalledTimes(1);
        await act(async () => { await b.refresh(); });
        expect(fetcher).toHaveBeenCalledTimes(2);
    });
    it('keeps late results in their account scope', async () => {
        const old = deferred(); let value!: Snapshot;
        const receive = (v: Snapshot) => { value = v; };
        const root = await mount({ fetcher: () => old.promise, scope: 'account-A', receive });
        await act(async () => { root.update(createElement(Probe, { fetcher: async () => 'B', scope: 'account-B', receive })); });
        await act(async () => { old.resolve('A'); });
        expect(value.data).toBe('B');
    });
    it('separates server scopes even for the same key', async () => {
        let value!: Snapshot; const receive = (v: Snapshot) => { value = v; };
        const root = await mount({ fetcher: async () => 'server-A', scope: 'same', receive });
        api.base = 'http://another-server';
        await act(async () => { root.update(createElement(Probe, { fetcher: async () => 'server-B', scope: 'same', receive })); });
        expect(value.data).toBe('server-B');
    });
    it('retains data and timestamp when refresh fails, including synchronous throws', async () => {
        let value!: Snapshot; const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('last').mockImplementationOnce(() => { throw new Error('offline'); });
        await mount({ fetcher, scope: 'same', receive: v => { value = v; } });
        const timestamp = value.updatedAt;
        await act(async () => { vi.advanceTimersByTime(1500); await value.refresh(); });
        expect(value).toMatchObject({ data: 'last', updatedAt: timestamp, error: 'offline', loading: false });
    });
    it('does not fetch or expose a disabled scope until enabled', async () => {
        let value!: Snapshot; const fetcher = vi.fn(async () => 'enabled'); const receive = (v: Snapshot) => { value = v; };
        const root = await mount({ fetcher, scope: 'same', receive, enabled: false });
        await act(async () => { await value.refresh(); });
        expect(fetcher).not.toHaveBeenCalled(); expect(value.data).toBeUndefined();
        await act(async () => { root.update(createElement(Probe, { fetcher, scope: 'same', receive, enabled: true })); });
        expect(value.data).toBe('enabled');
    });
});
