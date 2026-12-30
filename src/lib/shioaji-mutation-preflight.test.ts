import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../test/server-mode-confirmed';
import type { Account } from './types/portfolio';
import type { AccountedTrade } from './types/order';
const m = vi.hoisted(() => ({ base: 'fixture', rows: [] as AccountedTrade[], accounts: [] as Account[], post: vi.fn(), trusted: true, baseline: true, lostMark: 0,
    readback: null as null | ((body: Record<string, unknown>) => unknown) }));
vi.mock('./trade', () => ({ placeQuickOrder: vi.fn() }));
vi.mock('./contracts-cache', () => ({ ensureContract: vi.fn() }));
vi.mock('./runtime', async original => ({ ...await original<object>(), getApiBase: () => m.base }));
vi.mock('./api', () => ({ apiPost: m.post, apiGet: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn() }));
vi.mock('./account-store', () => ({ accountFor: vi.fn(() => { throw new Error('no selected fallback'); }), getAccountState: () => ({ accounts: m.accounts }) }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.rows }), cancelCacheTrusted: () => m.trusted, locallyCancelled: () => false, hasOrdersBaseline: () => m.baseline, ordersBaselineLostMark: () => m.lostMark }));
import { cancelOrder, cancelOrders, fetchTradeCacheHealth, fetchTrades, updateOrderPrice, updateOrderQty } from './shioaji';
import { beginServerInfoRequest, observeServerInfo } from './server-info-store';
const account: Account = { account_type: 'F', broker_id: 'fixture', account_id: 'owner', signed: true, username: '', person_id: '' };
const row = (): AccountedTrade => ({ account, contract: { code: 'QEFI6', security_type: 'FUT', exchange: 'TAIFEX', target_code: null }, order: { id: 'fixture', action: 'Buy', price: 489, seqno: 'seq', ordno: 'ord', quantity: 3, account }, status: { status: 'Submitted', id: 'fixture', status_code: '00', msg: '', order_ts: 1700000000, order_quantity: 3, modified_price: 0, deals: [], deal_quantity: 0, cancel_quantity: 0 } } as AccountedTrade);
beforeEach(async () => {
    // Baseline lost "now": no earlier authoritative read may be shared.
    m.lostMark = (await import('./cancel-verification')).readMark();
    vi.clearAllMocks(); m.base = `fixture-${Math.random()}`; m.accounts = [account]; m.rows = [row()]; m.trusted = true; m.baseline = true;
    // cancel_order answers like 1.7.6 (still Submitted); the cache read-back
    // shows the projected Cancel for the same order and account.
    m.readback = () => [{ ...row(), account: undefined, status: { ...row().status, status: 'Cancelled', cancel_quantity: 3, order_quantity: 0 } }];
    m.post.mockImplementation(async (path: string, body: Record<string, unknown>) => path === '/api/v1/order/trades' ? m.readback!(body)
        : path === '/api/v1/order/trade_cache_health' ? { state: 'Healthy', reasons: [] } : row());
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, cb: (v: object) => unknown) => cb({}) } });
});
afterEach(() => vi.unstubAllGlobals());

