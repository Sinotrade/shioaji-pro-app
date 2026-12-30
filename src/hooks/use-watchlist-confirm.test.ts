// 自選清單的寫入以伺服器的回應為準：出錯時可能回 200、id 空白、內容空白，讀取也可能回空陣列。
// 伺服器用記憶體裡的假資料；清單 id 由名稱算出（同名＝同 id）。
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn(), notify: vi.fn() }));
vi.mock('../lib/api', async (original) => ({
    ...await original<object>(), apiGet: api.get, apiPost: api.post, apiPut: api.put, apiDelete: api.del,
}));
const contract = async (code: string) => ({ code, security_type: 'STK', exchange: 'TSE', target_code: null });
vi.mock('../lib/shioaji', async (original) => ({
    ...await original<object>(), fetchContractInfo: contract, resolveContract: contract, fetchSnapshots: async () => [],
}));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: contract, primeContract: vi.fn(), keepWarrantDetails: (c: unknown) => c }));
vi.mock('../lib/stream', () => ({ onContractEvent: () => () => undefined, registerCodeAlias: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: api.notify }));

type Member = { code: string; security_type: string };
type List = { id: string; name: string; contracts: Member[] };
const idOf = (name: string) => `id-${name}`;
const members = (codes: string) => [...codes].map((code) => ({ code, security_type: 'STK' }));
const list = (name: string, codes: string): List => ({ id: idOf(name), name, contracts: members(codes) });
const BROKEN = { id: '', name: '', contracts: [] };
const ACTIVE = 'sj-pro-active-watchlist';
const VIEWS = 'sj-pro-watchlist-view-by-list';
let server: List[] = [];
const data = new Map<string, string>();

const { useWatchlist } = await import('./use-watchlist');
const { emitWatchlistChanged, onListRenamed } = await import('../lib/watchlist-sync');
let state!: ReturnType<typeof useWatchlist>;
let root: ReactTestRenderer | undefined;
function Probe() { state = useWatchlist(); return null; }

const codes = () => state.items.map((item) => item.contract.code).join('');
const onServer = () => Object.fromEntries(server.map((l) => [l.name, l.contracts.map((c) => c.code).join('')]));
const titles = () => api.notify.mock.calls.map(([note]) => note.title);
const copy = (lists: List[]) => structuredClone(lists);
const byPath = (path: string) => server.find((l) => path.split('/')[4] === l.id);

function serve() {
    api.get.mockReset().mockImplementation(async () => copy(server));
    api.post.mockReset().mockImplementation(async (path: string, body: { name: string; contracts: Member[] }) => {
        if (path.endsWith('/contracts')) {
            const target = byPath(path);
            if (!target) return BROKEN;
            target.contracts.push(...body.contracts);
            return structuredClone(target);
        }
        if (server.some((l) => l.name === body.name)) throw Object.assign(new Error('400 自選股名稱已存在'), { status: 400 });
        const made = { id: idOf(body.name), name: body.name, contracts: body.contracts };
        server.push(made);
        return structuredClone(made);
    });
    api.put.mockReset().mockImplementation(async (path: string, body: { contracts: Member[] }) => {
        const target = byPath(path);
        if (!target) return BROKEN;
        target.contracts = body.contracts;
        return structuredClone(target);
    });
    api.del.mockReset().mockImplementation(async (path: string, body?: { contracts: Member[] }) => {
        const target = byPath(path);
        if (!target) return BROKEN;
        if (body) target.contracts = target.contracts.filter((c) => !body.contracts.some((d) => d.code === c.code && d.security_type === c.security_type));
        else server = server.filter((l) => l !== target);
        return structuredClone(target);
    });
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
        removeItem: (k: string) => void data.delete(k),
    });
    data.clear();
    data.set(ACTIVE, idOf('甲'));
    server = [list('甲', 'ABC'), list('乙', 'X')];
    api.notify.mockReset();
    serve();
});
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
const mount = async () => { await act(async () => { root = create(createElement(Probe)); }); };
const rename = async (name: string) => { let ok = false; await act(async () => { ok = await state.renameCurrentList(name); }); return ok; };
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const KEPT = '重新命名沒有完成，原清單還在';

// ---- 改名 ----

it('改名：新清單讀得到、內容與順序都對，才刪掉舊的', async () => {
    await mount();
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'ABC' });
    expect(state.activeListId).toBe(idOf('丙'));
    expect(api.del).toHaveBeenCalledTimes(1);
});

