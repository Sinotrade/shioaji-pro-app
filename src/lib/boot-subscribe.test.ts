import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    accounts: vi.fn(), health: vi.fn(), subscribe: vi.fn(), notify: vi.fn(), snapshots: vi.fn(),
    simulation: undefined as boolean | undefined,
    instance: undefined as string | undefined,
    version: 0,
    currentAccounts: [] as import('./types/portfolio').Account[],
    modeChanged: undefined as (() => void) | undefined,
    verified: true,
}));
vi.mock('./server-info-store', () => ({
    getServerModeVersion: () => mocks.version,
    knownServerInfo: () => mocks.simulation === undefined ? undefined : { simulation: mocks.simulation, instance_id: mocks.instance },
    subscribeServerInfo: (listener: () => void) => { mocks.modeChanged = listener; return () => { mocks.modeChanged = undefined; }; },
}));
vi.mock('./server-identity', () => ({ serverReadsReady: () => mocks.verified, setServerIdentityVerified: vi.fn(), setServerReadsReady: vi.fn() }));
vi.mock('./features', () => ({ agentModule: null }));
vi.mock('./runtime', () => ({ EXPECTED_SERVER_VERSION: '', isTauri: false }));
vi.mock('./shioaji', () => ({
    fetchTradeCacheHealth: mocks.health,
    subscribeTradeEvents: mocks.subscribe,
}));
vi.mock('./account-store', () => ({
    loadAccountsShared: async () => { mocks.currentAccounts = await mocks.accounts(); return mocks.currentAccounts; },
    getAccountState: () => ({ accounts: mocks.currentAccounts }),
}));
vi.mock('./trading-state', () => ({ startTradingState: vi.fn(), refreshTradingStateForModeChange: mocks.snapshots }));
vi.mock('./trade', () => ({ notify: mocks.notify }));
vi.mock('./stream', () => ({}));
vi.mock('./tauri', () => ({}));
vi.mock('./window-role', () => ({}));

let subscribeTradeReports: typeof import('./boot').subscribeTradeReports;

const stock = { account_type: 'S', broker_id: 'fixture', account_id: 'stock', signed: true };
const futures = { account_type: 'F', broker_id: 'fixture', account_id: 'futures', signed: true };
const health = (reason?: string) => ({
    state: reason ? 'Unknown' : 'Healthy',
    reasons: reason ? [{ event_type: 'StockOrder', reason }] : [],
});
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
}

beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.simulation = undefined;
    mocks.instance = undefined;
    mocks.version = 0;
    mocks.currentAccounts = [];
    mocks.modeChanged = undefined;
    mocks.verified = true;
    ({ subscribeTradeReports } = await import('./boot'));
    mocks.accounts.mockResolvedValue([stock, futures]);
    mocks.health.mockResolvedValue(health());
    mocks.subscribe.mockResolvedValue(undefined);
});

