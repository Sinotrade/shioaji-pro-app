// 重新讀取 (#340): explicit server re-reads of the 自選 lists — the panel
// button and the in-App event the Agent watchlist tools dispatch. No polling.
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    resolve: vi.fn(),
    info: vi.fn(),
    sync: vi.fn(),
    fetchLists: vi.fn(),
    notify: vi.fn(),
    add: vi.fn(),
    create: vi.fn(),
    del: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    snapshots: vi.fn(),
    prime: vi.fn(),
}));
vi.mock('../lib/shioaji', () => ({
    fetchWatchlists: mocks.fetchLists,
    resolveContract: mocks.resolve,
    fetchContractInfo: mocks.info,
    fetchContracts: async () => ({ total: 1 }),
    syncWatchlist: mocks.sync,
    createWatchlist: mocks.create,
    renameWatchlist: mocks.rename,
    deleteWatchlist: mocks.del,
    addWatchlistContracts: mocks.add,
    removeWatchlistContracts: mocks.remove,
    fetchSnapshots: mocks.snapshots,
}));
vi.mock('../lib/contracts-cache', () => ({
    ensureContract: mocks.resolve,
    primeContract: mocks.prime,
    keepWarrantDetails: (c: unknown) => c,
}));
vi.mock('../lib/stream', () => ({
    onContractEvent: () => () => undefined,
    registerCodeAlias: vi.fn(),
}));
vi.mock('../lib/trade', () => ({ notify: mocks.notify }));

type Lists = { id: string; name: string; contracts: { code: string; security_type: string }[] }[];
let server: Lists = [];
const list = (id: string, name: string, codes: string[]) => ({
    id, name, contracts: codes.map((code) => ({ code, security_type: 'STK' })),
});

const { useWatchlist } = await import('./use-watchlist');
const { emitWatchlistChanged, watchlistChangedDetail, WATCHLIST_CHANGED_EVENT } = await import('../lib/watchlist-sync');
type State = ReturnType<typeof useWatchlist>;
let state!: State;
let root: ReactTestRenderer | undefined;
const data = new Map<string, string>();
const codes = () => state.items.map((item) => item.contract.code);

function Probe() {
    state = useWatchlist();
    return null;
}

/** 存檔前讀不到清單時會隔 0.5 秒再讀一次 */
const secondRead = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
    });
    data.clear();
    const contract = async (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null });
    mocks.resolve.mockReset().mockImplementation(contract);
    mocks.info.mockReset().mockImplementation(contract);
    mocks.sync.mockReset().mockImplementation(async (id: string, contracts: { code: string }[]) => {
        server = server.map((l) => l.id === id ? list(l.id, l.name, contracts.map((c) => c.code)) : l);
    });
    mocks.notify.mockReset();
    for (const mock of [mocks.add, mocks.create, mocks.del, mocks.rename, mocks.remove, mocks.prime]) mock.mockReset();
    mocks.snapshots.mockReset().mockResolvedValue([]);
    server = [list('first', '我的自選', ['A', 'B', 'C']), list('second', '第二組', ['X'])];
    mocks.fetchLists.mockReset().mockImplementation(async () => server.map((l) => ({ ...l, contracts: [...l.contracts] })));
});

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

async function mount() {
    await act(async () => { root = create(createElement(Probe)); });
    expect(codes()).toEqual(['A', 'B', 'C']);
}

it('normalizes the event detail other code dispatches by name', () => {
    expect(WATCHLIST_CHANGED_EVENT).toBe('sj-pro:watchlist-changed');
    expect(watchlistChangedDetail(null)).toEqual({});
    expect(watchlistChangedDetail({ select: 'x', source: 'agent', extra: 1 })).toEqual({ select: 'x', source: 'agent' });
    expect(watchlistChangedDetail({ select: 3, source: 'robot' })).toEqual({});
});

it('re-reads the server after an Agent change, even over this session\'s own committed order', async () => {
    await mount();
    // the user reorders locally; the session now overlays that order
    await act(async () => { state.reorderSymbol('A', 'C'); });
    expect(codes()).toEqual(['B', 'C', 'A']);
    // the Agent then rewrites the list on the server
    server = [list('first', '我的自選', ['C', 'D']), list('second', '第二組', ['X'])];
    await act(async () => { emitWatchlistChanged({ source: 'agent' }); });
    expect(codes()).toEqual(['C', 'D']);
    expect(state.serverLists.find((l) => l.id === 'first')?.contracts.map((c) => c.code)).toEqual(['C', 'D']);
    expect(mocks.notify).not.toHaveBeenCalled();
});

it('切走再切回：前一次晚到的舊快照不蓋掉新的', async () => {
    const row = (time: string, buy_price: number) => [{ code: 'X', datetime: `2026-12-21T${time}`, buy_price }];
    await mount();
    let late!: (rows: object[]) => void;
    mocks.snapshots.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { state.setActiveList('first'); });
    mocks.snapshots.mockResolvedValueOnce(row('09:30:05.000', 102));
    await act(async () => { state.setActiveList('second'); });
    expect(state.items[0]!.snapshot?.buy_price).toBe(102);
    await act(async () => { late(row('09:30:00.000', 101)); });
    expect(state.items[0]!.snapshot?.buy_price).toBe(102);
});

it('switches to the list an Agent selected', async () => {
    await mount();
    await act(async () => { emitWatchlistChanged({ source: 'agent', select: 'second' }); });
    expect(state.activeListId).toBe('second');
    expect(codes()).toEqual(['X']);
    expect(data.get('sj-pro-active-watchlist')).toBe('second');
});

it('falls back to the first list when the active one was deleted elsewhere', async () => {
    await mount();
    await act(async () => { state.setActiveList('second'); });
    server = [list('first', '我的自選', ['A'])];
    let outcome: string | undefined;
    await act(async () => { outcome = await state.reloadFromServer({ source: 'user' }); });
    expect(outcome).toBe('reloaded');
    expect(state.activeListId).toBe('first');
    expect(codes()).toEqual(['A']);
});

it('holds an Agent change while the user is arranging, then applies it', async () => {
    await mount();
    act(() => state.holdReload(true));
    server = [list('first', '我的自選', ['B', 'A']), list('second', '第二組', ['X'])];
    let outcome: string | undefined;
    await act(async () => { outcome = await state.reloadFromServer({ source: 'agent' }); });
    expect(outcome).toBe('deferred');
    expect(codes()).toEqual(['A', 'B', 'C']);
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'info', title: '自選清單已由 Agent 變更' }));
    await act(async () => { state.holdReload(false); });
    expect(codes()).toEqual(['B', 'A']);
});

