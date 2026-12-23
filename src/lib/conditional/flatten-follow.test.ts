// src/lib/conditional/flatten-follow.test.ts — a 需要你處理 row of 全平並取消
// follows its own closing orders: sent 13:25–13:30 they fill at 13:30, and the
// row said 未平倉 with 再平倉 long after (simulation 2026-12-23).

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FlattenClose, FlattenOrder } from './flatten';

const S = { account_type: 'S' as const, broker_id: 'b', account_id: 's' };
const ENV = 'srv|simulation';
const m = vi.hoisted(() => ({ env: 'srv|simulation', trades: [] as unknown[], listeners: new Set<() => void>(), read: vi.fn() }));
vi.mock('../protection-env', () => ({ currentProtectionEnv: () => m.env }));
vi.mock('../trading-state', () => ({ getTradingState: () => ({ trades: m.trades }),
    subscribeTradingState: (l: () => void) => { m.listeners.add(l); return () => m.listeners.delete(l); } }));
vi.mock('../bracket-reports', () => ({ refreshProtectionTrades: m.read }));

const { followFlattenCloses } = await import('./flatten-follow');
const { recordFlattenLeftovers, getFlattenLeftovers, isCloseWaiting, currentRemaining, __resetFlattenLeftoversForTest } = await import('./flatten-leftovers');
const { projectRows } = await import('./rows');

const held = (code: string, quantity: number): FlattenOrder => ({ account: S, code, action: 'Sell', quantity, market: 'stock' });
const close = (code: string, quantity: number, over: Partial<FlattenClose> = {}): FlattenClose =>
    ({ ...held(code, quantity), orders: [{ id: `o-${code}`, unit: 1000 }], rests: true, auction: true, ...over });
const row = (code: string, quantity: number, dealt: number, status: string, over: Record<string, unknown> = {}) => ({
    contract: { code, security_type: 'STK' },
    order: { id: `o-${code}`, action: 'Sell', quantity, order_lot: 'Common', ordno: 'A0001', account: S },
    status: { status, status_code: '00', deal_quantity: dealt, cancel_quantity: status === 'Cancelled' ? quantity - dealt : 0,
        deals: dealt ? [{ seq: '1', quantity: dealt, price: 1, ts: 1 }] : [], ...over },
});
const record = async (closes: FlattenClose[], remaining: Parameters<typeof recordFlattenLeftovers>[1]) => {
    recordFlattenLeftovers(closes, remaining, ENV, Date.now(), [], closes);
    followFlattenCloses();
    await vi.advanceTimersByTimeAsync(0);
};
const report = (...trades: unknown[]) => { m.trades = trades; m.listeners.forEach(l => l()); };
const view = () => projectRows({ triggers: [], brackets: [], exits: [], ended: [], pendingConfirm: [], feedMissing: [], executing: true,
    envNow: m.env, streamLive: true, now: Date.now(), leftovers: getFlattenLeftovers() }).rows;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T13:27:16+08:00'));
    __resetFlattenLeftoversForTest();
    m.env = ENV;
    m.trades = [];
    m.read.mockReset().mockRejectedValue(new Error('timeout'));
});
afterEach(() => { vi.useRealTimers(); });

it('waiting for the 13:30 match: says so, and 再平倉 is not offered', async () => {
    await record([close('1216', 2000)], [held('1216', 2000)]);
    report(row('1216', 2, 0, 'Submitted'));
    const [r] = view();
    expect(r!.status.text).toContain('等 13:30 收盤撮合');
    expect(r!.status.text).not.toContain('未平倉（');
    expect(r!.actions).toMatchObject({ retry: false, acknowledge: true });
    expect(isCloseWaiting(held('1216', 2000), ENV)).toBe(true);
});

it('filled at 13:30: the row goes by itself, also from the open result', async () => {
    await record([close('1216', 2000)], [held('1216', 2000)]);
    vi.setSystemTime(new Date('2026-12-23T13:30:01+08:00'));
    report(row('1216', 2, 2, 'Filled'));
    expect(getFlattenLeftovers()).toEqual([]);
    expect(currentRemaining([held('1216', 2000)], ENV)).toEqual([]);
});

