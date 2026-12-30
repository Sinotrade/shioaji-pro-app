// @vitest-environment happy-dom
// 走真正的 PopoutView、閃電面板與送出前檢查。行情、帳戶、停損停利與委託都只在記憶體裡。
import './test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flashAccountKey, seedPopoutFlashAccounts } from './lib/flash-account';
import { focusFlashPrice } from './lib/flash-focus';
import { openFlashTiles, openPopout } from './lib/tauri';
import { FlashProductPicker } from './components/flash-product-picker';
import { FlashOrder } from './components/flash-order';
import { ORDER_SWITCH_SETTLE_MS } from './components/order-switch';

const m = vi.hoisted(() => {
    window.history.replaceState(null, '', '/?popout=flash&win=w1&code=TXFR1');
    const account = { account_type: 'F' as const, broker_id: 'BR', account_id: 'F1', signed: true, person_id: '', username: '' };
    const contract = (code: string) => ({ code, name: code, security_type: 'FUT', exchange: 'TAIFEX', reference: 100, limit_up: 0, limit_down: 0 });
    return { account, contract, stop: vi.fn(), sent: vi.fn(), cancelled: vi.fn(), notify: vi.fn() };
});
vi.mock('./components/event-toasts', () => ({ EventToasts: () => null }));
vi.mock('./components/order-confirm-dialog', () => ({ OrderConfirmHost: () => null }));
vi.mock('./components/bottom-dock-us', () => ({ UsRepriceHost: () => null }));
vi.mock('./components/pending-triggers', () => ({ PendingTriggers: () => null }));
vi.mock('./components/pending-confirm', () => ({ PendingConfirmPanel: () => null }));
vi.mock('./components/shortcuts/shortcut-help', () => ({ ShortcutHelpHost: () => null }));
vi.mock('./lib/order-confirm', async orig => ({ ...await orig<object>(), primeOrderConfirmSimulation: vi.fn() }));
vi.mock('./lib/us/us-trading-state', async orig => ({ ...await orig<object>(), watchUsTradingState: vi.fn() }));
vi.mock('./lib/stream', async orig => ({ ...await orig<object>(), ensureStream: vi.fn() }));
vi.mock('./lib/futures-title', () => ({ useFuturesTitleTag: () => null }));
vi.mock('./lib/contracts-cache', async orig => ({ ...await orig<object>(), useContract: m.contract, ensureContract: async (code: string) => m.contract(code) }));
vi.mock('./lib/account-store', async orig => ({
    ...await orig<object>(), ensureAccounts: vi.fn(), useAccounts: () => ({ loaded: true, accounts: [m.account], selectedFutures: m.account }),
}));
vi.mock('./hooks/use-stream', () => ({ useTradingLive: () => true, useStreamStatus: () => 'live', useQuote: () => undefined }));
vi.mock('./hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: { tick: { close: '100', volume: 1 } } }) }));
vi.mock('./hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 1, background: false }) }));
vi.mock('./lib/flash-conditional', async orig => ({ ...await orig<object>(), flashStopProtections: m.stop }));
vi.mock('./lib/trading-state', () => ({
    tradingActionObserved: vi.fn(), reconcileOrdersOnce: vi.fn(),
    useTradingState: () => ({
        queries: { orders: {}, positions: {} },
        positions: [{ account: m.account, id: 1, code: 'TXFR1', direction: 'Buy', quantity: 1, price: 100, last_price: 100, pnl: 0 }],
        trades: [{ account: m.account, contract: m.contract('TXFR1'), order: { id: 'o1', account: m.account, price: 99, action: 'Buy', quantity: 1 },
            status: { status: 'Submitted', order_quantity: 1, deal_quantity: 0, cancel_quantity: 0, deals: [] } }],
    }),
}));
vi.mock('./lib/trade', async orig => ({
    ...await orig<object>(), notify: m.notify,
    placeQuickOrder: async (contract: { code: string }, side: string, _: unknown, qty: number, opts: { beforeSend: () => void }) => {
        opts.beforeSend();
        m.sent(contract.code, side, qty);
    },
}));
vi.mock('./lib/shioaji', async orig => ({
    ...await orig<object>(),
    cancelOrders: async (ids: string[], _: unknown, guard: () => void) => {
        try { guard(); } catch (error) { return ids.map(id => ({ id, error })); }
        m.cancelled(ids);
        return [];
    },
}));
vi.mock('./ui', () => import('./ui/test-double'));
const { default: App } = await import('./App');

let view: ReactTestRenderer;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const button = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label));
const product = () => view.root.findByType(FlashOrder).props.contract.code;
const pick = () => view.root.findByType(FlashProductPicker).props.onPick;
const click = async (label: string) => {
    const b = button(label)!;
    expect(b.props.disabled).toBeFalsy();
    await act(async () => { b.props.onClick(); });
};

beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    window.history.replaceState(null, '', '/?popout=flash&win=w1&code=TXFR1');
    seedPopoutFlashAccounts('w1', { F: flashAccountKey(m.account) });
    void focusFlashPrice({ win: 'w1', code: 'TXFR1', price: 100 });
    await act(async () => { view = create(<App />); });
});
afterEach(async () => {
    await act(async () => view?.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it.each(['平倉', '全刪'])('%s 未完成時不能手動換商品、套用延遲選取或五檔換檔，原操作只執行一次', async label => {
    let finish!: () => void;
    m.stop.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }).then(() => ({ stopped: 1, restore: [], failed: [], blocked: [] })));
    await click('啟用閃電下單');
    const delayed = pick();
    await click(label);
    expect(m.stop).toHaveBeenCalledOnce();
    expect.soft(button('換商品')!.props.disabled).toBe(true);
    await act(async () => { delayed('MXFR1'); });
    expect.soft(product()).toBe('TXFR1');
    await act(async () => { await focusFlashPrice({ win: 'w1', code: 'TMFR1', price: 101 }); });
    expect.soft(product()).toBe('TXFR1');
    await act(async () => { finish(); });
    expect(m.stop).toHaveBeenCalledOnce();
    expect(m.sent.mock.calls).toEqual(label === '平倉' ? [['TXFR1', 'Sell', 1]] : []);
    expect(m.cancelled.mock.calls).toEqual(label === '全刪' ? [[['o1']]] : []);
    expect(product()).toBe('TMFR1');
    expect(view.root.findByType(FlashOrder).props.focusedPrice).toMatchObject({ code: 'TMFR1', price: 101 });
    expect(button('啟用閃電下單')).toBeDefined();
    expect(button('換商品')!.props.disabled).toBeFalsy();
});

it.each(['面板', '全開'])('%s 重用視窗回到指定商品、更新標題並鎖定', async source => {
    vi.useFakeTimers();
    await act(async () => { pick()('MXFR1'); });
    await act(async () => { vi.advanceTimersByTime(ORDER_SWITCH_SETTLE_MS); });
    expect(product()).toBe('MXFR1');
    expect.soft(document.title).toContain('MXFR1');
    await click('啟用閃電下單');
    const created = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue({ location: window.location, focus: vi.fn() } as unknown as Window);
    await act(async () => {
        if (source === '面板') await openPopout('flash', 'TXFR1', { win: 'w1' }, created);
        else await openFlashTiles(['TXFR1'], undefined, () => ({ win: 'w1' }), created);
    });
    expect(created).not.toHaveBeenCalled();
    expect(product()).toBe('TXFR1');
    expect(view.root.findByType(FlashOrder).props.focusedPrice?.price).toBeUndefined();
    expect(document.title).toContain('TXFR1');
    expect(button('啟用閃電下單')).toBeDefined();
});

it('已啟用時重選目前商品也要鎖定，短暫擋住第二下', async () => {
    await click('啟用閃電下單');
    expect(button('點價即下單')).toBeDefined();
    vi.useFakeTimers();
    await act(async () => { pick()(product()); });
    expect(button('啟用閃電下單')).toBeDefined();
    const blocked = () => view.root.findAll(n => n.props.inert === true && n.findAllByType(FlashOrder).length > 0);
    expect(blocked()).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(ORDER_SWITCH_SETTLE_MS); });
    expect(blocked()).toHaveLength(0);
});
