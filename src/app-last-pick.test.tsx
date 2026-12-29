// 連續換商品只認最後一次：較早的查詢晚到或失敗，都不能把下單面板換回去（UX-TRADE-6）
import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Contract = Record<string, unknown> & { code: string };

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
        items: [] as { contract: Record<string, unknown> & { code: string } }[],
        ticket: undefined as string | undefined,
        onPanelPick: undefined as undefined | ((code: string) => Promise<void>),
        onDockPick: undefined as undefined | ((code: string) => Promise<void>),
        onRowPick: undefined as undefined | ((c: unknown) => void),
        onJump: undefined as undefined | ((key: string, type?: string) => Promise<unknown>),
        onTrayPick: undefined as undefined | ((e: { payload: string }) => void),
        onPopoutPick: undefined as undefined | ((code: string) => void),
        agent: undefined as undefined | { selectContract: (c: unknown) => void },
        ensureContract: vi.fn(),
        notify: vi.fn(),
    };
});

vi.mock('./hooks/use-watchlist', () => ({
    useWatchlist: () => ({
        items: m.items, loading: false, structureBusy: false, loadError: false, serverLists: [], activeListId: 'w',
        retryLoad: vi.fn(), addSymbol: vi.fn(), removeSymbol: vi.fn(), reorderSymbol: vi.fn(), setActiveList: vi.fn(),
        createList: vi.fn(), renameCurrentList: vi.fn(), deleteCurrentList: vi.fn(), reloadFromServer: vi.fn(),
        reloading: false, holdReload: vi.fn(),
    }),
}));
vi.mock('./components/hud-header', () => ({ HudHeader: () => null }));
vi.mock('./components/panel-library', () => ({ PanelLibrary: () => null }));
vi.mock('./components/panel-chrome', () => ({ PanelChrome: () => null }));
vi.mock('./components/event-toasts', () => ({ EventToasts: () => null }));
vi.mock('./components/order-confirm-dialog', () => ({ OrderConfirmHost: () => null }));
vi.mock('./components/bottom-dock-us', () => ({ UsRepriceHost: () => null }));
vi.mock('./components/pending-triggers', () => ({ PendingTriggers: () => null }));
vi.mock('./components/pending-confirm', () => ({ PendingConfirmPanel: () => null }));
vi.mock('./components/command-palette', () => ({ CommandPalette: (p: { onJump: typeof m.onJump }) => { m.onJump = p.onJump; return null; } }));
vi.mock('./components/scanner-panel', () => ({ ScannerPanel: (p: { onPick: typeof m.onPanelPick }) => { m.onPanelPick = p.onPick; return null; } }));
vi.mock('./components/bottom-dock', () => ({ BottomDock: (p: { onSelectCode: typeof m.onDockPick }) => { m.onDockPick = p.onSelectCode; return null; } }));
vi.mock('./components/watchlist', () => ({ Watchlist: (p: { onSelect: typeof m.onRowPick }) => { m.onRowPick = p.onSelect; return null; } }));
vi.mock('./components/order-ticket', () => ({ OrderTicket: (p: { contract: { code: string } }) => { m.ticket = p.contract.code; return null; } }));
vi.mock('react-grid-layout', async (orig) => ({
    ...await orig<object>(),
    default: (p: { children: ReactNode }) => p.children,
    useContainerWidth: () => ({ width: 1200, containerRef: { current: null }, mounted: true }),
}));
vi.mock('./lib/trading-state', () => ({
    tradingActionObserved: vi.fn(),
    useTradingState: () => ({ positions: [], trades: [], queries: { positions: { updatedAt: null, reasons: [] } } }),
}));
vi.mock('./lib/tauri', async (orig) => ({ ...await orig<object>(), isTauri: true }));
vi.mock('./lib/agent-app-command', async (orig) => ({
    ...await orig<object>(),
    registerAgentAppCommandHost: (_: unknown, host: typeof m.agent) => { m.agent = host; return () => undefined; },
}));
vi.mock('./lib/option-pick', async (orig) => ({
    ...await orig<object>(),
    onBroadcastSelectCode: (handler: typeof m.onPopoutPick) => { m.onPopoutPick = handler; return () => undefined; },
}));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (_: string, cb: typeof m.onTrayPick) => { m.onTrayPick = cb; return () => undefined; },
}));
vi.mock('./lib/contracts-cache', async (orig) => ({ ...await orig<object>(), ensureContract: m.ensureContract }));
vi.mock('./lib/trade', async (orig) => ({ ...await orig<object>(), notify: m.notify }));

const { default: App } = await import('./App');

const contract = (code: string): Contract => ({
    exchange: 'TSE', code, security_type: 'STK', target_code: null, name: `商品${code}`, currency: 'TWD', reference: 100,
    limit_up: 110, limit_down: 90, day_trade: '', update_date: '', category: '', margin_trading_balance: 0, short_selling_balance: 0,
});
/** 開 App 時的第一檔、已在自選清單的另一檔、先點但晚查到的、後點的 */
const [FIRST, LISTED, SLOW, LAST] = ['2330', '2317', '2449', '2382'] as const;

/** 還沒回來的查詢；同一檔查兩次就一起回來（和實際的 ensureContract 相同） */
let lookups: { code: string; resolve: (c: Contract) => void; reject: (e: Error) => void }[] = [];
const settle = (code: string, done: (l: (typeof lookups)[number]) => void) => act(async () => {
    const mine = lookups.filter((l) => l.code === code);
    expect(mine).not.toHaveLength(0);
    lookups = lookups.filter((l) => l.code !== code);
    mine.forEach(done);
});
const arrive = (code: string) => settle(code, (l) => l.resolve(contract(code)));
const fail = (code: string) => settle(code, (l) => l.reject(new Error('Contract not found')));
const press = (pick: () => unknown) => act(async () => { void pick(); });
const reload = (codes: string[]) => {
    m.items = codes.map((code) => ({ contract: contract(code) }));
    return act(async () => view!.update(createElement(App)));
};