it('waits for a pending save instead of overwriting it, then re-reads', async () => {
    await mount();
    let finishSave!: () => void;
    mocks.sync.mockImplementation((id: string, contracts: { code: string }[]) => new Promise<void>((resolve) => {
        finishSave = () => {
            server = server.map((l) => l.id === id ? list(l.id, l.name, [...contracts.map((c) => c.code), 'E']) : l);
            resolve();
        };
    }));
    await act(async () => { state.reorderSymbol('C', 'A'); });
    expect(codes()).toEqual(['C', 'A', 'B']);
    let outcome: string | undefined;
    await act(async () => { outcome = await state.reloadFromServer({ source: 'user' }); });
    expect(outcome).toBe('deferred');
    expect(codes()).toEqual(['C', 'A', 'B']);
    await act(async () => { finishSave(); });
    // the saved order stays and the outside addition (E) arrives
    expect(codes()).toEqual(['C', 'A', 'B', 'E']);
});

it('locks edits while a re-read is in flight so nothing mixes with the old snapshot', async () => {
    await mount();
    let release!: () => void;
    mocks.fetchLists.mockImplementationOnce(() => new Promise((resolve) => {
        release = () => resolve(server.map((l) => ({ ...l, contracts: [...l.contracts] })));
    }));
    let reload!: Promise<string>;
    await act(async () => { reload = state.reloadFromServer({ source: 'user' }); });
    expect(state.structureBusy).toBe(true);
    await act(async () => {
        await expect(state.addSymbol('2454')).rejects.toThrow();
    });
    await act(async () => { release(); await reload; });
    expect(state.structureBusy).toBe(false);
    expect(codes()).toEqual(['A', 'B', 'C']);
});

it('does not overwrite an outside add while arranging: the save is cancelled and the list re-read', async () => {
    await mount();
    act(() => state.holdReload(true)); // 調整順序 mode
    // the Agent adds D on the server; its re-read is held by the arrange mode
    server = [list('first', '我的自選', ['A', 'B', 'C', 'D']), list('second', '第二組', ['X'])];
    await act(async () => { await state.reloadFromServer({ source: 'agent' }); });
    expect(codes()).toEqual(['A', 'B', 'C']);
    // the stale panel moves a row: its PUT would drop D
    await act(async () => { state.reorderSymbol('A', 'B'); });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(server[0]!.contracts.map((c) => c.code)).toEqual(['A', 'B', 'C', 'D']);
    expect(codes()).toEqual(['A', 'B', 'C', 'D']);
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '自選清單已在其他地方變更' }));
    // after the re-read the user can arrange the fresh list
    await act(async () => { state.reorderSymbol('D', 'A'); });
    expect(server[0]!.contracts.map((c) => c.code)).toEqual(['D', 'A', 'B', 'C']);
});

it('cancels a save when the list was removed elsewhere and falls back on re-read', async () => {
    await mount();
    server = [list('second', '第二組', ['X'])];
    await act(async () => { state.reorderSymbol('A', 'C'); });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(state.activeListId).toBe('second');
    expect(codes()).toEqual(['X']);
});

it('still saves when the server only lags behind this session\'s own add', async () => {
    const { serverMembershipChanged } = await import('./use-watchlist');
    const stk = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null });
    const stale = list('first', '我的自選', ['A', 'B']);
    expect(serverMembershipChanged(stale, [stk('B'), stk('A'), stk('C')], new Map([['STK:C', stk('C')]]))).toBe(false);
    expect(serverMembershipChanged(stale, [stk('B'), stk('A'), stk('C')])).toBe(true);
    expect(serverMembershipChanged(list('first', 'x', ['A', 'B', 'C']), [stk('A'), stk('C')], new Map([['STK:B', null]]))).toBe(false);
    expect(serverMembershipChanged(stale, [stk('B'), stk('A')])).toBe(false);
});

it('does not bring a deleted last list back when its load finishes late', async () => {
    server = [list('only', '我的自選', ['A', 'B'])];
    const stk = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null });
    let finishSlow!: () => void;
    mocks.info.mockImplementation((code: string) => code === 'B'
        ? new Promise((resolve) => { finishSlow = () => resolve(stk(code)); })
        : Promise.resolve(stk(code)));
    await act(async () => { root = create(createElement(Probe)); });
    expect(state.loading).toBe(true);
    server = [];
    await act(async () => { await state.deleteCurrentList(); });
    expect(state).toMatchObject({ loading: false, loadError: false, activeListId: '' });
    await act(async () => { finishSlow(); });
    expect(state).toMatchObject({ loading: false, loadError: false, activeListId: '' });
    expect(codes()).toEqual([]);
});

it('clears a load error when the last list is deleted', async () => {
    server = [list('only', '我的自選', ['A', 'B'])];
    // 舊代碼要轉換，但寫入失敗
    mocks.info.mockImplementation(async (code: string) => ({ code: `${code}2`, security_type: 'STK', exchange: 'TSE', target_code: null }));
    mocks.sync.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
    await act(async () => { root = create(createElement(Probe)); });
    expect(state).toMatchObject({ loading: false, loadError: true, activeListId: 'only' });
    server = [];
    await act(async () => { await state.deleteCurrentList(); });
    expect(state).toMatchObject({ loading: false, loadError: false, activeListId: '' });
});

it('moves to the next list after deleting the active one', async () => {
    await mount();
    mocks.del.mockImplementation(async (id: string) => { server = server.filter((l) => l.id !== id); });
    await act(async () => { await state.deleteCurrentList(); });
    expect(mocks.del).toHaveBeenCalledWith('first');
    expect(state).toMatchObject({ activeListId: 'second', loading: false, loadError: false });
    expect(codes()).toEqual(['X']);
});

it('says so when removing a symbol, deleting a list or creating a list fails', async () => {
    await mount();
    const boom = new Error('500 boom');
    mocks.remove.mockRejectedValue(boom);
    await act(async () => { await state.removeSymbol('A'); });
    expect(codes()).toEqual(['A', 'B', 'C']);
    mocks.del.mockRejectedValue(boom);
    await act(async () => { await state.deleteCurrentList(); });
    expect(state).toMatchObject({ activeListId: 'first', loading: false });
    mocks.create.mockRejectedValue(boom);
    // Creating still rejects: the panel keeps the name field open for another try.
    await act(async () => { await expect(state.createList('新清單')).rejects.toBe(boom); });
    expect(mocks.notify.mock.calls.map(([note]) => [note.kind, note.title])).toEqual([
        ['err', '移除失敗'], ['err', '刪除清單失敗'], ['err', '建立清單失敗'],
    ]);
});