// Shioaji#235 was fixed in 1.7.6: futures change/cancel no longer runs the
// temporary same-account update_status first. Verified on a 1.7.6 simulation
// sidecar (UpdatePrice, UpdateQty and Cancel succeeded with no trades call).
it.each([
    ['cancel', () => cancelOrder('fixture'), '/api/v1/order/cancel_order', { trade_id: 'fixture' }],
    ['price', () => updateOrderPrice('fixture', 489), '/api/v1/order/update_price', { trade_id: 'fixture', price: 489 }],
    ['quantity', () => updateOrderQty('fixture', 1), '/api/v1/order/update_qty', { trade_id: 'fixture', quantity: 1 }],
] as const)('sends futures %s directly without an update_status preflight', async (_name, call, path, body) => {
    await call();
    expect(m.post.mock.calls[0]![0]).toBe(path);
    expect(m.post.mock.calls[0]![1]).toEqual(body);
    // No broker reconciliation before the request; a cancel only reads the
    // sidecar cache afterwards to confirm it.
    expect(m.post.mock.calls.some(c => c[0] === '/api/v1/order/trades' && c[1].refresh !== false)).toBe(false);
    if (path !== '/api/v1/order/cancel_order') expect(m.post).toHaveBeenCalledTimes(1);
});
it('refuses a price update on an odd-lot order before sending; reduce quantity still goes out (#204)', async () => {
    const stock = { ...account, account_type: 'S' }; m.accounts = [stock];
    for (const lot of ['IntradayOdd', 'Odd']) {
        m.post.mockClear();
        m.rows = [{ ...row(), account: stock, order: { ...row().order, account: stock, order_lot: lot, quantity: 300 }, contract: { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } } as AccountedTrade];
        await expect(updateOrderPrice('fixture', 490)).rejects.toMatchObject({ mutationNotStarted: true, message: '零股委託不能改價，只能減量或刪單' });
        expect(m.post.mock.calls.some(c => c[0] === '/api/v1/order/update_price')).toBe(false);
        await updateOrderQty('fixture', 100);
        expect(m.post.mock.calls.some(c => c[0] === '/api/v1/order/update_qty')).toBe(true);
    }
});
it('sends stock mutations directly as before', async () => {
    const stock = { ...account, account_type: 'S' }; m.accounts = [stock];
    m.rows = [{ ...row(), account: stock, order: { ...row().order, account: stock, seqno: '000000' }, contract: { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } } as AccountedTrade];
    m.readback = () => [{ ...m.rows[0]!, status: { ...m.rows[0]!.status, status: 'Cancelled', cancel_quantity: 3 } }];
    await cancelOrder('fixture');
    expect(m.post.mock.calls.map(c => c[0])).toEqual(['/api/v1/order/cancel_order', '/api/v1/order/trades']);
    expect(m.post.mock.calls[1]![1]).toMatchObject({ account_type: 'S', refresh: false });
});
it('does not guess an unknown trade or account', async () => { m.rows = []; await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true }); expect(m.post).not.toHaveBeenCalled(); });
it('refuses an ambiguous local order', async () => { m.rows = [row(), { ...row(), account: { ...account, account_id: 'other' } }]; await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true }); expect(m.post).not.toHaveBeenCalled(); });
it('rejects contradictory embedded account identity', async () => {
    m.rows = [{ ...row(), order: { ...row().order, account: { ...account, account_id: 'other' } } }];
    await expect(cancelOrder('fixture')).rejects.toThrow('矛盾'); expect(m.post).not.toHaveBeenCalled();
});
it('refuses an unsigned or unknown owner account', async () => {
    m.accounts = [{ ...account, signed: false }];
    await expect(updateOrderPrice('fixture', 490)).rejects.toMatchObject({ mutationNotStarted: true }); expect(m.post).not.toHaveBeenCalled();
});
it('refuses a product whose market does not match the owner account', async () => {
    m.rows = [{ ...row(), contract: { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null } } as AccountedTrade];
    await expect(cancelOrder('fixture')).rejects.toThrow('不符'); expect(m.post).not.toHaveBeenCalled();
});
it('refuses when the server switched before dispatch', async () => {
    m.rows = new Proxy([row()], { get(target, key, receiver) { if (key === 'filter') m.base = 'other'; return Reflect.get(target, key, receiver); } });
    await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true }); expect(m.post).not.toHaveBeenCalled();
});
it('holds the local gate while a mutation is in flight and never queues a second one', async () => {
    let resolve!: (v: AccountedTrade) => void; m.post.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const first = cancelOrder('fixture'); await vi.waitFor(() => expect(m.post).toHaveBeenCalledTimes(1));
    await expect(updateOrderQty('fixture', 1)).rejects.toThrow('已有'); resolve(row()); await first;
    expect(m.post.mock.calls.filter(c => c[0] !== '/api/v1/order/trades').map(c => c[0])).toEqual(['/api/v1/order/cancel_order']);
});

