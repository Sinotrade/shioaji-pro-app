// src/lib/conditional/flatten.test.ts — 全平並取消 (#226): recomputed from
// fresh positions, closes exactly what is held, never reverses. All broker
// I/O is mocked: no order is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeOrderEvent, type OrderEventReport } from '../order-report';
import type { AccountedPosition, Account } from '../types/portfolio';

const F: Account = { account_type: 'F', broker_id: 'bf', account_id: 'f1', person_id: '', signed: true, username: '' };
const S: Account = { account_type: 'S', broker_id: 'bs', account_id: 's1', person_id: '', signed: true, username: '' };

const m = vi.hoisted(() => ({
    trades: vi.fn(),
    positions: vi.fn(),
    cancel: vi.fn(),
    place: vi.fn(),
    order: [] as string[],
    same: true,
    accounts: null as unknown[] | null,
    contract: null as Promise<never> | null,
    listeners: new Set<(e: OrderEventReport) => void>(),
    before: vi.fn(),
    cancelOpts: null as unknown,
    tradesOpts: null as unknown,
    /** what the contract lookup answers now for 2330 (null: it fails) */
    fresh: null as Record<string, unknown> | null,
    cached: {} as Record<string, unknown>,
    warrants: [] as unknown[],
    snapshots: [] as unknown[],
}));
vi.mock('../stream', () => ({ onOrderEvent: (f: (e: OrderEventReport) => void) => { m.listeners.add(f); return () => m.listeners.delete(f); } }));
vi.mock('../server-info-store', () => ({ captureServerMode: () => () => m.same }));
vi.mock('../account-store', () => ({ getAccountState: () => ({ accounts: m.accounts ?? [F, S] }) }));
vi.mock('../account-tradable', () => ({ canTrade: (a: { signed: boolean }) => a.signed }));
vi.mock('../account-query', () => ({ createAccountQuery: () => ({ read: (_t: string, a: Account, f: (a: Account) => unknown) => f(a) }) }));
vi.mock('../contracts-cache', () => ({ getCachedContract: (code: string) => ({ security_type: code === '2330' ? 'STK' : 'FUT' }), ensureContract: async (code: string) => m.contract ? await m.contract : code === '2330'
    ? { code, security_type: 'STK', ...m.cached } : { code, security_type: 'FUT', target_code: code } }));
vi.mock('../shioaji', () => ({
    fetchSnapshots: async () => m.snapshots,
    fetchWarrants: async (u: string, f: { code?: string }) => { m.order.push(`warrants:${u}:${f.code}`); return m.warrants; },
    resolveContract: async (code: string, security_type: string) => { m.order.push(`contract:${code}`); if (!m.fresh) throw new Error('timeout'); return { code, security_type, ...m.fresh, ...(m.cached.security_type ? m.cached : {}) }; },
    fetchTrades: (t: string, a: Account, o: unknown) => { m.tradesOpts = o; m.order.push(`trades:${a.account_id}`); return m.trades(a); },
    fetchPositions: (t: string, a: Account) => { m.order.push(`positions:${a.account_id}`); return m.positions(a); },
    cancelVerifiedOrder: (row: { order: { id: string } }, _a: Account, opts: { beforeSend(): void }) => { m.cancelOpts = opts; m.before(); opts.beforeSend(); m.order.push(`cancel:${row.order.id}`); return m.cancel([row.order.id]).then((r: { status: string; value?: unknown; reason?: unknown }[]) => r[0]!.status === 'fulfilled' ? r[0]!.value : Promise.reject(r[0]!.reason)); },
}));
vi.mock('../trade', () => ({ placeQuickOrder: (...a: unknown[]) => { m.order.push(`place:${(a[0] as { code: string }).code}`); return m.place(...a); } }));

const { planFlatten, executeFlatten, loadFlattenPreview, quantityText, closeHowText } = await import('./flatten');
const noWait = async () => undefined;

const pos = (over: Partial<AccountedPosition> & Record<string, unknown>): AccountedPosition =>
    ({ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2, price: 1, last_price: 1, pnl: 0, account: F, ...over }) as AccountedPosition;
const working = (id: string, code: string, account: Account) => ({ contract: { code, target_code: code }, order: { id, account, quantity: 1 },
    status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0, deals: [] } });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-08T02:00:00Z')); // Thu 10:00 Taipei: continuous trading
    m.same = true;
    m.accounts = m.contract = null;
    m.before.mockReset();
    m.fresh = { limit_up: 1100, limit_down: 900, reference: 1000 };
    // the App's copy: from yesterday
    m.cached = { limit_up: 990, limit_down: 810, reference: 900, update_date: '2026-10-07' };
    m.order = []; m.snapshots = [];
    for (const f of [m.trades, m.positions, m.cancel, m.place]) f.mockReset();
    m.trades.mockResolvedValue([]);
    m.positions.mockResolvedValue([]);
    m.place.mockResolvedValue({ order: { id: 'x' }, status: { status: 'PendingSubmit' } });
});

afterEach(() => { vi.useRealTimers(); });

describe('planFlatten', () => {
    it('closes exactly what is held, on the opposite side; never more, never a reversal', () => {
        const plan = planFlatten([pos({}), pos({ code: 'MXFJ6', direction: 'Sell', quantity: 3 }), pos({ code: 'TXFJ6', quantity: 1 })], { type: 'all' });
        expect(plan.orders).toEqual([
            { account: { account_type: 'F', broker_id: 'bf', account_id: 'f1' }, code: 'TXFJ6', action: 'Sell', quantity: 3, market: 'futures' },
            { account: { account_type: 'F', broker_id: 'bf', account_id: 'f1' }, code: 'MXFJ6', action: 'Buy', quantity: 3, market: 'futures' },
        ]);
    });

    it('no position → no order; credit stock positions and both-sided holdings are left to the user', () => {
        expect(planFlatten([], { type: 'all' }).orders).toEqual([]);
        const plan = planFlatten([pos({ code: '2330', account: S, quantity: 1000, cond: 'MarginTrading' }),
            pos({ code: 'MXFJ6' }), pos({ code: 'MXFJ6', direction: 'Sell' })], { type: 'all' });
        expect(plan.orders).toEqual([]);
        expect(plan.skipped.map(s => s.code)).toEqual(['2330', 'MXFJ6']);
    });

    it('scope: this product / this account', () => {
        const rows = [pos({}), pos({ code: '2330', account: S, quantity: 1500, cond: 'Cash' })];
        expect(planFlatten(rows, { type: 'code', codes: ['TXFJ6'], account: null }).orders.map(o => o.code)).toEqual(['TXFJ6']);
        expect(planFlatten(rows, { type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } }).orders)
            .toEqual([{ account: { account_type: 'S', broker_id: 'bs', account_id: 's1' }, code: '2330', action: 'Sell', quantity: 1500, market: 'stock' }]);
    });
});

