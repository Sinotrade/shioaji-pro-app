// 手動平倉後持倉還沒確認的那一秒，期貨停損的口數（#568）。觸價引擎與持倉畫面都用真的，
// 只有券商連線是假的：成交 → 持倉查詢完成 → 委託回報 → 觸價 → 第二次查詢。
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeOrderEvent, type OrderEventReport } from './order-report';
import type { Account } from './types/portfolio';

const F1: Account = { account_type: 'F', broker_id: 'fixture', account_id: 'a', person_id: '', signed: true, username: '' };
const TMF = { code: 'TMFR1', target_code: 'TMFL6', security_type: 'FUT', exchange: 'TAIFEX', multiplier: 10 };
const m = vi.hoisted(() => ({
    order: new Set<(r: OrderEventReport) => void>(),
    tick: new Set<(t: { code: string; close: number; date?: string; time?: string }) => void>(),
    response: new Set<(v: unknown) => void>(),
    accounts: [] as Account[],
    beat: new Set<() => void>(),
    positions: vi.fn(), place: vi.fn(), notify: vi.fn(),
}));
vi.mock('./account-store', () => {
    const get = () => ({ accounts: m.accounts, loaded: true, selectedFutures: m.accounts[0] ?? null, selectedStock: null });
    return { useAccounts: get, getAccountState: get, refreshAccounts: vi.fn(), subscribeAccounts: () => () => undefined };
});
vi.mock('./runtime', () => ({ getApiBase: () => 'http://sim.invalid', isTauri: false }));
vi.mock('./boot', () => ({ subscribeTradeReports: async () => undefined }));
vi.mock('./trade-observations', () => ({ onTradeResponse: (cb: (v: unknown) => void) => { m.response.add(cb); return () => m.response.delete(cb); } }));
vi.mock('./contracts-cache', () => ({ ensureContract: async () => TMF, getCachedContract: () => TMF }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./shioaji', () => ({ fetchPositions: m.positions, fetchTrades: async () => [], fetchAccountBalance: async () => ({}), fetchMargin: async () => ({}),
    fetchTradeCacheHealth: async () => ({ state: 'Healthy', reasons: [] }) }));
vi.mock('./trade', () => ({ notify: m.notify, placeQuickOrder: m.place }));
vi.mock('./stream', () => ({ ensureStream: vi.fn(), getStreamStatus: () => 'live', isStreamOwner: () => false,
    onOrderEvent: (cb: (r: OrderEventReport) => void) => { m.order.add(cb); return () => m.order.delete(cb); },
    onAnyTick: (cb: (t: { code: string; close: number; date?: string; time?: string }) => void) => { m.tick.add(cb); return () => m.tick.delete(cb); },
    onOddLotTick: () => () => undefined, onAnyBidAsk: () => () => undefined, onStreamEvent: (type: string, cb: () => void) => { if (type === 'heartbeat') m.beat.add(cb); return () => m.beat.delete(cb); }, subscribeStatusStore: () => () => undefined }));
vi.mock('./protection-env', () => ({
    currentProtectionEnv: () => 'http://sim.invalid|simulation', refreshProtectionEnv: async () => undefined, onProtectionEnvChange: () => () => undefined,
    envBase: (env: string) => env.slice(0, env.lastIndexOf('|')), reportEnvMatches: () => true, watchProtectionEnv: () => undefined,
}));

const start = new Date('2026-12-22T10:00:00+08:00').getTime();
let root: ReactTestRenderer | undefined;
let store: typeof import('./trading-state');
let engine: typeof import('./trigger-engine');
let seq = 0;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const emit = (state: string, body: object) => act(async () => {
    const report = normalizeOrderEvent({ state, data: { [state]: body } })!;
    m.order.forEach(cb => cb(report));
    await vi.advanceTimersByTimeAsync(0);
});
const ids = { seqno: 'hand', ordno: 'hand' };
/** As a simulation reports it: the contract without full_code. */
const orderReport = (quantity: number, id = 'hand', action = 'Sell', oc = 'Cover', full = '') => emit('FuturesOrder', { event_id: `v1:FO:S:R:${++seq}`, operation: { op_type: 'New', op_code: '00', op_msg: '' },
    order: { id, seqno: id, ordno: id, account: F1, action, price: 0, quantity, order_type: 'IOC', price_type: 'MKT', oc_type: oc },
    status: { exchange_ts: Date.now() / 1000, order_quantity: quantity, cancel_quantity: 0, modified_price: 0 },
    contract: { code: full ? 'TMF' : 'TMFL6', full_code: full, security_type: 'FUT', exchange: 'TAIFEX' } });
