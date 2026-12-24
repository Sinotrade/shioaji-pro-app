import '../test/server-mode-confirmed';
// 期貨委託的列表與回報不帶回 custom_field（永遠是空字串）：跟隨與全撤仍要認得自己送的單
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { Trade } from '../lib/types/order';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ futures: vi.fn(), cancel: vi.fn(), cancelMany: vi.fn(), notify: vi.fn(), last: '100' }));
const account = vi.hoisted(() => ({ account_type: 'F', broker_id: 'BR', account_id: 'F', signed: true, person_id: '', username: '' }));
vi.mock('../lib/account-store', () => ({ getAccountState: () => ({ accounts: [account], selectedStock: null, selectedFutures: account, loaded: true }), useAccounts: () => ({}) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: m.cancel, cancelOrders: m.cancelMany, placeFuturesOrder: m.futures, placeStockOrder: vi.fn() }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: vi.fn(), accountConfirmLabel: () => '' }));
vi.mock('../lib/trade', () => ({ notify: m.notify, isFuturesContract: () => true }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined, getStreamStatus: () => 'live' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: m.last } }), useTradingLive: () => true }));
vi.mock('../lib/utils/ticksize', () => ({ stepPrice: (_c: unknown, p: number, step: number) => p + step, roundToTick: (_c: unknown, p: number) => Math.round(p) }));
import { GridTicket, recordGridOwner } from './grid-ticket';
import { matchGridOrders } from '../lib/grid-own-orders';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';

const contract = { code: 'TMFA7', security_type: 'FUT', exchange: 'TAIFEX', reference: 100, limit_up: 0, limit_down: 0 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
let server: Trade[] = [];
const btn = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
const row = (id: string, price: number, tag: string, seqno = `s-${id}`) => ({ account, contract: { code: 'TMFA7' },
    order: { id, seqno, account, action: 'Buy', price, quantity: 1, custom_field: tag }, status: { status: 'Submitted' } }) as unknown as Trade;
// `server`: what stands there; the App shows it with the tag blanked, as production does for futures
let blank = '';
let shown = contract;
const el = () => createElement(GridTicket, { panelId: 'p1', contract: shown, trades: server.map(t => ({ ...t, contract: { ...t.contract, code: shown.code }, order: { ...t.order, custom_field: blank } })) });
const relist = () => act(async () => { view.update(el()); });
const stopped = () => m.notify.mock.calls.map(c => c[0]).filter(n => n.title === '鋪單跟隨已停止');

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T09:30:00+08:00'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    server = [];
    blank = '';
    shown = contract;
    m.last = '100';
    let n = 0;
    m.futures.mockImplementation(async (_c: unknown, req: { price: number }) => {
        const t = row(`f${++n}`, req.price, 'sjgrid'); server.push(t); return t;
    });
    m.cancelMany.mockImplementation(async (ids: string[]) => ids.map(id => {
        server = server.filter(t => t.order.id !== id);
        return { status: 'fulfilled', value: { status: { status: 'Cancelled' } } };
    }));
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

const open = async () => {
    await act(async () => { view = create(el()); });
    await act(async () => { btn('解鎖鋪單').props.onClick(); });
};
const press = (label: string) => act(async () => { await btn(label).props.onClick(); });
/** `s` seconds, the order list updated every 2.5 s */
async function run(s: number) {
    for (let i = 0; i < s; i += 2.5) {
        await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
        await relist();
    }
}
const prices = () => m.futures.mock.calls.map(c => c[1].price);
const LADDER = [99, 98, 97, 96, 95];

it.each(['sjgrid', ''])('an unmoved price: each of the 5 levels is sent once in 2 minutes (listed tag "%s")', async tag => {
    blank = tag;
    await open();
    await press('動態跟隨現價');
    await run(120);
    expect(prices()).toEqual(LADDER);
    expect(stopped()).toEqual([]);
});

const CDF = { ...contract, code: 'CDFA7', underlying_code: '2330', underlying_kind: 'S' } as ContractInfo;
const day = (time: string) => vi.setSystemTime(new Date(`2026-12-23T${time}+08:00`));
it.each([['TMF', contract], ['CDF', CDF]])('%s: the close stops follow; nothing is sent when orders are taken again nor at the open', async (_name, c) => {
    shown = c;
    day('13:44:30');
    await open();
    await press('動態跟隨現價');
    await run(20);
    expect(prices()).toEqual(LADDER);
    expect(stopped()).toEqual([]);
    server = []; // the day orders ended with the session
    await run(80); // 13:46
    expect(stopped()).toEqual([expect.objectContaining({ body: '已收盤，跟隨已停止；要繼續請重新啟動' })]);
    m.last = '120';
    for (const t of ['14:49:59', '14:59:59', '17:14:59', '17:24:59']) { day(t); await run(20); }
    expect(prices()).toEqual(LADDER);
    expect(m.cancel).not.toHaveBeenCalled();
    expect(stopped()).toHaveLength(1);
});

it('asleep over the close, awake at 14:52: stopped, not laid again', async () => {
    day('13:30:00');
    await open();
    await press('動態跟隨現價');
    await run(20);
    server = [];
    day('14:52:00');
    await run(20);
    expect(prices()).toEqual(LADDER);
    expect(stopped()).toHaveLength(1);
});

it('全撤 cancels the orders of this panel when the list has no tag, and nobody else\'s', async () => {
    await open();
    await press('鋪 ');
    server.push(row('other', 99, ''));
    await relist();
    await press('全撤');
    expect(m.cancelMany.mock.calls[0]?.[0]).toEqual(['f1', 'f2', 'f3', 'f4', 'f5']);
    expect(m.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'ok', title: '🧹 鋪單全撤' }));
});