it('改名成功才通知記著清單 id 的面板；沒完成就不通知', async () => {
    const seen = vi.fn();
    const off = onListRenamed(seen);
    await mount();
    api.post.mockResolvedValueOnce(BROKEN);
    await rename('丙');
    expect(seen).not.toHaveBeenCalled();
    await rename('丙');
    off();
    expect(seen.mock.calls).toEqual([[{ from: idOf('甲'), to: idOf('丙'), name: '丙', oldKept: false }, false]]);
});

it('改名：建立的回應是空的，不刪原清單', async () => {
    await mount();
    api.post.mockResolvedValue(BROKEN);
    expect(await rename('丙')).toBe(false);
    expect(api.del).not.toHaveBeenCalled();
    expect(onServer()).toMatchObject({ 甲: 'ABC' });
    expect(state.activeListId).toBe(idOf('甲'));
    expect(codes()).toBe('ABC');
    expect(titles()).toEqual([KEPT]);
});

it.each([
    ['少一檔', 'AB'], ['順序不同', 'ACB'], ['是空的', ''],
])('改名：重讀到的新清單%s，不刪原清單', async (_, stored) => {
    await mount();
    api.post.mockImplementation(async (_path: string, body: { name: string; contracts: Member[] }) => {
        server.push(list(body.name, stored));
        return { ...list(body.name, ''), contracts: body.contracts };
    });
    expect(await rename('丙')).toBe(false);
    expect(api.del).not.toHaveBeenCalled();
    expect(state.activeListId).toBe(idOf('甲'));
    expect(titles()).toEqual([KEPT]);
});

it.each([['回空陣列', async () => []], ['失敗', async () => { throw new Error('offline'); }]])(
    '改名：建立後的重讀%s，不刪原清單', async (_, answer) => {
        await mount();
        const create = api.post.getMockImplementation()!;
        api.post.mockImplementation(async (...args: unknown[]) => {
            const made = await create(...args);
            api.get.mockImplementation(answer);
            return made;
        });
        expect(await rename('丙')).toBe(false);
        expect(api.del).not.toHaveBeenCalled();
        expect(onServer()).toMatchObject({ 甲: 'ABC' });
        expect(state.serverLists.map((l) => l.name)).toEqual(['甲', '乙']);
        expect(data.get(ACTIVE)).toBe(idOf('甲'));
    });

it('改名：剛建好的新清單晚一點才讀得到，仍會完成', async () => {
    await mount();
    const create = api.post.getMockImplementation()!;
    api.post.mockImplementation(async (...args: unknown[]) => {
        const stale = copy(server);
        const made = await create(...args);
        api.get.mockResolvedValueOnce(stale);
        return made;
    });
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'ABC' });
});

it('改名：手機上剛建了同名清單，不送出任何寫入', async () => {
    await mount();
    server.push(list('丙', 'Z'));
    expect(await rename('丙')).toBe(false);
    expect(api.post).not.toHaveBeenCalled();
    expect(api.del).not.toHaveBeenCalled();
    expect(titles()).toEqual(['清單名稱重複']);
});

it('改名：送出時伺服器說名稱已存在，不刪原清單', async () => {
    await mount();
    api.post.mockRejectedValue(Object.assign(new Error('400 自選股名稱已存在'), { status: 400 }));
    expect(await rename('丙')).toBe(false);
    expect(api.del).not.toHaveBeenCalled();
    expect(titles()).toEqual(['清單名稱重複']);
});

it('改名：刪除前別的裝置在原清單加了商品，兩份都留著並告知', async () => {
    await mount();
    const create = api.post.getMockImplementation()!;
    api.post.mockImplementation(async (...args: unknown[]) => {
        const made = await create(...args);
        server[0]!.contracts.push(...members('D'));
        return made;
    });
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 甲: 'ABCD', 乙: 'X', 丙: 'ABC' });
    expect(api.del).not.toHaveBeenCalled();
    expect(titles()).toEqual(['已用新名稱建立，舊清單保留']);
    expect(state.serverLists.map((l) => l.name)).toEqual(expect.arrayContaining(['甲', '丙']));
});

