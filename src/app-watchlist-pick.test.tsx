// 已到期或下市的自選替代列不會變成目前商品：開 App 選第一檔、重新讀取、托盤／彈出視窗點代碼、Agent、指令面板、全部閃電
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => {
    const store = new Map<string, string>();
    const w = Object.assign(new EventTarget(), { location: { search: '', href: 'http://x/' } });
    Object.assign(globalThis, {
        window: w,
        localStorage: {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
            removeItem: (k: string) => void store.delete(k),
        },
    });
    return {
        wl: { items: [] as { contract: Record<string, unknown> }[] },
        selectedCode: undefined as string | undefined,
        flashCodes: [] as string[],
        onJump: undefined as undefined | ((key: string) => Promise<unknown>),
        host: undefined as undefined | { getSelectedContract: () => unknown; resolveContract: (code: string) => Promise<unknown> },
        pick: undefined as undefined | ((e: { payload: string }) => void),
        ensureContract: vi.fn(),
        notify: vi.fn(),
    };
});

vi.mock('./hooks/use-watchlist', () => ({
    useWatchlist: () => ({
        items: m.wl.items, loading: false, structureBusy: false, loadError: false, serverLists: [], activeListId: 'w',
        retryLoad: vi.fn(), addSymbol: vi.fn(), removeSymbol: vi.fn(), reorderSymbol: vi.fn(), setActiveList: vi.fn(),
        createList: vi.fn(), renameCurrentList: vi.fn(), deleteCurrentList: vi.fn(), reloadFromServer: vi.fn(),
        reloading: false, holdReload: vi.fn(),
    }),
}));
vi.mock('./components/hud-header', () => ({ HudHeader: (p: { flashCodes: string[] }) => { m.flashCodes = p.flashCodes; return null; } }));
vi.mock('./components/command-palette', () => ({ CommandPalette: (p: { onJump: typeof m.onJump }) => { m.onJump = p.onJump; return null; } }));
vi.mock('./components/panel-library', () => ({ PanelLibrary: (p: { selectedCode?: string }) => { m.selectedCode = p.selectedCode; return null; } }));
vi.mock('./components/event-toasts', () => ({ EventToasts: () => null }));
vi.mock('./components/order-confirm-dialog', () => ({ OrderConfirmHost: () => null }));
vi.mock('./components/bottom-dock-us', () => ({ UsRepriceHost: () => null }));
vi.mock('./components/pending-triggers', () => ({ PendingTriggers: () => null }));
vi.mock('./components/pending-confirm', () => ({ PendingConfirmPanel: () => null }));
vi.mock('./components/quit-confirm', () => ({ QuitConfirmHost: () => null }));
vi.mock('react-grid-layout', async (orig) => ({
    ...await orig<object>(),
    useContainerWidth: () => ({ width: 1200, containerRef: { current: null }, mounted: false }),
}));
vi.mock('./lib/trading-state', () => ({
    tradingActionObserved: vi.fn(),
    useTradingState: () => ({ positions: [], trades: [], queries: { positions: { updatedAt: null, reasons: [] } } }),
}));
vi.mock('./lib/tauri', async (orig) => ({ ...await orig<object>(), isTauri: true }));
vi.mock('./lib/agent-app-command', async (orig) => ({
    ...await orig<object>(),
    registerAgentAppCommandHost: (_: unknown, host: typeof m.host) => { m.host = host; return () => undefined; },
}));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (_: string, cb: typeof m.pick) => { m.pick = cb; return () => undefined; },
}));
vi.mock('./lib/contracts-cache', async (orig) => ({ ...await orig<object>(), ensureContract: m.ensureContract }));
vi.mock('./lib/trade', async (orig) => ({ ...await orig<object>(), notify: m.notify }));

const { default: App } = await import('./App');
const { expiredMembers } = await import('./lib/watchlist-expired');

const contract = (code: string, name = `商品${code}`) => ({
    exchange: 'TAIFEX', code, security_type: 'FUT', target_code: null, name, currency: 'TWD', reference: 100,
    limit_up: 110, limit_down: 90, day_trade: '', update_date: '', category: '', margin_trading_balance: 0, short_selling_balance: 0,
});
const placeholder = (code: string) => {
    const c = contract(code, '已到期或下市');
    expiredMembers.add(c as never);
    return c;
};

let view: ReactTestRenderer | undefined;
const render = async () => { await act(async () => { view = create(createElement(App)); }); };
const rerender = async () => { await act(async () => view!.update(createElement(App))); };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    m.ensureContract.mockRejectedValue(Object.assign(new Error('Contract not found'), { status: 404 }));
});
afterEach(async () => {
    await act(async () => view?.unmount());
    view = undefined;
    m.wl.items = [];
    vi.clearAllMocks();
});

it('opens on the first watchlist row that is not an expired placeholder', async () => {
    const live = contract('TXFL6');
    m.wl.items = [{ contract: placeholder('TXF202001') }, { contract: live }];
    await render();
    expect(m.selectedCode).toBe('TXFL6');
    expect(m.host!.getSelectedContract()).toBe(live);
});

it('a re-read that turns the selected row into a placeholder keeps the selection', async () => {
    const live = contract('TXF202012');
    m.wl.items = [{ contract: live }];
    await render();
    expect(m.host!.getSelectedContract()).toBe(live);
    m.wl.items = [{ contract: placeholder('TXF202012') }];
    await rerender();
    expect(m.host!.getSelectedContract()).toBe(live);
});

it('tray, popout, Agent and palette picks of a placeholder code resolve the code instead of selecting the row', async () => {
    const live = contract('TXFL6');
    m.wl.items = [{ contract: live }, { contract: placeholder('TXF202001') }];
    await render();
    // 托盤／彈出視窗：查不到就提示，目前商品不變
    await act(async () => { m.pick!({ payload: 'TXF202001' }); });
    expect(m.ensureContract).toHaveBeenCalledWith('TXF202001');
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '找不到商品' }));
    expect(m.host!.getSelectedContract()).toBe(live);
    // Agent 解析代碼
    m.ensureContract.mockClear();
    await expect(m.host!.resolveContract('TXF202001')).rejects.toThrow('Contract not found');
    expect(m.ensureContract).toHaveBeenCalledWith('TXF202001');
    // 指令面板跳轉
    m.ensureContract.mockClear();
    await act(async () => { await m.onJump!('TXF202001').catch(() => undefined); });
    expect(m.ensureContract).toHaveBeenCalledWith('TXF202001', undefined);
    expect(m.host!.getSelectedContract()).toBe(live);
    // 全部閃電不開替代列
    expect(m.flashCodes).toEqual(['TXFL6']);
});
