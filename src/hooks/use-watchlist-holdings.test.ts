import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOLDINGS_ID } from '../lib/watchlist-holdings';
import { emitWatchlistChanged } from '../lib/watchlist-sync';
import { useWatchlist } from './use-watchlist';

const api = vi.hoisted(() => ({
    subscribeQuote: vi.fn(), unsubscribeQuote: vi.fn(),
    createWatchlist: vi.fn(), deleteWatchlist: vi.fn(), renameWatchlist: vi.fn(),
    addWatchlistContracts: vi.fn(), removeWatchlistContracts: vi.fn(), syncWatchlist: vi.fn(),
    fetchWatchlists: vi.fn(), fetchSnapshots: vi.fn(), fetchContractInfo: vi.fn(),
}));
const resolve = vi.hoisted(() => vi.fn());
const events = vi.hoisted(() => ({ contract: (_: unknown) => {} }));
const notify = vi.hoisted(() => vi.fn());
vi.mock('../lib/shioaji', () => api);
const prime = vi.hoisted(() => vi.fn());
vi.mock('../lib/contracts-cache', () => ({ ensureContract: resolve, primeContract: prime, refreshCachedContracts: async () => {} }));
vi.mock('../lib/stream', () => ({
    onContractEvent: (cb: (e: unknown) => void) => { events.contract = cb; return () => {}; }, subscribeStatusStore: () => () => {}, subscribeStreamOwner: () => () => {},
    ensureStream: vi.fn(), subscribeQuoteStore: () => () => {}, getQuote: () => undefined, getStreamStatus: () => 'live',
}));
vi.mock('../lib/trade', () => ({ notify }));
vi.mock('../lib/us/us-history', () => ({ fetchUsSnapshots: async () => [] }));

const list = { id: 'server', name: '庫存', contracts: [{ code: 'A', security_type: 'STK' }] };
const data = new Map<string, string>();
const active = 'sj-pro-active-watchlist';
let state: ReturnType<typeof useWatchlist>;
let root: ReactTestRenderer;
const read = vi.fn();
function Probe({ keys, unread = 0 }: { keys: string[]; unread?: number }) {
    state = useWatchlist({ keys, phase: 'ready', retained: false, reconcile: false, unread, options: [], selected: '', select: vi.fn(), retry: vi.fn(), read });
    return null;
}
const render = (keys = ['T', 'US:T']) => createElement(Probe, { keys });
const codes = () => state.items.map(i => i.contract.code);
const noWrites = () => {
    for (const write of [api.createWatchlist, api.deleteWatchlist, api.renameWatchlist,
        api.addWatchlistContracts, api.removeWatchlistContracts, api.syncWatchlist]) expect(write).not.toHaveBeenCalled();
};
/** 存檔前讀不到清單時會隔 0.5 秒再讀一次 */
const secondRead = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });

beforeEach(() => {
    vi.clearAllMocks();
    data.clear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => data.set(k, v),
        removeItem: (k: string) => data.delete(k),
    });
    resolve.mockImplementation(async (key: string) => key.startsWith('US:')
        ? { code: key.slice(3), region: 'US', security_type: 'STK', exchange: 'NYSE' }
        : { code: key, security_type: 'STK', exchange: 'TSE' });
    api.fetchWatchlists.mockResolvedValue([list]);
    api.fetchContractInfo.mockImplementation(resolve);
    api.fetchSnapshots.mockResolvedValue([]);
});
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('isolates holdings from all write paths, stale callbacks, Agent selection and CLI reload', async () => {
    await act(async () => { root = create(render()); });
    const stale = state;
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    expect(state.activeListId).toBe(HOLDINGS_ID);
    expect(state.serverLists).toEqual([list]);
    expect(codes()).toEqual(['T', 'T']);
    const held = state.items.map(i => i.contract);
    await act(async () => {
        for (const actions of [state, stale]) {
            await expect(actions.addSymbol('B')).rejects.toThrow('庫存');
            await actions.removeSymbol('T');
            await actions.removeSymbol(held);
            actions.moveToTop(['US:T']);
            actions.reorderSymbol('T', 'US:T');
            // 改版後的介面傳合約
            actions.reorderSymbol(held[0]!, held[1]!);
            actions.moveToTop([held[1]!]);
            await actions.transferSymbols(['T'], list.id, true);
            await actions.createList('新清單', true);
            await actions.renameCurrentList('新版');
            await actions.deleteCurrentList();
        }
        emitWatchlistChanged({ source: 'agent', select: list.id });
    });
    api.fetchWatchlists.mockResolvedValue([]);
    await act(async () => { await state.reloadFromServer({ source: 'user' }); });
    expect(state.activeListId).toBe(HOLDINGS_ID);
    expect(data.get(active)).toBe(HOLDINGS_ID);
    expect(codes()).toEqual(['T', 'T']);
    noWrites();
});