it('a double click on a row X removes it once and reports no failure', async () => {
    await mount();
    // The server rejects removing a code that is no longer in the list.
    mocks.remove.mockImplementation(async (id: string, contracts: { code: string }[]) => {
        const target = server.find((l) => l.id === id)!;
        const gone = contracts.map((c) => c.code);
        if (!gone.every((code) => target.contracts.some((c) => c.code === code))) throw new Error('400 not a member');
        server = server.map((l) => l.id === id ? list(l.id, l.name, l.contracts.map((c) => c.code).filter((code) => !gone.includes(code))) : l);
    });
    await act(async () => { await Promise.all([state.removeSymbol('A'), state.removeSymbol('A')]); });
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(codes()).toEqual(['B', 'C']);
    expect(mocks.notify).not.toHaveBeenCalled();
});

it('a double click on a row X while the server fails sends one DELETE and one error', async () => {
    await mount();
    mocks.remove.mockRejectedValue(new Error('500'));
    await act(async () => { await Promise.all([state.removeSymbol('A'), state.removeSymbol('A')]); });
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(mocks.notify.mock.calls.map(([note]) => note.title)).toEqual(['移除失敗']);
    expect(codes()).toEqual(['A', 'B', 'C']);
    // A later click tries again.
    mocks.remove.mockResolvedValue(undefined);
    await act(async () => { await state.removeSymbol('A'); });
    expect(mocks.remove).toHaveBeenCalledTimes(2);
    expect(codes()).toEqual(['B', 'C']);
});

it('keeps a renamed list selectable when its old list stays and the next read is stale', async () => {
    await mount();
    // The old list could not be deleted; the read after the rename is stale.
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => ({ ...l, id: name, name, oldDeleted: false }));
    await act(async () => { expect(await state.renameCurrentList('新名')).toBe(true); });
    expect(state.activeListId).toBe('新名');
    expect(state.serverLists.map((l) => l.id)).toEqual(['first', 'second', '新名']);
    server = [...server, list('新名', '新名', ['A', 'B', 'C'])];
    await act(async () => { expect(await state.renameCurrentList('再改')).toBe(true); });
    expect(mocks.rename).toHaveBeenLastCalledWith(expect.objectContaining({ id: '新名' }), '再改', expect.anything(), false);
    expect(state.serverLists.map((l) => l.id)).toEqual(['first', 'second', '新名', '再改']);
    await act(async () => { await state.deleteCurrentList(); });
    expect(mocks.del).toHaveBeenCalledWith('再改');
});

it.each([
    ['fails', () => { mocks.fetchLists.mockRejectedValueOnce(new Error('GET failed')); }],
    ['is stale', () => undefined],
    ['has it', () => { server = [...server, list('new', '新清單', [])]; }],
])('shows and selects a new list when the read after creating it %s', async (_case, arrange) => {
    await mount();
    mocks.create.mockResolvedValue(list('new', '新清單', []));
    arrange();
    await act(async () => { await state.createList('新清單'); });
    expect(state.serverLists.map((l) => l.id)).toEqual(['first', 'second', 'new']);
    expect(state).toMatchObject({ activeListId: 'new', loading: false, loadError: false });
    expect(codes()).toEqual([]);
    expect(mocks.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'ok', title: '已建立清單' }));
});

it.each([
    ['created', async () => {
        mocks.create.mockResolvedValue(list('new', '新清單', []));
        await state.createList('新清單');
    }],
    ['renamed with its old list kept', async () => {
        mocks.rename.mockImplementation(async (l: Lists[number]) => ({ ...l, id: 'new', name: '新清單', oldDeleted: false }));
        await state.renameCurrentList('新清單');
    }],
])('keeps a %s list listed through every stale read until the server shows it', async (_case, make) => {
    await mount();
    await act(make);
    expect(state.activeListId).toBe('new');
    // The add's follow-up read is stale again.
    await act(async () => { await state.addSymbol('D'); });
    expect(state.serverLists.map((l) => l.id)).toContain('new');
    expect(state.activeListId).toBe('new');
    server = [...server, list('new', '新清單', ['D'])];
    // Renaming it away must not bring it back once the server shows the new name.
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => {
        server = [...server, list('z', name, l.contracts.map((c) => c.code))];
        return { ...l, id: 'z', name, oldDeleted: true };
    });
    await act(async () => { expect(await state.renameCurrentList('再改')).toBe(true); });
    // ...and an outside change to the renamed list still shows.
    server = [list('first', '我的自選', ['A', 'B', 'C']), list('second', '第二組', ['X']), list('z', '再改', ['Q'])];
    await act(async () => { emitWatchlistChanged({ source: 'agent' }); });
    expect(state.serverLists.map((l) => l.id)).toEqual(['first', 'second', 'z']);
    expect(state.activeListId).toBe('z');
    expect(codes()).toEqual(['Q']);
});

it('drops a created list once a read showed it and the server later deleted it', async () => {
    await mount();
    mocks.create.mockImplementation(async (name: string) => {
        server = [...server, list('new', name, [])];
        return list('new', name, []);
    });
    await act(async () => { await state.createList('新清單'); });
    expect(state.serverLists.map((l) => l.id)).toEqual(['first', 'second', 'new']);
    server = server.filter((l) => l.id !== 'new');
    await act(async () => { emitWatchlistChanged({ source: 'agent' }); });
    expect(state.serverLists.map((l) => l.id)).toEqual(['first', 'second']);
});

it('deletes a created list no read has shown once the server says it is already gone', async () => {
    await mount();
    mocks.create.mockResolvedValue(list('new', '新清單', []));
    mocks.fetchLists.mockRejectedValueOnce(new Error('GET failed'));
    await act(async () => { await state.createList('新清單'); });
    // Deleted elsewhere before any read showed it; the re-read still lists it.
    await act(async () => { emitWatchlistChanged({ source: 'agent' }); });
    expect(state.activeListId).toBe('new');
    mocks.del.mockRejectedValueOnce(Object.assign(new Error('404'), { status: 404 }));
    await act(async () => { await state.deleteCurrentList(); });
    expect(state.serverLists.map((l) => l.id)).toEqual(['first', 'second']);
    expect(state.activeListId).toBe('first');
    expect(mocks.notify).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'ok', title: '已刪除清單' }));
});

