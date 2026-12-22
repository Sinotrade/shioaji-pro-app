// The server gave up waiting for the broker: HTTP 200, Failed, 74010, no order
// number. The order may stand, so it is an unknown result, never "not sent".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';

const F1 = { account_type: 'F', broker_id: 'fixture', account_id: 'F1', signed: true, username: '', person_id: '' } as Account;
const S1 = { ...F1, account_type: 'S', account_id: 'S1' } as Account;
const H1 = { ...F1, account_type: 'H', account_id: 'H1' } as Account;
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: [F1, S1, H1] }), subscribeAccounts: () => () => undefined,
    accountFor: (type: string) => (type === 'S' ? S1 : F1) }));

import { classifyOrderError } from './order-outcome';
import { observeServerInfo, beginServerInfoRequest, forgetServerInfo } from './server-info-store';
import { fetchTrades, placeComboOrder, placeFuturesOrder, placeStockOrder, type ServerInfo } from './shioaji';
import { listingRowFinality } from './bracket-core';
import { remainingWorkingOrderQuantity } from './working-order-quantity';
import { closeSend, isRefusalReport, openSendsLike, ordersLike, sentOrderOf } from './order-refusal';
import { onTradeResponse } from './trade-observations';
import { placeUsOrder, fetchUsTrades } from './us/us-api';

const future = { code: 'TMFR1', target_code: 'TMFL6', security_type: 'FUT', exchange: 'TAIFEX' } as ContractBase;
const stock = { code: '2890', security_type: 'STK', exchange: 'TSE' } as ContractBase;
const order = { action: 'Buy' as const, price: 100, quantity: 1, price_type: 'LMT' as const, order_type: 'ROD' as const, octype: 'Auto' as const };
/** What the server answers; `over` changes the status, `id` the order id. */
const answer = (over: Record<string, unknown> = {}, id = 'fixture-id') => ({
    contract: future, order: { ...order, id, seqno: '', ordno: '', account: F1 },
    status: { id, status: 'Failed', status_code: '74010', msg: '處理中, 請再確認委託狀態', order_quantity: 0, deal_quantity: 0, cancel_quantity: 0, deals: [], ...over },
});
const fetchMock = vi.fn();
const answers = (body: unknown) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Error & Record<string, unknown>);

const SENDS = {
    futures: () => placeFuturesOrder(future, order, F1),
    stock: () => placeStockOrder(stock, { ...order, order_lot: 'Common' }, S1),
    combo: () => placeComboOrder({ legs: [] }, order, F1),
    US: () => placeUsOrder({ code: 'AAPL', exchange: 'NASDAQ' }, { action: 'Buy', price: '1', quantity: 1, price_type: 'LMT', time_in_force: 'DAY' }, H1),
};

beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, run: (lock: object) => unknown) => run({}) } });
    forgetServerInfo('');
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
});
afterEach(() => vi.unstubAllGlobals());