describe('executeFlatten', () => {
    const stopConditional = vi.fn(async () => ({ stopped: 2, failed: [] as string[] }));

    it('stops conditionals, cancels, then re-reads positions (fills during the cancel count) and closes with MKP + Cover', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        // the cancel raced a fill: 3 lots now, not the 2 shown before
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 3 }] : []);
        const r = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null }, { sleep: noWait, stopConditional });
        expect(stopConditional).toHaveBeenCalledTimes(1);
        expect(m.order.indexOf('cancel:w1')).toBeLessThan(m.order.indexOf('positions:f1'));
        expect(m.place).toHaveBeenCalledTimes(1);
        const [, action, price, qty, opts] = m.place.mock.calls[0]!;
        expect([action, price, qty, opts.ocType, opts.futuresPriceType, opts.account.account_id]).toEqual(['Sell', null, 3, 'Cover', 'MKP', 'f1']);
        expect(r).toMatchObject({ stopped: 2, cancelled: 1, sent: [{ code: 'TXFJ6', action: 'Sell', quantity: 3 }] });
    });

    it('#571 the market closed on the way: nothing more is cancelled or closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        m.positions.mockResolvedValue([{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }]);
        const scope = { type: 'code' as const, codes: ['TXFJ6'], account: null };
        const none = await executeFlatten(scope, { sleep: noWait, stopConditional, closed: () => true });
        expect(m.order.some(o => o.startsWith('cancel') || o.startsWith('place'))).toBe(false);
        expect(none.notSent.join()).toContain('已過收盤');
        // closed while the positions were read
        const r = await executeFlatten(scope, { sleep: noWait, stopConditional, closed: () => m.order.includes('positions:f1') });
        expect(m.order).toContain('cancel:w1');
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已過收盤');
    });

    it('#571 a product whose last close has an unknown outcome is left alone; the others are closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F), working('w2', 'MXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 },
            { id: 2, code: 'MXFJ6', direction: 'Buy', quantity: 1 }] : []);
        m.place.mockRejectedValueOnce(new Error('timeout'));
        const first = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null }, { sleep: noWait, stopConditional });
        expect(first.unsettled).toMatchObject([{ code: 'TXFJ6', account: { account_id: 'f1' } }]);
        m.order = [];
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional,
            unsettled: (a, code) => first.unsettled!.some(u => u.code === code && u.account.account_id === a.account_id) });
        expect(m.order.filter(o => o.startsWith('cancel') || o.startsWith('place'))).toEqual(['cancel:w2', 'place:MXFJ6']);
        expect(r.notSent.join()).toContain('前一張平倉的委託結果不明');
    });

    it('the hold shared with the background engine lost: nothing more is cancelled or closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }] : []);
        // still held for the cancels, lost before the close
        const owned = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
        const r = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null }, { sleep: noWait, stopConditional, stillOwned: owned });
        expect(m.order).toContain('cancel:w1');
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('執行權已失效');
        // lost before the cancels: nothing at all
        m.order = [];
        const none = await executeFlatten({ type: 'code', codes: ['TXFJ6'], account: null },
            { sleep: noWait, stopConditional, stillOwned: async () => false });
        expect(m.order.some(o => o.startsWith('cancel') || o.startsWith('place'))).toBe(false);
        expect(none.notSent.join()).toContain('執行權已失效');
    });

    it('a product whose cancel is not confirmed is not closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'rejected', reason: new Error('CANCEL_UNCONFIRMED') }]);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('刪單未確認，未平倉');
    });

    it('a failed position read sends nothing for that account; flat accounts send nothing', async () => {
        m.positions.mockImplementation(async (a: Account) => { if (a === F) throw new Error('timeout'); return []; });
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('持倉查詢失敗');
    });

    it('stocks: whole lots at market, the odd remainder as an odd-lot limit at the price limit', async () => {
        m.positions.mockImplementation(async (a: Account) => a === S ? [{ id: 1, code: '2330', direction: 'Buy', quantity: 2300, cond: 'Cash' }] : []);
        await executeFlatten({ type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } }, { sleep: noWait, stopConditional });
        expect(m.place.mock.calls.map(c => [c[1], c[2], c[3], (c[4] as { orderLot?: string }).orderLot])).toEqual([
            ['Sell', null, 2, undefined], ['Sell', 900, 300, 'IntradayOdd']]);
    });

    it('stocks in the closing call auction (from 13:25 no market / IOC order is taken): whole lots as a limit at the price limit', async () => {
        const S_SCOPE = { type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } } as const;
        const hold = (direction: string, quantity: number) => m.positions.mockImplementation(async (a: Account) => a === S ? [{ id: 1, code: '2330', direction, quantity, cond: 'Cash' }] : []);
        const sent = () => m.place.mock.calls.map(c => [c[1], c[2], c[3], (c[4] as { orderLot?: string }).orderLot]);
        const run = async (utc: string) => {
            vi.setSystemTime(new Date(utc));
            m.place.mockClear();
            await executeFlatten(S_SCOPE, { sleep: noWait, stopConditional });
            return sent();
        };
        hold('Buy', 2300);
        expect(await run('2026-10-08T05:25:00Z')).toEqual([['Sell', 900, 2, undefined], ['Sell', 900, 300, 'IntradayOdd']]);
        expect(await run('2026-10-08T05:29:59Z')).toEqual([['Sell', 900, 2, undefined], ['Sell', 900, 300, 'IntradayOdd']]);
        // moments before: a market order could arrive too late
        expect((await run('2026-10-08T05:24:55Z'))[0]).toEqual(['Sell', 900, 2, undefined]);
        expect((await run('2026-10-08T05:24:00Z'))[0]).toEqual(['Sell', null, 2, undefined]);
        hold('Sell', 1000);
        expect(await run('2026-10-08T05:26:00Z')).toEqual([['Buy', 1100, 1, undefined]]);
    });

    // the limits are read now: the App's copy can be yesterday's (a Mac asleep overnight)
    const sell = async (utc: string, quantity: number, row: Record<string, unknown> = {}) => {
        vi.setSystemTime(new Date(utc));
        m.positions.mockImplementation(async (a: Account) => a === S ? [{ id: 1, code: '2330', direction: 'Buy', quantity, cond: 'Cash', last_price: 980, ...row }] : []);
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        return { r, prices: m.place.mock.calls.map(c => [c[1], c[2], c[3]]) };
    };
    const AUCTION = '2026-10-08T05:26:00Z';
    const LEAD = '2026-10-08T05:24:55Z';
    const NO_BAND = { limit_up: 99999.95, limit_down: 0.01, reference: 1000 };

    it('without the price limits: nothing is sent in the auction; moments before it, still at market', async () => {
        m.fresh = { limit_up: 0, limit_down: 0, reference: 0 };
        const a = await sell(AUCTION, 1000);
        expect(a.prices).toEqual([]);
        expect(a.r.notSent.join()).toMatch(/未送出.*漲跌停價/);
        expect((await sell(LEAD, 1000)).prices).toEqual([['Sell', null, 1]]);
    });

    it('the limits cannot be read: the App\'s copy only when it is today\'s', async () => {
        m.fresh = null;
        expect((await sell(AUCTION, 1000)).prices).toEqual([]);
        expect((await sell('2026-10-08T02:00:00Z', 300)).prices).toEqual([]); // 零股, any time of the day
        m.cached = { limit_up: 1100, limit_down: 900, update_date: '2026/10/08' };
        expect((await sell(AUCTION, 1000)).prices).toEqual([['Sell', 900, 1]]);
    });

    it('零股 in continuous trading: today\'s limit, not the App\'s copy; whole lots at market with today\'s copy read nothing', async () => {
        expect((await sell('2026-10-08T02:00:00Z', 300)).prices).toEqual([['Sell', 900, 300]]);
        m.order = []; m.place.mockClear();
        m.cached = { limit_up: 1100, limit_down: 900, update_date: '2026/10/08' };
        expect((await sell('2026-10-08T02:00:00Z', 2000)).prices).toEqual([['Sell', null, 2]]);
        expect(m.order).not.toContain('contract:2330');
    });

    it('an ETF without daily limits (listed as 99999.95 / 0.01): 10% through the last price, never those numbers', async () => {
        m.fresh = NO_BAND;
        expect((await sell(AUCTION, 1500)).prices).toEqual([['Sell', 882, 1], ['Sell', 882, 500]]);
        m.place.mockClear();
        expect((await sell(AUCTION, 1000, { direction: 'Sell' })).prices).toEqual([['Buy', 1080, 1]]);
        m.place.mockClear();
        expect((await sell(AUCTION, 1000, { last_price: 0 })).prices).toEqual([['Sell', 900, 1]]); // the reference
        m.place.mockClear();
        m.fresh = { ...NO_BAND, reference: 0 };
        expect((await sell(AUCTION, 1000, { last_price: 0 })).prices).toEqual([]);
    });

    it('a stock matched by periodic call auction: the price limit, ROD, at any time of the day', async () => {
        m.cached = { ...m.fresh, disposition_match_interval_min: 5 };
        expect((await sell('2026-10-08T02:00:00Z', 1500)).prices).toEqual([['Sell', 900, 1], ['Sell', 900, 500]]);
        expect((m.place.mock.calls[0]![4] as { orderType?: string }).orderType).toBe('ROD');
        // 需要你處理 waits for it, but not for the 13:30 match
        ['lots', 'odd'].forEach(id => m.place.mockResolvedValueOnce({ order: { id } } as never));
        expect((await sell('2026-10-08T02:00:00Z', 1500)).r.closes).toEqual([expect.objectContaining({ rests: true, auction: false })]);
    });

    it('it entered periodic matching overnight: the App\'s copy of yesterday is not trusted', async () => {
        m.cached = { limit_up: 990, limit_down: 810, update_date: '2026-10-07' };
        m.fresh = { limit_up: 1100, limit_down: 900, update_date: '2026-10-08', disposition_match_interval_min: 5 };
        // (a minute no other test read this stock in: a read is shared for 5 seconds)
        expect((await sell('2026-10-08T02:10:00Z', 1000)).prices).toEqual([['Sell', 900, 1]]);
    });

    it('an ETF without daily limits: 3% through the best opposite price of a snapshot read now', async () => {
        m.cached = m.fresh = NO_BAND;
        m.snapshots = [{ code: '2330', datetime: '2026-10-08 10:00:00', buy_price: 970, sell_price: 975, close: 972 }];
        expect((await sell('2026-10-08T02:00:00Z', 1000)).prices).toEqual([['Sell', 940, 1]]);
        m.place.mockClear();
        // no trade today: the snapshot cannot tell of which day its best bid is
        m.snapshots = [{ code: '2330', datetime: '2026-10-07 13:30:00', buy_price: 970, sell_price: 975, close: 972 }];
        expect((await sell('2026-10-08T02:00:00Z', 1000)).prices).toEqual([['Sell', 882, 1]]);
        // the contract cannot be read again and the App's copy is old: the quote is enough
        m.snapshots = [{ code: '2330', datetime: '2026-10-08 10:00:00', buy_price: 970, sell_price: 975, close: 972 }];
        m.place.mockClear();
        m.fresh = null; m.cached = { ...NO_BAND, update_date: '2026/10/07' };
        expect((await sell('2026-10-08T02:00:00Z', 1500)).prices).toEqual([['Sell', 940, 1], ['Sell', 940, 500]]);
    });

    it('an ETF without daily limits takes no market order at any time: a limit IOC in continuous trading, ROD into the auction', async () => {
        m.cached = m.fresh = NO_BAND;
        const type = () => (m.place.mock.calls[0]![4] as { orderType?: string }).orderType;
        expect((await sell('2026-10-08T02:00:00Z', 1000)).prices).toEqual([['Sell', 882, 1]]);
        expect(type()).toBe('IOC');
        m.place.mockClear();
        expect((await sell(LEAD, 1000)).prices).toEqual([['Sell', 882, 1]]);
        expect(type()).toBe('ROD');
        m.place.mockClear();
        m.cached = m.fresh = { ...NO_BAND, reference: 0 };
        const none = await sell('2026-10-08T02:00:00Z', 1000, { last_price: 0 });
        expect(none.prices).toEqual([]);
        expect(none.r.notSent.join()).toMatch(/未送出.*沒有漲跌幅/);
    });

    it('a warrant in the auction: its limits come from the warrant list of its underlying', async () => {
        m.cached = { security_type: 'WRT', limit_up: 0, limit_down: 0, reference: 0, underlying_code: '2454' };
        m.warrants = [{ code: '2330', security_type: 'WRT', limit_up: 1.5, limit_down: 0.5 }];
        expect((await sell(AUCTION, 1000)).prices).toEqual([['Sell', 0.5, 1]]);
        expect(m.order).toContain('warrants:2454:2330');
        m.place.mockClear();
        m.warrants = [];
        expect((await sell(AUCTION, 1000)).prices).toEqual([]);
    });

    it('names the orders of each close and whether they wait for a match (需要你處理 follows them)', async () => {
        const placed = (...ids: string[]) => ids.forEach(id => m.place.mockResolvedValueOnce({ order: { id } } as never));
        placed('lots', 'odd');
        expect((await sell(AUCTION, 2300)).r.closes).toEqual([expect.objectContaining({ code: '2330', quantity: 2300, rests: true, auction: true,
            orders: [{ id: 'lots', unit: 1000 }, { id: 'odd', unit: 1 }] })]);
        placed('mkt');
        expect((await sell('2026-10-08T02:00:00Z', 1000)).r.closes).toEqual([expect.objectContaining({ rests: false, auction: false, orders: [{ id: 'mkt', unit: 1000 }] })]);
        // S3 an odd remainder in the book does not take 再平倉 from the whole lots
        placed('lots', 'odd');
        expect((await sell('2026-10-08T02:00:00Z', 2300)).r.closes).toEqual([expect.objectContaining({ rests: false, auction: false })]);
        // an answer without an id cannot be followed
        m.place.mockResolvedValueOnce({ order: {} } as never);
        expect((await sell(AUCTION, 1000)).r.closes).toBeUndefined();
    });

    it('futures at 13:25 still close at 範圍市價', async () => {
        vi.setSystemTime(new Date('2026-10-08T05:26:00Z'));
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }] : []);
        await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(m.place.mock.calls.map(c => [c[2], (c[4] as { futuresPriceType?: string }).futuresPriceType])).toEqual([[null, 'MKP']]);
    });

    it('a conditional order that could not be stopped, or one still sending, blocks everything', async () => {
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        const r1 = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async () => ({ stopped: 0, failed: ['TXFJ6 觸價單：沒有回應'] }) });
        expect(r1.notSent.join()).toContain('沒有全部停止');
        const r2 = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional, waitInFlight: async () => false });
        expect(r2.notSent.join()).toContain('送出中');
        expect(m.cancel).not.toHaveBeenCalled();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('after waiting for in-flight orders the conditional orders are stopped again; a server switch stops the close', async () => {
        const stops = vi.fn(async () => ({ stopped: 1, failed: [] as string[] }));
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        m.trades.mockImplementation(async () => { m.same = false; return []; }); // the mode changes meanwhile
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: stops, waitInFlight: async () => true });
        expect(stops).toHaveBeenCalledTimes(2);
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已切換');
    });

    it('every close carries the same server-mode guard', async () => {
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Sell', quantity: 1 }] : []);
        await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(typeof (m.place.mock.calls[0]![4] as { serverMode: unknown }).serverMode).toBe('function');
        expect(m.place.mock.calls[0]![1]).toBe('Buy');
    });

    it('a switch while the conditional orders are being stopped: nothing is cancelled or closed', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 2 }] : []);
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async () => { m.same = false; return { stopped: 0, failed: [] }; } });
        expect(m.cancel).not.toHaveBeenCalled();
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已切換');
    });
});