it('seeds the default list from the main window only, never from the tray or a popout', async () => {
    vi.useFakeTimers();
    server = [];
    mocks.create.mockImplementation(async (name: string, contracts: { code: string }[]) => {
        server = [list('seeded', name, contracts.map((c) => c.code))];
    });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '?popout=traypanel' } }));
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(state).toMatchObject({ loading: false, loadError: false, activeListId: '' });
    // 主視窗之後才建好清單：托盤顯示時重讀（retryLoad）就拿到
    server = [list('seeded', '我的自選', ['2330'])];
    await act(async () => { state.retryLoad(); });
    expect(state.activeListId).toBe('seeded');
    expect(codes()).toEqual(['2330']);
    expect(mocks.create).not.toHaveBeenCalled();

    await act(async () => { root?.unmount(); });
    data.clear();
    server = [];
    vi.stubGlobal('window', new EventTarget());
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(mocks.create.mock.calls.map(([name]) => name)).toEqual(['我的自選']);
    expect(state.activeListId).toBe('seeded');
    expect(codes()).toEqual(['2330', '2317', '2454', '2603', '0050', 'TXFR1']);
});

it('keeps the prices on screen during a re-read, except where the reference price changed', async () => {
    mocks.snapshots.mockResolvedValueOnce(['A', 'B', 'C'].map((code) => ({ code, close: 100 })));
    await mount();
    const closes = () => state.items.map((item) => item.snapshot?.close);
    expect(closes()).toEqual([100, 100, 100]);

    mocks.snapshots.mockReturnValue(new Promise(() => undefined));
    mocks.info.mockImplementation(async (code: string) => ({
        code, security_type: 'STK', exchange: 'TSE', target_code: null, reference: code === 'B' ? 9 : undefined,
    }));
    await act(async () => { await state.reloadFromServer(); });
    expect(closes()).toEqual([100, undefined, 100]);
});

it('drops the old price when a re-read finds a warrant expired', async () => {
    // A warrant resolves with reference 0, the same as the 已到期或下市 placeholder.
    server = [{ id: 'first', name: '我的自選', contracts: [{ code: 'A', security_type: 'STK' }, { code: '03001P', security_type: 'WRT' }] }];
    mocks.resolve.mockImplementation(async (code: string) => ({ code, security_type: 'WRT', exchange: 'TSE', target_code: null, reference: 0 }));
    mocks.snapshots.mockResolvedValueOnce(['A', '03001P'].map((code) => ({ code, close: 1.5 })));
    await act(async () => { root = create(createElement(Probe)); });
    const closes = () => state.items.map((item) => item.snapshot?.close);
    expect(closes()).toEqual([1.5, 1.5]);

    mocks.snapshots.mockReturnValue(new Promise(() => undefined));
    mocks.resolve.mockRejectedValue(Object.assign(new Error('404'), { status: 404 }));
    await act(async () => { await state.reloadFromServer(); });
    expect(state.items.map((item) => item.contract.name)).toEqual([undefined, '已到期或下市']);
    expect(closes()).toEqual([1.5, undefined]);
});

it('puts a picked suggestion into the contract cache once', async () => {
    await mount();
    mocks.prime.mockClear();
    const picked = { code: 'D', security_type: 'STK', exchange: 'TSE', target_code: null };
    await act(async () => { await state.addSymbol('D', 'STK', picked as never); });
    expect(mocks.prime.mock.calls).toEqual([[picked]]);
});

it('批次置頂保留原本順序，只同步一次', async () => {
    await mount();
    await act(async () => { state.moveToTop(['C', 'B']); });
    expect(codes()).toEqual(['B', 'C', 'A']);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(server[0]!.contracts.map(c => c.code)).toEqual(codes());
});

it('移到其他清單時只補缺的商品，確認收齊後只移除這次加入的；目的清單原本就有的留在來源並告知', async () => {
    await mount();
    server[1] = list('second', '第二組', ['X', 'A']);
    mocks.add.mockResolvedValue(list('second', '第二組', ['X', 'A', 'C']));
    mocks.remove.mockResolvedValue(list('first', '我的自選', ['B']));
    await act(async () => { await state.transferSymbols(['C', 'A'], 'second', true); });
    expect(mocks.add).toHaveBeenCalledWith('second', [expect.objectContaining({ code: 'C' })]);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('first', [expect.objectContaining({ code: 'C' })]);
    expect(codes()).toEqual(['A', 'B']);
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'info', title: '已移動 1 檔，1 檔留在來源清單',
        body: '目的清單已有這 1 檔；不需要的話，請在來源清單移除' });
});

it('先前已確認在目的清單的，即使舊 GET 漏掉，搬移時也留在來源', async () => {
    await mount();
    mocks.add.mockResolvedValue(list('second', '第二組', ['X', 'A']));
    await act(async () => { await state.transferSymbols(['A'], 'second', false); });
    server[1] = list('second', '第二組', ['X']);
    mocks.notify.mockClear();
    await act(async () => { await state.transferSymbols(['A'], 'second', true); });
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(codes()).toEqual(['A', 'B', 'C']);
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'info', title: '目的清單已有這些商品' }));
});

it('同代碼的股票與指數一起搬：目的清單已有股票時只移走指數', async () => {
    server = [{ id: 'first', name: '一', contracts: [A_STK, A_IND, B] }, { id: 'second', name: '二', contracts: [A_STK] }];
    mocks.info.mockImplementation(typed);
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockResolvedValue({ id: 'second', name: '二', contracts: [A_STK, A_IND] });
    mocks.remove.mockImplementation(async () => { server[0] = { ...server[0]!, contracts: [A_STK, B] }; });
    await act(async () => { await state.transferSymbols(state.items.slice(0, 2).map(i => i.contract), 'second', true); });
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('first', [expect.objectContaining(A_IND)]);
    expect(types()).toEqual(['STK:A', 'STK:B']);
});

it('目的清單未收齊時不移除，改成加到其他清單也不移除', async () => {
    await mount();
    mocks.add.mockResolvedValueOnce(list('second', '第二組', ['A']));
    await act(async () => { await state.transferSymbols(['A', 'C'], 'second', true); });
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'err' }));
    mocks.add.mockResolvedValueOnce(list('second', '第二組', ['X', 'A']));
    await act(async () => { await state.transferSymbols(['A'], 'second', false); });
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(codes()).toEqual(['A', 'B', 'C']);
});

it('目的清單的讀取還停在移除前的舊資料時，仍送出加入並確認，才從來源移除', async () => {
    server = [list('first', '我的自選', ['A', 'X']), list('second', '第二組', ['X'])];
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    // 伺服器收下移除，但之後的 GET 還回舊快照（X 仍在第二組）
    await act(async () => { await state.removeSymbol('X'); });
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    await act(async () => { state.setActiveList('first'); });
    expect(codes()).toEqual(['A', 'X']);
    mocks.remove.mockClear();

    mocks.add.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    expect(mocks.add).toHaveBeenCalledWith('second', [expect.objectContaining({ code: 'X' })]);
    expect(mocks.remove).not.toHaveBeenCalled();

    mocks.add.mockResolvedValueOnce(list('second', '第二組', ['X']));
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('first', [expect.objectContaining({ code: 'X' })]);
    expect(codes()).toEqual(['A']);
    expect(state.serverLists[1]!.contracts.map(c => c.code)).toEqual(['X']);
});