it('orders of the panel that are not in the list: adds nothing, stops after 15 s, and 全撤 says they were not cancelled', async () => {
    await open();
    await press('動態跟隨現價');
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(prices()).toEqual(LADDER.slice(0, 4));
    server = server.slice(0, 2);
    await relist();
    await run(60);
    expect(prices()).toEqual(LADDER.slice(0, 4));
    expect(stopped()).toEqual([expect.objectContaining({ kind: 'err', body: expect.stringContaining('有 2 筆本面板送出的委託在委託列表找不到') })]);
    await press('全撤');
    expect(m.cancelMany.mock.calls[0]?.[0]).toEqual(['f1', 'f2']);
    expect(m.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'err', title: '鋪單沒有全部撤完', body: expect.stringContaining('2 筆本面板送出的委託在委託列表找不到') }));
    // nothing left to recognise: still not "none"
    await relist();
    await press('全撤');
    expect(m.cancelMany).toHaveBeenCalledOnce();
    expect(m.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'err', title: '鋪單沒有全部撤完' }));
});

it('new ids after a server restart are recognised by the book number, not by the sequence number alone', async () => {
    await open();
    await press('鋪 ');
    server = server.map((t, i) => ({ ...t, order: { ...t.order, ordno: `v000${i}` } }));
    await relist();
    server = server.map((t, i) => ({ ...t, order: { ...t.order, id: `new${i + 1}` } }));
    server.push(row('someone', 90, '', 's-f1')); // the same sequence number on another order
    await relist();
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual(LADDER);
    expect(m.cancel).not.toHaveBeenCalled();
    await press('全撤');
    expect(m.cancelMany.mock.calls[0]?.[0]).toEqual(['new1', 'new2', 'new3', 'new4', 'new5']);
});

it('orders that cannot be recognised: follow never adds, however often it is started', async () => {
    await open();
    await press('鋪 ');
    server = server.map((t, i) => row(`x${i}`, t.order.price + 50, '', `y${i}`));
    await relist();
    for (let i = 1; i <= 3; i += 1) {
        await press('動態跟隨現價');
        await run(40);
        expect(prices()).toEqual(LADDER);
        expect(stopped()).toHaveLength(i);
    }
    expect(m.cancel).not.toHaveBeenCalled();
});