it('restores holdings without seeding a server list, even while the server list read fails', async () => {
    data.set(active, HOLDINGS_ID);
    api.fetchWatchlists.mockResolvedValue([]);
    await act(async () => { root = create(render()); });
    expect(codes()).toEqual(['T', 'T']);
    expect(state.loading).toBe(false);
    api.fetchWatchlists.mockRejectedValue({ status: 403 });
    await act(async () => { await state.reloadFromServer(); });
    expect(state.loadError).toBe(false);
    expect(codes()).toEqual(['T', 'T']);
    noWrites();
});

it('only copies to an explicit server destination, never moves or accepts holdings as a destination', async () => {
    data.set(active, HOLDINGS_ID);
    await act(async () => { root = create(render()); });
    api.addWatchlistContracts.mockResolvedValue({ ...list, contracts: [...list.contracts, { code: 'T', security_type: 'STK', region: 'US' }] });
    await act(async () => { await state.transferSymbols(['US:T'], list.id, false); });
    expect(api.addWatchlistContracts).toHaveBeenCalledExactlyOnceWith(list.id, [expect.objectContaining({ region: 'US', code: 'T' })]);
    expect(codes()).toEqual(['T', 'T']);
    // 第一次把美股寫進伺服器清單：和「加入商品」一樣提示舊版 SDK 讀不到
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: '自選清單已含美股' }));
    api.addWatchlistContracts.mockClear();
    await act(async () => { state.setActiveList(list.id); });
    // 剛加入的美股這裡查不到商品資料：留在清單裡
    expect(codes()).toEqual(['A', 'T']);
    await act(async () => { await state.transferSymbols(['A'], HOLDINGS_ID, true); });
    noWrites();
});

it('keeps an existing row and snapshot when another member leaves mid-resolution', async () => {
    data.set(active, HOLDINGS_ID);
    let finish!: (contract: unknown) => void;
    resolve.mockImplementationOnce(async () => ({ code: 'T', security_type: 'STK' }))
        .mockImplementationOnce(() => new Promise(r => { finish = r; }));
    api.fetchSnapshots.mockImplementation(async (rows: { code: string }[]) => rows.map(({ code }) => ({ code, close: 50 })));
    await act(async () => { root = create(render()); });
    expect(codes()).toEqual(['T']);
    expect(state.items[0]?.snapshot?.close).toBe(50);
    const retained = state.items[0];
    await act(async () => { root.update(render(['B', 'T'])); });
    await act(async () => { finish({ code: 'T', region: 'US' }); });
    expect(state.items[1]).toBe(retained);
    expect(codes()).toEqual(['B', 'T']);
    expect(resolve).toHaveBeenCalledTimes(3);
    noWrites();
});

it('a delayed holdings action cannot write to the list selected afterwards', async () => {
    data.set(active, HOLDINGS_ID);
    await act(async () => { root = create(render()); });
    const stale = state;
    await act(async () => { state.setActiveList(list.id); });
    await act(async () => { await stale.deleteCurrentList(); });
    noWrites();
    expect(state.activeListId).toBe(list.id);
});

it('contract resolution failure stays retryable and never replaces a successful row', async () => {
    data.set(active, HOLDINGS_ID);
    resolve.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { root = create(render()); });
    expect(state.loadError).toBe(true);
    expect(codes()).toEqual(['T']);
    const retained = state.items[0];
    await act(async () => { state.retryLoad(); });
    expect(state.loadError).toBe(false);
    expect(state.items[1]).toBe(retained);
    expect(codes()).toEqual(['T', 'T']);
    noWrites();
});