it('filled in part, the rest ended: the real rest, with 再平倉 again', async () => {
    await record([close('1216', 3000)], [held('1216', 3000)]);
    report(row('1216', 3, 1, 'Submitted')); // still working: nothing is decided
    expect(getFlattenLeftovers()[0]!.order.quantity).toBe(3000);
    expect(view()[0]!.actions.retry).toBe(false);
    report(row('1216', 3, 1, 'Cancelled'));
    expect(getFlattenLeftovers()[0]!.order.quantity).toBe(2000);
    expect(view()[0]!.actions.retry).toBe(true);
    expect(currentRemaining([held('1216', 3000)], ENV)).toEqual([expect.objectContaining({ quantity: 2000 })]);
});

it('whole lots and the odd remainder: only when both orders ended', async () => {
    await record([close('1216', 1200, { orders: [{ id: 'o-1216', unit: 1000 }, { id: 'odd', unit: 1 }] })], [held('1216', 1200)]);
    const odd = (dealt: number, status: string) => { const r = row('1216', 200, dealt, status); return { ...r, order: { ...r.order, id: 'odd', order_lot: 'IntradayOdd' } }; };
    report(row('1216', 1, 1, 'Filled'), odd(0, 'Submitted'));
    expect(view()[0]!.actions.retry).toBe(false);
    report(row('1216', 1, 1, 'Filled'), odd(150, 'Cancelled'));
    expect(getFlattenLeftovers()[0]!.order.quantity).toBe(50);
});

