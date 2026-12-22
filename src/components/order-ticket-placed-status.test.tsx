// #572 下單面板送出後的狀態列跟著委託列更新，用字和委託列相同；改價通知寫未成交量。
// 走真的 trading-state：送單回應與委託／成交回報都從入口送進去。
import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeOrderReport, normalizeOrderEvent, type OrderEventReport } from '../lib/order-report';
import type { TradeObservation } from '../lib/trade-observations';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';

const m = vi.hoisted(() => {
    const account = (type: string) => ({ account_type: type, broker_id: 'BR', account_id: `99887766${type}`, signed: true, person_id: '', username: '' });
    return {
        F: account('F'), S: account('S'),
        order: null as ((r: OrderEventReport) => void) | null,
        response: null as ((v: TradeObservation) => void) | null,
        send: vi.fn(), register: vi.fn(),
    };
});
vi.setConfig({ testTimeout: 30_000 }); // 每個測試重新載入整個面板
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: [m.F, m.S], selectedStock: m.S, selectedFutures: m.F, loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {}, refreshAccounts: vi.fn() };
});
vi.mock('../lib/boot', () => ({ subscribeTradeReports: vi.fn(async () => undefined) }));
vi.mock('../lib/trade-observations', () => ({ onTradeResponse: (cb: typeof m.response) => { m.response = cb; return vi.fn(); } }));
vi.mock('../lib/stream', async orig => ({ ...(await orig<typeof import('../lib/stream')>()), ensureStream: vi.fn(), getStreamStatus: () => 'live',
    onOrderEvent: (cb: typeof m.order) => { m.order = cb; return vi.fn(); } }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: vi.fn(), accountConfirmLabel: () => '' }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: m.send, placeStockOrder: m.send,
    fetchPositions: vi.fn(async () => []), fetchTrades: vi.fn(async () => []), fetchAccountBalance: vi.fn(), fetchMargin: vi.fn(async () => ({})),
    fetchTradeCacheHealth: vi.fn(async () => ({ state: 'Healthy', reasons: [] })) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: m.register, registrationFailureText: () => '保護未確認', validateBracketRequest: () => null }));