it('two own orders with zeros for a sequence number, of which the list returns one row: follow stops, 全撤 says so', async () => {
    let n = 0;
    m.futures.mockImplementation(async (_c: unknown, req: { price: number }) => {
        const t = row('64e88605', req.price, '', '000000');
        if (n++ === 0) server.push({ ...t, order: { ...t.order, ordno: 'n0001' } });
        return t;
    });
    await open();
    await press('動態跟隨現價');
    await run(60);
    expect(prices()).toEqual(LADDER.slice(0, 4));
    expect(stopped()).toEqual([expect.objectContaining({ body: expect.stringContaining('有 4 筆') })]);
    await press('全撤');
    expect(m.cancelMany).not.toHaveBeenCalled();
    expect(m.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'err', title: '鋪單沒有全部撤完' }));
});

const ordno = (t: Trade, no: string): Trade => ({ ...t, order: { ...t.order, ordno: no } });
const owned = (...rows: Trade[]) => [...matchGridOrders(rows).owned.keys()];
const rec = (id: string, o: { seqno?: string; ordno?: string }) => (localStorage.setItem('sj-pro-grid-owners', '{}'), recordGridOwner)(account as Account, id, 'grid:p1', { code: 'TMFA7', action: 'Buy', ...o });

it('zeros are no number: the shared id is ours only with our book number', () => {
    const t = ordno(row('64e88605', 90, '', '000000'), 'n0001');
    rec('64e88605', { seqno: '000000' });
    expect(owned(t)).toEqual([]);
    rec('64e88605', { seqno: '000000', ordno: 'n0002' });
    expect(owned(t)).toEqual([]);
    rec('64e88605', { seqno: '000000', ordno: 'n0001' });
    expect(owned(t)).toEqual([t]);
    // an empty number, or 00 / 00000, says nothing: the id decides
    rec('f9', { seqno: '', ordno: '00000' });
    const f9 = ordno(row('f9', 90, '', 's-9'), 'v0009');
    expect(owned(f9)).toEqual([f9]);
});

it('two rows with the same sequence number and different book numbers', () => {
    const a = ordno(row('f1', 99, '', '123456'), 'v0001'), b = ordno(row('f1', 98, '', '123456'), 'v0002');
    rec('f1', { seqno: '123456' });
    expect(owned(a, b)).toEqual([]); // either could be ours: neither is cancelled
    expect(matchGridOrders([a, b]).missing(account as Account, 'grid:p1', contract)).toHaveLength(1);
    rec('f1', { seqno: '123456', ordno: 'v0002' });
    expect(owned(a, b)).toEqual([b]);
    expect(owned(a)).toEqual([]);
});

it('the same numbers on another day, account, product or side are another order', () => {
    rec('f1', { seqno: 's-f1', ordno: 'v0001' });
    recordGridOwner(account as Account, 'old', 'grid:p1'); // an earlier version: panel and time only
    const t = ordno(row('f1', 99, ''), 'v0001'), old = row('old', 90, '');
    expect(owned(t, old)).toEqual([t, old]);
    expect(owned({ ...t, contract: { ...t.contract, code: 'TXFA7' } })).toEqual([]);
    expect(owned({ ...t, order: { ...t.order, action: 'Sell' } })).toEqual([]);
    expect(owned({ ...t, account: { ...account, account_id: 'G' } } as unknown as Trade)).toEqual([]);
    vi.setSystemTime(new Date('2026-12-24T03:00:00+08:00')); // still the same day: the night session
    expect(owned(t)).toEqual([t]);
    vi.setSystemTime(new Date('2026-12-24T08:50:00+08:00'));
    expect(owned(t, old)).toEqual([]);
    // a reservation sent the day before, by its order time
    const reserved = { ...t, status: { ...t.status, order_ts: Date.parse('2026-12-23T09:30:02+08:00') / 1000 } };
    expect(owned(reserved)).toEqual([reserved]);
});

