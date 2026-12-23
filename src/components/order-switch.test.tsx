// 同一格切換一般／閃電：切換只換畫面。閃電一定鎖回；不送單、不改單、不刪單、不動停損停利；
// 處理中或等確認時不能切；剛換完內容不收操作；兩邊各用自己的帳戶；數量規則
import { createElement, useRef, useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';
import appSource from '../App.tsx?raw';

const m = vi.hoisted(() => ({
    quick: vi.fn(), exit: vi.fn(), future: vi.fn(), stock: vi.fn(), cancel: vi.fn(), update: vi.fn(), notify: vi.fn(), select: vi.fn(),
    stop: vi.fn(), addTrigger: vi.fn(), modifyTrigger: vi.fn(), removeTrigger: vi.fn(), bracket: vi.fn(),
    pending: null as object | null, listeners: new Set<() => void>(), store: new Map<string, string>(), lot: 'Common', confirmOn: false,
    asked: null as (() => Promise<void>) | null,
}));
const h = vi.hoisted(() => {
    const acct = (account_type: string, account_id: string) => ({ account_type, broker_id: 'BR', account_id, signed: true, person_id: '', username: '' });
    return { S1: acct('S', 'DEMOS1'), S2: acct('S', 'DEMOS2'), F1: acct('F', 'DEMOF1') };
});
const { S1 } = h as unknown as Record<'S1', Account>;
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/account-store', () => {
    const state = () => ({ loaded: true, accounts: [h.S1, h.S2, h.F1], selectedStock: h.S1, selectedFutures: h.F1 });
    return { ensureAccounts: () => undefined, useAccounts: state, getAccountState: state, selectAccount: m.select, subscribeAccounts: () => () => {} };
});
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashStopProtections: m.stop, flashAddTrigger: m.addTrigger, flashModifyTrigger: m.modifyTrigger, flashRemoveTrigger: m.removeTrigger, flashPlaceBracket: m.bracket }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useTradingLive: () => true, useQuote: () => ({ tick: { close: '100', volume: 1 } }) }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: { tick: { close: '100', volume: 1 } }, snapshot: undefined, book: undefined }) }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), cancelOrder: m.cancel, cancelOrders: m.cancel, updateOrder: m.update, placeFuturesOrder: m.future, placeStockOrder: m.stock }));
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: m.quick,
    // 股票平倉：確認價格之後、送單之前才取消停損停利
    placeStockExitByShares: async (...args: unknown[]) => { await m.asked?.(); await (args[4] as { beforeOrders?: () => Promise<void> } | undefined)?.beforeOrders?.(); return m.exit(...args); } }));
vi.mock('../lib/order-confirm', () => ({
    requestOrderConfirm: vi.fn(async () => true), accountConfirmLabel: (a: Account) => a.account_id,
    subscribeOrderConfirm: (l: () => void) => { m.listeners.add(l); return () => { m.listeners.delete(l); }; }, getPendingOrderConfirm: () => m.pending,
}));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: m.confirmOn }) }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('../lib/stream', async (original) => ({ ...(await original<object>()), getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0 }));
vi.mock('../lib/utils/ticksize', () => ({ roundToTick: (_c: unknown, p: number) => p, stepPrice: (_c: unknown, p: number, step: number) => p + step }));
import { FlashOrder } from './flash-order';
import { ORDER_SWITCH_SETTLE_MS, OrderSwitchBar, OrderSwitchBody, useOrderSwitch, type OrderView } from './order-switch';
import { OrderTicket, type TicketDraftRef } from './order-ticket';
import { provideTradingSnapshot } from '../lib/trading-snapshot';
import { requestOrderConfirm } from '../lib/order-confirm';
import { setPickedPrice } from '../lib/price-sync';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';

const stk = { code: '2317', name: '示範', security_type: 'STK', exchange: 'TSE', reference: 100, limit_up: 110, limit_down: 90, day_trade: 'Yes' } as unknown as ContractInfo;
const other = { ...stk, code: '2330' } as ContractInfo;
const working = { account: S1, contract: { code: '2317', security_type: 'STK' },
    order: { id: 'w1', seqno: 'w1', ordno: 'w1', account: S1, action: 'Buy', price: 99, quantity: 2, order_lot: 'Common', order_cond: 'Cash', daytrade_short: false },
    status: { id: 'w1', status: 'Submitted', order_ts: Date.now() / 1000, order_quantity: 2, deal_quantity: 0, cancel_quantity: 0, deals: [] } } as unknown as Trade;
const held = { id: 1, code: '2317', direction: 'Buy', quantity: 2, price: 95, last_price: 100, pnl: 0, yd_quantity: 2, cond: 'Cash', account: S1 };