it('switching out releases only the watchlist share of a held quote', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.useFakeTimers();
    data.set(active, HOLDINGS_ID);
    const { retainQuote, RELEASE_GRACE_MS } = await import('../lib/quote-ownership');
    const { useQuote } = await import('./use-stream');
    const contract = { code: 'T', exchange: 'TSE', security_type: 'STK', target_code: null } as const;
    const otherPanel = retainQuote(contract, 'Tick');
    function Quotes() {
        state = useWatchlist({ keys: ['T'], phase: 'ready', retained: false, reconcile: false, unread: 0, options: [], selected: '', select: vi.fn(), retry: vi.fn(), read: vi.fn() });
        useQuote(state.items[0]?.contract.code ?? null);
        return null;
    }
    await act(async () => { root = create(createElement(Quotes)); });
    expect(api.subscribeQuote.mock.calls.map(c => c[1])).toEqual(['Tick', 'BidAsk']);
    await act(async () => { state.setActiveList(list.id); });
    await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS * 2);
    expect(api.unsubscribeQuote).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'T' }), 'BidAsk');
    otherPanel();
    await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS * 2);
    expect(api.unsubscribeQuote).toHaveBeenLastCalledWith(expect.objectContaining({ code: 'T' }), 'Tick');
});

it('can leave holdings for the empty watchlist screen without creating any server list', async () => {
    data.set(active, HOLDINGS_ID);
    api.fetchWatchlists.mockResolvedValue([]);
    await act(async () => { root = create(render()); });
    await act(async () => { state.setActiveList(''); });
    expect(state.activeListId).toBe('');
    expect(state.loading).toBe(false);
    expect(state.items).toEqual([]);
    expect(data.has(active)).toBe(false);
    noWrites();
});

it('daily contract updates refresh held rows in place and drop a snapshot priced on the old reference', async () => {
    vi.useFakeTimers();
    data.set(active, HOLDINGS_ID);
    let reference = 100;
    resolve.mockImplementation(async (key: string) => ({ code: key, security_type: 'STK', exchange: 'TSE', reference }));
    api.fetchSnapshots.mockImplementation(async (rows: { code: string }[]) => rows.map(({ code }) => ({ code, close: 50 })));
    await act(async () => { root = create(render(['T', 'B'])); });
    expect(state.items.map(i => i.contract.reference)).toEqual([100, 100]);
    reference = 110;
    api.fetchSnapshots.mockResolvedValue([]);
    await act(async () => {
        events.contract({ info_changed: true, security_type: 'STK' });
        await vi.advanceTimersByTimeAsync(300);
    });
    expect(codes()).toEqual(['T', 'B']);
    expect(state.items.map(i => i.contract.reference)).toEqual([110, 110]);
    expect(state.items.map(i => i.snapshot)).toEqual([undefined, undefined]);
    noWrites();
});

it('a failed or 404 contract update keeps the held row as it was', async () => {
    vi.useFakeTimers();
    data.set(active, HOLDINGS_ID);
    await act(async () => { root = create(render(['T', 'B'])); });
    const before = state.items.map(i => i.contract);
    api.fetchContractInfo.mockRejectedValueOnce({ status: 404 }).mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
        events.contract({ info_changed: true, security_type: 'STK' });
        await vi.advanceTimersByTimeAsync(300);
    });
    expect(state.items.map(i => i.contract)).toEqual(before);
    expect(state.loadError).toBe(false);
});

it('leaving holdings before the server lists were ever read shows the failure, not an empty directory', async () => {
    data.set(active, HOLDINGS_ID);
    api.fetchWatchlists.mockRejectedValue({ status: 403 });
    await act(async () => { root = create(render()); });
    await act(async () => { state.setActiveList(''); });
    expect(state).toMatchObject({ activeListId: '', loadError: true, loading: false });
    api.fetchWatchlists.mockResolvedValue([list]);
    await act(async () => { state.retryLoad(); });
    expect(codes()).toEqual(['A']);
    noWrites();
});

it('leaving holdings while the first read is still retrying keeps loading', async () => {
    data.set(active, HOLDINGS_ID);
    let finish!: (lists: unknown[]) => void;
    api.fetchWatchlists.mockImplementation(() => new Promise(r => { finish = r; }));
    await act(async () => { root = create(render()); });
    await act(async () => { state.setActiveList(''); });
    expect(state).toMatchObject({ loadError: false, loading: true });
    await act(async () => { finish([list]); });
    expect(codes()).toEqual(['A']);
    noWrites();
});