it('同代碼的股票與指數連動 key 相同：移除一檔只刪一檔，另一檔留在面板與清單', async () => {
    const pair = [{ code: 'A', security_type: 'STK' }, { code: 'A', security_type: 'IND' }, { code: 'B', security_type: 'STK' }];
    server[0] = { id: 'first', name: '我的自選', contracts: pair };
    mocks.info.mockImplementation(async (code: string, type: string) => ({ code, security_type: type, exchange: 'TSE', target_code: null }));
    await act(async () => { root = create(createElement(Probe)); });
    const types = () => state.items.map(i => `${i.contract.security_type}:${i.contract.code}`);
    expect(types()).toEqual(['STK:A', 'IND:A', 'STK:B']);
    mocks.remove.mockImplementation(async () => { server[0] = { ...server[0]!, contracts: pair.slice(1) }; });
    await act(async () => { await state.removeSymbol('A'); });
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('first', [expect.objectContaining({ code: 'A', security_type: 'STK' })]);
    expect(types()).toEqual(['IND:A', 'STK:B']);
    expect(state.serverLists[0]!.contracts.map(c => c.security_type)).toEqual(['IND', 'STK']);
});

// 同代碼的股票與指數（只有 Agent／SDK 能放進同一份清單）：覆蓋記錄要分得出是哪一檔
const A_STK = { code: 'A', security_type: 'STK' }, A_IND = { code: 'A', security_type: 'IND' }, B = { code: 'B', security_type: 'STK' };
const typed = async (code: string, type: string) => ({ code, security_type: type, exchange: 'TSE', target_code: null });
const types = () => state.items.map(i => `${i.contract.security_type}:${i.contract.code}`);

it('目的清單移除過股票、還留著同代碼指數時，舊 GET 不會讓搬移跳過加入', async () => {
    server = [{ id: 'first', name: '一', contracts: [A_STK, B] }, { id: 'second', name: '二', contracts: [A_STK, A_IND] }];
    mocks.info.mockImplementation(typed);
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { await state.removeSymbol('A'); });
    await act(async () => { state.setActiveList('first'); });
    mocks.remove.mockClear();
    mocks.add.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { await state.transferSymbols(['A'], 'second', true); });
    expect(mocks.add).toHaveBeenCalledWith('second', [expect.objectContaining(A_STK)]);
    expect(mocks.remove).not.toHaveBeenCalled();
});

it('只有 GET 說目的清單已有、沒有寫入回應確認時，搬移不刪來源並告知使用者', async () => {
    server = [list('first', '一', ['A', 'X']), list('second', '二', ['X'])];
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { await state.removeSymbol('X'); });
    await act(async () => { state.setActiveList('first'); });
    await act(async () => { await state.reloadFromServer({ source: 'user' }); });
    mocks.remove.mockClear();
    mocks.notify.mockClear();
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(codes()).toEqual(['A', 'X']);
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'info', title: '目的清單已有這些商品' }));
});

it('搬移後目的清單照寫入回應的順序，舊 GET 不會把順序換回去', async () => {
    server = [list('first', '一', ['A', 'X']), list('second', '二', ['X', 'Z'])];
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { await state.removeSymbol('X'); });
    await act(async () => { state.setActiveList('first'); });
    mocks.add.mockResolvedValue(list('second', '二', ['Z', 'X']));
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    expect(state.serverLists[1]!.contracts.map(c => c.code)).toEqual(['Z', 'X']);
});

it('移除同代碼的指數後，沒有型別的舊成員（股票）仍在清單裡', async () => {
    const { serverMembershipChanged } = await import('./use-watchlist');
    const legacy = { code: 'A', security_type: null };
    expect(serverMembershipChanged({ contracts: [legacy] }, [legacy], new Map([['IND:A', null]]))).toBe(false);
    expect(serverMembershipChanged({ contracts: [legacy] }, [], new Map([['STK:A', null]]))).toBe(false);
});

it('搬到已有其中一檔的清單後改名：舊 GET 少了那一檔，新清單仍收齊，原有順序不變', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['X', 'Z'])];
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockImplementation(async () => (server[1] = list('second', '二', ['X', 'Z', 'Y'])));
    mocks.remove.mockImplementation(async () => { server[0] = list('first', '一', []); });
    await act(async () => { await state.transferSymbols(['X', 'Y'], 'second', true); });
    expect(state.serverLists[1]!.contracts.map(c => c.code)).toEqual(['X', 'Z', 'Y']);
    await act(async () => { state.setActiveList('second'); });
    server[1] = list('second', '二', ['Z']);
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => ({ ...l, id: 'new', name, oldDeleted: true }));
    await act(async () => { await state.renameCurrentList('新名'); });
    expect(mocks.rename.mock.calls[0]![0].contracts.map((c: { code: string }) => c.code).sort()).toEqual(['X', 'Y', 'Z']);
});

it('改名後舊清單刪不掉而保留時，別處加回的商品不會在下次改名時被漏掉', async () => {
    await mount();
    await act(async () => { await state.removeSymbol('A'); });
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => ({ ...l, id: `id-${name}`, name, oldDeleted: false }));
    server[0] = list('first', '我的自選', ['B', 'C']);
    await act(async () => { await state.renameCurrentList('甲'); });
    server = [list('first', '我的自選', ['A', 'B', 'C']), list('second', '第二組', ['X']), list('id-甲', '甲', ['B', 'C'])];
    await act(async () => { state.setActiveList('first'); });
    await act(async () => { await state.renameCurrentList('乙'); });
    expect(mocks.rename.mock.calls[1]![0].contracts.map((c: { code: string }) => c.code)).toEqual(['A', 'B', 'C']);
});

it('加入的回應裡已有的商品，即使之前從這份清單移除過，改名也不會漏掉', async () => {
    server = [list('first', '一', ['Y']), list('second', '二', ['X', 'Z'])];
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    mocks.remove.mockImplementation(async () => { server[1] = list('second', '二', ['Z']); });
    await act(async () => { await state.removeSymbol('X'); });
    await act(async () => { state.setActiveList('first'); });
    mocks.add.mockImplementation(async () => (server[1] = list('second', '二', ['Z', 'X', 'Y'])));
    await act(async () => { await state.transferSymbols(['Y'], 'second', false); });
    await act(async () => { state.setActiveList('second'); });
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => ({ ...l, id: 'new', name, oldDeleted: true }));
    await act(async () => { await state.renameCurrentList('新名'); });
    expect(mocks.rename.mock.calls[0]![0].contracts.map((c: { code: string }) => c.code)).toEqual(['Z', 'X', 'Y']);
});