function Panel({ contract, start, flash }: { contract: ContractInfo; start: OrderView; flash?: Record<string, unknown> }) {
    const [view, setView] = useState<OrderView>(start);
    const state = useOrderSwitch(view, setView);
    const draft: TicketDraftRef = useRef(null);
    return createElement('section', null,
        createElement(OrderSwitchBar, { state }),
        createElement(OrderSwitchBody, { state, children: view === 'ticket'
            ? createElement(OrderTicket, { contract, onPlaced: vi.fn(), draft })
            : createElement(FlashOrder, { contract, trades: [working], positions: [held], ...flash } as never) }));
}

const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
let view: ReactTestRenderer;
const all = (label: string) => view.root.findAllByType('button').filter(b => text(b).includes(label));
const button = (label: string) => all(label)[0]!;
const tab = (label: '一般' | '閃電') => view.root.findAllByType('button').find(b => text(b) === label)!;
const click = async (b: ReactTestInstance) => { await act(async () => { await b.props.onClick?.({}); }); };
const go = async (label: '一般' | '閃電') => { await click(tab(label)); };
const body = () => view.root.findAll(n => typeof n.type === 'string' && n.props['data-testid'] === 'order-switch-body')[0]!;
const qty = () => view.root.findAllByType('input').map(i => String(i.props.value));
const mount = async (props: Partial<Parameters<typeof Panel>[0]> = {}) => {
    await act(async () => { view = create(createElement(Panel, { contract: stk, start: 'flash', ...props })); });
};
const show = async (props: Partial<Parameters<typeof Panel>[0]>) => {
    await act(async () => { view.update(createElement(Panel, { contract: stk, start: 'flash', ...props })); });
};
/** 送單、改單、刪單、觸價與停損停利的每一個出口 */
const MUTATIONS = ['quick', 'exit', 'future', 'stock', 'cancel', 'update', 'stop', 'addTrigger', 'modifyTrigger', 'removeTrigger', 'bracket'] as const;
const mutated = () => MUTATIONS.filter(k => m[k].mock.calls.length > 0);
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    m.pending = null; m.listeners.clear(); m.store.clear(); m.confirmOn = false; m.asked = null; provideTradingSnapshot(() => ({}));
    m.stop.mockResolvedValue({ stopped: 0, blocked: [], failed: [], restore: [] });
    m.quick.mockResolvedValue({ status: { status: 'PendingSubmit' }, order: { id: 'q1' } });
    m.exit.mockResolvedValue([]);
    m.stock.mockResolvedValue({ status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } });
    m.cancel.mockResolvedValue([]);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.store.get(k) ?? null, setItem: (k: string, v: string) => { m.store.set(k, v); } });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    // 模式已確認（模擬）：未知時按送出會先問 /info
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
});
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('switching re-locks an armed flash and an armed ticket every time', async () => {
    await mount();
    await click(button('啟用閃電下單'));
    expect(text(view.root)).toContain('點價即下單');
    await go('一般');
    await click(button('買進下單'));
    expect(text(view.root)).toContain('確認買進');
    await go('閃電');
    expect(text(view.root)).not.toContain('點價即下單');
    expect(button('啟用閃電下單')).toBeTruthy();
    await go('一般');
    expect(text(view.root)).not.toContain('確認買進');
    expect(mutated()).toEqual([]);
});

it('switching back and forth sends, amends and cancels nothing, and leaves 觸價單／停損停利 alone', async () => {
    await mount();
    await click(button('啟用閃電下單'));
    for (let i = 0; i < 3; i++) { await go('一般'); await go('閃電'); }
    await act(async () => { vi.advanceTimersByTime(ORDER_SWITCH_SETTLE_MS * 4); });
    expect(mutated()).toEqual([]);
});

it('the panel content takes no click or key right after a switch, and does again afterwards', async () => {
    await mount();
    expect(body().props.inert).toBe(false);
    await go('一般');
    expect(body().props.inert).toBe(true);
    await act(async () => { vi.advanceTimersByTime(ORDER_SWITCH_SETTLE_MS - 1); });
    expect(body().props.inert).toBe(true);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(body().props.inert).toBe(false);
    // 切換鈕在內容外面：焦點留在切換鈕，不會被移到下單鈕
    expect(body().findAll(n => n === tab('一般'))).toHaveLength(0);
});

it('switching there and back quickly keeps the block for the full time after the last switch', async () => {
    await mount();
    await go('一般');
    await act(async () => { vi.advanceTimersByTime(ORDER_SWITCH_SETTLE_MS - 100); });
    await go('閃電');
    expect(body().props.inert).toBe(true);
    await act(async () => { vi.advanceTimersByTime(ORDER_SWITCH_SETTLE_MS - 1); });
    expect(body().props.inert).toBe(true);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(body().props.inert).toBe(false);
});