it('改名：建立前原清單就變了，不寫入並重新讀取', async () => {
    await mount();
    let reads = 0;
    api.get.mockImplementation(async () => {
        if (++reads === 2) server[0]!.contracts.push(...members('D'));
        return copy(server);
    });
    expect(await rename('丙')).toBe(false);
    expect(api.post).not.toHaveBeenCalled();
    expect(codes()).toBe('ABCD');
    expect(titles()).toEqual([KEPT]);
});

it('甲改名乙再改回甲：同一個 id，之後的讀取照伺服器的內容', async () => {
    await mount();
    let stale = copy(server);
    // 每次改名後的第一次重讀還是舊的
    const del = api.del.getMockImplementation()!;
    api.del.mockImplementation(async (...args: unknown[]) => {
        const answer = await del(...args);
        api.get.mockResolvedValueOnce(stale);
        return answer;
    });
    expect(await rename('丙')).toBe(true);
    stale = copy(server);
    expect(await rename('甲')).toBe(true);
    expect(state.serverLists.map((l) => l.name).sort()).toEqual(['乙', '甲']);
    // 之後別處在甲加了一檔：重新讀取要看得到
    server.find((l) => l.name === '甲')!.contracts.push(...members('D'));
    await act(async () => { await state.reloadFromServer(); });
    expect(state.serverLists.map((l) => l.name).sort()).toEqual(['乙', '甲']);
    expect(codes()).toBe('ABCD');
});

// ---- 刪除清單、同名重建 ----

it('刪掉再建同名清單：舊的讀取結果還有它，新清單不會被藏起來、也不會拿到舊內容', async () => {
    data.set(VIEWS, JSON.stringify({ [idOf('甲')]: { mode: 'table', config: {} } }));
    await mount();
    const stale = copy(server);
    const del = api.del.getMockImplementation()!;
    api.del.mockImplementation(async (...args: unknown[]) => {
        const answer = await del(...args);
        api.get.mockResolvedValue(stale);
        return answer;
    });
    await act(async () => { await state.deleteCurrentList(); });
    expect(state.serverLists.map((l) => l.name)).toEqual(['乙']);
    // 刪除時連同這份清單的呈現方式：重建的從預設開始
    expect(JSON.parse(data.get(VIEWS)!)).toEqual({});
    await act(async () => { await state.createList('甲'); });
    expect(state.activeListId).toBe(idOf('甲'));
    expect(state.serverLists.find((l) => l.name === '甲')?.contracts).toEqual([]);
    expect(codes()).toBe('');
    api.get.mockImplementation(async () => copy(server));
    await act(async () => { await state.addSymbol('Q'); });
    expect(state.serverLists.map((l) => l.name)).toEqual(['乙', '甲']);
    expect(codes()).toBe('Q');
});

it('刪掉後在手機建了同名清單：重新讀取就會出現', async () => {
    await mount();
    const stale = copy(server);
    api.del.mockImplementationOnce(async () => {
        const gone = server.shift();
        api.get.mockResolvedValueOnce(stale);
        return gone;
    });
    await act(async () => { await state.deleteCurrentList(); });
    server.push(list('甲', 'Z'));
    await act(async () => { await state.reloadFromServer(); });
    expect(state.serverLists.map((l) => l.name)).toEqual(['乙', '甲']);
});

it('刪除清單的回應 id 空白、清單還在：說明失敗，清單留著', async () => {
    await mount();
    api.del.mockResolvedValue(BROKEN);
    await act(async () => { await state.deleteCurrentList(); });
    expect(titles()).toEqual(['刪除清單結果未確認']);
    expect(state.activeListId).toBe(idOf('甲'));
    expect(codes()).toBe('ABC');
});

it('刪除清單的回應 id 空白、重讀後確實不在了：算已刪除', async () => {
    await mount();
    api.del.mockImplementation(async () => { server.shift(); return BROKEN; });
    await act(async () => { await state.deleteCurrentList(); });
    expect(titles()).toEqual(['已刪除清單']);
    expect(state.activeListId).toBe(idOf('乙'));
});

it('刪除清單的回應 id 空白、重讀又是空陣列：不當成已刪除', async () => {
    await mount();
    api.del.mockImplementation(async () => { api.get.mockResolvedValue([]); return BROKEN; });
    await act(async () => { await state.deleteCurrentList(); });
    expect(titles()).toEqual(['刪除清單結果未確認', '重新讀取自選清單失敗']);
    expect(data.get(ACTIVE)).toBe(idOf('甲'));
    expect(state.serverLists.map((l) => l.name)).toEqual(['甲', '乙']);
});