describe('read-back after sending (2330 QA 10/12)', () => {
    const stopConditional = vi.fn(async () => ({ stopped: 0, failed: [] as string[] }));

    it('an IOC market sell that filled only partly: the rest is reported per product, in 張＋股', async () => {
        let reads = 0;
        // before (read twice): 8 張 + 6 股; after the sends: 7 張 still held (IOC cancelled the rest)
        m.positions.mockImplementation(async (a: Account) => a !== S ? []
            : [{ id: 1, code: '2330', direction: 'Buy', quantity: reads++ < 2 ? 8006 : 7000, cond: 'Cash' }]);
        const waits: number[] = [];
        const r = await executeFlatten({ type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } },
            { stopConditional, sleep: async ms => { waits.push(ms); } });
        expect(r.sent).toMatchObject([{ code: '2330', quantity: 8006, market: 'stock' }]);
        expect(r.remaining).toEqual([{ account: { account_type: 'S', broker_id: 'bs', account_id: 's1' }, code: '2330', action: 'Sell', quantity: 7000, market: 'stock' }]);
        expect(waits.length).toBe(3); // kept checking, then reported
    });

    it('everything closed: nothing remaining after the first read-back', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => a === F && reads++ === 0 ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }] : []);
        const waits: number[] = [];
        const r = await executeFlatten({ type: 'all' }, { stopConditional, sleep: async ms => { waits.push(ms); } });
        expect(r.remaining).toEqual([]);
        expect(waits.length).toBe(1);
    });

    it('a failed read-back stays to be checked (unconfirmed), never reported as closed', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => {
            if (a !== F) return [];
            if (reads++ === 0) return [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }];
            throw new Error('timeout');
        });
        const r = await executeFlatten({ type: 'all' }, { stopConditional, sleep: noWait });
        expect(r.remaining).toMatchObject([{ code: 'TXFJ6', quantity: 1, unconfirmed: true }]);
    });

    it('a holding the read-back cannot read (both sides) stays unconfirmed, never closed (review)', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => {
            if (a !== F) return [];
            return reads++ === 0 ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }]
                : [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }, { id: 2, code: 'TXFJ6', direction: 'Sell', quantity: 1 }];
        });
        const r = await executeFlatten({ type: 'all' }, { stopConditional, sleep: noWait });
        expect(r.remaining).toMatchObject([{ code: 'TXFJ6', unconfirmed: true }]);
    });

    it('stocks: whole lots sent, the odd remainder failed: counted as sent in part and read back (review)', async () => {
        let reads = 0;
        m.positions.mockImplementation(async (a: Account) => a !== S ? []
            : [{ id: 1, code: '2330', direction: 'Buy', quantity: reads++ < 2 ? 8006 : 6, cond: 'Cash' }]);
        m.place.mockImplementation(async (_c: unknown, _a: unknown, _p: unknown, _q: unknown, opts: { orderLot?: string }) => {
            if (opts.orderLot === 'IntradayOdd') throw new Error('timeout');
            return { order: { id: 'x' }, status: { status: 'PendingSubmit' } };
        });
        const r = await executeFlatten({ type: 'account', account: { account_type: 'S', broker_id: 'bs', account_id: 's1' } }, { stopConditional, sleep: noWait });
        expect(r.sent).toMatchObject([{ code: '2330', quantity: 8000 }]);
        expect(r.notSent.join()).toContain('2330');
        expect(r.remaining).toMatchObject([{ code: '2330', quantity: 6 }]);
    });

    it('wording: 張＋股 and 整股市價、零股限價', () => {
        expect(quantityText('stock', 8006)).toBe('8 張＋6 股');
        expect(quantityText('stock', 300)).toBe('300 股');
        expect(quantityText('futures', 2)).toBe('2 口');
        expect(closeHowText('stock', 8006)).toBe('整股市價、零股限價');
        expect(closeHowText('stock', 2000)).toBe('整股市價');
        expect(closeHowText('stock', 6)).toBe('零股限價');
        expect(closeHowText('futures', 1)).toBe('範圍市價');
        expect(closeHowText('stock', 8006, true)).toBe('限價（漲跌停價），13:30 收盤撮合');
        expect(closeHowText('futures', 1, true)).toBe('範圍市價');
        expect(closeHowText('stock', 8006, false, { security_type: 'STK', code: '00646', limit_up: 99999.95, limit_down: 0.01 })).toMatch(/^限價.*不收市價/);
        expect(closeHowText('stock', 8000, false, { security_type: 'STK', code: '3593', disposition_match_interval_min: 30 })).toContain('約每 30 分鐘');
    });
});