describe('subscribeTradeReports', () => {
    it.each([true, false, undefined])('subscribes unsigned accounts only when simulation=%s (#228)', async simulation => {
        mocks.simulation = simulation;
        const unsigned = { ...stock, signed: false };
        mocks.accounts.mockResolvedValue([unsigned]);
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        await subscribeTradeReports();
        expect(mocks.subscribe.mock.calls).toEqual(simulation === true ? [[unsigned]] : []);
        expect(unsigned.signed).toBe(false);
    });

    it('subscribes skipped unsigned accounts when unknown mode becomes simulation (#228)', async () => {
        const unsigned = { ...stock, signed: false };
        mocks.accounts.mockResolvedValue([unsigned]);
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        await subscribeTradeReports();
        expect(mocks.subscribe).not.toHaveBeenCalled();
        mocks.simulation = true;
        mocks.version += 1;
        mocks.modeChanged!();
        await vi.waitFor(() => expect(mocks.subscribe.mock.calls).toEqual([[unsigned]]));
        expect(mocks.snapshots).toHaveBeenCalledOnce();
        mocks.modeChanged!(); // ordinary /info refresh does not resubscribe
        expect(mocks.accounts).toHaveBeenCalledTimes(2);
        expect(mocks.snapshots).toHaveBeenCalledOnce();
    });

    it.each([false, true])('rechecks reports and snapshots after mode %s → unknown → same mode', async simulation => {
        mocks.simulation = simulation;
        await subscribeTradeReports();
        mocks.simulation = undefined;
        mocks.version += 1;
        mocks.modeChanged!();
        await Promise.resolve();
        expect(mocks.accounts).toHaveBeenCalledOnce();
        expect(mocks.snapshots).not.toHaveBeenCalled();

        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.simulation = simulation;
        mocks.version += 1;
        mocks.modeChanged!();
        await vi.waitFor(() => expect(mocks.subscribe.mock.calls).toEqual([[stock], [futures]]));
        expect(mocks.accounts).toHaveBeenCalledTimes(2);
        expect(mocks.snapshots).toHaveBeenCalledOnce();
        mocks.modeChanged!();
        expect(mocks.accounts).toHaveBeenCalledTimes(2);
        expect(mocks.snapshots).toHaveBeenCalledOnce();
    });

    it('queues recovery when production reconnects during an old health read', async () => {
        mocks.simulation = false;
        await subscribeTradeReports();
        const pending = deferred();
        mocks.health.mockImplementationOnce(() => pending.promise.then(() => health('NotSubscribed')));
        const run = subscribeTradeReports();
        const discarded = expect(run).rejects.toThrow('模式已變更');
        await vi.waitFor(() => expect(mocks.health).toHaveBeenCalledTimes(3));
        mocks.simulation = undefined;
        mocks.version += 1;
        mocks.modeChanged!();
        mocks.simulation = false;
        mocks.version += 1;
        mocks.modeChanged!();
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        pending.resolve();
        await discarded;
        await vi.waitFor(() => expect(mocks.subscribe.mock.calls).toEqual([[stock], [futures]]));
        expect(mocks.accounts).toHaveBeenCalledTimes(3);
        expect(mocks.snapshots).toHaveBeenCalledOnce();
    });

    it('rechecks a new mode version even when its available value stays production', async () => {
        mocks.simulation = false;
        await subscribeTradeReports();
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.version += 1;
        mocks.modeChanged!();
        await vi.waitFor(() => expect(mocks.subscribe.mock.calls).toEqual([[stock], [futures]]));
        expect(mocks.snapshots).toHaveBeenCalledOnce();
    });

    it('revisits mode changes while a subscription check is in flight (#228)', async () => {
        const pending = deferred();
        const unsigned = { ...futures, signed: false };
        mocks.accounts.mockResolvedValue([stock, unsigned]);
        mocks.health.mockImplementationOnce(() => pending.promise.then(() => health()));
        const run = subscribeTradeReports();
        const discarded = expect(run).rejects.toThrow('模式已變更');
        await vi.waitFor(() => expect(mocks.health).toHaveBeenCalledOnce());
        mocks.simulation = true;
        mocks.version += 1;
        mocks.modeChanged!();
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        pending.resolve();
        await discarded;
        await vi.waitFor(() => expect(mocks.subscribe.mock.calls).toEqual([[stock], [unsigned]]));
        expect(mocks.notify).not.toHaveBeenCalled();
        expect(unsigned.signed).toBe(false);
    });

    it.each(['health', 'dispatch'] as const)('notifies once if /info is lost again during %s before the queued recheck', async stage => {
        function changeMode(simulation: boolean | undefined) {
            mocks.simulation = simulation;
            mocks.version += 1;
            mocks.modeChanged!();
        }
        mocks.accounts.mockResolvedValue([stock]);
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        const pending = deferred();
        if (stage === 'health') {
            mocks.health.mockImplementationOnce(() => pending.promise.then(() => health('NotSubscribed')));
        } else {
            mocks.subscribe.mockImplementationOnce(async () => {
                await pending.promise;
                throw Object.assign(new Error('模式已變更'), { subscriptionNotStarted: true });
            });
        }
        const run = subscribeTradeReports();
        await vi.waitFor(() => expect(stage === 'health' ? mocks.health : mocks.subscribe).toHaveBeenCalledOnce());
        changeMode(false);
        changeMode(undefined);
        pending.resolve();
        await expect(run).rejects.toThrow('模式已變更');
        expect(mocks.accounts).toHaveBeenCalledOnce();
        expect(mocks.subscribe).toHaveBeenCalledTimes(stage === 'health' ? 0 : 1);
        expect(mocks.notify).toHaveBeenCalledOnce();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '委託回報訂閱失敗' }));

        mocks.subscribe.mockClear();
        changeMode(false);
        await vi.waitFor(() => expect(mocks.subscribe.mock.calls).toEqual([[stock]]));
        expect(mocks.notify).toHaveBeenCalledOnce();
    });

    it('rechecks the remaining accounts without repeating an accepted subscription', async () => {
        mocks.simulation = true;
        const removed = { ...stock, account_id: 'removed' };
        mocks.accounts.mockResolvedValue([stock, removed, futures]);
        mocks.health.mockResolvedValueOnce(health('NotSubscribed')).mockImplementationOnce(async () => {
            mocks.currentAccounts = mocks.currentAccounts.filter(a => a.account_id !== 'removed');
            return health('NotSubscribed');
        }).mockResolvedValue(health('NotSubscribed'));
        await subscribeTradeReports();
        expect(mocks.health.mock.calls).toEqual([['S', stock], ['S', removed], ['F', futures]]);
        expect(mocks.subscribe.mock.calls).toEqual([[stock], [futures]]);
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it('reports a real failure from the fresh check after mode discovery', async () => {
        mocks.health.mockImplementationOnce(async () => {
            mocks.simulation = true;
            mocks.version += 1;
            mocks.modeChanged!();
            return health('NotSubscribed');
        }).mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockRejectedValueOnce(new Error('timeout'));
        await expect(subscribeTradeReports()).rejects.toThrow('模式已變更');
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledOnce());
        expect(mocks.notify).toHaveBeenCalledOnce();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '委託回報訂閱失敗' }));
    });

    it.each([true, false])('mode discovery during subscribe, dispatch blocked=%s', async blocked => {
        const error = blocked ? Object.assign(new Error('mode changed'), { subscriptionNotStarted: true })
            : new Error('timeout');
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockImplementationOnce(async () => {
            mocks.simulation = true;
            mocks.version += 1;
            mocks.modeChanged!();
            throw error;
        });
        await expect(subscribeTradeReports()).rejects.toBe(error);
        await vi.waitFor(() => expect(mocks.subscribe.mock.calls).toEqual([[stock], [stock], [futures]]));
        expect(mocks.notify).toHaveBeenCalledTimes(blocked ? 0 : 1);
    });

    it.each(['production', 'unknown', 'roundtrip', 'removed'] as const)('does not apply stale health or subscribe from it after %s', async change => {
        mocks.simulation = true;
        const pending = deferred();
        mocks.health.mockImplementationOnce(() => pending.promise.then(() => health('NotSubscribed')));
        const run = subscribeTradeReports();
        const discarded = expect(run).rejects.toThrow('已丟棄回應');
        await vi.waitFor(() => expect(mocks.health).toHaveBeenCalledOnce());
        if (change === 'removed') mocks.currentAccounts = [];
        else {
            mocks.simulation = change === 'unknown' ? undefined : false;
            mocks.version += 1;
            if (change === 'roundtrip') { mocks.simulation = true; mocks.version += 1; }
        }
        pending.resolve();
        await discarded;
        expect(mocks.subscribe).not.toHaveBeenCalled();
        expect(mocks.health).toHaveBeenCalledOnce();
    });
    it('preserves existing subscriptions on cached login', async () => {
        await subscribeTradeReports();
        expect(mocks.health.mock.calls).toEqual([['S', stock], ['F', futures]]);
        expect(mocks.subscribe).not.toHaveBeenCalled();
    });

    it('subscribes only accounts with a NotSubscribed reason', async () => {
        mocks.health.mockResolvedValueOnce(health('NoBaseline'))
            .mockResolvedValueOnce(health('NotSubscribed'));
        await subscribeTradeReports();
        expect(mocks.subscribe.mock.calls).toEqual([[futures]]);
    });

    it('falls back to subscribe when health fails or the route is absent', async () => {
        mocks.health.mockRejectedValueOnce(new Error('404 Not Found'))
            .mockRejectedValueOnce(new Error('connection reset'));
        await subscribeTradeReports();
        expect(mocks.subscribe.mock.calls).toEqual([[stock], [futures]]);
    });

    it('checks and subscribes multiple accounts in sequence', async () => {
        const first = deferred();
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockImplementationOnce(() => first.promise);
        const run = subscribeTradeReports();
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1));
        expect(mocks.health.mock.calls).toEqual([['S', stock]]);
        first.resolve();
        await run;
        expect(mocks.health.mock.calls).toEqual([['S', stock], ['F', futures]]);
        expect(mocks.subscribe.mock.calls).toEqual([[stock], [futures]]);
    });

    it('shares an in-flight check across callers', async () => {
        const first = deferred();
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockImplementationOnce(() => first.promise);
        const a = subscribeTradeReports();
        const b = subscribeTradeReports();
        expect(b).toBe(a);
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1));
        first.resolve();
        await Promise.all([a, b]);
        expect(mocks.accounts).toHaveBeenCalledTimes(1);
        expect(mocks.subscribe).toHaveBeenCalledTimes(2);
    });

    // sw 對「token 有效但沒有交易權限」回 403；重試不會好，不能叫使用者重試
    const forbidden = () => Object.assign(new Error("403 Token doesn't have permission"), { status: 403 });

    it('says the key has no trade permission when subscribe answers 403, without asking to retry', async () => {
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockRejectedValue(forbidden());
        await expect(subscribeTradeReports()).rejects.toMatchObject({ status: 403 });
        expect(mocks.notify).toHaveBeenCalledOnce();
        const notice = mocks.notify.mock.calls[0]![0] as { kind: string; title: string; body: string };
        expect(notice.kind).toBe('err');
        expect(notice.title).toBe('此金鑰沒有交易權限');
        expect(notice.body).toContain('「交易」權限');
        expect(notice.body).not.toContain('重試');
    });

    it('notifies the missing permission once per sidecar instance, even across reconnects', async () => {
        mocks.simulation = false;
        mocks.instance = 'instance-A';
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockRejectedValue(forbidden());
        await expect(subscribeTradeReports()).rejects.toThrow();
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.notify).toHaveBeenCalledOnce();
        // 一般重連：模式版本遞增、/info 暫時未知，但還是同一個 sidecar → 不再通知
        mocks.simulation = undefined;
        mocks.version += 1;
        mocks.modeChanged!();
        mocks.simulation = false;
        mocks.version += 1;
        mocks.modeChanged!();
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(3));
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.notify).toHaveBeenCalledOnce();
        // 重啟伺服器（重新登入）：新的 instance 再失敗才會再通知
        mocks.instance = 'instance-B';
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.notify).toHaveBeenCalledTimes(2);
    });

    it('ties a denial seen before /info to the first known instance, so a later restart still notifies', async () => {
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockRejectedValue(forbidden());
        await expect(subscribeTradeReports()).rejects.toThrow(); // /info 未知
        mocks.simulation = false;
        mocks.instance = 'instance-A';
        await expect(subscribeTradeReports()).rejects.toThrow(); // 同一個 sidecar
        expect(mocks.notify).toHaveBeenCalledOnce();
        mocks.instance = 'instance-B';
        await expect(subscribeTradeReports()).rejects.toThrow(); // 重啟
        expect(mocks.notify).toHaveBeenCalledTimes(2);
    });

    it('notifies again after a successful subscribe', async () => {
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockRejectedValueOnce(forbidden());
        await expect(subscribeTradeReports()).rejects.toThrow();
        await subscribeTradeReports();
        mocks.subscribe.mockRejectedValueOnce(forbidden());
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.notify).toHaveBeenCalledTimes(2);
    });

    // #507：模擬環境 subscribe_trade 503 "Paper report subscription was not confirmed" 設計上可重試；
    // 401 PAPER_SESSION_INVALID 是 paper 登入失效，要新的 token。
    describe('paper report subscription (#507)', () => {
        const notConfirmed = () => Object.assign(
            new Error('503 Paper report subscription was not confirmed'), { status: 503 });
        const sessionInvalid = () => Object.assign(
            new Error('401 PAPER_SESSION_INVALID: Paper 登入已失效，請重新登入。'), { status: 401 });
        const titles = () => mocks.notify.mock.calls.map(c => (c[0] as { title: string }).title);
        const paper = () => import('./paper-report-subscription');
        beforeEach(() => {
            vi.useFakeTimers();
            mocks.simulation = true;
            mocks.instance = 'instance-A';
            mocks.accounts.mockResolvedValue([stock]);
            mocks.health.mockResolvedValue(health('NotSubscribed'));
        });
        afterEach(() => { vi.useRealTimers(); });

        it('503: no notice, quiet retrying status, retries the same account at 1s, 2s, 4s', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow('回報訂閱暫時失敗，正在重試');
            expect(mocks.notify).not.toHaveBeenCalled();
            expect((await paper()).paperReportStatus()).toBe('retrying');
            expect(mocks.subscribe).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(2000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(3);
            expect(mocks.notify).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(4000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(4);
            expect(mocks.subscribe.mock.calls.every(c => (c[0] as { account_id: string }).account_id === 'stock')).toBe(true);
            // 三次重試仍失敗：提示回報未接上，不叫使用者重啟伺服器
            expect(titles()).toEqual(['模擬環境委託回報未接上']);
            const body = (mocks.notify.mock.calls[0]![0] as { body: string }).body;
            expect(body).toContain('08:30');
            expect(body).not.toContain('重新啟動');
            expect((await paper()).paperReportStatus()).toBe('down');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(4);
        });

        it('503 then a retry succeeds: no notice and the status clears', async () => {
            mocks.subscribe.mockRejectedValueOnce(notConfirmed()).mockRejectedValueOnce(notConfirmed()).mockResolvedValue(undefined);
            await expect(subscribeTradeReports()).rejects.toThrow();
            await vi.advanceTimersByTimeAsync(3000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(3);
            expect(mocks.notify).not.toHaveBeenCalled();
            expect((await paper()).paperReportStatus()).toBeNull();
        });

        it('401 PAPER_SESSION_INVALID: notifies at once and does not retry', async () => {
            mocks.subscribe.mockRejectedValue(sessionInvalid());
            await expect(subscribeTradeReports()).rejects.toMatchObject({ status: 401 });
            expect(titles()).toEqual(['模擬環境委託回報未接上']);
            expect((await paper()).paperReportStatus()).toBe('down');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
        });

        it('a 401 during the retries gives up at once', async () => {
            mocks.subscribe.mockRejectedValueOnce(notConfirmed()).mockRejectedValue(sessionInvalid());
            await expect(subscribeTradeReports()).rejects.toThrow();
            await vi.advanceTimersByTimeAsync(1000);
            expect(titles()).toEqual(['模擬環境委託回報未接上']);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
        });

        it('notices once per sidecar instance; a new instance may notice again', async () => {
            mocks.subscribe.mockRejectedValue(sessionInvalid());
            await expect(subscribeTradeReports()).rejects.toThrow();
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            await vi.advanceTimersByTimeAsync(7000);
            expect(mocks.notify).toHaveBeenCalledOnce();
            mocks.instance = 'instance-B';
            mocks.subscribe.mockRejectedValue(sessionInvalid());
            await expect(subscribeTradeReports()).rejects.toThrow();
            expect(mocks.notify).toHaveBeenCalledTimes(2);
        });

        it('a run while an account is retrying does not send an overlapping subscribe', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            await expect(subscribeTradeReports()).rejects.toThrow('正在重試');
            expect(mocks.subscribe).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
        });

        it('a 503 on one account still subscribes the others; each account retries on its own', async () => {
            mocks.accounts.mockResolvedValue([stock, futures]);
            mocks.subscribe.mockImplementation(async (a: { account_id: string }) => {
                if (a.account_id === 'stock') throw notConfirmed();
            });
            await expect(subscribeTradeReports()).rejects.toThrow('正在重試');
            expect(mocks.subscribe.mock.calls.map(c => (c[0] as { account_id: string }).account_id)).toEqual(['stock', 'futures']);
            await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.subscribe.mock.calls.map(c => (c[0] as { account_id: string }).account_id)).toEqual(['stock', 'futures', 'stock']);
        });

        it('cancels pending retries when the server stops', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.verified = false;
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
            expect(mocks.notify).not.toHaveBeenCalled();
            expect((await paper()).paperReportStatus()).toBeNull();
        });

        it('cancels pending retries when the sidecar restarts (new instance)', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.instance = 'instance-B';
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
            expect(mocks.notify).not.toHaveBeenCalled();
        });

        it('cancels pending retries when the mode version changes (reconnect / mode switch)', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.subscribe.mockResolvedValue(undefined);
            mocks.health.mockResolvedValue(health());
            mocks.version += 1;
            mocks.modeChanged?.();
            expect((await paper()).paperReportStatus()).toBeNull();
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
        });

        it('cancels pending retries when the account is no longer available', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.currentAccounts = [];
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
            expect(mocks.notify).not.toHaveBeenCalled();
        });

        it('a paper notice does not swallow a later no-permission notice', async () => {
            mocks.subscribe.mockRejectedValueOnce(sessionInvalid()).mockRejectedValueOnce(forbidden());
            await expect(subscribeTradeReports()).rejects.toThrow();
            await expect(subscribeTradeReports()).rejects.toThrow();
            expect(titles()).toEqual(['模擬環境委託回報未接上', '此金鑰沒有交易權限']);
        });

        it('a 403 during the retries gets the no-permission notice', async () => {
            mocks.subscribe.mockRejectedValueOnce(notConfirmed()).mockRejectedValue(forbidden());
            await expect(subscribeTradeReports()).rejects.toThrow();
            await vi.advanceTimersByTimeAsync(1000);
            expect(titles()).toEqual(['此金鑰沒有交易權限']);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
        });

        it('settles on the final state: a retry that succeeded while another account was pending does not leave the run failed', async () => {
            mocks.accounts.mockResolvedValue([stock, futures]);
            let releaseFutures!: () => void;
            let stockCalls = 0;
            mocks.subscribe.mockImplementation((a: { account_id: string }) => {
                if (a.account_id === 'stock') return ++stockCalls === 1 ? Promise.reject(notConfirmed()) : Promise.resolve();
                return new Promise<void>(r => { releaseFutures = r; });
            });
            const run = subscribeTradeReports();
            await vi.advanceTimersByTimeAsync(1000); // stock retry succeeds while futures is still pending
            expect(stockCalls).toBe(2);
            releaseFutures();
            await expect(run).resolves.toBeUndefined();
            expect((await paper()).paperReportStatus()).toBeNull();
        });

        it('does not retry a 503 that came back after the sidecar instance changed', async () => {
            let reject!: (e: unknown) => void;
            mocks.subscribe.mockImplementationOnce(() => new Promise((_, r) => { reject = r; }));
            const run = subscribeTradeReports();
            await vi.advanceTimersByTimeAsync(0);
            mocks.instance = 'instance-B';
            reject(notConfirmed());
            await expect(run).rejects.toThrow('Paper report');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
            expect((await paper()).paperReportStatus()).toBeNull();
        });

        it('removing one account cancels only that account\'s retry', async () => {
            mocks.accounts.mockResolvedValue([stock, futures]);
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.currentAccounts = mocks.currentAccounts.filter(a => a.account_id === 'stock');
            await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.subscribe.mock.calls.map(c => (c[0] as { account_id: string }).account_id)).toEqual(['stock', 'futures', 'stock']);
        });

        it('another account succeeding does not re-arm the paper notice while one is still down', async () => {
            mocks.accounts.mockResolvedValue([stock, futures]);
            let stockCalls = 0;
            mocks.subscribe.mockImplementation(async (a: { account_id: string }) => {
                if (a.account_id === 'futures') throw sessionInvalid();
                if (++stockCalls === 1) throw notConfirmed();
            });
            await expect(subscribeTradeReports()).rejects.toThrow();
            expect(mocks.notify).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(1000); // stock recovers
            await expect(subscribeTradeReports()).rejects.toThrow(); // futures still 401
            expect(mocks.notify).toHaveBeenCalledOnce();
        });

        it('mode not known yet (subscribed before /info): still retried quietly, no generic notice', async () => {
            mocks.simulation = undefined;
            mocks.subscribe.mockRejectedValueOnce(notConfirmed()).mockResolvedValue(undefined);
            await expect(subscribeTradeReports()).rejects.toThrow('正在重試');
            expect(mocks.notify).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
            expect((await paper()).paperReportStatus()).toBeNull();
        });

        it('a retry that gives up with 403 while another account is pending fails the run (notified once)', async () => {
            mocks.accounts.mockResolvedValue([stock, futures]);
            let releaseFutures!: () => void;
            let stockCalls = 0;
            mocks.subscribe.mockImplementation((a: { account_id: string }) => {
                if (a.account_id === 'stock') return Promise.reject(++stockCalls === 1 ? notConfirmed() : forbidden());
                return new Promise<void>(r => { releaseFutures = r; });
            });
            const run = subscribeTradeReports();
            await vi.advanceTimersByTimeAsync(1000);
            releaseFutures();
            await expect(run).rejects.toMatchObject({ status: 403 });
            expect(titles()).toEqual(['此金鑰沒有交易權限']);
        });

        it('a 503 or 401 from a replaced sidecar is neither retried nor notified', async () => {
            let reject!: (e: unknown) => void;
            mocks.subscribe.mockImplementationOnce(() => new Promise((_, r) => { reject = r; }));
            const run = subscribeTradeReports();
            await vi.advanceTimersByTimeAsync(0);
            mocks.instance = 'instance-B';
            reject(sessionInvalid());
            await expect(run).rejects.toThrow();
            expect(mocks.notify).not.toHaveBeenCalled();
            expect((await paper()).paperReportStatus()).toBeNull();
        });

        it('health confirming the subscription settles a pending retry without resending', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.health.mockResolvedValue(health());
            await subscribeTradeReports();
            expect((await paper()).paperReportStatus()).toBeNull();
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
        });

        it('a retry checks health first and does not resend when already subscribed', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            mocks.health.mockResolvedValue(health());
            await vi.advanceTimersByTimeAsync(1000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
            expect((await paper()).paperReportStatus()).toBeNull();
        });

        it('a retry that finishes while a foreground health read is pending is not followed by another subscribe', async () => {
            mocks.subscribe.mockRejectedValueOnce(notConfirmed()).mockResolvedValue(undefined);
            await expect(subscribeTradeReports()).rejects.toThrow();
            let releaseHealth!: (v: unknown) => void;
            mocks.health.mockImplementationOnce(() => new Promise(r => { releaseHealth = r; }));
            const run = subscribeTradeReports();
            await vi.advanceTimersByTimeAsync(1000); // retry: health NotSubscribed -> subscribe ok
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
            releaseHealth(health('NotSubscribed'));
            await run;
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
        });

        it('a retry cancelled while its health read is pending does not send', async () => {
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow();
            let releaseHealth!: (v: unknown) => void;
            mocks.health.mockImplementationOnce(() => new Promise(r => { releaseHealth = r; }));
            await vi.advanceTimersByTimeAsync(1000); // retry waits on health
            (await paper()).settlePaperReport('S:fixture:stock');
            releaseHealth(health('NotSubscribed'));
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
        });

        it('in production the paper texts are ordinary failures', async () => {
            mocks.simulation = false;
            mocks.subscribe.mockRejectedValue(notConfirmed());
            await expect(subscribeTradeReports()).rejects.toThrow('Paper report');
            expect(titles()).toEqual(['委託回報訂閱失敗']);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
        });

        it('other 503 subscribe failures keep the retry hint and are not retried', async () => {
            mocks.subscribe.mockRejectedValue(Object.assign(new Error('503 Service Unavailable'), { status: 503 }));
            await expect(subscribeTradeReports()).rejects.toThrow('503 Service Unavailable');
            expect(titles()).toEqual(['委託回報訂閱失敗']);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.subscribe).toHaveBeenCalledOnce();
        });
    });

    it('keeps the retry hint for other subscribe failures', async () => {
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockRejectedValue(Object.assign(new Error('500 Internal Server Error'), { status: 500 }));
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '委託回報訂閱失敗' }));
    });

    // App opened with its server not started / stopped / still warming up:
    // boot has not confirmed a server, so a subscription could only fail on
    // the connection — nothing is sent and nothing is reported.
    it('sends nothing and notifies nothing while no server is confirmed', async () => {
        mocks.verified = false;
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.accounts).not.toHaveBeenCalled();
        expect(mocks.health).not.toHaveBeenCalled();
        expect(mocks.subscribe).not.toHaveBeenCalled();
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it('does not report a connection failure once the server went away mid-subscription', async () => {
        mocks.accounts.mockImplementation(async () => {
            mocks.verified = false; // stopped / restarting meanwhile
            throw new TypeError('error sending request for url (http://127.0.0.1:1/api/v1/auth/accounts)');
        });
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.notify).not.toHaveBeenCalled();
    });

    it('still notifies a subscribe failure on a confirmed healthy server', async () => {
        mocks.health.mockResolvedValue(health('NotSubscribed'));
        mocks.subscribe.mockRejectedValue(new TypeError('error sending request'));
        await expect(subscribeTradeReports()).rejects.toThrow();
        expect(mocks.notify).toHaveBeenCalledOnce();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '委託回報訂閱失敗' }));
    });
});

it('retries an empty account read before treating report subscription as complete (#762)', async () => {
    mocks.accounts.mockResolvedValueOnce([]).mockResolvedValueOnce([stock]);
    mocks.health.mockResolvedValue(health('NotSubscribed'));
    await subscribeTradeReports();
    expect(mocks.subscribe).toHaveBeenCalledWith(stock);
});