describe.each(Object.entries(SENDS))('%s: Failed without the broker\'s answer', (_name, send) => {
    it.each<[string, Record<string, unknown>]>([
        ['74010', { }],
        ['another code, 請再確認委託狀態', { status_code: '1', msg: '連線逾時,請再確認委託狀態' }],
        ...['74014', '30004', '20057', '20058'].map((code): [string, Record<string, unknown>] => [code, { status_code: code, msg: '委託失敗' }]),
        ['a code without any message', { status_code: '99999', msg: '' }],
        ['忙線中', { status_code: '2', msg: '忙線中, 請稍後再查' }],
    ])('%s is an unknown result, sent once', async (_case, over) => {
        answers(answer(over));
        const e = await failure(send());
        expect(classifyOrderError(e)).toBe('unknown');
        expect(e.mutationNotStarted).toBeUndefined();
        expect(e.orderId).toBe('fixture-id');
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('without an order id it stays unknown', async () => {
        answers(answer({}, ''));
        const e = await failure(send());
        expect(classifyOrderError(e)).toBe('unknown');
        expect(e.orderId).toBeUndefined();
    });

    it('any other Failed is still a refusal', async () => {
        answers(answer({ status_code: '88', msg: '額度不足' }));
        const e = await failure(send());
        expect(e.mutationNotStarted).toBe(true);
        expect(e.message).toBe('額度不足');
    });
});

// What the simulation server answers and lists instead.
it.each([
    ['refused by risk control on a reservation', { status_code: '88', msg: '額度不足' }, '00000', true],
    ['88 without a reason', { status_code: '88', msg: '' }, '', true],
    ['outside trading hours', { status_code: '74009', msg: '非交易時間' }, '', true],
    ['listed as refused with another code and no reason', { status_code: '99', msg: '' }, 'X00G3', true],
    ['listed as refused without a reason or a number', { status_code: '99', msg: '', listed: true }, '', true],
    ['accepted, no message', { status: 'PendingSubmit', status_code: '00', msg: '' }, 'X00G3', false],
])('%s is never an unknown result', async (_name, over, ordno, refused) => {
    const row = answer(over);
    row.order.ordno = ordno;
    answers(row);
    if ('listed' in over) { /* as the answer of a send it is unknown, see above */ } else if (refused) expect(classifyOrderError(await failure(SENDS.stock()))).not.toBe('unknown');
    else await expect(SENDS.stock()).resolves.toBeTruthy();
    answers([row, row]);
    const want = refused ? 'Failed' : 'PendingSubmit';
    expect((await fetchTrades('F', F1, { refresh: true })).map(t => t.status.status)).toEqual([want, want]);
    expect((await fetchUsTrades(H1)).map(t => t.status.status)).toEqual([want, want]);
});

it('the order is listed as 未確認 by its id, only when it has one', async () => {
    const seen: string[] = [];
    const off = onTradeResponse(({ trade }) => seen.push(`${trade.order.id}:${trade.status.status}`));
    for (const id of ['fixture-id', '']) { answers(answer({}, id)); await failure(SENDS.futures()); }
    answers(answer({ status_code: '88', msg: '額度不足' }));
    await failure(SENDS.futures());
    off();
    expect(seen).toEqual(['fixture-id:Inactive']);
});

it('the order list: such a row is not final, a refusal is', async () => {
    answers([answer(), answer({ status_code: '88', msg: '額度不足' }), answer({ status: 'Submitted' })]);
    const states = (rows: { status: { status: string } }[]) => rows.map(r => r.status.status);
    expect(states(await fetchTrades('F', F1, { refresh: true }))).toEqual(['Inactive', 'Failed', 'Submitted']);
    expect(states(await fetchUsTrades(H1))).toEqual(['Inactive', 'Failed', 'Submitted']);
});

it('a listed row or a report ends an order only when it is a real refusal', () => {
    const row = (over: Record<string, unknown> = {}) => answer(over) as unknown as Parameters<typeof listingRowFinality>[0];
    expect(listingRowFinality(row())).toBe('working');
    expect(listingRowFinality(row({ status_code: '88', msg: '額度不足' }))).toBe('ended');
    const report = { kind: 'order', opType: 'New', failed: true, opCode: '88', opMsg: '額度不足' };
    expect(isRefusalReport(report)).toBe(true);
    expect(isRefusalReport({ ...report, opMsg: '' })).toBe(true); // the broker's own answer
    expect(isRefusalReport({ ...report, opCode: '74010', opMsg: '處理中, 請再確認委託狀態' })).toBe(false);
});

it('an unknown row takes its quantity and can be cancelled only while it has an id', async () => {
    answers([answer(), answer({}, ''), answer({ status_code: '88', msg: '額度不足' })]);
    const rows = await fetchTrades('F', F1, { refresh: true });
    expect(rows.map(remainingWorkingOrderQuantity)).toEqual([1, 0, 0]);
});

it('a send is open until its answer, and after an unknown one until it is settled', async () => {
    const probe = { at: Date.now(), code: '2890', action: 'Buy', price: 100, quantity: 1, price_type: 'LMT', order_lot: 'Common' };
    const before = openSendsLike(probe);
    let reply!: (r: Response) => void;
    fetchMock.mockImplementation(() => new Promise(r => { reply = r; }));
    const send = SENDS.stock();
    expect(openSendsLike(probe)).toBe(before + 1);
    await vi.waitFor(() => expect(reply).toBeTruthy());
    reply(new Response(JSON.stringify(answer({ status: 'Submitted', status_code: '00', msg: '' }))));
    await send;
    expect(openSendsLike(probe)).toBe(before);
    answers(answer({ status_code: '88', msg: '額度不足' }));
    await failure(SENDS.stock());
    expect(openSendsLike(probe)).toBe(before);
    answers(answer({}, ''));
    const sent = sentOrderOf(await failure(SENDS.stock()))!;
    expect(openSendsLike(probe)).toBe(before + 1);
    closeSend(sent);
    expect(openSendsLike(probe)).toBe(before);
    answers(answer({}, 'T9'));
    await failure(SENDS.stock());
    const listed = (status: string, msg = '') => [{ order: { ...probe, id: 'T9' }, status: { status, status_code: '99', msg } }];
    expect(openSendsLike(probe, listed('Failed'))).toBe(before + 1);
    // #637: listed like a reservation but 結果未確認: its result is still open
    const unconfirmed = (status: string) => listed(status).map(r => ({ ...r, order: { ...r.order, ordno: '00000' }, status: { ...r.status, status_code: '0', msg: '價格超過漲跌幅範圍' } }));
    expect(openSendsLike(probe, unconfirmed('PendingSubmit'))).toBe(before + 1);
    expect(openSendsLike(probe, listed('Submitted'))).toBe(before);
});

it('a stock send without an id is found by its content', async () => {
    answers(answer({}, ''));
    const sent = sentOrderOf(await failure(SENDS.stock()))!;
    const listed = (over: object = {}, ts = sent.at / 1000 + 1) => ({ order: { id: 'new', action: 'Buy', price: 100, quantity: 1, price_type: 'LMT', order_lot: 'Common', order_cond: 'Cash', ...over },
        status: { status: 'Submitted', order_ts: ts } });
    expect(ordersLike(sent, [listed()])).toHaveLength(1);
    for (const over of [{ price: 101 }, { quantity: 2 }, { action: 'Sell' }, { order_lot: 'IntradayOdd' }, { order_cond: 'MarginTrading' }, { custom_field: 'grid' }, { id: '' }])
        expect(ordersLike(sent, [listed(over)])).toHaveLength(0);
    expect(ordersLike(sent, [listed({}, sent.at / 1000 - 60)])).toHaveLength(0);
});

it('futures: a 鋪單 send counts as one like a 觸價單 send, production lists no tag', async () => {
    const tagged = () => placeFuturesOrder(future, { ...order, custom_field: 'grid' }, F1);
    answers(answer({}, ''));
    const grid = sentOrderOf(await failure(tagged()))!;
    const trigger = sentOrderOf(await failure(SENDS.futures()))!;
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)).futures_order.custom_field).toBe('grid'); // still sent
    // one order listed, without the tag: it can be either, so it is not bound
    const row = { order: { id: 'new', action: order.action, price: order.price, quantity: order.quantity, price_type: order.price_type, custom_field: '' },
        status: { status: 'Submitted', order_ts: trigger.at / 1000 + 1 } };
    expect(ordersLike(trigger, [row])).toHaveLength(1);
    expect(ordersLike(grid, [row])).toHaveLength(1);
    const open = openSendsLike(trigger, [row]);
    expect(open).toBeGreaterThanOrEqual(2);
    expect(openSendsLike(grid, [row])).toBe(open);
    closeSend(grid);
    expect(openSendsLike(trigger, [row])).toBe(open - 1);
    closeSend(trigger);
});