describe('cancel confirmation (#120 / #116)', () => {
    // Shared read-backs are scoped by API base; isolate each case.
    beforeEach(() => { m.base = `fixture-${Math.random()}`; });
    afterEach(() => vi.useRealTimers());
    it('resolves with the read-back Cancelled row of the same account, read from the cache only', async () => {
        const { onTradeMutation } = await import('./trade-mutations');
        const events: { phase: string; confirmed?: boolean }[] = [];
        const off = onTradeMutation(e => events.push(e));
        try {
            const trade = await cancelOrder('fixture');
            expect(trade.status).toMatchObject({ status: 'Cancelled', cancel_quantity: 3 });
            expect(trade).toMatchObject({ account });
            expect(m.post.mock.calls.map(c => c[0])).toEqual(['/api/v1/order/cancel_order', '/api/v1/order/trades']);
            expect(m.post.mock.calls[1]![1]).toEqual({ account_type: 'F', broker_id: 'fixture', account_id: 'owner', refresh: false });
            expect(events.map(e => [e.phase, e.confirmed])).toEqual([['begin', undefined], ['settled', true]]);
        } finally { off(); }
    });
    it('rejects CANCEL_UNCONFIRMED after one refresh:true when the order stays Submitted, and never resends', async () => {
        vi.useFakeTimers();
        m.readback = () => [row()];
        const settled = cancelOrder('fixture').catch(e => e);
        await vi.advanceTimersByTimeAsync(5_000);
        const error = await settled;
        expect(error).toMatchObject({ code: 'CANCEL_UNCONFIRMED', mutationOutcomeUnknown: true });
        expect(error).not.toHaveProperty('mutationNotStarted');
        const paths = m.post.mock.calls.map(c => [c[0], c[1].refresh]);
        expect(paths.filter(([p]) => p === '/api/v1/order/cancel_order')).toHaveLength(1);
        expect(paths.filter(([p, r]) => p === '/api/v1/order/trades' && r === true)).toHaveLength(1);
        expect(paths.filter(([p]) => p === '/api/v1/order/trade_cache_health')).toHaveLength(1);
    });
    it('goes straight to one refresh:true read when the cache baseline is not continuous', async () => {
        vi.useFakeTimers();
        m.trusted = false;
        const settled = cancelOrder('fixture');
        await vi.advanceTimersByTimeAsync(5_000);
        await expect(settled).resolves.toMatchObject({ status: { status: 'Cancelled' } });
        const reads = m.post.mock.calls.filter(c => c[0] === '/api/v1/order/trades').map(c => c[1].refresh);
        expect(reads).toEqual([true]);
        expect(m.post.mock.calls.some(c => c[0] === '/api/v1/order/trade_cache_health')).toBe(false);
    });
    it('a batch of 30 unconfirmed cancels spends at most one refresh:true for the account', async () => {
        vi.useFakeTimers();
        const ids = Array.from({ length: 30 }, (_, i) => `b${i}`);
        m.rows = ids.map(id => ({ ...row(), order: { ...row().order, id }, status: { ...row().status, id } }));
        m.readback = () => m.rows.map(r => ({ ...r, account: undefined }));
        const settled = Promise.allSettled(ids.map(id => cancelOrder(id)));
        await vi.advanceTimersByTimeAsync(10_000);
        const results = await settled;
        expect(results.every(r => r.status === 'rejected' && (r.reason as { code?: string }).code === 'CANCEL_UNCONFIRMED')).toBe(true);
        const posts = m.post.mock.calls.map(c => [c[0], c[1].refresh]);
        expect(posts.filter(([p]) => p === '/api/v1/order/cancel_order')).toHaveLength(30);
        expect(posts.filter(([p, r]) => p === '/api/v1/order/trades' && r === true)).toHaveLength(1);
    });
    // Final-gate finding: after a sidecar restart a 4-order batch made 7
    // refresh:true (4 pre-send + 3 confirmation) because the Web Lock and the
    // sidecar serialise the sends, staggering each cancel's read mark.
    describe.each([4, 12, 30])('batch of %i cancels on one account with serialised sends', (n) => {
        const ids = Array.from({ length: n }, (_, i) => `q${i}`);
        const working = () => ids.map(id => ({ ...row(), order: { ...row().order, id, seqno: `s-${id}`, ordno: `o-${id}` }, status: { ...row().status, id } }));
        function serialisedSidecar(confirmRows: () => AccountedTrade[]) {
            let queue = Promise.resolve();
            let sent = 0;
            m.post.mockImplementation(async (path: string, body: Record<string, unknown>) => {
                if (path === '/api/v1/order/cancel_order') {
                    // The sidecar answers cancels one at a time, 150ms each.
                    const turn = queue.then(() => new Promise<void>(r => setTimeout(r, 150)));
                    queue = turn;
                    await turn;
                    sent += 1;
                    return row();
                }
                if (path === '/api/v1/order/trades') return body.refresh === false || sent === n ? confirmRows() : working();
                if (path === '/api/v1/order/trade_cache_health') return { state: 'Healthy', reasons: [] };
                return row();
            });
        }
        const refreshes = () => m.post.mock.calls.filter(c => c[0] === '/api/v1/order/trades' && c[1].refresh === true).length;
        it('no baseline: at most one pre-send and one confirmation refresh:true for the account', async () => {
            vi.useFakeTimers();
            m.baseline = false; m.trusted = false; m.rows = working();
            serialisedSidecar(() => working().map(r => ({ ...r, status: { ...r.status, status: 'Cancelled', cancel_quantity: 3 } })));
            const settled = cancelOrders(ids);
            await vi.advanceTimersByTimeAsync(n * 150 + 20_000);
            const results = await settled;
            expect(results.map(r => r.status)).toEqual(ids.map(() => 'fulfilled'));
            expect(m.post.mock.calls.filter(c => c[0] === '/api/v1/order/cancel_order')).toHaveLength(n);
            expect(refreshes()).toBeLessThanOrEqual(2);
        });
        it('no baseline, never confirmed: still at most two refresh:true, all CANCEL_UNCONFIRMED', async () => {
            vi.useFakeTimers();
            m.baseline = false; m.trusted = false; m.rows = working();
            serialisedSidecar(() => working());
            const settled = cancelOrders(ids);
            await vi.advanceTimersByTimeAsync(n * 150 + 20_000);
            const results = await settled;
            expect(results.every(r => r.status === 'rejected' && (r.reason as { code?: string }).code === 'CANCEL_UNCONFIRMED')).toBe(true);
            expect(refreshes()).toBeLessThanOrEqual(2);
        });
        it('trusted cache: no refresh:true at all', async () => {
            vi.useFakeTimers();
            m.baseline = true; m.trusted = true; m.rows = working();
            serialisedSidecar(() => working().map(r => ({ ...r, status: { ...r.status, status: 'Cancelled', cancel_quantity: 3 } })));
            const settled = cancelOrders(ids);
            await vi.advanceTimersByTimeAsync(n * 150 + 20_000);
            const results = await settled;
            expect(results.map(r => r.status)).toEqual(ids.map(() => 'fulfilled'));
            expect(refreshes()).toBe(0);
        });
    });
    it('keeps a missing order unconfirmed instead of fabricating a cancellation', async () => {
        vi.useFakeTimers();
        m.readback = () => [];
        const settled = cancelOrder('fixture').catch(e => e);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(await settled).toMatchObject({ code: 'CANCEL_UNCONFIRMED', details: { missing: true } });
    });
});