const migrateOld = async (code: string) => ({ code: code === 'OLD' ? 'NEW' : code, security_type: 'STK', exchange: 'TSE', target_code: null });
const saveToServer = async (id: string, contracts: { code: string }[]) => {
    server = server.map(l => l.id === id ? { ...l, contracts: contracts.map(c => ({ code: c.code, security_type: 'STK' })) } : l);
};
const serverCodes = (id: string) => server.find(l => l.id === id)!.contracts.map(c => c.code);

it('舊代碼轉換的寫入不會蓋掉剛加入目的清單、但畫面還沒收到的商品', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['OLD'])];
    mocks.info.mockImplementation(migrateOld);
    mocks.sync.mockImplementation(saveToServer);
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockImplementation(async () => (server[1] = list('second', '二', ['OLD', 'X'])));
    await act(async () => { await state.transferSymbols(['X', 'Y'], 'second', true); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(serverCodes('second')).toEqual(['NEW', 'X']);
    expect(codes()).toEqual(['NEW', 'X']);
    expect(state).toMatchObject({ loading: false, loadError: false });
});

it('舊代碼轉換的寫入還在進行時搬入商品，搬移排在它後面，商品不會兩邊都消失', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['OLD'])];
    mocks.info.mockImplementation(migrateOld);
    let release!: () => void;
    mocks.sync.mockImplementation(async (id: string, contracts: { code: string }[]) => {
        await new Promise<void>(r => { release = r; });
        await saveToServer(id, contracts);
    });
    mocks.add.mockImplementation(async (id: string, added: { code: string }[]) =>
        (server[1] = list(id, '二', [...serverCodes(id), ...added.map(c => c.code)])));
    mocks.remove.mockImplementation(async (id: string, gone: { code: string }[]) => {
        server[0] = list(id, '一', serverCodes(id).filter(c => !gone.some(g => g.code === c)));
    });
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    expect(mocks.sync).toHaveBeenCalledOnce();
    await act(async () => { state.setActiveList('first'); });
    let move!: Promise<void>;
    await act(async () => { move = state.transferSymbols(['X'], 'second', true); });
    await act(async () => { release(); await move; });
    expect(serverCodes('second')).toEqual(['NEW', 'X']);
    expect(serverCodes('first')).toEqual(['Y']);
});

it('搬移只收到一部分時，目的清單的畫面照回應更新，之後調整順序不會漏掉已加入的那檔', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['P', 'Q'])];
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockImplementation(async () => (server[1] = list('second', '二', ['P', 'Q', 'X'])));
    await act(async () => { await state.transferSymbols(['X', 'Y'], 'second', true); });
    expect(mocks.remove).not.toHaveBeenCalled();
    await act(async () => { state.setActiveList('second'); });
    mocks.fetchLists.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { state.reorderSymbol('P', 'Q'); });
    await secondRead();
    expect(serverCodes('second')).toEqual(['Q', 'P', 'X']);
});

it('目的清單先前存順序失敗，搬入成功後打開它會載入，不會一直轉圈', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['P', 'Q'])];
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    mocks.sync.mockRejectedValueOnce(new Error('offline'));
    mocks.fetchLists.mockImplementationOnce(async () => server).mockRejectedValueOnce(new Error('offline'));
    await act(async () => { state.reorderSymbol('P', 'Q'); });
    expect(state.loadError).toBe(true);
    await act(async () => { state.setActiveList('first'); });
    mocks.add.mockImplementation(async () => (server[1] = list('second', '二', ['P', 'Q', 'X'])));
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    await act(async () => { state.setActiveList('second'); });
    expect(state).toMatchObject({ loading: false, loadError: false });
    expect(codes()).toEqual(['P', 'Q', 'X']);
});

it('舊代碼轉換寫入後清單從伺服器消失，切回來顯示載入失敗，不會一直轉圈', async () => {
    server = [list('first', '一', ['X']), list('second', '二', ['OLD'])];
    mocks.info.mockImplementation(migrateOld);
    let release!: () => void;
    mocks.sync.mockImplementationOnce(() => new Promise<void>(r => { release = r; }));
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { state.setActiveList('first'); });
    await act(async () => { state.setActiveList('second'); });
    server = [server[0]!];
    await act(async () => { release(); await new Promise(r => setTimeout(r, 20)); });
    expect(state).toMatchObject({ loading: false, loadError: true });
});

it('加回商品的回應遺失（其實已加入）後改名，不會漏掉那檔', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['Z'])];
    mocks.add.mockImplementationOnce(async () => (server[1] = list('second', '二', ['Z', 'X'])));
    mocks.remove.mockImplementationOnce(async () => { server[0] = list('first', '一', ['Y']); });
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    await act(async () => { state.setActiveList('second'); });
    mocks.add.mockImplementationOnce(async () => { server[0] = list('first', '一', ['Y', 'X']); throw new Error('timeout'); });
    await act(async () => { await state.transferSymbols(['X'], 'first', true); });
    await act(async () => { state.setActiveList('first'); });
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => ({ ...l, id: 'new', name, oldDeleted: true }));
    await act(async () => { await state.renameCurrentList('新名'); });
    expect(mocks.rename.mock.calls[0]![0].contracts.map((c: { code: string }) => c.code)).toEqual(['Y', 'X']);
});

it('加入的回應遺失後，存順序前又讀不到伺服器內容：不覆寫整份清單', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['P', 'Q'])];
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockImplementationOnce(async () => { server[1] = list('second', '二', ['P', 'Q', 'X']); throw new Error('timeout'); });
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    await act(async () => { state.setActiveList('second'); });
    mocks.fetchLists.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { state.reorderSymbol('P', 'Q'); });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(serverCodes('second')).toEqual(['P', 'Q', 'X']);
});

it('加入的回應遺失後改名，再存順序時讀不到伺服器內容：仍不覆寫整份清單', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['P', 'Q'])];
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockImplementationOnce(async () => { server[1] = list('second', '二', ['P', 'Q', 'X']); throw new Error('timeout'); });
    await act(async () => { await state.transferSymbols(['X'], 'second', true); });
    await act(async () => { state.setActiveList('second'); });
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => {
        server[1] = { ...l, id: 'new', name };
        return { ...server[1], oldDeleted: true };
    });
    await act(async () => { await state.renameCurrentList('新名'); });
    mocks.fetchLists.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { state.reorderSymbol('P', 'Q'); });
    expect(serverCodes('new')).toContain('X');
});