it('a re-read from holdings also clears another list’s rejected save, so switching back loads it', async () => {
    const two = { ...list, contracts: [...list.contracts, { code: 'B', security_type: 'STK' }] };
    api.fetchWatchlists.mockResolvedValue([two]);
    await act(async () => { root = create(render()); });
    api.syncWatchlist.mockRejectedValue(new Error('rejected'));
    api.fetchWatchlists.mockRejectedValue(new Error('offline'));
    await act(async () => { state.reorderSymbol('B', 'A'); });
    await secondRead();
    expect(state.loadError).toBe(true);
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    api.fetchWatchlists.mockResolvedValue([two]);
    await act(async () => { await state.reloadFromServer(); });
    await act(async () => { state.setActiveList(list.id); });
    expect(state).toMatchObject({ loading: false, loadError: false });
    expect(codes()).toEqual(['A', 'B']);
    // 存檔前讀不到清單就不寫入
    expect(api.syncWatchlist).not.toHaveBeenCalled();
});

it('reads unread holdings only once 庫存 is the active list', async () => {
    await act(async () => { root = create(createElement(Probe, { keys: [], unread: 1 })); });
    expect(read).not.toHaveBeenCalled();
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { root.update(createElement(Probe, { keys: [], unread: 1 })); });
    expect(read).toHaveBeenCalledTimes(1);
    // 讀取中又漏收：再查一次
    await act(async () => { root.update(createElement(Probe, { keys: [], unread: 2 })); });
    expect(read).toHaveBeenCalledTimes(2);
    // 讀取中離開再回來：同一次漏收不重送，也就不會取代還沒回來的查詢
    await act(async () => { state.setActiveList(list.id); });
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    expect(read).toHaveBeenCalledTimes(2);
    noWrites();
});

it('a contract update that finishes after switching lists does not touch the new list', async () => {
    vi.useFakeTimers();
    data.set(active, HOLDINGS_ID);
    await act(async () => { root = create(render(['A', 'B'])); });
    let finish!: () => void;
    const held = new Promise<void>(r => { finish = r; });
    api.fetchContractInfo.mockImplementation(async (code: string) => { await held; return { code, security_type: 'STK', reference: 1 }; });
    await act(async () => {
        events.contract({ info_changed: true, security_type: 'STK' });
        await vi.advanceTimersByTimeAsync(300);
    });
    api.fetchContractInfo.mockImplementation(async (code: string) => ({ code, security_type: 'STK', reference: 2 }));
    await act(async () => { state.setActiveList(list.id); });
    await act(async () => { finish(); });
    expect(state.items.map(i => i.contract.reference)).toEqual([2]);
});

it('says so when the holding to copy is gone by the time a destination is chosen', async () => {
    data.set(active, HOLDINGS_ID);
    await act(async () => { root = create(render(['T'])); });
    await act(async () => { root.update(render([])); });
    await act(async () => { await state.transferSymbols(['T'], list.id, false); });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'err', title: '未加到其他清單' }));
    noWrites();
});

it('a holding never takes the row or the cached contract of an index with the same code', async () => {
    const index = { code: 'T', security_type: 'IND', exchange: 'TSE', reference: 9 };
    api.fetchWatchlists.mockResolvedValue([{ ...list, contracts: [index] }]);
    api.fetchContractInfo.mockResolvedValue(index);
    resolve.mockImplementation(async (code: string, type?: string) => type === 'STK'
        ? { code, security_type: 'STK', exchange: 'TSE' } : index);
    await act(async () => { root = create(render(['T'])); });
    expect(state.items.map(i => i.contract.security_type)).toEqual(['IND']);
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    expect(state.items.map(i => i.contract.security_type)).toEqual(['STK']);
    const held = state.items[0]!.contract;
    // 點選與報價訂閱依代碼查快取：快取也要換成股票
    expect(prime).toHaveBeenLastCalledWith(held);
    const target = { ...list, id: 'target', contracts: [index] };
    api.fetchWatchlists.mockResolvedValue([target]);
    api.addWatchlistContracts.mockResolvedValue({ ...target, contracts: [index, held] });
    await act(async () => { await state.transferSymbols([held], 'target', false); });
    expect(api.addWatchlistContracts).toHaveBeenCalledWith('target', [held]);
    expect(api.removeWatchlistContracts).not.toHaveBeenCalled();
});