it('sends refresh only when explicitly chosen and keeps the server default otherwise', async () => {
    m.post.mockResolvedValue([]);
    await fetchTrades('F', account);
    await fetchTrades('F', account, { refresh: false });
    m.accounts.push({ ...account, account_type: 'S', broker_id: 'b', account_id: 'a' });
    await fetchTrades('S', { broker_id: 'b', account_id: 'a' }, { refresh: true });
    expect(m.post.mock.calls.map(c => c[1])).toEqual([
        { account_type: 'F', broker_id: 'fixture', account_id: 'owner' },
        { account_type: 'F', broker_id: 'fixture', account_id: 'owner', refresh: false },
        { account_type: 'S', broker_id: 'b', account_id: 'a', refresh: true },
    ]);
});
it('reads trade cache health for an explicit account', async () => {
    m.post.mockResolvedValue({ state: 'Healthy', reasons: [] });
    await expect(fetchTradeCacheHealth('F', account)).resolves.toEqual({ state: 'Healthy', reasons: [] });
    expect(m.post).toHaveBeenCalledWith('/api/v1/order/trade_cache_health', { account_type: 'F', broker_id: 'fixture', account_id: 'owner' }, { beforeDispatch: expect.any(Function) });
});

it('does not reuse a completed authoritative preflight from an earlier mode generation', async () => {
    const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);
    mode(true);
    m.baseline = false;
    m.readback = () => [row()];
    await updateOrderPrice('fixture', 100);
    mode(false); mode(true);
    await updateOrderPrice('fixture', 101);
    expect(m.post.mock.calls.filter(c => c[0] === '/api/v1/order/trades')).toHaveLength(2);
});