let view: ReactTestRenderer | undefined;
const open = async (codes: string[] = [FIRST, LISTED]) => {
    m.items = codes.map((code) => ({ contract: contract(code) }));
    await act(async () => { view = create(createElement(App)); });
};

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const types = ['watchlist', 'movers', 'dock', 'ticket'];
    m.store.set('sj-pro-workspace-v3', JSON.stringify({
        blocks: types.map((type) => ({ id: `${type}-1`, type, pin: null })),
        layout: types.map((type, i) => ({ i: `${type}-1`, x: 0, y: i * 10, w: 144, h: 10 })),
    }));
    m.ensureContract.mockImplementation((code: string) => new Promise((resolve, reject) => { lookups.push({ code, resolve, reject }); }));
});
afterEach(async () => {
    await act(async () => view?.unmount());
    view = undefined;
    m.ticket = undefined;
    lookups = [];
    vi.clearAllMocks();
});

/** 會送查詢的兩條路：13 個面板、持倉列、系統匣、彈出視窗共用一條，指令面板自己一條 */
const slowPicks: [string, (code: string) => unknown][] = [
    ['面板', (code) => m.onPanelPick!(code)],
    ['指令面板', (code) => m.onJump!(code, 'STK')],
];
/** 之後從哪裡換成哪一檔 */
const laterPicks: [string, string, () => unknown][] = [
    ['面板點要查詢的', LAST, () => m.onPanelPick!(LAST)],
    ['面板點已在自選的', LISTED, () => m.onPanelPick!(LISTED)],
    ['持倉列', LISTED, () => m.onDockPick!(LISTED)],
    ['自選清單', LISTED, () => m.onRowPick!(m.items[1]!.contract)],
    ['自選清單點目前這一檔', FIRST, () => m.onRowPick!(m.items[0]!.contract)],
    ['指令面板找要查詢的', LAST, () => m.onJump!(LAST, 'STK')],
    ['指令面板找已在自選的', LISTED, () => m.onJump!(LISTED, 'STK')],
    ['系統匣', LISTED, () => m.onTrayPick!({ payload: LISTED })],
    ['彈出視窗', LISTED, () => m.onPopoutPick!(LISTED)],
    ['Agent', LAST, () => m.agent!.selectContract(contract(LAST))],
];

describe.each(slowPicks)('先從%s換商品，查詢還沒回來', (_, pickSlow) => {
    it.each(laterPicks)('又從%s換成 %s：先點的晚到，下單面板不換回去', async (_from, code, pickLater) => {
        await open();
        expect(m.ticket).toBe(FIRST);
        await press(() => pickSlow(SLOW));
        await press(pickLater);
        if (lookups.some((l) => l.code === code)) await arrive(code);
        expect(m.ticket).toBe(code);
        await arrive(SLOW);
        expect(m.ticket).toBe(code);
        expect(m.notify).not.toHaveBeenCalled();
    });

    it('先點的先查到也不換過去，直接等最後點的那檔', async () => {
        await open();
        await press(() => pickSlow(SLOW));
        await press(() => m.onPanelPick!(LAST));
        await arrive(SLOW);
        expect(m.ticket).toBe(FIRST);
        await arrive(LAST);
        expect(m.ticket).toBe(LAST);
    });

    it('自選清單載入後自動選第一檔、目前商品的資料更新，都不算換商品：查到後照樣換過去', async () => {
        await open([]);
        expect(m.ticket).toBeUndefined();
        await press(() => pickSlow(SLOW));
        await reload([FIRST, LISTED]);
        expect(m.ticket).toBe(FIRST);
        await reload([FIRST, LISTED]);
        await arrive(SLOW);
        expect(m.ticket).toBe(SLOW);
    });
});

it('先點的查詢失敗：已經改點別檔就不跳通知', async () => {
    await open();
    await press(() => m.onPanelPick!(SLOW));
    await press(() => m.onPanelPick!(LAST));
    await fail(SLOW);
    await arrive(LAST);
    expect(m.ticket).toBe(LAST);
    expect(m.notify).not.toHaveBeenCalled();
});

it('最後點的查詢失敗：照舊跳通知，先點的晚到也不換過去', async () => {
    await open();
    await press(() => m.onPanelPick!(SLOW));
    await press(() => m.onPanelPick!(LAST));
    await fail(LAST);
    expect(m.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'err', title: '找不到商品', body: `代碼 ${LAST} 無法解析` });
    await arrive(SLOW);
    expect(m.ticket).toBe(FIRST);
});

it('同一檔連點兩次：照樣換過去；查詢失敗只通知一次', async () => {
    await open();
    await press(() => m.onPanelPick!(LAST));
    await press(() => m.onPanelPick!(LAST));
    await arrive(LAST);
    expect(m.ticket).toBe(LAST);
    await press(() => m.onPanelPick!(SLOW));
    await press(() => m.onPanelPick!(SLOW));
    await fail(SLOW);
    expect(m.ticket).toBe(LAST);
    expect(m.notify).toHaveBeenCalledTimes(1);
});

it('指令面板查不到：錯誤照舊交給指令面板顯示，不跳通知、不換商品', async () => {
    await open();
    let jump!: Promise<unknown>;
    await press(() => { jump = m.onJump!(SLOW, 'STK'); jump.catch(() => undefined); });
    await fail(SLOW);
    await expect(jump).rejects.toThrow('Contract not found');
    expect(m.ticket).toBe(FIRST);
    expect(m.notify).not.toHaveBeenCalled();
});