// ---- 成員 ----

it('移除的回應是空的：不當成清單空了，重新讀取', async () => {
    await mount();
    api.del.mockResolvedValue(BROKEN);
    const reads = api.get.mock.calls.length;
    await act(async () => { await state.removeSymbol('A'); });
    expect(titles()).toContain('移除結果未確認');
    expect(api.get.mock.calls.length).toBeGreaterThan(reads);
    expect(codes()).toBe('ABC');
    expect(state.serverLists[0]!.contracts).toHaveLength(3);
});

it('伺服器對不到要移除的商品（回應裡還在）：說明失敗，列留著', async () => {
    await mount();
    api.del.mockImplementation(async () => structuredClone(server[0]));
    await act(async () => { await state.removeSymbol('A'); });
    expect(titles()).toContain('移除結果未確認');
    expect(codes()).toBe('ABC');
});

it('移除最後一檔：回應的 id 對、內容是空的，就是空清單', async () => {
    server[0] = list('甲', 'A');
    await mount();
    await act(async () => { await state.removeSymbol('A'); });
    expect(titles()).toEqual([]);
    expect(codes()).toBe('');
    expect(onServer()).toEqual({ 甲: '', 乙: 'X' });
});

it.each([['回應是空的', BROKEN], ['回應裡沒有那一檔', list('甲', 'ABC')]])('加入：%s，不當成已加入', async (_, answer) => {
    await mount();
    api.post.mockResolvedValue(answer);
    await act(async () => { await expect(state.addSymbol('D')).rejects.toThrow(); });
    expect(codes()).toBe('ABC');
    expect(state.serverLists[0]!.contracts).toHaveLength(3);
});

it('搬移：加入的回應是空的，來源不移除', async () => {
    await mount();
    api.post.mockResolvedValue(BROKEN);
    await act(async () => { await state.transferSymbols(['A'], idOf('乙'), true); });
    expect(api.del).not.toHaveBeenCalled();
    expect(codes()).toBe('ABC');
});

it('存順序的回應是空的：顯示同步失敗並讀回伺服器的順序，不寫空的清單', async () => {
    await mount();
    api.put.mockResolvedValue(BROKEN);
    await act(async () => { state.reorderSymbol('A', 'C'); });
    expect(titles()).toEqual(['自選清單同步結果未確認']);
    expect(codes()).toBe('ABC');
    expect(api.put.mock.calls.every(([, body]) => body.contracts.length === 3)).toBe(true);
});

it('存順序前讀到空陣列：不當成清單被刪掉', async () => {
    await mount();
    api.get.mockResolvedValueOnce([]);
    await act(async () => { state.reorderSymbol('A', 'C'); });
    await wait(600);
    expect(titles()).toEqual([]);
    expect(onServer()['甲']).toBe('BCA');
});

// ---- 建立 ----

it('建立的回應是空的：說明無法確認，不切過去', async () => {
    await mount();
    api.post.mockResolvedValue(BROKEN);
    await act(async () => { await expect(state.createList('丙', true)).rejects.toThrow(); });
    expect(titles()).toEqual(['無法確認清單已建立']);
    expect(state.activeListId).toBe(idOf('甲'));
    expect(state.serverLists.map((l) => l.name)).toEqual(['甲', '乙']);
});

it('建立時名稱已存在：說清單名稱重複，並讀到那份清單', async () => {
    await mount();
    server.push(list('丙', 'Z'));
    await act(async () => { await expect(state.createList('丙')).rejects.toThrow(); });
    expect(titles()).toEqual(['清單名稱重複']);
    expect(state.serverLists.map((l) => l.name)).toEqual(['甲', '乙', '丙']);
    expect(onServer()['丙']).toBe('Z');
});

// ---- 讀到空陣列 ----

it('重新讀取回空陣列：清單、使用中的清單、呈現方式都留著', async () => {
    data.set(VIEWS, JSON.stringify({ [idOf('甲')]: { mode: 'table', config: {} } }));
    await mount();
    api.get.mockResolvedValue([]);
    await act(async () => { await state.reloadFromServer(); });
    expect(state.loadError).toBe(true);
    expect(state.activeListId).toBe(idOf('甲'));
    expect(state.serverLists.map((l) => l.name)).toEqual(['甲', '乙']);
    expect(data.get(ACTIVE)).toBe(idOf('甲'));
    expect(data.get(VIEWS)).toContain(idOf('甲'));
    api.get.mockImplementation(async () => copy(server));
    await act(async () => { state.retryLoad(); });
    expect(state.loadError).toBe(false);
    expect(codes()).toBe('ABC');
});