it('the ticket does not take a price clicked before it was shown, and takes one clicked afterwards', async () => {
    setPickedPrice('2317', 93);
    await mount();
    await go('一般');
    expect(qty()).toContain('100');
    expect(qty()).not.toContain('93');
    await act(async () => { setPickedPrice('2317', 95); });
    expect(qty()).toContain('95');
});

it('平倉 holds the switch from the click, while it still waits for the cross-window lock', async () => {
    let grant!: () => void;
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, fn: (lock: object | null) => Promise<void>) =>
        new Promise<void>((resolve, reject) => { grant = () => { fn({}).then(resolve, reject); }; }) } });
    await mount();
    await click(button('啟用閃電下單'));
    await act(async () => { button('平倉').props.onClick({}); });
    expect(m.stop).not.toHaveBeenCalled();
    expect(tab('一般').props.disabled).toBe(true);
    await go('一般');
    expect(tab('閃電').props['aria-pressed']).toBe(true);
    await act(async () => { grant(); await vi.advanceTimersByTimeAsync(0); });
    expect(m.stop).toHaveBeenCalledTimes(1);
    expect(m.exit.mock.calls.length + m.quick.mock.calls.length).toBe(1);
    expect(tab('一般').props.disabled).toBe(false);
});

it.each([
    ['another window holds the lock', async () => { vi.stubGlobal('navigator', { locks: { request: async (_n: string, _o: unknown, fn: (lock: object | null) => Promise<void>) => fn(null) } }); }],
    ['停損停利 cannot be ended', async () => { m.stop.mockResolvedValue({ stopped: 0, blocked: ['出場單處理中'], failed: [], restore: [] }); }],
    ['the close is refused', async () => { m.exit.mockRejectedValue(new Error('refused')); m.quick.mockRejectedValue(new Error('refused')); }],
])('平倉 releases the switch when %s', async (_name, setup) => {
    await setup();
    await mount();
    await click(button('啟用閃電下單'));
    await act(async () => { button('平倉').props.onClick({}); await vi.advanceTimersByTimeAsync(0); });
    expect(m.notify).toHaveBeenCalled();
    expect(tab('一般').props.disabled).toBe(false);
});

it('cannot switch while an order confirmation is open', async () => {
    await mount();
    await act(async () => { m.pending = {}; m.listeners.forEach(l => l()); });
    expect(tab('一般').props.disabled).toBe(true);
    await go('一般');
    expect(button('啟用閃電下單')).toBeTruthy();
    await act(async () => { m.pending = null; m.listeners.forEach(l => l()); });
    expect(tab('一般').props.disabled).toBe(false);
});

it('cannot switch while 平倉 is stopping protections and sending; can once a stock close is out', async () => {
    const stop = deferred<{ stopped: number; blocked: string[]; failed: string[]; restore: never[] }>();
    m.stop.mockReturnValue(stop.promise);
    await mount();
    await click(button('啟用閃電下單'));
    let done!: Promise<unknown>;
    await act(async () => { done = button('平倉').props.onClick({}); });
    expect(m.stop).toHaveBeenCalledTimes(1);
    expect(tab('一般').props.disabled).toBe(true);
    await go('一般');
    await act(async () => { stop.resolve({ stopped: 1, blocked: [], failed: [], restore: [] }); await done; });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(m.exit.mock.calls.length + m.quick.mock.calls.length).toBe(1);
    expect(tab('一般').props.disabled).toBe(false);
});

it('cannot switch while 全刪 is running', async () => {
    const stop = deferred<{ stopped: number; blocked: string[]; failed: string[]; restore: never[] }>();
    m.stop.mockReturnValue(stop.promise);
    await mount();
    await act(async () => { button('全刪').props.onClick({}); });
    expect(tab('一般').props.disabled).toBe(true);
    await act(async () => { stop.resolve({ stopped: 0, blocked: [], failed: [], restore: [] }); await vi.advanceTimersByTimeAsync(0); });
    expect(m.cancel).toHaveBeenCalledTimes(1);
    expect(tab('一般').props.disabled).toBe(false);
});

it('cannot switch while either side is sending, even before the next render', async () => {
    const sent = deferred<object>();
    m.quick.mockReturnValue(sent.promise);
    await mount();
    await click(button('啟用閃電下單'));
    const toTicket = tab('一般');
    await act(async () => { button('市價買').props.onClick({}); toTicket.props.onClick({}); });
    expect(m.quick).toHaveBeenCalledTimes(1);
    expect(tab('閃電').props['aria-pressed']).toBe(true);
    expect(tab('一般').props.disabled).toBe(true);
    await act(async () => { sent.resolve({ status: { status: 'Submitted' }, order: { id: 'q1' } }); await vi.advanceTimersByTimeAsync(0); });
    expect(tab('一般').props.disabled).toBe(false);

    await go('一般');
    const placed = deferred<object>();
    m.stock.mockReturnValue(placed.promise);
    await click(button('買進下單'));
    await act(async () => { button('確認買進').props.onClick({}); await vi.advanceTimersByTimeAsync(0); });
    expect(m.stock).toHaveBeenCalledTimes(1);
    expect(tab('閃電').props.disabled).toBe(true);
    await act(async () => { placed.resolve({ status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } }); await vi.advanceTimersByTimeAsync(0); });
    expect(tab('閃電').props.disabled).toBe(false);
});

