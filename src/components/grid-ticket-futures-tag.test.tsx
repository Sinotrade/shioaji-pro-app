import '../test/server-mode-confirmed';
// 期貨委託的列表與回報不帶回 custom_field（永遠是空字串）：跟隨與全撤仍要認得自己送的單
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
import { GridTicket } from './grid-ticket';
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
const el = () => createElement(GridTicket, { panelId: 'p1', contract, trades: server.map(t => ({ ...t, order: { ...t.order, custom_field: blank } })) });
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

it('after a server restart: new ids are followed by the sequence number; an old id on another order is not ours', async () => {
    await open();
    await press('鋪 ');
    server = server.map((t, i) => row(`new${i + 1}`, t.order.price, '', t.order.seqno));
    server.push(row('f1', 90, '', 's-someone'));
    await relist();
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual(LADDER);
    expect(m.cancel).not.toHaveBeenCalled();
    await press('全撤');
    expect(m.cancelMany.mock.calls[0]?.[0]).toEqual(['new1', 'new2', 'new3', 'new4', 'new5']);
});

it('a restart that also changed the numbers: follow adds no second ladder', async () => {
    await open();
    await press('鋪 ');
    server = server.map((t, i) => row(`x${i}`, t.order.price, '', `y${i}`));
    await relist();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual(LADDER);
    expect(stopped()).toHaveLength(1);
    // started again without a look: the same five are standing, so still none is sent twice
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual(LADDER);
});

it('a manual lay with an unknown result: follow stops instead of sending that level, 全撤 does not read as all done', async () => {
    m.futures.mockRejectedValueOnce(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true }));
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
});

it('follow stops when an answer has no order id', async () => {
    m.futures.mockResolvedValue({ order: { id: '' } });
    await open();
    await press('動態跟隨現價');
    await run(40);
    expect(prices()).toEqual([99]);
    expect(stopped()).toEqual([expect.objectContaining({ body: expect.stringContaining('委託編號') })]);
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