it('開 App 時讀到空陣列、之後恢復：不建預設清單，回到原本使用中的清單', async () => {
    vi.useFakeTimers();
    data.set(ACTIVE, idOf('乙'));
    api.get.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await mount();
    expect(state.loading).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(api.post).not.toHaveBeenCalled();
    expect(state).toMatchObject({ activeListId: idOf('乙'), loading: false, loadError: false });
});

it('存過使用中的清單、一直讀到空的：顯示沒有清單，但不建預設清單、不清掉本機設定；之後讀得到就恢復', async () => {
    vi.useFakeTimers();
    api.get.mockResolvedValue([]);
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.post).not.toHaveBeenCalled();
    expect(state).toMatchObject({ activeListId: '', loading: false, loadError: false });
    await act(async () => { await state.reloadFromServer(); });
    expect(data.get(ACTIVE)).toBe(idOf('甲'));
    api.get.mockImplementation(async () => copy(server));
    await act(async () => { await state.reloadFromServer(); });
    expect(codes()).toBe('ABC');
});

it('沒看過任何清單：第二次讀取有清單，就不建預設清單', async () => {
    vi.useFakeTimers();
    data.clear();
    api.get.mockResolvedValueOnce([]);
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(api.post).not.toHaveBeenCalled();
    expect(codes()).toBe('ABC');
});

it('沒看過任何清單：兩次都是空的才建預設清單', async () => {
    vi.useFakeTimers();
    data.clear();
    server = [];
    await mount();
    expect(api.post).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(server.map((l) => l.name)).toEqual(['我的自選']);
    expect(state.activeListId).toBe(idOf('我的自選'));
});

// ---- 沒有可靠的讀取就不整份覆寫 ----

it.each([['一直回空陣列', async () => []], ['一直失敗', async () => { throw new Error('offline'); }]])(
    '存順序前的讀取%s：不寫入，別的裝置加的商品不會被蓋掉', async (_, answer) => {
        await mount();
        server[0]!.contracts.push(...members('D'));
        api.get.mockImplementation(answer);
        await act(async () => { state.reorderSymbol('A', 'C'); });
        await wait(600);
        expect(api.put).not.toHaveBeenCalled();
        expect(onServer()['甲']).toBe('ABCD');
        expect(state.loadError).toBe(true);
    });

it.each([
    ['存順序', async () => { state.reorderSymbol('B', 'C'); }],
    ['改名', async () => { await state.renameCurrentList('丙'); }],
])('這次移除過、別的裝置又加回來的商品：%s不會弄丟它', async (_, change) => {
    await mount();
    await act(async () => { await state.removeSymbol('A'); });
    expect(onServer()['甲']).toBe('BC');
    server[0]!.contracts.push(...members('A'));
    await act(change);
    await wait(600);
    expect(onServer()['甲']).toBe('BCA');
    expect(api.put).not.toHaveBeenCalled();
    expect(codes()).toBe('BCA');
    // 重讀後再試一次就會成功
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'BCA' });
});

it('移除後第一次讀到舊資料、再讀就對了：照常改名', async () => {
    await mount();
    const stale = copy(server);
    await act(async () => { await state.removeSymbol('A'); });
    api.get.mockResolvedValueOnce(stale);
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'BC' });
});

// ---- 刪除原清單失敗後再試 ----

it('改名：第一次刪除沒成功、期間別的裝置加了商品：不再刪，兩份都留著', async () => {
    await mount();
    api.del.mockImplementationOnce(async () => { server[0]!.contracts.push(...members('D')); throw new Error('timeout'); });
    expect(await rename('丙')).toBe(true);
    expect(api.del).toHaveBeenCalledTimes(1);
    expect(onServer()).toEqual({ 甲: 'ABCD', 乙: 'X', 丙: 'ABC' });
    expect(titles()).toEqual(['已用新名稱建立，舊清單保留']);
});

