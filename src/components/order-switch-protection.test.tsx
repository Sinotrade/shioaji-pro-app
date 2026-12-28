// 閃電掛的停損觸價單由主視窗的引擎看價：切到一般下單（閃電卸載）後照樣觸發送出場單。
// 券商 I/O 全部是替身，不會送單
import { createElement, useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';

const SIM = 'http://sim.invalid|simulation';
const m = vi.hoisted(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    vi.stubGlobal('location', { search: '' });
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('navigator', { locks: { request: (_n: string, a: unknown, b?: (lock: object) => unknown) => { void ((typeof a === 'function' ? a : b) as (lock: object) => unknown)({}); return Promise.resolve(); } } });
    return {
        tick: null as ((t: { code: string; close: number }) => void) | null,
        place: vi.fn(), cancel: vi.fn(), notify: vi.fn(), released: vi.fn(),
        account: { account_type: 'F', broker_id: 'BR', account_id: 'DEMOF1', signed: true, person_id: '', username: '' },
    };
});
const TXF = { code: 'TXFR1', target_code: 'TXFJ6', name: '示範期貨', security_type: 'FUT', exchange: 'TAIFEX', reference: 48000, limit_up: 52000, limit_down: 44000 } as unknown as ContractInfo;
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/runtime', async (original) => ({ ...(await original<object>()), getApiBase: () => 'http://sim.invalid' }));
vi.mock('../lib/stream', async (original) => ({ ...(await original<object>()), getStreamStatus: () => 'live', subscribeStatusStore: () => () => undefined,
    onOrderEvent: () => () => undefined, onAnyTick: (cb: typeof m.tick) => { m.tick = cb; return () => undefined; }, onOddLotTick: () => () => undefined,
    onAnyBidAsk: () => () => undefined, onStreamEvent: () => () => undefined, getAliasFor: () => undefined }));
vi.mock('../lib/account-store', () => {
    const state = () => ({ loaded: true, accounts: [m.account], selectedFutures: m.account, selectedStock: null });
    return { ensureAccounts: () => undefined, getAccountState: state, useAccounts: state, subscribeAccounts: () => () => undefined };
});
vi.mock('../lib/trade', () => ({ notify: m.notify, placeQuickOrder: m.place, placeStockExitByShares: vi.fn() }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async () => TXF, getCachedContract: () => undefined, useContract: () => undefined }));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => m.released }));
vi.mock('../lib/trading-state', () => ({ getTradingState: () => ({ positions: [], queries: { positions: { updatedAt: null, needsReconcile: false, error: null } } }), subscribeTradingState: () => () => undefined }));
vi.mock('../lib/shioaji', () => ({ fetchTrades: async () => [], cancelOrder: m.cancel, cancelOrders: m.cancel }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => SIM, refreshProtectionEnv: async () => undefined, onProtectionEnvChange: () => () => undefined,
    envBase: (env: string) => env.slice(0, env.lastIndexOf('|')), reportEnvMatches: () => true, watchProtectionEnv: () => undefined }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useTradingLive: () => true, useQuote: () => undefined }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: { tick: { close: '48300', volume: 1 } }, snapshot: undefined, book: undefined }) }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0 }));
vi.mock('../lib/utils/ticksize', async (orig) => ({ ...(await orig<object>()), roundToTick: (_c: unknown, p: number) => p, stepPrice: (_c: unknown, p: number, step: number) => p + step }));
import { addTrigger, getTriggers, startTriggerEngine } from '../lib/trigger-engine';
import { FlashOrder } from './flash-order';
import { OrderSwitchBar, OrderSwitchBody, useOrderSwitch, type OrderView } from './order-switch';

function Panel() {
    const [view, setView] = useState<OrderView>('flash');
    const state = useOrderSwitch(view, setView);
    return createElement('section', null, createElement(OrderSwitchBar, { state }),
        createElement(OrderSwitchBody, { state, children: view === 'ticket' ? createElement('i', null, 'ticket')
            : createElement(FlashOrder, { contract: TXF, trades: [], positions: [] } as never) }));
}
const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
let view: ReactTestRenderer;
const tick = async (close: number) => { await act(async () => { m.tick!({ code: 'TXFR1', close }); await vi.advanceTimersByTimeAsync(0); }); };

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    m.place.mockResolvedValue({ order: { id: 'exit-1' }, status: { status: 'PendingSubmit' } });
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); });

it('a stop placed while flash was shown still fires, once, while the ordinary ticket is shown', async () => {
    startTriggerEngine();
    await vi.advanceTimersByTimeAsync(0);
    await act(async () => { view = create(createElement(Panel)); });
    await act(async () => { await addTrigger({ code: 'TXFR1', condition: 'below', price: 48000, action: 'Sell', quantity: 1, kind: 'stop' }, TXF as never); });
    await tick(48300);
    await act(async () => { view.root.findAllByType('button').find(b => text(b) === '一般')!.props.onClick(); });
    expect(text(view.root)).toContain('ticket');
    // 切換沒有動到它，行情訂閱也沒放掉
    expect(getTriggers()).toHaveLength(1);
    expect(m.released).not.toHaveBeenCalled();
    expect(m.place).not.toHaveBeenCalled();
    await tick(47990);
    await tick(47980);
    expect(m.place).toHaveBeenCalledTimes(1);
    expect(m.place.mock.calls[0]!.slice(1, 2)).toEqual(['Sell']);
    expect(m.cancel).not.toHaveBeenCalled();
});