it('list times dated one day late: own orders of the night before stay known, others of today do not become ours', () => {
    const at = (r: Trade, time: string) => ({ ...r, status: { ...r.status, order_ts: Date.parse(time) / 1000 } });
    const missing = (t: Trade) => matchGridOrders([t]).missing(account as Account, 'grid:p1', contract).length;
    const own = ordno(row('f1', 99, ''), 'v0001');
    // laid in the night session: the same order day until 06:40, whatever date the list shows
    vi.setSystemTime(new Date('2026-12-23T22:00:00+08:00'));
    rec('f1', { seqno: 's-f1', ordno: 'v0001' });
    vi.setSystemTime(new Date('2026-12-24T03:00:00+08:00'));
    expect(owned(at(own, '2026-12-24T22:00:01+08:00'))).toHaveLength(1);
    // after 08:00 the next day the list dates it to-day 22:00
    vi.setSystemTime(new Date('2026-12-24T08:50:00+08:00'));
    expect(owned(at(own, '2026-12-24T22:00:01+08:00'))).toHaveLength(1);
    // laid at 05:30, before the day changes: dated tomorrow 05:30
    vi.setSystemTime(new Date('2026-12-24T05:30:00+08:00'));
    rec('f1', { seqno: 's-f1', ordno: 'v0001' });
    vi.setSystemTime(new Date('2026-12-24T08:50:00+08:00'));
    expect(owned(at(own, '2026-12-25T05:30:01+08:00'))).toHaveLength(1);
    // somebody else's order of to-day with the same numbers, at the time of day of yesterday's own order
    vi.setSystemTime(new Date('2026-12-23T09:00:00+08:00'));
    rec('f1', { seqno: 's-f1', ordno: 'v0001' });
    vi.setSystemTime(new Date('2026-12-24T09:30:00+08:00'));
    const today = at(own, '2026-12-24T09:00:01+08:00');
    expect(owned(today)).toEqual([]);
    expect(missing(today)).toBe(1);
});

it('a reservation whose order time changed on release: not touched, but reported as not found', () => {
    rec('f1', { seqno: 's-f1', ordno: 'v0001' });
    vi.setSystemTime(new Date('2026-12-24T08:50:00+08:00'));
    const t = ordno(row('f1', 99, ''), 'v0001');
    const released = { ...t, status: { ...t.status, order_ts: Date.parse('2026-12-24T08:30:01+08:00') / 1000 } };
    const missing = (...rows: Trade[]) => matchGridOrders(rows).missing(account as Account, 'grid:p1', contract).length;
    expect(owned(released)).toEqual([]);
    expect(missing(released)).toBe(1);
    expect(missing()).toBe(0);
    expect(missing({ ...released, status: { ...released.status, status: 'Cancelled' } })).toBe(0);
});

it("yesterday's record with the same id and no book number does not count once today's record has the row", () => {
    rec('f1', { seqno: '123456', ordno: '' });
    vi.setSystemTime(new Date('2026-12-24T09:30:00+08:00'));
    recordGridOwner(account as Account, 'f1', 'grid:p1', { code: 'TMFA7', action: 'Buy', seqno: '123456', ordno: '' });
    const t = ordno(row('f1', 99, '', '123456'), 'v0002');
    const { owned: mine, missing } = matchGridOrders([t]);
    expect([...mine.keys()]).toEqual([t]);
    expect(missing(account as Account, 'grid:p1', contract)).toEqual([]);
});

it('two own orders with the same id on one day keep a record each', () => {
    rec('f1', { seqno: '123456', ordno: 'v0001' });
    recordGridOwner(account as Account, 'f1', 'grid:p1', { code: 'TMFA7', action: 'Buy', seqno: '123456', ordno: 'v0002' });
    const a = ordno(row('f1', 99, '', '123456'), 'v0001'), b = ordno(row('f1', 98, '', '123456'), 'v0002');
    expect(owned(a, b)).toEqual([a, b]);
    expect(matchGridOrders([b]).missing(account as Account, 'grid:p1', contract)).toHaveLength(1);
});