describe('loadFlattenPreview (QA 10/12: preview showed 2 lots when 1 was held)', () => {
    it('reads positions and orders fresh for every account in scope', async () => {
        m.positions.mockImplementation(async (a: Account) => a === F ? [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity: 1 }] : []);
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        const d = await loadFlattenPreview({ type: 'all' });
        expect(m.order.filter(o => o.startsWith('positions:')).sort()).toEqual(['positions:f1', 'positions:s1']);
        expect(planFlatten(d.positions, { type: 'all' }).orders).toMatchObject([{ code: 'TXFJ6', quantity: 1 }]);
        expect(d.trades).toHaveLength(1);
        expect(d.failed).toEqual([]);
    });

    it('a stock without daily limits: the limit each close would go at', async () => {
        m.cached = { limit_up: 99999.95, limit_down: 0.01, reference: 1000 };
        m.positions.mockImplementation(async (a: Account) => a === S ? [{ id: 1, code: '2330', direction: 'Buy', quantity: 1000, last_price: 980 }] : []);
        expect((await loadFlattenPreview({ type: 'all' })).noLimit).toEqual({ '2330:Sell': { price: 882, from: 'last' } });
        m.cached = { limit_up: 1100, limit_down: 900 };
        expect((await loadFlattenPreview({ type: 'all' })).noLimit).toBeUndefined();
    });

    it('a failed account is reported, the others still load', async () => {
        m.positions.mockImplementation(async (a: Account) => { if (a === S) throw new Error('timeout'); return [{ id: 1, code: 'TXFJ6', direction: 'Sell', quantity: 1 }]; });
        const d = await loadFlattenPreview({ type: 'all' });
        expect(d.failed.join()).toContain('證券帳戶查詢失敗');
        expect(d.positions).toHaveLength(1);
    });
});


