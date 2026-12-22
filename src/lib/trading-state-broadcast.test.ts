// 帳務狀態廣播：沒有變就不再送整份；彈出視窗的內容、有效期與更新依據不變
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ tick: null as ((t: object) => void) | null, sent: [] as { from: string; data: any }[],
    account: { account_type: 'S', broker_id: 'f', account_id: 'a', person_id: 'f', signed: true, username: 'f' } }));
vi.mock('./account-store', () => ({ useAccounts: () => ({ accounts: [m.account] }), getAccountState: () => ({ accounts: [m.account], loaded: true }), refreshAccounts: vi.fn(), subscribeAccounts: () => () => {} }));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://fixture.invalid', isTauri: false }));
vi.mock('./boot', () => ({ subscribeTradeReports: async () => undefined }));
vi.mock('./trade-observations', () => ({ onTradeResponse: () => () => {} }));
vi.mock('./contracts-cache', () => ({ ensureContract: async () => ({ code: '2330', security_type: 'STK' }), getCachedContract: () => ({ code: '2330', security_type: 'STK' }) }));
vi.mock('./quote-ownership', () => ({ retainQuote: () => () => {} }));
vi.mock('./shioaji', () => ({ fetchTrades: async () => [], fetchAccountBalance: async () => ({ acc_balance: 100, date: '2026-12-22', errmsg: '' }), fetchMargin: async () => ({}),
    fetchTradeCacheHealth: async () => ({ state: 'Healthy', reasons: [] }),
    fetchPositions: async () => [{ id: 1, code: '2330', direction: 'Buy', quantity: 1000, price: 100, last_price: 100, pnl: 0, yd_quantity: 1000 }] }));
vi.mock('./stream', () => ({ ensureStream: () => {}, getStreamStatus: () => 'live', isStreamOwner: () => false, onOrderEvent: () => () => {},
    onAnyTick: (cb: typeof m.tick) => { m.tick = cb; return () => {}; }, onOddLotTick: () => () => {}, onAnyBidAsk: () => () => {}, subscribeStatusStore: () => () => {} }));

type Store = typeof import('./trading-state');
let drop = false;
/** One bus for both windows; like the real one it clones and skips the sender. */
function bus(from: string) {
    return class {
        from = from;
        hear?: (e: { data: unknown }) => void;
        constructor(public name: string) { peers.add(this); }
        addEventListener(_: string, l: (e: { data: unknown }) => void) { this.hear = l; }
        postMessage(data: unknown) {
            if (!this.name.startsWith('sj-trading-state:')) return;
            m.sent.push({ from, data });
            if (drop) return;
            const copy = structuredClone(data);
            for (const p of peers) if (p.name === this.name && p.from !== from) p.hear?.({ data: copy });
        }
        close() { peers.delete(this); }
    };
}
const peers = new Set<{ name: string; from: string; hear?: (e: { data: unknown }) => void }>();
async function open(from: 'main' | 'popout'): Promise<Store & { fresh: () => boolean }> {
    vi.resetModules();
    vi.stubGlobal('location', { search: from === 'popout' ? '?popout=flash' : '' });
    vi.stubGlobal('BroadcastChannel', bus(from));
    const store = await import('./trading-state');
    const lease = await import('./trading-mirror-lease');
    store.startTradingState();
    await vi.advanceTimersByTimeAsync(200);
    return { ...store, fresh: lease.getTradingMirrorFresh };
}
const kinds = () => m.sent.filter(s => s.from === 'main').map(s => s.data.kind);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_789_200_000_000); vi.stubGlobal('navigator', {}); m.sent = []; drop = false; peers.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('nothing changed: only a small heartbeat, and the popout stays usable with the same state object', async () => {
    const main = await open('main');
    await vi.advanceTimersByTimeAsync(3000);
    const popout = await open('popout');
    expect(popout.getTradingState()).toEqual(main.getTradingState());
    expect(popout.getTradingState().positions).toHaveLength(1);
    const held = popout.getTradingState();
    m.sent = [];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(new Set(kinds())).toEqual(new Set(['state-same']));
    expect(kinds().length).toBeGreaterThanOrEqual(9);
    expect(popout.getTradingState()).toBe(held);
    expect(popout.fresh()).toBe(true);
});

it('a price moves a position: only the positions are sent', async () => {
    const main = await open('main');
    const popout = await open('popout');
    m.sent = [];
    m.tick!({ code: '2330', close: '101' });
    await vi.advanceTimersByTimeAsync(60);
    const patches = m.sent.filter(s => s.data.kind === 'state-patch');
    expect(patches.map(p => Object.keys(p.data.patch))).toEqual([['positions']]);
    expect(popout.getTradingState()).toEqual(main.getTradingState());
    expect(popout.getTradingState().positions[0]!.last_price).toBe(101);
});

it('a lost change: the popout asks once for the whole state and then agrees again', async () => {
    const main = await open('main');
    const popout = await open('popout');
    drop = true;
    m.tick!({ code: '2330', close: '102' });
    await vi.advanceTimersByTimeAsync(60);
    drop = false;
    m.sent = [];
    await vi.advanceTimersByTimeAsync(1000);
    expect(m.sent.filter(s => s.data.kind === 'request')).toHaveLength(1);
    expect(kinds()).toContain('state');
    expect(popout.getTradingState()).toEqual(main.getTradingState());
    expect(popout.fresh()).toBe(true);
});

it('no heartbeat from the main window: the popout copy expires as before', async () => {
    await open('main');
    const popout = await open('popout');
    drop = true;
    await vi.advanceTimersByTimeAsync(2600);
    expect(popout.fresh()).toBe(false);
});