// Review finding: after a sidecar restart outside the App the new process does
// not know the old trade_id. Without a baseline on this instance, reconcile
// that one account authoritatively once and re-resolve the id by identifiers.
describe('mutation without an authoritative baseline on this sidecar', () => {
    const restarted = (id = 'new-id', patch: Partial<AccountedTrade['order']> = {}, status: Partial<AccountedTrade['status']> = {}) =>
        ({ ...row(), order: { ...row().order, id, ...patch }, status: { ...row().status, id, ...status } });
    it('cancel: one refresh:true preflight, sends the re-resolved id, then confirms it with one refresh:true (no cache reads)', async () => {
        vi.useFakeTimers();
        try {
            m.baseline = false;
            let reads = 0;
            m.post.mockImplementation(async (p: string) => p !== '/api/v1/order/trades' ? row()
                : reads++ === 0 ? [restarted()] : [restarted('new-id', {}, { status: 'Cancelled', cancel_quantity: 3, order_quantity: 0 })]);
            const settled = cancelOrder('fixture');
            await vi.advanceTimersByTimeAsync(5_000);
            // Reported under the caller's id; the request used the re-resolved one.
            await expect(settled).resolves.toMatchObject({ order: { id: 'fixture' }, status: { status: 'Cancelled' } });
            expect(m.post.mock.calls.map(c => [c[0], c[1].refresh])).toEqual([
                ['/api/v1/order/trades', true], ['/api/v1/order/cancel_order', undefined], ['/api/v1/order/trades', true]]);
            expect(m.post.mock.calls[1]![1].trade_id).toBe('new-id');
        } finally { vi.useRealTimers(); }
    });
    it.each([
        ['price', () => updateOrderPrice('fixture', 490), '/api/v1/order/update_price'],
        ['quantity', () => updateOrderQty('fixture', 1), '/api/v1/order/update_qty'],
    ] as const)('runs one refresh:true for the owner account and sends the re-resolved id: %s', async (_n, call, path) => {
        m.baseline = false;
        m.post.mockImplementation(async (p: string) => p === '/api/v1/order/trades' ? [restarted()] : row());
        await call();
        expect(m.post.mock.calls.map(c => c[0])).toEqual(['/api/v1/order/trades', path]);
        expect(m.post.mock.calls[0]![1]).toEqual({ account_type: 'F', broker_id: 'fixture', account_id: 'owner', refresh: true });
        expect(m.post.mock.calls[1]![1].trade_id).toBe('new-id');
    });
    it.each([
        ['missing', () => []],
        ['ambiguous', () => [restarted('a'), restarted('b')]],
        ['other action', () => [restarted('x', { action: 'Sell' })]],
        ['no longer working', () => [restarted('x', {}, { status: 'Cancelled', cancel_quantity: 3 })]],
        ['other account', () => [restarted('x', { account: { ...account, account_id: 'other' } })]],
        ['query failure', () => { throw new Error('offline'); }],
    ] as const)('refuses before dispatch when the reconcile is %s', async (_n, rows) => {
        m.baseline = false;
        m.post.mockImplementation(async (p: string) => p === '/api/v1/order/trades' ? rows() : row());
        await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.post.mock.calls.map(c => c[0])).toEqual(['/api/v1/order/trades']);
    });
    it('after a restart, a rejected pre-send read (429) is not reused: the next cancel reads again and proceeds', async () => {
        m.baseline = false;
        let reads = 0;
        m.post.mockImplementation(async (p: string, body: Record<string, unknown>) => {
            if (p === '/api/v1/order/trades' && body.refresh === true) {
                reads += 1;
                if (reads === 1) throw Object.assign(new Error('429 Too Many Requests'), { status: 429 });
                return reads === 2 ? [restarted()] : [restarted('new-id', {}, { status: 'Cancelled', cancel_quantity: 3 })];
            }
            if (p === '/api/v1/order/trades') return [restarted('new-id', {}, { status: 'Cancelled', cancel_quantity: 3 })];
            return row();
        });
        m.trusted = false;
        await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('429') });
        vi.useFakeTimers();
        try {
            const second = cancelOrder('fixture');
            await vi.advanceTimersByTimeAsync(5_000);
            await expect(second).resolves.toMatchObject({ status: { status: 'Cancelled' } });
        } finally { vi.useRealTimers(); }
        expect(m.post.mock.calls.filter(c => c[0] === '/api/v1/order/cancel_order')).toHaveLength(1);
        expect(m.post.mock.calls[m.post.mock.calls.findIndex(c => c[0] === '/api/v1/order/cancel_order')]![1].trade_id).toBe('new-id');
    });
    it('a reserved order (00000) is found by its seqno, not by the 00000 other orders have too', async () => {
        m.baseline = false;
        m.rows = [{ ...row(), order: { ...row().order, ordno: '00000' } }];
        const others = [restarted('x', { seqno: 'seq-2', ordno: '00000' }), restarted('y', { seqno: 'seq-3', ordno: '00000' })];
        for (const ordno of ['00000', 'ord']) {
            m.base = `fixture-${Math.random()}`;
            m.post.mockClear();
            m.post.mockImplementation(async (p: string) => p === '/api/v1/order/trades' ? [...others, restarted('new-id', { ordno })] : row());
            await updateOrderQty('fixture', 1);
            expect(m.post.mock.calls.at(-1)![1].trade_id).toBe('new-id');
        }
    });
    describe('another order with the same seqno', () => {
        const T = Date.UTC(2026, 10, 10, 2) / 1000; // Tue 10:00 Taipei
        const mine = (ordno: string, order_ts = T) => { m.rows = [{ ...row(), order: { ...row().order, ordno }, status: { ...row().status, order_ts } }]; };
        const reads = (...rows: unknown[]) => m.post.mockImplementation(async (p: string) => p === '/api/v1/order/trades' ? rows : row());
        const refused = async () => {
            await expect(updateOrderQty('fixture', 1)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('更新委託') });
            await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true });
            expect(m.post.mock.calls.every(c => c[0] === '/api/v1/order/trades')).toBe(true);
        };
        const sentTo = async (id: string) => { await updateOrderQty('fixture', 1); expect(m.post.mock.calls.at(-1)![1].trade_id).toBe(id); };
        beforeEach(() => { m.baseline = false; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime((T + 600) * 1000); });
        afterEach(() => { vi.useRealTimers(); });

        it.each(['00000', '', 'new-id'])('ours has a number, the listed one has none (%j): refused', async ordno => {
            mine('ord'); reads(restarted('new-id', { ordno }, { order_ts: T }));
            await refused();
        });
        it.each([
            ['original quantity', { quantity: 2 }, { order_ts: T, order_quantity: 2 }],
            ['time', {}, { order_ts: T + 300 }],
            ['trading day', {}, { order_ts: T - 86400 }],
            ['unknown time', {}, { order_ts: undefined }],
            ['price type', { price_type: 'MKT' }, { order_ts: T }],
        ] as const)('ours has none yet and the %s differs: refused', async (_n, order, status) => {
            for (const ordno of ['00000', 'ord-2']) { mine('00000'); reads(restarted('new-id', { ordno, ...order }, status)); await refused(); }
        });
        it('ours has none yet and everything agrees: found, with or without its number', async () => {
            for (const ordno of ['00000', 'ord-2']) { m.base = `fixture-${Math.random()}`; mine('00000'); reads(restarted('new-id', { ordno }, { order_ts: T + 2 })); await sentTo('new-id'); }
        });
        it('the row with our own id is taken first, and still has to agree', async () => {
            mine('00000');
            reads(restarted('other', { ordno: 'ord-2' }, { order_ts: T }), restarted('fixture', { ordno: 'ord-3' }, { order_ts: T }));
            await sentTo('fixture');
            m.base = `fixture-${Math.random()}`; m.post.mockClear();
            reads(restarted('other', { ordno: 'ord-2' }, { order_ts: T }), restarted('fixture', { ordno: 'ord-3', quantity: 2 }, { order_ts: T }));
            await refused();
            m.base = `fixture-${Math.random()}`; m.post.mockClear();
            reads(restarted('fixture', { ordno: 'ord-3' }, { order_ts: undefined }));
            await refused(); // the id is made of the seqno: it proves nothing without the time
        });
        it('a futures night order listed after 08:00 with a date one day late is the same order; one of the day before is not', async () => {
            const night = Date.UTC(2026, 10, 10, 12) / 1000; // Tue 20:00
            vi.setSystemTime((night + 13 * 3600) * 1000); // Wed 09:00
            mine('00000', night); reads(restarted('new-id', { ordno: 'ord-2' }, { order_ts: night + 86400 }));
            await sentTo('new-id');
            m.base = `fixture-${Math.random()}`; m.post.mockClear();
            mine('00000', night - 86400);
            await refused();
            // the weekend: a Friday night order read on Monday
            const friday = Date.UTC(2026, 10, 13, 12) / 1000;
            m.base = `fixture-${Math.random()}`; m.post.mockClear();
            vi.setSystemTime((friday + 61 * 3600) * 1000);
            mine('00000', friday); reads(restarted('new-id', { ordno: 'ord-2' }, { order_ts: friday + 3 * 86400 }));
            await sentTo('new-id');
        });
        it('a stock order of another lot type is refused, and no date is moved', async () => {
            const stock = { ...account, account_type: 'S' }; m.accounts = [stock];
            const contract = { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null };
            const own = (order: object, order_ts: number) => ({ ...restarted('new-id', { account: stock, ...order }, { order_ts }), account: stock, contract });
            const local = { ...own({ id: 'fixture', ordno: '00000', order_lot: 'Common' }, T) } as unknown as AccountedTrade;
            m.rows = [local];
            reads(own({ ordno: 'ord-2', order_lot: 'IntradayOdd' }, T));
            await refused();
            m.base = `fixture-${Math.random()}`; m.post.mockClear();
            reads(own({ ordno: 'ord-2', order_lot: 'Common', order_cond: 'MarginTrading' }, T));
            await refused();
            m.base = `fixture-${Math.random()}`; m.post.mockClear();
            reads(own({ ordno: 'ord-2', order_lot: 'Common' }, T + 86400));
            await refused();
            m.base = `fixture-${Math.random()}`; m.post.mockClear();
            reads(own({ ordno: 'ord-2', order_lot: 'Common' }, T));
            await sentTo('new-id');
        });
        it('a stock seqno of zeros is no number to look for', async () => {
            const stock = { ...account, account_type: 'S' }; m.accounts = [stock];
            m.rows = [{ ...row(), account: stock, contract: { code: '2330', security_type: 'STK', exchange: 'TSE', target_code: null }, order: { ...row().order, account: stock, seqno: '000000', ordno: '00000' } } as AccountedTrade];
            await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true });
            expect(m.post).not.toHaveBeenCalled();
        });
    });
    it('keeps the local identity checks before any query', async () => {
        m.baseline = false; m.accounts = [{ ...account, signed: false }];
        await expect(cancelOrder('fixture')).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.post).not.toHaveBeenCalled();
    });
});
it('cancel beforeSend runs right before the HTTP send; throwing refuses it (not started)', async () => {
    const dispatch = vi.fn();
    m.post.mockImplementationOnce(async (_path, _body, opts) => { opts.beforeDispatch(); dispatch(); });
    await expect(cancelOrder('fixture', { beforeSend: () => { throw new Error('環境已切換'); } })).rejects.toMatchObject({ mutationNotStarted: true, message: '環境已切換' });
    expect(dispatch).not.toHaveBeenCalled();
});