it('storage that cannot be written: the panel still knows its own orders', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('quota'); } });
    await open();
    await press('動態跟隨現價');
    await run(60);
    expect(prices()).toEqual(LADDER);
    await press('全撤');
    expect(m.cancelMany.mock.calls[0]?.[0]).toEqual(['f1', 'f2', 'f3', 'f4', 'f5']);
});

it('a stock order sent long before the open is expected all day', () => {
    vi.setSystemTime(new Date('2026-12-23T07:50:00+08:00'));
    const stock = { ...account, account_type: 'S' } as unknown as Account;
    recordGridOwner(stock, 's1', 'grid:p1', { code: '2330', action: 'Buy' });
    vi.setSystemTime(new Date('2026-12-23T10:00:00+08:00'));
    expect(matchGridOrders([]).missing(stock, 'grid:p1', { code: '2330' })).toHaveLength(1);
});

it('a ladder laid just before the open is still expected in the list after it', async () => {
    vi.setSystemTime(new Date('2026-12-23T08:40:00+08:00'));
    rec('f1', { seqno: 's-f1' });
    vi.setSystemTime(new Date('2026-12-23T08:46:00+08:00'));
    expect(matchGridOrders([]).missing(account as Account, 'grid:p1', contract)).toHaveLength(1);
});

it('follow does not send while a manual lay is still sending', async () => {
    let go!: () => void;
    m.futures.mockImplementationOnce(async (_c: unknown, req: { price: number }) => {
        await new Promise<void>(resolve => { go = resolve; });
        const t = row('f0', req.price, ''); server.push(t); return t;
    });
    await open();
    let lay!: Promise<void>;
    await act(async () => { lay = btn('鋪 ').props.onClick(); });
    await press('動態跟隨現價');
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(prices()).toEqual([99]);
    await act(async () => { go(); await lay; });
    await relist();
    await run(40);
    expect(prices()).toEqual(LADDER);
});

const unknown = () => Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true });
it('a manual lay with an unknown result: follow stops once, never sends that level, 全撤 does not read as all done', async () => {
    m.futures.mockRejectedValueOnce(unknown());
    await open();
    await press('鋪 ');
    expect(prices()).toEqual([99]);
    await press('全撤');
    expect(m.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'err', body: expect.stringContaining('結果不確定') }));
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    await press('動態跟隨現價');
    await run(20);
    expect(prices()).toEqual([99]);
    expect(stopped()).toEqual([expect.objectContaining({ body: expect.stringContaining('結果不確定') })]);
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual(LADDER);
});

it.each(['an unknown result', 'an answer without an order id'])('follow with %s: stops, does not send the level again, 全撤 says it may stand', async how => {
    if (how === 'an unknown result') m.futures.mockRejectedValueOnce(unknown());
    else m.futures.mockResolvedValueOnce({ order: { id: '' } });
    await open();
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual([99]);
    expect(stopped()).toHaveLength(1);
    await press('全撤');
    expect(m.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'err', title: '鋪單沒有全部撤完' }));
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual(LADDER);
});

it('a moved price: follow cancels its own old levels and adds only the missing ones', async () => {
    m.cancel.mockImplementation(async (id: string) => { server = server.filter(t => t.order.id !== id); });
    await open();
    await press('鋪 ');
    server.push(row('other', 99, ''));
    await relist();
    m.last = '101';
    await relist();
    await press('動態跟隨現價');
    await run(30);
    expect(m.cancel.mock.calls.map(c => c[0])).toEqual(['f5']);
    expect(prices()).toEqual([...LADDER, 100]);
});

it('a record of an earlier version (panel and time only) still finds the futures order', async () => {
    recordGridOwner(account as Account, 'old90', 'grid:p1');
    server = [row('old90', 90, '')];
    await open();
    await press('全撤');
    expect(m.cancelMany.mock.calls[0]?.[0]).toEqual(['old90']);
});
