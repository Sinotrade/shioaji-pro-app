// 自選清單改名後 id 會變：目前版面、版面庫、復原紀錄裡綁著舊清單的走勢牆都跟到新的
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Profile, Workspace } from './lib/workspace';
import type { WorkspaceUndoHistory } from './lib/workspace-history';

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
        store,
        wl: { items: [] as { contract: Record<string, unknown> }[] },
        selectedCode: undefined as string | undefined,
        flashCodes: [] as string[],
        onJump: undefined as undefined | ((key: string) => Promise<unknown>),
        host: undefined as undefined | { getWorkspace: () => Workspace; getProfiles: () => Profile[]; workspaceHistory: WorkspaceUndoHistory },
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
const { emitListRenamed } = await import('./lib/watchlist-sync');

const layoutOf = (...walls: (string | undefined)[]): Workspace => ({
    blocks: walls.map((wallList, i) => ({ id: `wall-${i}`, type: 'intradaywall' as const, pin: null, ...(wallList ? { wallList, wallCols: 3, wallRows: 2 } : {}) })),
    layout: walls.map((_, i) => ({ i: `wall-${i}`, x: 0, y: i * 10, w: 144, h: 10 })),
});
const wallsOf = (w: Workspace) => w.blocks.map((b) => b.wallList);
const WORKSPACE = 'sj-pro-workspace-v3';
const PROFILES = 'sj-pro-profiles-v2';
const stored = <T,>(key: string) => JSON.parse(m.store.get(key)!) as T;

let view: ReactTestRenderer | undefined;
beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    m.ensureContract.mockRejectedValue(new Error('offline'));
    m.store.set(WORKSPACE, JSON.stringify(layoutOf('old', 'other', undefined)));
    m.store.set(PROFILES, JSON.stringify([
        { name: '有牆', workspace: layoutOf('old') }, { name: '別的', workspace: layoutOf('other') },
    ]));
    await act(async () => { view = create(createElement(App)); });
});
afterEach(async () => {
    await act(async () => view?.unmount());
    vi.clearAllMocks();
});

it('目前版面與版面庫都改綁新的清單並存檔，其他設定與其他牆不變', async () => {
    await act(async () => { emitListRenamed({ from: 'old', to: 'new', name: '新名' }); });
    expect(wallsOf(m.host!.getWorkspace())).toEqual(['new', 'other', undefined]);
    expect(stored<Workspace>(WORKSPACE).blocks[0]).toMatchObject({ wallList: 'new', wallCols: 3, wallRows: 2 });
    expect(m.host!.getProfiles().map((p) => wallsOf(p.workspace))).toEqual([['new'], ['other']]);
    expect(stored<Profile[]>(PROFILES).map((p) => [p.name, wallsOf(p.workspace)])).toEqual([['有牆', ['new']], ['別的', ['other']]]);
});

it('Agent 調整版面後改名：仍可復原，復原回來的牆也是新的清單', async () => {
    const history = m.host!.workspaceHistory;
    const current = m.host!.getWorkspace();
    history.push(layoutOf('old'), current, 'Agent 版面');
    await act(async () => { emitListRenamed({ from: 'old', to: 'new', name: '新名' }); });
    const undone = history.pop(m.host!.getWorkspace());
    expect(undone.ok && wallsOf(undone.entry.before)).toEqual(['new']);
});

it('在另一個視窗改名：這個視窗也跟著改，但不拿自己的版面覆寫存檔', async () => {
    const before = [m.store.get(WORKSPACE), m.store.get(PROFILES)];
    const other = new BroadcastChannel('sj-watchlist-renamed');
    await act(async () => {
        other.postMessage({ from: 'old', to: 'new', name: '新名' });
        await vi.waitFor(() => expect(wallsOf(m.host!.getWorkspace())[0]).toBe('new'));
    });
    other.close();
    expect(m.host!.getProfiles().map((p) => wallsOf(p.workspace))).toEqual([['new'], ['other']]);
    expect([m.store.get(WORKSPACE), m.store.get(PROFILES)]).toEqual(before);
});