it('cancelVerifiedOrder cancels exactly the supplied server row, never resolving through local rows', async () => {
    const { cancelVerifiedOrder } = await import('./shioaji');
    const stock = { ...account, account_type: 'S' }; m.accounts = [stock];
    // Local trading-state holds a stale row X that actually belongs to another order Y
    m.rows = [{ ...row(), account: stock, order: { ...row().order, id: 'X', seqno: 'seqY', ordno: 'ordY', account: stock } } as AccountedTrade];
    m.baseline = false; // would force the local re-resolution path in cancelOrder
    const ours = { ...row(), account: undefined, order: { ...row().order, id: 'X', seqno: 'seqOurs', ordno: 'ordOurs', custom_field: 'oabc00', account: stock } } as unknown as AccountedTrade;
    m.readback = () => [{ ...ours, status: { ...ours.status, status: 'Cancelled', cancel_quantity: 3, order_quantity: 0 } }];
    await cancelVerifiedOrder(ours, stock);
    expect(m.post.mock.calls[0]).toEqual(['/api/v1/order/cancel_order', { trade_id: 'X' }, expect.objectContaining({ beforeDispatch: expect.any(Function) })]);
    // no authoritative re-resolution by the stale row's seqno/ordno before the cancel
    expect(m.post.mock.calls.findIndex(c => c[0] === '/api/v1/order/trades')).toBeGreaterThan(0);
});