it('改名：第一次刪除沒成功、又讀不到清單：不再刪，兩份都留著', async () => {
    await mount();
    api.del.mockImplementationOnce(async () => { api.get.mockResolvedValueOnce([]); throw new Error('timeout'); });
    expect(await rename('丙')).toBe(true);
    expect(api.del).toHaveBeenCalledTimes(1);
    expect(onServer()).toMatchObject({ 甲: 'ABC', 丙: 'ABC' });
    expect(titles()).toEqual(['已重新命名，舊清單未刪除']);
});

it('改名：第一次刪除其實已成功但沒收到回應：算完成', async () => {
    await mount();
    api.del.mockImplementationOnce(async () => { server.shift(); throw new Error('timeout'); });
    expect(await rename('丙')).toBe(true);
    expect(titles()).toEqual(['已重新命名']);
});

// ---- 改名後的畫面 ----

it('改名前別的裝置已加了商品：改名後畫面照伺服器的內容', async () => {
    await mount();
    server[0]!.contracts.push(...members('D'));
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'ABCD' });
    expect(codes()).toBe('ABCD');
    await act(async () => { state.reorderSymbol('D', 'A'); });
    expect(onServer()['丙']).toBe('DABC');
});

it('改名完成後本機儲存空間已滿：仍算完成', async () => {
    await mount();
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, removeItem: () => undefined, setItem: () => { throw new Error('quota'); } });
    expect(await rename('丙')).toBe(true);
    expect(titles()).toEqual(['已重新命名']);
});

// ---- 送出建立但沒收到回應 ----

it('改名：新清單已建立但沒收到回應，用同樣的名稱再改一次就接著完成，不重複建立', async () => {
    await mount();
    const make = api.post.getMockImplementation()!;
    api.post.mockImplementationOnce(async (...args: unknown[]) => { await make(...args); throw new TypeError('Failed to fetch'); });
    expect(await rename('丙')).toBe(false);
    expect(api.del).not.toHaveBeenCalled();
    expect(onServer()).toEqual({ 甲: 'ABC', 乙: 'X', 丙: 'ABC' });
    expect(api.notify.mock.calls[0]![0]).toMatchObject({ title: KEPT, body: expect.stringContaining('再改一次') });
    expect(await rename('丙')).toBe(true);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'ABC' });
    expect(state.serverLists.map((l) => l.name).sort()).toEqual(['丙', '乙']);
    expect(codes()).toBe('ABC');
});

it.each([['回空陣列', async () => []], ['失敗', async () => { throw new Error('offline'); }]])(
    '改名：沒收到回應、再試時讀取%s，恢復後再試還是接著完成', async (_, answer) => {
        await mount();
        const make = api.post.getMockImplementation()!;
        api.post.mockImplementationOnce(async (...args: unknown[]) => { await make(...args); throw new TypeError('Failed to fetch'); });
        expect(await rename('丙')).toBe(false);
        api.get.mockImplementation(answer);
        expect(await rename('丙')).toBe(false);
        api.get.mockImplementation(async () => copy(server));
        expect(await rename('丙')).toBe(true);
        expect(api.post).toHaveBeenCalledTimes(1);
        expect(onServer()).toEqual({ 乙: 'X', 丙: 'ABC' });
    });

it('改名：第一次的建立在再試的讀取之後才完成（回名稱重複），第三次接著完成', async () => {
    await mount();
    api.post.mockImplementationOnce(async () => { throw new TypeError('Failed to fetch'); });
    expect(await rename('丙')).toBe(false);
    const make = api.post.getMockImplementation()!;
    api.post.mockImplementationOnce(async (...args: unknown[]) => { server.push(list('丙', 'ABC')); return make(...args); });
    expect(await rename('丙')).toBe(false);
    expect(onServer()).toEqual({ 甲: 'ABC', 乙: 'X', 丙: 'ABC' });
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'ABC' });
    expect(api.post).toHaveBeenCalledTimes(2);
});

it('改名：沒收到回應、再試時新清單的內容不完整，當成名稱重複，不刪原清單', async () => {
    await mount();
    api.post.mockImplementationOnce(async () => { server.push(list('丙', 'AB')); throw new TypeError('Failed to fetch'); });
    expect(await rename('丙')).toBe(false);
    expect(await rename('丙')).toBe(false);
    expect(api.del).not.toHaveBeenCalled();
    expect(titles()).toEqual([KEPT, '清單名稱重複']);
});