const orderReply = (quantity: number) => act(async () => {
    const response = { account: F1, trade: { contract: { code: 'TMFL6', security_type: 'FUT', exchange: 'TAIFEX' },
        order: { id: 'hand', ...ids, account: F1, action: 'Sell', price: 0, quantity, order_type: 'IOC', price_type: 'MKT', octype: 'Cover' },
        status: { status: 'PendingSubmit', order_quantity: quantity, deal_quantity: 0, cancel_quantity: 0, deals: [] } } };
    m.response.forEach(cb => cb(response));
    await vi.advanceTimersByTimeAsync(0);
});
const deal = (quantity: number, id = 'hand', action = 'Sell', full = '') => emit('FuturesDeal', { event_id: `v1:FD:S:R:${++seq}`, trade_id: id, seqno: id, ordno: id, exchange_seq: `f${seq}`,
    broker_id: F1.broker_id, account_id: F1.account_id, action, code: full ? 'TMF' : 'TMFL6', full_code: full, price: 22950, quantity, ts: Date.now() / 1000 });
const tick = (close: number) => act(async () => { m.tick.forEach(cb => cb({ code: 'TMFR1', close })); await vi.advanceTimersByTimeAsync(0); });
/** A real tick: it says when it traded. */
const stamped = (close: number, at: string) => act(async () => {
    m.tick.forEach(cb => cb({ code: 'TMFR1', close, date: at.slice(0, 10), time: at.slice(11) }));
    await vi.advanceTimersByTimeAsync(0);
});
const rows = (quantity: number) => quantity ? [{ id: 1, code: 'TMFL6', direction: 'Buy', quantity, price: 23000, last_price: 23000, pnl: 0 }] : [];
const reasons = () => store.getTradingState().queries.positions.reasons;
const sent = () => m.place.mock.calls.map(c => c[3]);
const pending = () => engine.getTriggers().map(t => !!t.pending);