it('cancelVerifiedOrder: beforeSend refusal sends nothing', async () => {
    const dispatch = vi.fn();
    m.post.mockImplementationOnce(async (_path, _body, opts) => { opts.beforeDispatch(); dispatch(); });
    const { cancelVerifiedOrder } = await import('./shioaji');
    const stock = { ...account, account_type: 'S' }; m.accounts = [stock];
    await expect(cancelVerifiedOrder({ ...row(), order: { ...row().order, id: 'X' } }, stock, { beforeSend: () => { throw new Error('環境已切換'); } }))
        .rejects.toMatchObject({ mutationNotStarted: true, message: '環境已切換' });
    expect(dispatch).not.toHaveBeenCalled();
});

it('#563 重新對帳才發現共用 id 時不能繼續改單', async () => {
    m.baseline = false;
    m.rows[0]!.order.seqno = '';
    m.readback = () => [{ ...row(), order: { ...row().order, seqno: '000000' } }];
    await expect(updateOrderQty('fixture', 1)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('其他通路') });
    expect(m.post.mock.calls.map(c => c[0])).toEqual(['/api/v1/order/trades']);
});

it('#563 全平並取消只送一般單的刪單，兩筆共用 id 的同商品都算失敗，不送平倉', async () => {
    const { executeFlatten } = await import('./conditional/flatten');
    const { placeQuickOrder } = await import('./trade');
    const blocked = ['a0001', 'a0002'].map(ordno => ({ ...row(), order: { ...row().order, id: 'shared', seqno: '000000', ordno } }));
    m.post.mockImplementation(async (path, body) => {
        if (path.endsWith('/position_unit')) return [{ code: 'QEFI6', direction: 'Buy', quantity: 1 }];
        if (path.endsWith('/trades')) return body.refresh ? [row(), ...blocked] : m.readback!(body);
        return row();
    });
    const result = await executeFlatten({ type: 'all' }, { stopConditional: async () => ({ stopped: 0, failed: [] }) });
    expect(m.post.mock.calls.filter(([p]) => p.endsWith('/cancel_order')).map(([, b]) => b.trade_id)).toEqual(['fixture']);
    expect(result.cancelled).toBe(1);
    expect(result.cancelFailed.join()).toMatch(/未刪單 2 筆.*原下單通路/);
    expect(result.notSent.join()).toContain('未平倉');
    expect(placeQuickOrder).not.toHaveBeenCalled();
});