it('建立：已建立但沒收到回應，說明清單已在選單裡', async () => {
    await mount();
    api.post.mockImplementationOnce(async () => { server.push(list('丙', '')); throw new TypeError('Failed to fetch'); });
    await act(async () => { await expect(state.createList('丙')).rejects.toThrow(); });
    expect(titles()).toEqual(['沒有收到建立的結果，但清單已在選單裡']);
    expect(state.serverLists.map((l) => l.name)).toEqual(['甲', '乙', '丙']);
});

it('改名：伺服器拒絕建立（4xx），只說明失敗，不說可能已建立', async () => {
    await mount();
    api.post.mockRejectedValue(Object.assign(new Error('400 商品錯誤'), { status: 400 }));
    expect(await rename('丙')).toBe(false);
    expect(api.notify.mock.calls[0]![0].body).not.toContain('可能已經建立');
});

it('改名：新清單存成別的交易所或 target_code，不刪原清單', async () => {
    server[0]!.contracts = [{ code: 'A', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'A1' } as Member];
    await mount();
    api.post.mockImplementation(async (_: string, body: { name: string; contracts: Member[] }) => {
        const made = { ...list(body.name, ''), contracts: [{ ...body.contracts[0]!, target_code: 'A2' }] };
        server.push(made);
        return made;
    });
    expect(await rename('丙')).toBe(false);
    expect(api.del).not.toHaveBeenCalled();
});

// ---- 清單在別處刪光 ----

it('清單都在別處刪光：按重試、隔幾秒的兩次讀取都是空的才採用，之後可以建新清單', async () => {
    await mount();
    server = [];
    await act(async () => { await state.reloadFromServer(); });
    expect(state).toMatchObject({ loadError: true, activeListId: idOf('甲') });
    vi.useFakeTimers();
    await act(async () => { state.retryLoad(); });
    expect(state.serverLists).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(state).toMatchObject({ loading: false, loadError: false, activeListId: '', serverLists: [] });
    expect(codes()).toBe('');
    expect(api.post).not.toHaveBeenCalled();
    expect(data.get(ACTIVE)).toBe(idOf('甲'));
    await act(async () => { await state.createList('丙'); });
    expect(state.activeListId).toBe(idOf('丙'));
});