/** `held` lots long and confirmed, a stop of `quantity` lots at 22900. */
async function boot(held = 2, quantity = 2, at = start) {
    vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(at);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('BroadcastChannel', undefined); vi.stubGlobal('location', { search: '' });
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
    vi.stubGlobal('navigator', { locks: { request: (_n: string, a: unknown, b?: unknown) => {
        const cb = (typeof a === 'function' ? a : b) as (lock: object | null) => unknown;
        if (typeof a === 'function' || !(a as { ifAvailable?: boolean }).ifAvailable) return new Promise(() => undefined);
        const r = cb({}); return Promise.resolve(r instanceof Promise ? undefined : r); } } });
    m.order.clear(); m.tick.clear(); m.beat.clear(); m.response.clear(); m.accounts = [F1];
    m.notify.mockReset();
    m.place.mockReset().mockImplementation(async () => ({ order: { id: 'stop-1' }, status: { status: 'PendingSubmit' } }));
    m.positions.mockReset().mockImplementation(async (type: string) => type === 'F' ? rows(held) : []);
    store = await import('./trading-state');
    engine = await import('./trigger-engine');
    function Consumer() { store.useTradingState(); return null; }
    await act(async () => { root = create(createElement(Consumer)); });
    engine.startTriggerEngine();
    await wait(2000);
    await act(async () => { await store.refreshTradingState('positions'); });
    expect(store.getTradingState().positions).toEqual([expect.objectContaining({ code: 'TMFL6', quantity: held })]);
    expect(store.getTradingState().queries.positions.needsReconcile).toBe(false);
    await engine.addChartExit({ code: 'TMFR1', condition: 'below', price: 22900, action: 'Sell', quantity, kind: 'stop', octype: 'Cover' }, TMF as never);
    await tick(23000);
}
beforeEach(() => boot(), 60_000);
const close = async () => { await act(async () => { root?.unmount(); }); root = undefined; vi.clearAllTimers(); };
afterEach(async () => { await close(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a futures stop in the second after a manual close', () => {
    it('the deal still waits for its order: only what is left', async () => {
        await orderReport(1);
        await deal(1);
        await tick(22900);
        expect(sent()).toEqual([1]);
    });

    it('the position read finishes before the order data: never more than it shows', async () => {
        await deal(1);
        m.positions.mockImplementation(async (type: string) => type === 'F' ? rows(1) : []);
        await wait(260);
        await orderReport(1);
        await orderReply(1);
        expect(reasons()).toContain('snapshot-boundary');
        await tick(22900); // the read shows one fewer: that is this close, no wait
        expect(sent()).toEqual([1]);
    });

    it('all closed by hand: nothing goes out, and the second read ends the stop', async () => {
        await deal(2);
        m.positions.mockImplementation(async (type: string) => type === 'F' ? rows(0) : []);
        await wait(260);
        await orderReport(2);
        await orderReply(2);
        expect(reasons()).toContain('snapshot-boundary');
        await tick(22900);
        expect(sent()).toEqual([]);
        expect(engine.getTriggers()).toHaveLength(1);
        await wait(1000); // the second read
        expect(reasons()).toEqual([]);
        expect(sent()).toEqual([]);
        expect(engine.getTriggers()).toEqual([]);
    });

    it('all closed by hand and the reads fail: 待確認, never a reverse position', async () => {
        await orderReport(2);
        await deal(2);
        m.positions.mockRejectedValue(new Error('offline'));
        await tick(22900);
        await wait(5000);
        for (let i = 0; i < 10; i++) { await tick(22890); await wait(1000); }
        expect(sent()).toEqual([]);
        expect(engine.getTriggers().length === 0 || pending().every(Boolean)).toBe(true);
    });

    const read = (n: number | 'fail') => m.positions.mockImplementation(async (type: string) => {
        if (n === 'fail') throw new Error('offline');
        return type === 'F' ? rows(n) : [];
    });
    const refresh = () => act(async () => { await store.refreshTradingState('positions'); });
    const confirmed = () => expect(store.getTradingState().queries.positions.needsReconcile).toBe(false);

    it('every read finishes before the broker counts the close: it stays taken off, once, until a read shows it', async () => {
        await deal(1);
        await wait(260);
        await orderReport(1);
        await orderReply(1);
        await wait(1000);
        confirmed();
        expect(store.getTradingState().positions[0]!.quantity).toBe(2); // still the old quantity
        await tick(22900);
        expect(sent()).toEqual([1]);

        await close();
        await boot(3, 3);
        await orderReport(1, 'hand', 'Sell', 'Cover', 'TMFL6'); // with full_code: applied at once
        await deal(1, 'hand', 'Sell', 'TMFL6');
        expect(store.getTradingState().positions[0]!.quantity).toBe(2);
        await wait(2000);
        await refresh(); // the broker is behind: 3 again
        confirmed();
        read(2);
        await wait(2000);
        await refresh(); // now it shows the close: nothing more to take off
        await tick(22900);
        expect(sent()).toEqual([2]);
    });

    it('closed and bought back the same size: the holding is real, nothing is taken off', async () => {
        for (const read2 of [2, 0]) { // the snapshot counts both or none, or the close only
            await close();
            await boot();
            await orderReport(2, 'c', 'Sell', 'Cover', 'TMFL6');
            await deal(2, 'c', 'Sell', 'TMFL6');
            await orderReport(2, 'b', 'Buy', 'New', 'TMFL6');
            await deal(2, 'b', 'Buy', 'TMFL6');
            read(read2);
            await wait(2000);
            await refresh();
            read(2);
            await wait(2000);
            await refresh();
            confirmed();
            await tick(22900);
            expect(sent(), String(read2)).toEqual([2]);
        }
    });

    it('bought back where no report came: a read 10 s after the close is right', async () => {
        await orderReport(2, 'c', 'Sell', 'Cover', 'TMFL6');
        await deal(2, 'c', 'Sell', 'TMFL6');
        await wait(2000);
        await refresh();
        confirmed();
        const reads = m.positions.mock.calls.length;
        await wait(9000); // the App reads once more by itself
        expect(m.positions.mock.calls.length).toBe(reads + 1);
        await wait(60_000);
        expect(m.positions.mock.calls.length).toBe(reads + 1);
        await tick(22900);
        expect(sent()).toEqual([2]);
    });

    it('a read shows 0 and the order data never arrives: a first touch later ends the stop and says so', async () => {
        await deal(2);
        read(0);
        await wait(6000);
        expect(reasons()).toContain('metadata-missing');
        await tick(22900);
        await tick(23000); // also when the price moves back
        expect(engine.getTriggers()).toHaveLength(1);
        await wait(2000);
        expect(sent()).toEqual([]);
        expect(engine.getTriggers()).toEqual([]);
        expect(m.notify.mock.calls.map(([n]) => (n as { body: string }).body).join('\n')).toContain('沒有可平倉的部位');
    });

    it('closes counted out of order: never the quantity the read shows', async () => {
        for (const [shown, goes] of [[3, [2]], [1, []]] as const) { // the second only; nothing explains 1
            await close();
            await boot(5, 5);
            await orderReport(1, 'a');
            await deal(1, 'a');
            await orderReport(2, 'b');
            await deal(2, 'b');
            read(shown);
            await wait(1000);
            expect(store.getTradingState().positions[0]!.quantity).toBe(shown);
            await tick(22900);
            await wait(2500);
            expect(sent(), String(shown)).toEqual(goes);
            if (!goes.length) expect(pending()).toEqual([true]);
        }
    });

    it('an older unsettled close keeps counting when a newer one comes, with every read failing', async () => {
        await close();
        await boot(3, 3);
        read('fail');
        await orderReport(1, 'a');
        await deal(1, 'a');
        await wait(6000);
        await orderReport(1, 'b');
        await deal(1, 'b');
        await tick(22900);
        await wait(2000);
        expect(sent()).toEqual([1]);
    });

    it('a close without its order report and a failed read: taken off when the 2 s end', async () => {
        read('fail');
        await deal(1);
        await wait(300);
        await tick(22900);
        expect(sent()).toEqual([]);
        await wait(2000);
        expect(sent()).toEqual([1]);
    });

    // the position answers `ms` after each query, with what is held when it was asked
    const slowRead = (held: () => number, ms: number) => m.positions.mockImplementation(async (type: string) => {
        const answer = type === 'F' ? rows(held()) : [];
        await new Promise(done => setTimeout(done, ms));
        return answer;
    });

    it('one closed and shown, the last one closed and touched right after: nothing goes out', async () => {
        for (const reports of [true, false]) for (const after of [0, 60, 200]) {
            await close();
            await boot();
            const label = `reports=${reports} after=${after}`;
            let held = 2;
            slowRead(() => held, 400);
            if (reports) await orderReport(1, 'a');
            await deal(1, 'a');
            held = 1;
            for (let i = 0; i < 8; i++) await wait(100);
            expect(store.getTradingState().positions[0]!.quantity, label).toBe(1);
            if (reports) await orderReport(1, 'b');
            await deal(1, 'b');
            await wait(after);
            await tick(22900);
            expect(sent(), label).toEqual([]);
            held = 0;
            for (let i = 0; i < 12; i++) { await wait(250); await tick(22890); }
            expect(sent(), label).toEqual([]);
        }
    });

    it('the last one closed while the position is being read: waits for the position', async () => {
        let held = 2;
        slowRead(() => held, 400);
        await orderReport(1, 'a');
        await deal(1, 'a');
        held = 1;
        await wait(300); // the read has started
        await orderReport(1, 'b');
        await deal(1, 'b');
        held = 0;
        await wait(400);
        expect(store.getTradingState().positions[0]!.quantity).toBe(1);
        await tick(22900);
        expect(sent()).toEqual([]);
        for (let i = 0; i < 12; i++) { await wait(250); await tick(22890); }
        expect(sent()).toEqual([]);
    });

    it('the last one closed during a read and no read answers in time: 待確認, never the old count', async () => {
        let held = 2;
        slowRead(() => held, 400);
        await orderReport(1, 'a');
        await deal(1, 'a');
        held = 1;
        await wait(300);
        await orderReport(1, 'b');
        await deal(1, 'b');
        held = 0;
        slowRead(() => held, 10_000);
        await wait(400);
        for (let i = 0; i < 12; i++) { await tick(22900); await wait(250); }
        expect(sent()).toEqual([]);
        expect(pending()).toEqual([true]);
    });

    it('one closed, no order report and the reads fail: only the lot that is certainly left', async () => {
        m.positions.mockRejectedValue(new Error('offline'));
        await deal(1);
        for (let i = 0; i < 10; i++) { await tick(22900); await wait(250); }
        expect(sent()).toEqual([1]);
    });

    it('one closed without its order report, touched for one tick: goes out at the first read that shows it', async () => {
        for (const after of [60, 250, 700]) {
            await close();
            await boot();
            await wait(1600);
            const from = Date.now(); // the broker shows the close 0.3 s later, a read takes 0.1 s
            slowRead(() => Date.now() - from < 300 ? 2 : 1, 100);
            await deal(1);
            await wait(after);
            await tick(22900);
            await tick(23000);
            let ms = 0;
            while (!sent().length && ms < 3000) { await wait(50); ms += 50; }
            expect(sent(), String(after)).toEqual([1]);
            expect(ms, String(after)).toBeLessThanOrEqual(700);
        }
    });

    // [touched, the next session's first trade], Taipei time
    for (const [name, touched, opens] of [
        ['day', '2026-12-22T13:44:59.500', '2026-12-22T15:00:00.100'],
        ['night', '2026-12-23T04:59:59.500', '2026-12-23T08:45:00.100'],
    ] as const) for (const answers of [true, false]) {
        it(`touched just before the ${name} session closes, the position ${answers ? 'answers after it' : 'never answers'}: not sent, armed for the next session`, async () => {
            await close();
            await boot(2, 2, new Date(`${touched}+08:00`).getTime() - 2000); // boot takes 2 s
            if (answers) slowRead(() => 1, 1200);
            else m.positions.mockRejectedValue(new Error('offline'));
            await deal(1);
            await stamped(22900, touched);
            await wait(6000);
            expect(sent()).toEqual([]);
            expect(pending()).toEqual([false]);
            expect(engine.getTriggers()[0]!.history?.at(-1)?.text).toBe('已收盤，沒有送出，繼續盯價');

            await orderReport(1);
            await orderReply(1);
            m.positions.mockImplementation(async (type: string) => type === 'F' ? rows(1) : []);
            await act(async () => { await store.refreshTradingState('positions'); });
            // connected all the time: no 待確認 for a lost connection
            for (const end = new Date(`${opens}+08:00`).getTime(); Date.now() < end;) {
                vi.setSystemTime(Math.min(end, Date.now() + 20_000));
                m.beat.forEach(cb => cb());
            }
            await stamped(22880, opens);
            await wait(3000);
            await stamped(22870, opens);
            expect(sent()).toEqual([1]);
        });
    }

    it('a close already applied, then replaced by a read that does not count it: never the old count', async () => {
        await wait(1600);
        await orderReport(1);
        await orderReply(1);
        slowRead(() => 2, 400);
        await act(async () => { void store.refreshTradingState('positions'); await vi.advanceTimersByTimeAsync(100); });
        await deal(1);
        expect(store.getTradingState().positions[0]!.quantity).toBe(1);
        slowRead(() => 1, 400);
        await wait(310);
        expect(store.getTradingState().positions[0]!.quantity).toBe(2);
        await tick(22900);
        for (let i = 0; i < 12; i++) await wait(250);
        expect(sent()).toEqual([1]);
    });

    it('one closed and shown before the order data: the stop does not wait', async () => {
        await deal(1);
        read(1);
        await wait(260);
        await orderReport(1);
        await tick(22900);
        expect(sent()).toEqual([1]);
    });

    it('all closed, touched, and the price moves back: the stop ends and says so', async () => {
        await wait(1600);
        slowRead(() => 0, 200);
        await orderReport(2);
        await deal(2);
        await tick(22900);
        await tick(23000);
        expect(engine.getTriggers()).toHaveLength(1);
        await orderReply(2);
        for (let i = 0; i < 12; i++) await wait(250);
        expect(sent()).toEqual([]);
        expect(engine.getTriggers()).toEqual([]);
        expect(m.notify.mock.calls.map(([n]) => (n as { body: string }).body).join('\n')).toContain('沒有可平倉的部位');
    });
});

describe('a 待確認 futures bracket exit while the position reads still answer nothing', () => {
    it('the card never says gone, and 立即送出 sends the full quantity as a Cover', async () => {
        await act(async () => { await engine.removeTrigger(engine.getTriggers()[0]!.id); });
        m.positions.mockImplementation(async () => []);
        await orderReport(2, 'entry', 'Buy', 'New');
        await deal(2, 'entry', 'Buy');
        await wait(20_000);
        for (let i = 0; i < 3; i++) { await act(async () => { await store.refreshTradingState('positions'); }); await wait(6000); }
        engine.armBracketGroup({ group: 'g', bracketId: 'plan', env: 'http://sim.invalid|simulation', account: { account_type: 'F', broker_id: 'fixture', account_id: 'a' },
            code: 'TMFR1', orderCode: 'TMFL6', entryAction: 'Buy', octype: 'Cover', stopPrice: 22900, takePrice: null, quantity: 2, restore: true } as never);
        await tick(22890);
        const t = engine.getTriggers()[0]!;
        expect(t.pending).toBeTruthy();
        expect(engine.pendingPosition(t)).not.toBe('gone');
        await act(async () => { await engine.resolvePendingTrigger(t.id, 'send'); await vi.advanceTimersByTimeAsync(0); });
        expect(sent()).toEqual([2]);
        expect(m.place.mock.calls[0]![4]).toMatchObject({ ocType: 'Cover' });
    });
});