it.each(['Submitted', 'Filled'])('#563 其他通路委託（%s）只擋自己的商品：別的商品照平，結果提醒可能不完整，不多查詢', async status => {
    const { executeFlatten, ordersMayBePartial } = await import('./conditional/flatten');
    const { placeQuickOrder } = await import('./trade');
    const { flattenSummary } = await import('./conditional/runtime');
    vi.mocked(placeQuickOrder).mockClear();
    vi.mocked((await import('./contracts-cache')).ensureContract).mockResolvedValue({ code: 'QEFI6', security_type: 'FUT' } as never);
    const other = { ...row(), contract: { ...row().contract, code: 'MXFI6', target_code: null }, order: { ...row().order, id: 'shared', seqno: '000000', ordno: 'a0001' }, status: { ...row().status, status, deal_quantity: status === 'Filled' ? 3 : 0 } } as AccountedTrade;
    m.post.mockImplementation(async (path, body) => {
        if (path.endsWith('/position_unit')) return [{ code: 'QEFI6', direction: 'Buy', quantity: 1 }];
        if (path.endsWith('/trades')) return body.refresh ? [other] : m.readback!(body);
        return row();
    });
    const result = await executeFlatten({ type: 'all' }, { stopConditional: async () => ({ stopped: 0, failed: [] }), sleep: async () => undefined });
    expect(placeQuickOrder).toHaveBeenCalledTimes(1);
    expect(result.ordersMayBePartial).toBe(true);
    expect(flattenSummary(result)).toContain('其他通路的委託可能不完整，請到原下單通路核對');
    expect(m.post.mock.calls.filter(([p]) => p.endsWith('/trades'))).toHaveLength(1);
    const trades = [{ ...other, order: { ...other.order, account } }];
    expect(ordersMayBePartial(trades, { type: 'account', account: account as never })).toBe(true);
    expect(ordersMayBePartial(trades, { type: 'account', account: { ...account, account_id: 'x' } as never })).toBe(false);
    expect(ordersMayBePartial([row()], { type: 'all' })).toBe(false);
});

it('#563 直接傳入 id 清單也逐筆拒絕，兩筆不能互相搶鎖或被當成結果未知', async () => {
    const blocked = ['a0001', 'a0002'].map(ordno => ({ ...row(), order: { ...row().order, id: 'shared', seqno: '000000', ordno } }));
    m.rows.push(...blocked);
    const results = await cancelOrders(['shared', 'fixture', 'shared']);
    expect(results.map(r => r.status === 'rejected' ? r.reason.message : r.value.order.id)).toEqual([
        expect.stringContaining('原下單通路'), 'fixture', expect.stringContaining('原下單通路'),
    ]);
    expect(m.post.mock.calls.filter(([p]) => p.endsWith('/cancel_order')).map(([, b]) => b.trade_id)).toEqual(['fixture']);
});

it('after an unknown quantity change the order takes no other one until settled; cancel still goes out', async () => {
    const { settleQtyChange } = await import('./qty-change-guard');
    const sent = (path: string) => m.post.mock.calls.filter(c => c[0] === path).length;
    m.post.mockRejectedValueOnce(Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true }));
    await expect(updateOrderQty('fixture', 1)).rejects.toMatchObject({ mutationOutcomeUnknown: true });
    // the list still shows the old remainder: the same target would reduce twice
    await expect(updateOrderQty('fixture', 1)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('上一次改量') });
    expect(sent('/api/v1/order/update_qty')).toBe(1);
    await cancelOrder('fixture');
    expect(sent('/api/v1/order/cancel_order')).toBe(1);
    settleQtyChange({ kind: 'order', id: 'fixture', opType: 'UpdateQty' });
    await updateOrderQty('fixture', 1);
    expect(sent('/api/v1/order/update_qty')).toBe(2);
});