vi.mock('../lib/execution/background-bracket', () => ({ backgroundBracketEligible: () => false, bracketRequestFor: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('./conditional-panel', () => ({ ConditionalBracketCards: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: '100' } }), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
vi.mock('../ui', () => import('../ui/test-double'));

type Fields = Record<string, unknown>;
type Market = 'F' | 'S' | 'Odd';
const T0 = 1789200000;
const acct = (k: Market) => k === 'F' ? m.F : m.S;
const contractOf = (k: Market) => k === 'F' ? { code: 'TXF', full_code: 'TXFI6', security_type: 'FUT', exchange: 'TAIFEX' } : { code: '2330', security_type: 'STK', exchange: 'TSE' };
const lotOf = (k: Market) => k === 'F' ? {} : { order_lot: k === 'Odd' ? 'IntradayOdd' : 'Common', order_cond: 'Cash' };
let ts = 0;
const report = (k: Market, op = 'New', order: Fields = {}, status: Fields = {}, operation: Fields = {}) => normalizeOrderEvent({ state: '', data: { [k === 'F' ? 'FuturesOrder' : 'StockOrder']: {
    operation: { op_type: op, op_code: '00', op_msg: '', ...operation },
    order: { account: acct(k), id: 'o1', seqno: '003627', ordno: 'v000F', action: 'Buy', price: 100, quantity: 3, price_type: 'LMT', order_type: 'ROD', oc_type: 'Auto', ...lotOf(k), ...order },
    status: { exchange_ts: T0 + ++ts, order_quantity: 3, cancel_quantity: 0, modified_price: 0, ...status }, contract: contractOf(k),
} } })!;
let seq = 0;
const deal = (k: Market, quantity: number) => normalizeOrderEvent({ state: '', data: { [k === 'F' ? 'FuturesDeal' : 'StockDeal']: {
    trade_id: 'o1', seqno: '003627', ordno: k === 'F' ? 'v000FK1Y' : 'v000F', exchange_seq: `m${++seq}`, broker_id: 'BR', account_id: acct(k).account_id,
    ...contractOf(k), ...lotOf(k), action: 'Buy', price: 100, quantity, ts: T0 + ++ts, combo: false, subaccount: '',
} } })!;
const response = (k: Market, status = 'PendingSubmit', order: Fields = {}): Trade => ({
    contract: { code: k === 'F' ? 'TXFI6' : '2330', security_type: k === 'F' ? 'FUT' : 'STK', exchange: k === 'F' ? 'TAIFEX' : 'TSE', target_code: '' },
    order: { id: 'o1', seqno: '003627', ordno: '', action: 'Buy', price: 100, quantity: 3, account: acct(k), ...lotOf(k), ...order },
    status: { id: 'o1', status, status_code: '', msg: '', order_ts: T0, order_quantity: 3, deal_quantity: 0, cancel_quantity: 0, modified_price: 0, deals: [] },
} as unknown as Trade);

let store: typeof import('../lib/trading-state');
let view: ReactTestRenderer | undefined;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const line = () => view!.root.findAll(n => n.type === 'span').map(text).filter(t => /#003627/.test(t));
const emit = async (...reports: OrderEventReport[]) => { for (const r of reports) await act(async () => { m.order!(r); await vi.advanceTimersByTimeAsync(50); }); };
const press = async () => { await act(async () => { await view!.root.findAllByType('button').find(b => /買進下單|確認買進/.test(text(b)))!.props.onClick(); }); };
/** 按兩下送出；`before` 是比送單回應早到的回報。 */
async function place(k: Market, before: OrderEventReport[] = [], reply = response(k), bracket = false) {
    m.send.mockImplementation(async () => {
        for (const r of before) m.order!(r);
        m.response!({ trade: reply, account: acct(k) });
        return reply;
    });
    const { OrderTicket } = await import('./order-ticket');
    const contract = { ...contractOf(k), code: k === 'F' ? 'TXFI6' : '2330', name: 'x', reference: 100 } as unknown as ContractInfo;
    function Host() { store.useTradingState(); return createElement(OrderTicket, { contract, onPlaced: vi.fn() }); }
    await act(async () => { view = create(createElement(Host)); });
    if (bracket) await act(async () => { view!.root.findAll(n => n.props['data-testid'] === 'ticket-bracket-toggle')[0]!.props.onClick(); });
    await press(); await press();
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(m.send).toHaveBeenCalledTimes(1);
}

beforeEach(async () => {
    vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(T0 * 1000);
    ts = 0; seq = 0;
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, cb: (lock: object) => unknown) => cb({}) } });
    vi.stubGlobal('BroadcastChannel', undefined); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    store = await import('../lib/trading-state');
});
afterEach(async () => { await act(async () => { view?.unmount(); }); view = undefined; vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe.each(['F', 'S', 'Odd'] as const)('the ticket status line follows the order (%s)', k => {
    it('sent, accepted, partly filled, filled', async () => {
        await place(k);
        expect(line()).toEqual(['▸ 送出中 #003627']);
        await emit(report(k)); expect(line()).toEqual(['▸ 已委託 #003627']);
        await emit(deal(k, 1)); expect(line()).toEqual(['▸ 部分成交 #003627']);
        await emit(deal(k, 2)); expect(line()).toEqual(['▸ 全部成交 #003627']);
    });
    it('cancelled', async () => {
        await place(k); await emit(report(k), report(k, 'Cancel', {}, { cancel_quantity: 3, order_quantity: 0 }));
        expect(line()).toEqual(['▸ 已取消 #003627']);
    });
    it('rejected after the response', async () => {
        await place(k); await emit(report(k, 'New', {}, {}, { op_code: '88', op_msg: '餘額不足' }));
        expect(line()).toEqual(['▸ 失敗 #003627']);
    });
    it('a response arriving after the fill shows the fill', async () => {
        await place(k, [report(k), deal(k, 3)]);
        expect(line()).toEqual(['▸ 全部成交 #003627']);
    });
});

it('futures reservation: 預約中 until it gets an order number', async () => {
    await place('F'); await emit(report('F', 'New', { ordno: '00000' }, {}, { op_msg: '預約完成' }));
    expect(line()).toEqual(['▸ 預約中 #003627']);
    await emit(report('F')); expect(line()).toEqual(['▸ 已委託 #003627']);
});
it('exchange return ends as 已取消', async () => {
    await place('F'); await emit(report('F'), report('F', 'Reject', { quantity: 0, price: 120 }, {}, { op_msg: '超過動態價格穩定標準' }));
    expect(line()).toEqual(['▸ 已取消 #003627']);
});
it("another order, or the same id in another account, does not change the line", async () => {
    await place('F'); await emit(report('F', 'New', { id: 'o2' }), report('S'), deal('S', 3));
    expect(line()).toEqual(['▸ 送出中 #003627']);
});
it('bracket entry: the line follows the entry; a failed registration message stays', async () => {
    m.register.mockResolvedValue(undefined);
    await place('F', [], response('F'), true); await emit(report('F'), deal('F', 3));
    expect(line()).toEqual(['▸ 全部成交 #003627']);
});
it('bracket registration failure is not replaced by the order status', async () => {
    m.register.mockRejectedValue(new Error('x'));
    await place('F', [], response('F'), true); await emit(report('F'), deal('F', 3));
    expect(line()).toEqual([expect.stringContaining('進場單已送出 #003627；保護未確認')]);
});

it('a response without an id never takes the status of another id-less row', async () => {
    const shown = () => view!.root.findAll(n => n.type === 'span').map(text).filter(t => t.startsWith('▸'));
    await place('F', [], response('F', 'Failed', { id: '' }));
    await act(async () => { view!.unmount(); }); m.send.mockClear();
    await place('F', [], response('F', 'PendingSubmit', { id: '', seqno: '' }));
    expect(shown()).toEqual(['▸ 送出中']);
});
it.each(['', '000000'])('a row with seqno %j may be another order sharing the id: the line keeps the response', async seqno => {
    await place('F', [], response('F', 'PendingSubmit', { seqno }));
    const before = view!.root.findAll(n => n.type === 'span').map(text).filter(t => t.startsWith('▸'));
    await emit(report('F', 'New', { seqno: '000000' }), deal('F', 3));
    expect(store.getTradingState().trades.some(t => t.status.status === 'Filled')).toBe(true);
    expect(view!.root.findAll(n => n.type === 'span').map(text).filter(t => t.startsWith('▸'))).toEqual(before);
    expect(before[0]).toContain('送出中');
});
it('an active order with nothing left reads like the order table', async () => {
    const reply = response('F', 'Submitted');
    await place('F', [], { ...reply, status: { ...reply.status, cancel_quantity: 3 } });
    expect(line()).toEqual(['▸ 無未成交量 #003627']);
});

describe('改價成功 states what is still working', () => {
    const said = (r: OrderEventReport) => describeOrderReport(r, store.reportedOrderRemaining(r)).lines[0]!.text;
    // 期貨改價回報的數量是原委託口數，證券的 status.order_quantity 是剩餘量
    it.each([['F', '買進 TXF 1 口 改價 → 101.00'], ['S', '買進 2330 1 張 改價 → 101.00'], ['Odd', '買進 2330 1 股 改價 → 101.00']] as const)('%s: 3, one filled, reduced by one', async (k, expected) => {
        await place(k);
        await emit(report(k), deal(k, 1));
        const cut = k === 'F' ? report(k, 'UpdateQty', { quantity: 1 }, { order_quantity: 1, cancel_quantity: 1 }) : report(k, 'UpdateQty', {}, { order_quantity: 1, cancel_quantity: 1 });
        await emit(cut);
        const price = report(k, 'UpdatePrice', { price: 101 }, { order_quantity: k === 'F' ? 3 : 1, modified_price: 101 });
        expect(said(price)).toBe(expected);
        await emit(price); expect(said(price)).toBe(expected);
    });
    it.each(['000000', ''])('orders sharing one id (seqno %j) never show each other\'s quantity', async seqno => {
        await place('F');
        const A = { id: 'shared', seqno: '000000', ordno: 'a0001' };
        await emit(report('F', 'New', A));
        const price = report('F', 'UpdatePrice', { ...A, seqno, ordno: 'b0002', quantity: 5, price: 101 }, { order_quantity: 5 });
        expect(store.getTradingState().trades.some(t => t.order.id === 'shared')).toBe(true);
        expect(said(price)).toBe('買進 TXF 改價 → 101.00');
        await emit(price); expect(said(price)).toBe('買進 TXF 改價 → 101.00');
    });
    it('leaves the quantity out when the order row is unknown or already ended', async () => {
        await place('F');
        const price = report('F', 'UpdatePrice', { id: 'gone', price: 101 });
        expect(said(price)).toBe('買進 TXF 改價 → 101.00');
        await emit(report('F'), deal('F', 3));
        expect(said(report('F', 'UpdatePrice', { price: 101 }))).toBe('買進 TXF 改價 → 101.00');
    });
});