it('a failed preference write cannot leave held rows under a server list', async () => {
    data.set(active, HOLDINGS_ID);
    await act(async () => { root = create(render(['T'])); });
    vi.stubGlobal('localStorage', { getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error('quota'); } });
    await act(async () => { state.setActiveList(list.id); });
    expect(state.activeListId).toBe(list.id);
    expect(codes()).toEqual(['A']);
});

it('after a failed save, a failed re-read from holdings still leaves a retry on that list', async () => {
    const two = { ...list, contracts: [{ code: 'A', security_type: 'STK' }, { code: 'B', security_type: 'STK' }] };
    api.fetchWatchlists.mockResolvedValue([two]);
    await act(async () => { root = create(render()); });
    api.syncWatchlist.mockRejectedValue(new Error('offline'));
    api.fetchWatchlists.mockRejectedValue(new Error('offline'));
    await act(async () => { state.reorderSymbol('A', 'B'); });
    await secondRead();
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    await act(async () => { await state.reloadFromServer(); });
    await act(async () => { state.setActiveList(list.id); });
    expect(state).toMatchObject({ loading: false, loadError: true });
    // 還有寫入沒回來時切走再切回，一樣要看得到重試
    api.addWatchlistContracts.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => { void state.addSymbol('C').catch(() => {}); });
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    await act(async () => { state.setActiveList(list.id); });
    expect(state).toMatchObject({ loading: false, loadError: true });
});

it('a save that fails after leaving for holdings and coming back still shows the retry', async () => {
    const two = { ...list, contracts: [{ code: 'A', security_type: 'STK' }, { code: 'B', security_type: 'STK' }] };
    api.fetchWatchlists.mockResolvedValue([two]);
    await act(async () => { root = create(render()); });
    let fail!: (e: Error) => void;
    api.syncWatchlist.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
    await act(async () => { state.reorderSymbol('A', 'B'); });
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    await act(async () => { state.setActiveList(list.id); });
    api.fetchWatchlists.mockRejectedValue(new Error('offline'));
    await act(async () => { fail(new Error('offline')); });
    expect(state).toMatchObject({ activeListId: list.id, loading: false, loadError: true });
    // 離開後才失敗：庫存本身不顯示清單的錯誤
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    expect(state.loadError).toBe(false);
});

it('a later successful save clears an older failure even when the recovery read fails', async () => {
    const two = { ...list, contracts: [{ code: 'A', security_type: 'STK' }, { code: 'B', security_type: 'STK' }] };
    api.fetchWatchlists.mockResolvedValue([two]);
    await act(async () => { root = create(render()); });
    let fail!: (e: Error) => void;
    api.syncWatchlist.mockReset();
    api.syncWatchlist.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    // 第二次存檔成功、讀回也成功；之後那次復原讀取失敗
    api.syncWatchlist.mockImplementation(async (_id: string, contracts: typeof two.contracts) => {
        api.fetchWatchlists.mockReset();
        api.fetchWatchlists.mockResolvedValueOnce([{ ...two, contracts }]);
        // 第三次存檔前的讀取
        if (api.syncWatchlist.mock.calls.length === 2) api.fetchWatchlists.mockResolvedValueOnce([{ ...two, contracts }]);
        api.fetchWatchlists.mockRejectedValue(new Error('offline'));
    });
    await act(async () => { state.reorderSymbol('A', 'B'); });
    await act(async () => { state.setActiveList(HOLDINGS_ID); });
    await act(async () => { state.setActiveList(list.id); });
    await act(async () => { state.reorderSymbol('B', 'A'); });
    await act(async () => { state.reorderSymbol('A', 'B'); });
    await act(async () => { fail(new Error('offline')); });
    await secondRead();
    expect(state).toMatchObject({ loading: false, loadError: false });
    expect(codes()).toEqual(['B', 'A']);
    const saves = api.syncWatchlist.mock.calls.length;
    api.fetchWatchlists.mockReset().mockResolvedValue([two]);
    await act(async () => { state.reorderSymbol('A', 'B'); });
    expect(api.syncWatchlist.mock.calls.length).toBe(saves + 1);
    expect(codes()).toEqual(['A', 'B']);
});