it('舊代碼轉換還沒寫入前切走再切回來不能調整順序，清單不會被清空', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['OLD', 'A'])];
    mocks.info.mockImplementation(migrateOld);
    await act(async () => { root = create(createElement(Probe)); });
    let answer!: (lists: Lists) => void;
    mocks.fetchLists.mockImplementationOnce(() => new Promise<Lists>(r => { answer = r; }));
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { state.setActiveList('first'); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { state.reorderSymbol('NEW', 'A'); });
    server[1] = list('second', '二', ['OLD', 'A', 'B']);
    mocks.fetchLists.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { answer(server); await new Promise(r => setTimeout(r, 20)); });
    for (const [, saved] of mocks.sync.mock.calls) expect(saved.length).toBeGreaterThan(0);
    expect(serverCodes('second')).toContain('B');
    expect(serverCodes('second')).toContain('A');
});

it('舊代碼轉換用這次讀到的內容比對，不受別份清單同時寫入影響', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['OLD'])];
    mocks.info.mockImplementation(migrateOld);
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockImplementationOnce(async () => (server[1] = list('second', '二', ['OLD', 'X'])));
    await act(async () => { await state.transferSymbols(['X', 'Y'], 'second', true); });
    let added!: () => void;
    mocks.add.mockImplementationOnce(async (id: string) => { await new Promise<void>(r => { added = r; }); return (server[0] = list(id, '一', ['X', 'Y', 'Z'])); });
    let adding!: Promise<unknown>;
    await act(async () => { adding = state.addSymbol('Z'); });
    let answer!: () => void;
    mocks.fetchLists.mockImplementationOnce(() => new Promise<Lists>(r => { answer = () => r(server.map(l => ({ ...l }))); }));
    await act(async () => { state.setActiveList('second'); });
    mocks.fetchLists.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { added(); await adding; });
    await act(async () => { answer(); await new Promise(r => setTimeout(r, 20)); });
    expect(serverCodes('second')).toEqual(['NEW', 'X']);
});

it('舊代碼轉換寫入失敗時，切走再切回來仍顯示載入失敗，不能照新代碼編輯', async () => {
    server = [list('first', '一', ['X']), list('second', '二', ['OLD'])];
    mocks.info.mockImplementation(migrateOld);
    let fail!: () => void;
    mocks.sync.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('offline')); }))
        .mockRejectedValue(new Error('offline'));
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { state.setActiveList('first'); });
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { fail(); await new Promise(r => setTimeout(r, 20)); });
    expect(serverCodes('second')).toEqual(['OLD']);
    expect(state).toMatchObject({ loading: false, loadError: true });
});

it('舊代碼轉換時伺服器每次回的順序都不同，也不會一直重新載入', async () => {
    server = [list('first', '一', ['X']), list('second', '二', ['OLD', 'A'])];
    mocks.info.mockImplementation(migrateOld);
    await act(async () => { root = create(createElement(Probe)); });
    let n = 0;
    mocks.fetchLists.mockImplementation(async () => [server[0]!, list('second', '二', n++ % 2 ? ['OLD', 'A'] : ['A', 'OLD'])]);
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    expect(n).toBeLessThan(5);
    expect(state.loading).toBe(false);
});

it('舊代碼轉換時伺服器成員一直在變，重載一次後就顯示載入失敗', async () => {
    server = [list('first', '一', ['X']), list('second', '二', ['OLD'])];
    mocks.info.mockImplementation(migrateOld);
    await act(async () => { root = create(createElement(Probe)); });
    let n = 0;
    mocks.fetchLists.mockImplementation(async () => [server[0]!, list('second', '二', ['OLD', `S${n++}`])]);
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    expect(n).toBeLessThan(5);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(state).toMatchObject({ loading: false, loadError: true });
});

it('搬移只收到一部分時來源保留，已確認加入的那檔之後改名不會漏掉', async () => {
    server = [list('first', '一', ['X', 'Y']), list('second', '二', ['X', 'Y'])];
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.setActiveList('second'); });
    mocks.remove.mockImplementation(async () => { server[1] = list('second', '二', ['Y']); });
    await act(async () => { await state.removeSymbol('X'); });
    await act(async () => { state.setActiveList('first'); });
    mocks.remove.mockClear();
    mocks.add.mockImplementation(async () => (server[1] = list('second', '二', ['X'])));
    await act(async () => { await state.transferSymbols(['X', 'Y'], 'second', true); });
    expect(mocks.remove).not.toHaveBeenCalled();
    await act(async () => { state.setActiveList('second'); });
    mocks.rename.mockImplementation(async (l: Lists[number], name: string) => ({ ...l, id: 'new', name, oldDeleted: true }));
    await act(async () => { await state.renameCurrentList('新名'); });
    expect(mocks.rename.mock.calls[0]![0].contracts.map((c: { code: string }) => c.code)).toEqual(['X']);
});

it('同代碼的股票與指數調整順序後，面板仍是兩檔', async () => {
    server[0] = { id: 'first', name: '一', contracts: [A_IND, A_STK, B] };
    mocks.info.mockImplementation(typed);
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect([...types()].sort()).toEqual(['IND:A', 'STK:A', 'STK:B']);
});

it('指定合約移除時只刪那一檔，不會刪到同代碼的股票', async () => {
    server[0] = { id: 'first', name: '一', contracts: [A_STK, A_IND, B] };
    mocks.info.mockImplementation(typed);
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { await state.removeSymbol(state.items[1]!.contract); });
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('first', [expect.objectContaining(A_IND)]);
    expect(types()).toEqual(['STK:A', 'STK:B']);
});

it('移除已載入的股票後，沒讀到的同代碼指數重試時仍會出現', async () => {
    server[0] = { id: 'first', name: '一', contracts: [A_STK, A_IND, B] };
    mocks.info.mockImplementation(async (code: string, type: string) => {
        if (type === 'IND') throw new Error('timeout');
        return typed(code, type);
    });
    await act(async () => { root = create(createElement(Probe)); });
    expect(types()).toEqual(['STK:A', 'IND:A', 'STK:B']);
    mocks.remove.mockImplementation(async () => { server[0] = { ...server[0]!, contracts: [A_IND, B] }; });
    await act(async () => { await state.removeSymbol('A'); });
    mocks.info.mockImplementation(typed);
    await act(async () => { state.retryLoad(); });
    expect(types()).toEqual(['IND:A', 'STK:B']);
});