it('each side keeps its own account and shows it; switching changes neither', async () => {
    await mount({ flash: { accountKeys: { S: 'S:BR:DEMOS2' } } });
    const shown = () => view.root.findAllByType('select').map(s => String(s.props.value)).join('|') + text(view.root);
    await click(button('啟用閃電下單'));
    await click(button('市價買'));
    const flashAccount = m.quick.mock.calls[0]![4].account;
    expect(flashAccount.account_id).toBe('DEMOS2');
    expect(shown()).toContain('S:BR:DEMOS2');
    await go('一般');
    expect(shown()).toContain('DEMOS1');
    await click(button('買進下單'));
    await click(button('確認買進'));
    expect(m.stock.mock.calls[0]!).toContain(S1);
    await go('閃電');
    await click(button('啟用閃電下單'));
    await click(button('市價買'));
    expect(m.quick.mock.calls[1]![4].account).toBe(flashAccount);
    expect(m.select).not.toHaveBeenCalled();
});

it('quantity: the ticket keeps it for the same product in whole lots; another product starts at 1; nothing is stored', async () => {
    await mount({ start: 'ticket' });
    const input = () => view.root.findAllByType('input').find(i => i.props['aria-label']?.includes('數量') || String(i.props.value) === '1' || String(i.props.value) === '3')!;
    await act(async () => { input().props.onChange({ target: { value: '3' } }); });
    expect(qty()).toContain('3');
    await go('閃電');
    expect(qty()).not.toContain('3');
    await go('一般');
    expect(qty()).toContain('3');
    await go('閃電');
    await show({ contract: other, start: 'ticket' });
    await go('一般');
    expect(qty()).toContain('1');
    expect(qty()).not.toContain('3');
    expect([...m.store.keys()].filter(k => /qty|draft/i.test(k))).toEqual([]);
});

it('App: only a flash panel has the switch, it is stored on the block, and a popout opens the kind that is showing', () => {
    expect(appSource).toContain("toolbar={block.type !== 'flash' ? undefined :");
    expect(appSource).toContain("{block.type === 'flash' ? <OrderSwitchBody state={orderSwitch}>{blockBody}</OrderSwitchBody> : blockBody}");
    expect(appSource).toMatch(/if \(showTicket\) \{\s*void openPopout\('ticket', flashTargetRef\.current\);/);
    expect(appSource.match(/<OrderSwitchBar/g)).toHaveLength(1);
});

it('平倉：確認視窗開著時停損成交，不再送出平倉，並說明持倉已變動', async () => {
    let positions: object[] = [held];
    provideTradingSnapshot(() => ({ positions }) as never);
    const confirm = deferred<void>();
    m.asked = () => confirm.promise;
    await mount();
    await click(button('啟用閃電下單'));
    await click(button('平倉'));
    positions = []; // 停損觸發並成交
    await act(async () => { confirm.resolve(); });
    expect(m.stop).toHaveBeenCalled();
    expect(m.exit).not.toHaveBeenCalled();
    expect(m.notify.mock.calls.map(c => (c[0] as { title: string; body: string }).body).join()).toContain('按下之後持倉或同方向的委託有變動');
});

it('a failed ticket order is also said in a notice, so it is not lost with the ticket; a cancelled confirmation is not', async () => {
    m.stock.mockRejectedValue(new Error('委託價格超過漲停'));
    await mount({ start: 'ticket' });
    await click(button('買進下單'));
    await click(button('確認買進'));
    expect(text(view.root)).toContain('委託價格超過漲停');
    expect(m.notify).toHaveBeenCalledTimes(1);
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'err', title: '下單失敗', body: expect.stringContaining('委託價格超過漲停') }));
    await go('閃電');
    expect(text(view.root)).not.toContain('委託價格超過漲停');

    m.notify.mockClear(); m.stock.mockClear();
    m.confirmOn = true;
    vi.mocked(requestOrderConfirm).mockResolvedValueOnce(false);
    await go('一般');
    await click(button('買進下單'));
    await click(button('確認買進'));
    expect(text(view.root)).toContain('已取消下單');
    expect(m.stock).not.toHaveBeenCalled();
    expect(m.notify).not.toHaveBeenCalled();
});