describe('#569 flatten settlement', () => {
    const scope = { type: 'account' as const, account: { ...F, account_type: 'F' as const } };
    const sleep = vi.fn(noWait);
    const hooks = { sleep, stopConditional: async () => ({ stopped: 1, failed: [] }) };
    const row = () => ({ ...working('g', 'TXFJ6', F), contract: { code: 'TXFJ6', security_type: 'FUT' },
        order: { id: 'g', account: F, seqno: '123456', ordno: 'v000F', quantity: 1, action: 'Sell' } });
    const emit = (variant: string, body: unknown) => {
        const report = normalizeOrderEvent({ state: variant, data: { [variant]: body } })!;
        m.listeners.forEach(f => f(report));
    };
    const cancel = (op_code = '9910', order = {}, op_type = 'Cancel') =>
        emit('FuturesOrder', { operation: { op_type, op_code, op_msg: '此單已不存在,請查是否成交或取消' },
            order: { ...row().order, ...order }, contract: row().contract });
    const fill = (id = 'g') => emit('FuturesDeal', { ...F, code: 'TXFJ6', trade_id: id, exchange_seq: '11', ordno: 'v000FK1Y', quantity: 1, action: 'Sell' });
    const unknown = [{ status: 'rejected', reason: Object.assign(new Error('未確認'), { code: 'CANCEL_UNCONFIRMED' }) }];
    beforeEach(() => {
        sleep.mockReset().mockImplementation(noWait);
        m.trades.mockResolvedValue([row()]);
        m.positions.mockResolvedValueOnce([pos({})]);
        m.cancel.mockImplementation(async () => { cancel(); return unknown; });
    });

    it.each(['9910', 'Filled', 'deal'])('waits before fresh sizing for %s, without a cancellation', async kind => {
        if (kind === 'Filled') m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { ...row(), status: { status: 'Filled', deal_quantity: 1, cancel_quantity: 0 } } }]);
        if (kind === 'deal') m.cancel.mockImplementation(async () => { fill(); return unknown; });
        const r = await executeFlatten(scope, hooks);
        expect(sleep.mock.calls[0]).toEqual([2000]);
        expect(sleep.mock.invocationCallOrder[0]).toBeLessThan(m.positions.mock.invocationCallOrder[0]!);
        expect(r).toMatchObject({ cancelled: 0, gone: 1, cancelFailed: [], sent: [{ quantity: 2 }] });
        expect(m.listeners.size).toBe(0);
    });

    it.each(['', '00000', 'g'])('follows the fill of an order listed with the ordno %j', async ordno => {
        m.trades.mockResolvedValue([{ ...row(), order: { ...row().order, ordno } }]);
        m.cancel.mockImplementation(async () => { fill(); return unknown; });
        expect(await executeFlatten(scope, hooks)).toMatchObject({ gone: 1, cancelFailed: [], sent: [{ quantity: 2 }] });
    });

    it('a real cancel beside a ghost, then a late fill at dispatch re-sizes only the unsent Cover', async () => {
        m.trades.mockResolvedValue([row(), working('real', 'TXFJ6', F)]);
        m.cancel.mockImplementation(async ([id]) => {
            if (id === 'real') return [{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }];
            cancel();
            return unknown;
        });
        m.positions.mockResolvedValueOnce([pos({ quantity: 1 })]);
        const sent: number[] = [];
        m.place.mockImplementation(async (_c, _a, _p, q, opts) => {
            expect(opts.ocType).toBe('Cover');
            if (q === 2) fill('other-order');
            try { opts.beforeSend?.(); } catch (e) { throw Object.assign(e as Error, { mutationNotStarted: true }); }
            sent.push(q);
        });
        const r = await executeFlatten(scope, hooks);
        expect(sent).toEqual([1]);
        expect(r).toMatchObject({ cancelled: 1, gone: 1, sent: [{ quantity: 1 }] });
    });

    // the listing (or the fills) is the authority: a second cancel refused changes nothing
    it.each([['cancelled', '88'], ['cancelled', '9916'], ['filled', '88']])('an order %s still settles when a cancel of it was answered %s', async (how, code) => {
        m.cancel.mockImplementation(async () => {
            if (how === 'filled') fill();
            cancel(code);
            return how === 'filled' ? unknown : [{ status: 'fulfilled', value: { ...row(), status: { status: 'Cancelled', deal_quantity: 0, cancel_quantity: 1 } } }];
        });
        const r = await executeFlatten(scope, hooks);
        expect(r).toMatchObject({ cancelled: how === 'filled' ? 0 : 1, cancelFailed: [], notSent: [], sent: [{ quantity: 2 }] });
        expect(r.gone).toBe(how === 'filled' ? 1 : undefined);
    });

    it('9910 answered as 9916 too is not settled', async () => {
        m.cancel.mockImplementation(async () => { cancel(); cancel('9916'); return unknown; });
        const r = await executeFlatten(scope, hooks);
        expect(r.cancelFailed).toHaveLength(1);
        expect(m.place).not.toHaveBeenCalled();
    });

    const placing = (at: (sentBefore: number) => void) => {
        const sent: number[] = [];
        let n = 0;
        m.place.mockImplementation(async (_c, _a, _p, q, opts) => {
            at(n++);
            try { opts.beforeSend?.(); } catch (e) { throw Object.assign(e as Error, { mutationNotStarted: true }); }
            sent.push(q);
        });
        return sent;
    };

    it('a 9910 repeated at dispatch does not block the close; a 9916 does', async () => {
        const sent = placing(() => cancel());
        expect((await executeFlatten(scope, hooks)).sent).toHaveLength(1);
        expect(sent).toEqual([2]);
        m.positions.mockResolvedValueOnce([pos({})]);
        placing(() => cancel('9916'));
        const r = await executeFlatten(scope, hooks);
        expect(r.sent).toEqual([]);
        expect(r.notSent.join()).toContain('刪單回報有變動');
    });

    it('a fill naming only the product root waits 1 s and reads again; closed meanwhile sends nothing', async () => {
        const root = () => emit('FuturesDeal', { ...F, code: 'TXF', full_code: '', trade_id: 'x', exchange_seq: '12', quantity: 1, action: 'Sell' });
        m.positions.mockResolvedValueOnce([]);
        const sent = placing(n => { if (n === 0) root(); });
        const r = await executeFlatten(scope, hooks);
        expect(sleep.mock.calls.slice(0, 2)).toEqual([[2000], [1000]]);
        expect(sent).toEqual([]);
        expect(r).toMatchObject({ sent: [], notSent: [], skipped: [] });
    });

    it('a fill that came after the 9910 gets its own quiet period', async () => {
        sleep.mockImplementationOnce(async () => { fill(); });
        await executeFlatten(scope, hooks);
        expect(sleep.mock.calls.slice(0, 2)).toEqual([[2000], [2000]]);
        expect(sleep.mock.invocationCallOrder[1]).toBeLessThan(m.positions.mock.invocationCallOrder[0]!);
    });

    it('a fill during each position query is bounded, without blocking another product', async () => {
        m.positions.mockReset().mockImplementation(async () => { fill(); return [pos({}), pos({ code: 'MXFJ6' })]; });
        const r = await executeFlatten(scope, hooks);
        expect(r.sent.map(s => s.code)).toEqual(['MXFJ6']);
        expect(r.notSent.join()).toContain('TXFJ6');
        expect(m.positions.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it('waits again after the final 9910, even when the first evidence was a fill', async () => {
        m.cancel.mockImplementation(async () => { fill(); return unknown; });
        sleep.mockImplementationOnce(async () => { cancel(); });
        await executeFlatten(scope, hooks);
        expect(sleep.mock.calls.slice(0, 2)).toEqual([[2000], [2000]]);
        expect(sleep.mock.invocationCallOrder[1]).toBeLessThan(m.positions.mock.invocationCallOrder[0]!);
    });

    it('does not close if the fresh read failed', async () => {
        m.positions.mockReset().mockRejectedValue(new Error('timeout'));
        const r = await executeFlatten(scope, hooks);
        expect(r).toMatchObject({ gone: 1, sent: [] });
        expect(r.notSent.join()).toContain('持倉查詢失敗');
    });

    it.each(['other code', 'wrong account', 'wrong id', 'wrong ordno', 'wrong op', 'before send', 'silence',
        'shared', 'reserved', '8014', 'combo', 'stock', 'duplicate partial', 'counted already', 'combo report', 'combo order', 'combo deal', 'stock report'])('blocks %s', async kind => {
        const t = row();
        if (kind === 'shared') t.order.seqno = '000000';
        if (kind === 'reserved') t.status.status = 'PreSubmitted';
        if (kind === '8014') Object.assign(t.status, { status_code: '8014' });
        if (kind === 'combo') Object.assign(t.contract, { legs: [{}, {}] });
        if (kind === 'stock') t.order.account = S;
        if (kind === 'duplicate partial') t.order.quantity = 2;
        if (kind === 'counted already') { t.order.quantity = 2; t.status.deal_quantity = 1; }
        if (kind === 'combo order') Object.assign(t.order, { combo: true });
        m.trades.mockResolvedValue([t]);
        if (kind === 'before send') m.before.mockImplementation(() => cancel());
        m.cancel.mockImplementation(async () => {
            if (kind === 'other code') cancel('9916');
            else if (kind === 'wrong account') cancel('9910', { account: { ...F, broker_id: 'other' } });
            else if (kind === 'wrong id') cancel('9910', { id: 'other' });
            else if (kind === 'wrong ordno') cancel('9910', { ordno: 'v000X' });
            else if (kind === 'wrong op') cancel('9910', {}, 'UpdatePrice');
            else if (kind === 'counted already') fill();
            else if (kind === 'combo report') cancel('9910', { combo: true });
            else if (kind === 'combo deal') emit('FuturesDeal', { ...F, code: 'TXFJ6', trade_id: 'g', exchange_seq: '11', combo: true, quantity: 1, action: 'Sell' });
            else if (kind === 'stock report') emit('StockOrder', { order: row().order, operation: { op_type: 'Cancel', op_code: '9910' } });
            else if (kind === 'duplicate partial') { fill(); fill(); }
            else if (!['before send', 'silence'].includes(kind)) cancel();
            return unknown;
        });
        const r = await executeFlatten(kind === 'stock' ? { type: 'account', account: { ...S, account_type: 'S' } } : scope, hooks);
        expect(r.cancelFailed).toHaveLength(1);
        expect(m.place).not.toHaveBeenCalled();
        expect(m.listeners.size).toBe(0);
    });
});

describe('flatten hardening', () => {
    const stopConditional = vi.fn(async () => ({ stopped: 1, failed: [] as string[] }));
    const hung = () => new Promise<never>(() => undefined);
    const stock = { type: 'account' as const, account: { account_type: 'S' as const, broker_id: 'bs', account_id: 's1' } };
    const held = (quantity = 1) => [{ id: 1, code: 'TXFJ6', direction: 'Buy', quantity }];
    /** the answer, or undefined: it still hangs after `ms` */
    const within = async (ms: number, run: ReturnType<typeof executeFlatten>) => {
        let r: Awaited<typeof run> | undefined;
        void run.then(x => { r = x; });
        await vi.advanceTimersByTimeAsync(ms);
        return r;
    };
    beforeEach(() => { vi.useFakeTimers(); stopConditional.mockClear(); });
    afterEach(() => { vi.useRealTimers(); });

    it('an order listing that never answers ends after 15 s: that account is not closed, the others are', async () => {
        m.trades.mockImplementation((a: Account) => a === F ? hung() : Promise.resolve([]));
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : [{ id: 1, code: '2330', direction: 'Buy', quantity: 1000, cond: 'Cash' }]);
        const r = await within(15_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(m.tradesOpts).toEqual({ refresh: true, waitWarrants: false });
        expect(r!.cancelFailed.join()).toContain('期貨帳戶委託查詢失敗：查詢逾時');
        expect(r!.sent.map(s => s.code)).toEqual(['2330']);
    });

    it('a position read that never answers ends after 10 s and sends nothing', async () => {
        m.positions.mockImplementation(hung);
        // 3 s for the stock read before the cancels, then 10 s per account
        const r = await within(23_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(r!.notSent.join()).toContain('期貨帳戶持倉查詢失敗，未平倉：查詢逾時');
        expect(r!.unsettled).toBeUndefined();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('a contract lookup that never answers: not sent, and said so (nothing left)', async () => {
        m.contract = hung();
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : []);
        const r = await within(10_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(r!.notSent.join()).toContain('TXFJ6：未送出');
        expect(r!.unsettled).toBeUndefined();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('a read-back that never answers after a close was sent: unknown, sent once', async () => {
        let reads = 0;
        m.positions.mockImplementation((a: Account) => a !== F ? Promise.resolve([]) : reads++ ? hung() : Promise.resolve(held()));
        const r = await within(30_000, executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional }));
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(r!.remaining).toMatchObject([{ code: 'TXFJ6', unconfirmed: true }]);
        expect(r!.unsettled).toMatchObject([{ code: 'TXFJ6', account: { account_id: 'f1' } }]);
    });

    it('a cancel verifies with bounded reads', async () => {
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: { status: { status: 'Cancelled' } } }]);
        await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional });
        expect(m.cancelOpts).toMatchObject({ readTimeoutMs: 15_000 });
    });

    it.each(['report', 'read-back', 'none', 'another product'])('an ordinary cancel, partial fill seen by %s: waits before the position is read', async how => {
        const sleep = vi.fn(noWait);
        m.trades.mockImplementation(async (a: Account) => a === F ? [working('w1', 'TXFJ6', F)] : []);
        m.cancel.mockImplementation(async () => {
            if (how === 'report' || how === 'another product') {
                const body = { ...F, code: how === 'report' ? 'TXFJ6' : 'MXFJ6', trade_id: 'w1', exchange_seq: '9', quantity: 1, action: 'Buy' };
                m.listeners.forEach(f => f(normalizeOrderEvent({ state: 'FuturesDeal', data: { FuturesDeal: body } })!));
            }
            return [{ status: 'fulfilled', value: { status: { status: 'Cancelled', deal_quantity: how === 'read-back' ? 1 : 0 } } }];
        });
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : []);
        await executeFlatten({ type: 'all' }, { sleep, stopConditional });
        const waited = how === 'report' || how === 'read-back';
        expect(sleep.mock.calls[0]).toEqual(waited ? [2000] : [1500]);
        const read = m.positions.mock.calls.findIndex(([a]) => a === F);
        if (waited) expect(sleep.mock.invocationCallOrder[0]).toBeLessThan(m.positions.mock.invocationCallOrder[read]!);
    });

    it.each(['missing', 'cannot trade'])('account %s: says nothing was closed, the conditional orders stay', async how => {
        m.accounts = how === 'missing' ? [F] : [F, { ...S, signed: false }];
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional });
        expect(r.skipped.join()).toContain('沒有刪單也沒有平倉');
        expect(stopConditional).not.toHaveBeenCalled();
        expect(m.order).toEqual([]);
    });

    it('全部帳戶 with one account that cannot trade: the others are closed, its conditional orders stay and it is named', async () => {
        const other = { account_type: 'S' as const, broker_id: 'bs', account_id: 'gone' };
        m.accounts = [F, { ...S, signed: false }];
        m.positions.mockImplementation(async (a: Account) => a === F ? held() : []);
        const kept: boolean[] = [];
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async canClose => {
            kept.push(...[F, S, other].map(a => !canClose(a as typeof other)));
            return { stopped: 1, failed: [] };
        } });
        expect(kept).toEqual([false, true, true]);
        expect(r.sent.map(s => s.code)).toEqual(['TXFJ6']);
        expect(r.noTrade).toHaveLength(2); // the one listed, and one no longer listed whose order was kept
        expect(r.noTrade!.join()).toContain('s1');
        expect(r.noTrade!.join()).toContain('gone');
        expect(r.noTrade!.join()).toContain('條件單保留');
    });

    it('此商品 names only an account of its own market; it is named when the run stops early too', async () => {
        m.accounts = [F, { ...S, signed: false }];
        const run = (codes: string[]) => executeFlatten({ type: 'code', codes, account: null }, { sleep: noWait, stopConditional: async () => ({ stopped: 0, failed: ['x'] }) });
        expect((await run(['TXFJ6'])).noTrade).toBeUndefined();
        expect((await run(['2330'])).noTrade).toHaveLength(1);
    });

    it('an account that stops being tradable midway is reported; one that starts to is left alone', async () => {
        const T = { ...F, account_id: 'f2', signed: false };
        m.accounts = [F, S, T];
        m.positions.mockImplementation(async (a: Account) => a.account_type === 'F' ? held() : []);
        const r = await executeFlatten({ type: 'all' }, { sleep: noWait, stopConditional: async () => {
            m.accounts = [F, { ...S, signed: false }, { ...T, signed: true }];
            return { stopped: 1, failed: [] };
        } });
        expect(r.sent.map(s => s.account.account_id)).toEqual(['f1']);
        expect(r.skipped.join()).toContain('s1');
        expect(r.noTrade).toHaveLength(1);
        expect(r.noTrade![0]).toContain('f2');
    });

    it('account gone while the conditional orders were stopped: says nothing was closed', async () => {
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional: async () => { m.accounts = [F]; return { stopped: 1, failed: [] }; } });
        expect(r).toMatchObject({ stopped: 1, sent: [] });
        expect(r.skipped.join()).toContain('沒有刪單也沒有平倉');
        expect(m.order).toEqual([]);
    });

    /** as placeQuickOrder: the last check runs at dispatch, a refusal is "not started" */
    const dispatch = (sent: number[], before: (q: number) => void) => m.place.mockImplementation(async (_c, _a, _p, q, opts) => {
        before(q);
        try { opts.beforeSend?.(); } catch (e) { throw Object.assign(e as Error, { mutationNotStarted: true }); }
        sent.push(q);
    });

    it('stocks: the market closed between the whole lots and the odd lot: the odd lot is not sent, the rest is read back', async () => {
        let closed = false;
        const sent: number[] = [];
        dispatch(sent, q => { if (q === 300) closed = true; });
        let reads = 0;
        m.positions.mockImplementation(async () => [{ id: 1, code: '2330', direction: 'Buy', quantity: reads++ < 2 ? 2300 : 300, cond: 'Cash' }]);
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional, closed: () => closed });
        expect(sent).toEqual([2]);
        expect(r.sent).toMatchObject([{ code: '2330', quantity: 2000 }]);
        expect(r.notSent.join()).toContain('2330 零股：未送出（已過收盤）');
        expect(r.remaining).toMatchObject([{ code: '2330', quantity: 300 }]);
        expect(r.unsettled).toBeUndefined();
    });

    it('stocks: the market closed right before the whole lots: nothing is sent', async () => {
        let closed = false;
        const sent: number[] = [];
        dispatch(sent, () => { closed = true; });
        m.positions.mockResolvedValue([{ id: 1, code: '2330', direction: 'Buy', quantity: 2300, cond: 'Cash' }]);
        const r = await executeFlatten(stock, { sleep: noWait, stopConditional, closed: () => closed });
        expect(sent).toEqual([]);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(r).toMatchObject({ sent: [], remaining: [] });
        expect(r.notSent.join()).toContain('2330：未送出（已過收盤）');
    });
});