it('a missed report: the order list is read after 13:30, a failed or empty read removes nothing', async () => {
    m.read.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce([]).mockResolvedValue([row('1216', 2, 2, 'Filled')]);
    await record([close('1216', 2000)], [held('1216', 2000)]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(m.read).not.toHaveBeenCalled(); // 13:29
    await vi.advanceTimersByTimeAsync(60_000); // first read failed
    expect(m.read).toHaveBeenCalledTimes(1);
    expect(getFlattenLeftovers()).toHaveLength(1);
    expect(view()[0]!.status.text).toContain('還沒查到');
    expect(view()[0]!.actions.retry).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000); // empty
    expect(m.read).toHaveBeenCalledTimes(2);
    expect(getFlattenLeftovers()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(getFlattenLeftovers()).toEqual([]);
    const calls = m.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(m.read).toHaveBeenCalledTimes(calls); // no polling
});

it('an empty position read while the order still rests does not hide it', async () => {
    await record([close('1216', 2000)], []);
    expect(view()[0]!.status.text).toContain('等 13:30 收盤撮合');
});

it('another mode or account, an order of another product and a send without a result settle nothing', async () => {
    await record([close('1216', 2000)], [held('1216', 2000)]);
    const done = row('1216', 2, 2, 'Filled');
    m.env = 'srv|production';
    report(done);
    m.env = ENV;
    report({ ...done, order: { ...done.order, account: { ...S, account_id: 'other' } } });
    report({ ...done, contract: { code: '2317', security_type: 'STK' } });
    report(row('1216', 2, 0, 'Failed', { status_code: '74010', msg: '處理中, 請再確認委託狀態' }));
    expect(getFlattenLeftovers()[0]!.order.quantity).toBe(2000);
    expect(isCloseWaiting(held('1216', 2000), ENV)).toBe(true);
});

it('shares in doubt when it was sent: never removed, to be checked', async () => {
    await record([close('1216', 2000, { doubt: true })], [{ ...held('1216', 1000), unconfirmed: true }]);
    report(row('1216', 2, 2, 'Filled'));
    expect(getFlattenLeftovers()).toHaveLength(1);
    expect(view()[0]!.status.text).toContain('請到持倉核對');
});

it('an IOC close is not waited for: 再平倉 stays, and its result sets the rest', async () => {
    await record([close('1216', 3000, { rests: false, auction: false })], [held('1216', 3000)]);
    expect(view()[0]!.actions.retry).toBe(true);
    report(row('1216', 3, 1, 'Cancelled'));
    expect(getFlattenLeftovers()[0]!.order.quantity).toBe(2000);
});

// ---- review of 9a633533 ----

it.each([
    ['part of the fill is already in it', held('1216', 1000)],
    ['the other side', { ...held('1216', 2000), action: 'Buy' as const }],
    ['not read', { ...held('1216', 2000), unconfirmed: true }],
])('S1 the position read back is not the whole close (%s): kept, to be checked', async (_why, back) => {
    for (const over of [{}, { rests: false, auction: false }]) {
        __resetFlattenLeftoversForTest();
        m.trades = [];
        await record([close('1216', 2000, over)], [back]);
        report(row('1216', 2, 2, 'Filled'));
        expect(view()[0]!.status.text).toContain('請到持倉核對');
        expect(view()[0]!.actions.retry).toBe(true);
    }
});

it('S1 the read-back shows what the order left: that is the rest', async () => {
    await record([close('1216', 8000, { rests: false, auction: false })], [held('1216', 7000)]);
    report(row('1216', 8, 1, 'Cancelled'));
    expect(getFlattenLeftovers()[0]!.order).toMatchObject({ quantity: 7000 });
    expect(view()[0]!.status.text).toContain('仍有 7 張 未平倉');
});

it('S1 futures too', async () => {
    const F = { account_type: 'F' as const, broker_id: 'b', account_id: 'f' };
    const o = { account: F, code: 'TXFJ6', action: 'Sell' as const, quantity: 2, market: 'futures' as const };
    recordFlattenLeftovers([o], [{ ...o, quantity: 1 }], ENV, Date.now(), [], [{ ...o, orders: [{ id: 'f1', unit: 1 }], rests: false, auction: false }]);
    followFlattenCloses();
    await vi.advanceTimersByTimeAsync(0);
    report({ ...row('TXFJ6', 2, 2, 'Filled'), order: { id: 'f1', action: 'Sell', quantity: 2, account: F } });
    expect(view()[0]!.status.text).toContain('請到持倉核對');
});

it('S2 never listed as ended after 13:30: the wait ends after the last read, with the real rest', async () => {
    m.read.mockResolvedValue([row('1216', 3, 1, 'PartFilled')]);
    await record([close('1216', 3000)], [held('1216', 3000)]);
    vi.setSystemTime(new Date('2026-12-23T13:27:16+08:00'));
    await vi.advanceTimersByTimeAsync(5 * 60_000); // 13:32
    expect(view()[0]!.actions.retry).toBe(false);
    await vi.advanceTimersByTimeAsync(5 * 60_000); // 13:37
    expect(view()[0]!.status.text).toContain('仍有 2 張 未平倉');
    expect(view()[0]!.actions.retry).toBe(true);
    expect(isCloseWaiting(held('1216', 3000), ENV)).toBe(false);
    report(row('1216', 3, 3, 'Filled')); // known after all
    expect(getFlattenLeftovers()).toEqual([]);
});

it('S2 every read fails, or the mode was changed: to be checked, 再平倉 again', async () => {
    for (const env of [ENV, 'srv|production']) {
        vi.setSystemTime(new Date('2026-12-23T13:27:16+08:00'));
        __resetFlattenLeftoversForTest();
        m.env = ENV;
        await record([close('1216', 3000)], [held('1216', 3000)]);
        m.env = env;
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        m.env = ENV;
        expect(view()[0]!.status.text).toContain('請到持倉核對');
        expect(view()[0]!.actions.retry).toBe(true);
    }
});

it('S2 a computer asleep over the close: no wait on the next trading day', async () => {
    await record([close('1216', 3000)], [held('1216', 3000)]);
    vi.setSystemTime(new Date('2026-12-24T09:00:00+08:00')); // no timer ran yet
    expect(view()[0]!.actions.retry).toBe(true);
    expect(isCloseWaiting(held('1216', 3000), ENV)).toBe(false);
});

it('a limit that rests outside the closing auction waits while it is listed as working, not when it was never found', async () => {
    vi.setSystemTime(new Date('2026-12-23T10:00:00+08:00'));
    m.read.mockResolvedValue([row('1216', 3, 0, 'Submitted')]);
    await record([close('1216', 3000, { auction: false })], [held('1216', 3000)]);
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(view()[0]!.actions.retry).toBe(false);
    vi.setSystemTime(new Date('2026-12-23T10:00:00+08:00'));
    __resetFlattenLeftoversForTest();
    m.read.mockReset().mockResolvedValue([]);
    await record([close('1216', 3000, { auction: false })], [held('1216', 3000)]);
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(view()[0]!.actions.retry).toBe(true);
});