it('部分讀取的清單移除後重讀失敗，切走再切回也不會把移除的商品帶回來', async () => {
    mocks.info.mockImplementation(async (code: string, type: string) => {
        if (code === 'C') throw new Error('timeout');
        return typed(code, type);
    });
    await act(async () => { root = create(createElement(Probe)); });
    expect(codes()).toEqual(['A', 'B', 'C']);
    mocks.fetchLists.mockRejectedValue(new Error('offline'));
    await act(async () => { await state.removeSymbol('A'); });
    expect(state.serverLists[0]!.contracts.map(c => c.code)).toEqual(['B', 'C']);
    await act(async () => { state.setActiveList('second'); });
    await act(async () => { state.setActiveList('first'); });
    expect(codes()).toEqual(['B', 'C']);
});

it('複製時保留自訂順序與來源清單的呈現方式', async () => {
    await mount();
    const key = 'sj-pro-watchlist-view-by-list';
    const view = { mode: 'compact', config: { spark: false } };
    data.set(key, JSON.stringify({ first: view }));
    mocks.create.mockResolvedValue(list('copy', '副本', ['A', 'B', 'C']));
    await act(async () => { await state.createList('副本', true); });
    expect(mocks.create.mock.calls[0]![1].map((c: { code: string }) => c.code)).toEqual(['A', 'B', 'C']);
    expect(state.activeListId).toBe('copy');
    expect(JSON.parse(data.get(key)!)).toEqual({ first: view, copy: view });
});

// 同代碼、不同型別的兩檔（Agent 或 SDK 加的）：移動、置頂與保留舊價格都認得是哪一檔
const pairStk = (code: string) => ({ code, security_type: 'STK' });
const pairInd = (code: string) => ({ code, security_type: 'IND' });
const pairTypes = () => state.items.map((i) => `${i.contract.security_type}:${i.contract.code}`);
async function mountPair() {
    mocks.resolve.mockImplementation(async (code: string, type = 'STK') => ({ code, security_type: type, exchange: 'TSE', target_code: null, reference: 10 }));
    mocks.info.mockImplementation(async (code: string, type = 'STK') => ({ code, security_type: type, exchange: 'TSE', target_code: null, reference: 10 }));
    server = [{ id: 'first', name: '我的自選', contracts: [pairStk('B'), pairStk('A'), pairInd('A')] }];
    mocks.sync.mockImplementation(async (id: string, contracts: Lists[number]['contracts']) => {
        server = server.map((l) => l.id === id ? { ...l, contracts: contracts.map(({ code, security_type }) => ({ code, security_type })) } : l);
    });
    await act(async () => { root = create(createElement(Probe)); });
    expect(pairTypes()).toEqual(['STK:B', 'STK:A', 'IND:A']);
}
const pairMember = (type: string) => state.items.find((i) => i.contract.code === 'A' && i.contract.security_type === type)!.contract;

it('同代碼的股票與指數：移動指定的那一檔，送出的清單格式不變', async () => {
    await mountPair();
    await act(async () => { state.reorderSymbol(pairMember('IND'), state.items[0]!.contract); });
    expect(pairTypes()).toEqual(['IND:A', 'STK:B', 'STK:A']);
    expect(server[0]!.contracts).toEqual([pairInd('A'), pairStk('B'), pairStk('A')]);
    await act(async () => { state.reorderSymbol(pairMember('STK'), pairMember('IND')); });
    expect(pairTypes()).toEqual(['STK:A', 'IND:A', 'STK:B']);
    // 舊呼叫端只給代碼：第一檔相符的
    await act(async () => { state.reorderSymbol('A', 'B'); });
    expect(pairTypes()).toEqual(['IND:A', 'STK:B', 'STK:A']);
});

it('同代碼的股票與指數：移到最上只動指定的那一檔', async () => {
    await mountPair();
    await act(async () => { state.moveToTop([pairMember('IND')]); });
    expect(pairTypes()).toEqual(['IND:A', 'STK:B', 'STK:A']);
    expect(server[0]!.contracts).toEqual([pairInd('A'), pairStk('B'), pairStk('A')]);
});

it('同代碼的股票與指數：重新讀取時各自保留原本的快照', async () => {
    await mountPair();
    const shot = (close: number) => ({ code: 'A', close });
    act(() => { state.items.forEach((i) => { if (i.contract.code === 'A') i.snapshot = shot(i.contract.security_type === 'IND' ? 9 : 5) as never; }); });
    mocks.snapshots.mockImplementation(() => new Promise(() => undefined));
    // 伺服器把兩檔對調：順序要跟著換（證明真的重新讀取），價格跟著各自那一檔
    server = [{ id: 'first', name: '我的自選', contracts: [pairStk('B'), pairInd('A'), pairStk('A')] }];
    await act(async () => { await state.reloadFromServer({ source: 'user' }); });
    expect(pairTypes()).toEqual(['STK:B', 'IND:A', 'STK:A']);
    expect(state.items.filter((i) => i.contract.code === 'A').map((i) => i.snapshot?.close)).toEqual([9, 5]);
});

it('新增商品的回應遺失（其實已加入）後，存順序前第一次讀不到：再讀一次，不覆寫，那檔還在', async () => {
    server = [list('first', '一', ['P', 'Q'])];
    await act(async () => { root = create(createElement(Probe)); });
    // 先前的存檔失敗、之後存成功，再遇到加入的回應遺失
    mocks.sync.mockRejectedValueOnce(new Error('offline'));
    mocks.add.mockImplementationOnce(async () => {
        server[0] = list('first', '一', [...serverCodes('first'), 'X']);
        throw new Error('timeout');
    });
    await act(async () => {
        state.reorderSymbol('P', 'Q');
        state.reorderSymbol('P', 'Q');
        await state.addSymbol('X').catch(() => undefined);
    });
    expect(serverCodes('first')).toEqual(['P', 'Q', 'X']);
    const saves = mocks.sync.mock.calls.length;
    mocks.fetchLists.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { state.reorderSymbol('P', 'Q'); });
    await secondRead();
    expect(mocks.sync.mock.calls.length).toBe(saves);
    expect(serverCodes('first')).toContain('X');
    expect(codes()).toEqual(['P', 'Q', 'X']);
    expect(state).toMatchObject({ loading: false, loadError: false });
});

it('新增商品再試一次成功後，存順序不再因為先前遺失的回應被擋', async () => {
    server = [list('first', '一', ['P', 'Q'])];
    await act(async () => { root = create(createElement(Probe)); });
    mocks.add.mockRejectedValueOnce(new Error('timeout'));
    await act(async () => { await state.addSymbol('X').catch(() => undefined); });
    mocks.add.mockImplementationOnce(async () => (server[0] = list('first', '一', ['P', 'Q', 'X'])));
    await act(async () => { await state.addSymbol('X'); });
    mocks.fetchLists.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { state.reorderSymbol('P', 'Q'); });
    await secondRead();
    expect(serverCodes('first')).toEqual(['Q', 'P', 'X']);
});