describe('a stock order deleted after a partial fill is listed as Filled', () => {
    const scope = { type: 'code' as const, codes: ['2330'], account: null };
    type Counts = { dealt: number; cancelled: number };
    let slept = 0;
    const sleep = vi.fn(async (ms: number) => { slept += ms; });
    const fills = (quantity: number, age: number) => quantity ? [{ seq: '1', quantity, price: 1000, ts: Date.now() / 1000 - age }] : [];
    const row = (quantity: number, status: string, c: Counts, order = {}, age = 60) => ({ contract: { code: '2330', security_type: 'STK' },
        order: { id: 's', ordno: 'X0001', account: S, quantity, action: 'Buy', order_lot: 'Common', ...order },
        status: { status, deal_quantity: c.dealt, cancel_quantity: c.cancelled, deals: fills(c.dealt, age) } });
    /** listed before the delete, then its read-back */
    const setup = (quantity: number, before: Counts, after: Counts, order = {}, over = {}) => {
        const listed = row(quantity, before.dealt ? 'PartFilled' : 'Submitted', before, order);
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [listed] : []);
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: row(quantity, 'Filled', after, { ...order, ...over }) }]);
    };
    /** shares the position shows, `ms` after the cancels */
    const hold = (shares: (ms: number) => number) => m.positions.mockImplementation(async (a: Account) => {
        const quantity = shares(slept);
        return a.account_id === 's1' && quantity ? [{ id: 1, code: '2330', direction: 'Buy', quantity, cond: 'Cash' }] : [];
    });
    const run = (over = {}) => executeFlatten(scope, { sleep, stopConditional: async () => ({ stopped: 0, failed: [] }), ...over });
    const placed = () => m.place.mock.calls.map(([, action, , quantity, o]) => [action, quantity, o.orderLot ?? 'Common']);
    beforeEach(() => { slept = 0; sleep.mockClear(); });

    it('3 lots, 1 dealt a while ago, the rest deleted: the lot held is closed at once', async () => {
        setup(3, { dealt: 1, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        hold(() => 1000);
        expect(await run()).toMatchObject({ cancelled: 1, cancelFailed: [], notSent: [] });
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
        expect(sleep.mock.calls.filter(([ms]) => ms === 1000)).toEqual([]);
    });

    it.each(['Filled', 'Cancelled'])('nothing held, a buy fills during the delete (listed as %s), the position shows it after 5 s: closed', async status => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        m.cancel.mockResolvedValue([{ status: 'fulfilled', value: row(3, status, { dealt: 1, cancelled: 2 }) }]);
        hold(ms => ms >= 5000 ? 1000 : 0);
        expect(await run()).toMatchObject({ notSent: [] });
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
    });

    it('the same, never shown: told, never as nothing to close', async () => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        hold(() => 0);
        const r = await run();
        expect(m.place).not.toHaveBeenCalled();
        expect(slept).toBeGreaterThanOrEqual(6000);
        expect(slept).toBeLessThan(9000);
        expect(r.notSent).toEqual(['2330：剛成交的股數和持倉對不上，未平倉；請核對持倉']);
        expect(r.remaining).toMatchObject([{ code: '2330', action: 'Sell', quantity: 1000, unconfirmed: true }]);
    });

    it.each([['after 5 s', 5000, []], ['never', Infinity, ['2330：剛成交的股數和持倉對不上，只平倉確定的部分；請核對持倉']]])(
        '3 lots held, 2 sold during the delete, shown %s: only the lot left is sold', async (_name, at, notSent) => {
            setup(3, { dealt: 0, cancelled: 0 }, { dealt: 2, cancelled: 1 }, { action: 'Sell' });
            hold(ms => ms >= at ? 1000 : 3000);
            expect((await run()).notSent).toEqual(notSent);
            expect(placed()).toEqual([['Sell', 1, 'Common']]);
        });

    it('the shares held before are not known: what was just sold is not sold again', async () => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 2, cancelled: 1 }, { action: 'Sell' });
        hold(() => 3000);
        m.positions.mockRejectedValueOnce(new Error('timeout'));
        expect((await run()).remaining).toMatchObject([{ code: '2330' }]);
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
    });

    it('a buy that ended seconds before is waited for, and told when it is not shown', async () => {
        for (const shown of [true, false]) {
            slept = 0;
            m.place.mockClear();
            const done = row(1, 'Filled', { dealt: 1, cancelled: 0 }, {}, 2);
            m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [done] : []);
            hold(ms => shown && ms >= 3000 ? 1000 : 0);
            const r = await run();
            expect(placed()).toEqual(shown ? [['Sell', 1, 'Common']] : []);
            expect(r.notSent).toHaveLength(shown ? 0 : 1);
        }
    });

    it('a sale from seconds before that the position already had: all of it is closed', async () => {
        const done = row(2, 'Filled', { dealt: 2, cancelled: 0 }, { action: 'Sell' }, 2);
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [done] : []);
        hold(() => 3000);
        expect((await run()).notSent).toEqual([]);
        expect(placed()).toEqual([['Sell', 3, 'Common']]);
    });

    it('a sale between the position read and the listing is not counted twice', async () => {
        setup(3, { dealt: 2, cancelled: 0 }, { dealt: 2, cancelled: 1 }, { action: 'Sell' });
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [row(3, 'PartFilled', { dealt: 2, cancelled: 0 }, { action: 'Sell' }, 0)] : []);
        let reads = 0;
        hold(() => ++reads === 1 ? 3000 : 1000);
        const r = await run();
        expect(m.order.indexOf('positions:s1')).toBeLessThan(m.order.indexOf('trades:s1'));
        expect(r.notSent).toEqual([]);
        expect(placed()).toEqual([['Sell', 1, 'Common']]);
    });

    it.each([[9, true], [12, false]])('a fill %i s old by this clock, which may be 5 s off: waited for %s', async (age, waited) => {
        m.trades.mockImplementation(async (a: Account) => a.account_id === 's1' ? [row(1, 'Filled', { dealt: 1, cancelled: 0 }, {}, age)] : []);
        hold(ms => ms >= 1000 ? 1000 : 0);
        await run();
        expect(placed()).toEqual(waited ? [['Sell', 1, 'Common']] : []);
    });

    it('an odd lot counts in shares', async () => {
        setup(500, { dealt: 0, cancelled: 0 }, { dealt: 200, cancelled: 300 }, { order_lot: 'IntradayOdd' });
        hold(ms => ms >= 5000 ? 1200 : 1000);
        expect(await run()).toMatchObject({ cancelled: 1, cancelFailed: [], notSent: [] });
        expect(placed()).toEqual([['Sell', 1, 'Common'], ['Sell', 200, 'IntradayOdd']]);
    });

    it('reduced before and the rest filled first: nothing was deleted now, what is held is closed', async () => {
        setup(3, { dealt: 0, cancelled: 1 }, { dealt: 2, cancelled: 1 });
        hold(ms => ms >= 5000 ? 2000 : 0);
        expect(await run()).toMatchObject({ cancelled: 0, gone: 1, notSent: [] });
        expect(placed()).toEqual([['Sell', 2, 'Common']]);
    });

    it.each([
        ['counts that leave a lot open', { dealt: 1, cancelled: 1 }, {}],
        ['another order id', { dealt: 1, cancelled: 2 }, { id: 'other' }],
        ['another book number', { dealt: 1, cancelled: 2 }, { ordno: 'X0002' }],
        ['another quantity', { dealt: 1, cancelled: 2 }, { quantity: 5 }],
    ])('%s: not confirmed, nothing is closed', async (_name, after, over) => {
        setup(3, { dealt: 1, cancelled: 0 }, after, {}, over);
        hold(() => 1000);
        expect((await run()).cancelFailed).toEqual(['2330 刪單未確認']);
        expect(m.place).not.toHaveBeenCalled();
    });

    it('收盤前平倉: the market closes while it waits for the position, nothing is sent', async () => {
        setup(3, { dealt: 0, cancelled: 0 }, { dealt: 1, cancelled: 2 });
        hold(() => 0);
        const r = await run({ closed: () => slept >= 3000 });
        expect(m.place).not.toHaveBeenCalled();
        expect(r.notSent.join()).toContain('已過收盤');
    });
});