it('按重試後第二次讀到清單：不採用空的', async () => {
    await mount();
    api.get.mockResolvedValueOnce([]);
    await act(async () => { await state.reloadFromServer(); });
    vi.useFakeTimers();
    api.get.mockResolvedValueOnce([]);
    await act(async () => { state.retryLoad(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(state).toMatchObject({ loadError: false, activeListId: idOf('甲') });
    expect(codes()).toBe('ABC');
});

it('自動重試（系統匣視窗打開時）不採用空的', async () => {
    await mount();
    api.get.mockResolvedValue([]);
    vi.useFakeTimers();
    await act(async () => { state.retryLoad({ auto: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(state).toMatchObject({ loadError: true, activeListId: idOf('甲') });
    expect(state.serverLists).toHaveLength(2);
});

it('採用空的之後清單又讀得到：重新讀取回到原本使用中的清單，不是第一份', async () => {
    data.set(ACTIVE, idOf('乙'));
    await mount();
    api.get.mockResolvedValue([]);
    vi.useFakeTimers();
    await act(async () => { state.retryLoad(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(state).toMatchObject({ activeListId: '', serverLists: [] });
    api.get.mockImplementation(async () => copy(server));
    await act(async () => { await state.reloadFromServer({ source: 'user' }); });
    expect(state.activeListId).toBe(idOf('乙'));
    expect(data.get(ACTIVE)).toBe(idOf('乙'));
    expect(codes()).toBe('X');
});

it.each([
    ['Agent 變更清單', '不採用空的', async () => { emitWatchlistChanged({ source: 'agent' }); }, 2],
    ['使用者按重新讀取', '採用空的', async () => { await state.reloadFromServer({ source: 'user' }); }, 0],
])('存順序失敗後，%s 觸發的重新讀取%s', async (_, __, reload, left) => {
    await mount();
    api.get.mockResolvedValue([]);
    await act(async () => { state.reorderSymbol('A', 'C'); });
    await wait(600);
    expect(state.loadError).toBe(true);
    vi.useFakeTimers();
    await act(reload);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(state.serverLists).toHaveLength(left);
    expect(data.get(ACTIVE)).toBe(idOf('甲'));
});

// ---- 沒收到回應 ----

const { addWatchlistContracts, createWatchlist, deleteWatchlist, removeWatchlistContracts, syncWatchlist } = await import('../lib/shioaji');
const one = members('A') as unknown as Parameters<typeof addWatchlistContracts>[1];
const writes = [
    ['建立', 'post', () => createWatchlist('丙', one)],
    ['加入', 'post', () => addWatchlistContracts(idOf('甲'), one)],
    ['移除', 'del', () => removeWatchlistContracts(idOf('甲'), one)],
    ['存順序', 'put', () => syncWatchlist(idOf('甲'), one)],
    ['刪除清單', 'del', () => deleteWatchlist(idOf('甲'))],
] as const;
const http = (status: number, message: string, extra = {}) => Object.assign(new Error(`${status} ${message}`), { status, ...extra });

it.each(writes)('%s：斷線、逾時、5xx 都是「不知道結果」，不是失敗', async (_, method, write) => {
    for (const error of [new TypeError('Failed to fetch'), new DOMException('aborted', 'AbortError'), http(500, 'boom'), http(504, 'Gateway Timeout')]) {
        api[method].mockRejectedValueOnce(error);
        await expect(write()).rejects.toMatchObject({ reason: 'unconfirmed' });
    }
});

it.each(writes)('%s：4xx 與確定沒送出的，照原樣丟出', async (_, method, write) => {
    for (const error of [http(400, '商品錯誤'), http(401, 'Token is expired'), http(503, 'NotConnected', { errorCode: 'NotConnected' }),
        Object.assign(new Error('這筆請求沒有送出'), { mutationNotStarted: true })]) {
        api[method].mockRejectedValueOnce(error);
        await expect(write()).rejects.toBe(error);
    }
});

it('刪除清單：回應是空的、重讀也失敗，是「不知道結果」', async () => {
    api.del.mockResolvedValueOnce(BROKEN);
    api.get.mockRejectedValueOnce(new Error('offline'));
    await expect(deleteWatchlist(idOf('甲'))).rejects.toMatchObject({ reason: 'unconfirmed' });
});

it.each([
    ['移除', 'del', () => state.removeSymbol('A'), '移除'],
    ['刪除清單', 'del', () => state.deleteCurrentList(), '刪除清單'],
    ['存順序', 'put', async () => state.reorderSymbol('A', 'C'), '自選清單同步'],
    ['移到其他清單', 'del', () => state.transferSymbols(['A'], idOf('乙'), true), '已加入，來源清單移除'],
] as const)('%s沒收到回應：通知不說失敗，並重新讀取；被拒絕才說失敗', async (_, method, act1, action) => {
    await mount();
    api[method].mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(async () => { await act1(); });
    expect(api.notify).toHaveBeenCalledWith({ kind: 'err', title: `${action}結果未確認`, body: '正在重新讀取清單，請核對後再操作' });
    expect(titles().join()).not.toContain('失敗');
    expect(api.get.mock.invocationCallOrder.at(-1)).toBeGreaterThan(api[method].mock.invocationCallOrder.at(-1)!);
    await act(async () => { await state.reloadFromServer(); });
    if (method === 'del' && action !== '刪除清單') server[1] = list('乙', 'X');
    api.notify.mockReset();
    api[method].mockRejectedValueOnce(http(400, '商品錯誤'));
    await act(async () => { await act1(); });
    expect(titles()).toEqual([`${action}失敗`]);
});

it('加入沒收到回應時，排在後面的順序不會存：說一次順序沒有存進去', async () => {
    await mount();
    let lose!: () => void;
    api.post.mockImplementationOnce(() => new Promise((_, reject) => { lose = () => reject(new TypeError('Failed to fetch')); }));
    let added!: Promise<unknown>;
    await act(async () => { added = state.addSymbol('D').catch((error: unknown) => error); });
    await act(async () => { state.reorderSymbol('A', 'C'); });
    await act(async () => { state.reorderSymbol('A', 'B'); });
    await act(async () => { lose(); await added; });
    expect(await added).toMatchObject({ reason: 'unconfirmed' });
    expect(api.put).not.toHaveBeenCalled();
    expect(titles()).toEqual(['順序沒有存進去，請再排一次']);
    expect(codes()).toBe('ABC');
});
