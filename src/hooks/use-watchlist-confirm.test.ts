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
const KEPT = '重新命名沒有完成，原清單還在';

// ---- 改名 ----

it('改名：新清單讀得到、內容與順序都對，才刪掉舊的', async () => {
    await mount();
    expect(await rename('丙')).toBe(true);
    expect(onServer()).toEqual({ 乙: 'X', 丙: 'ABC' });
    expect(state.activeListId).toBe(idOf('丙'));
    expect(api.del).toHaveBeenCalledTimes(1);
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
    expect(titles()).toEqual(['刪除清單失敗']);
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
    expect(titles()).toEqual(['刪除清單失敗']);
    expect(data.get(ACTIVE)).toBe(idOf('甲'));
    expect(state.serverLists.map((l) => l.name)).toEqual(['甲', '乙']);
});

// ---- 成員 ----

it('移除的回應是空的：不當成清單空了，重新讀取', async () => {
    await mount();
    api.del.mockResolvedValue(BROKEN);
    const reads = api.get.mock.calls.length;
    await act(async () => { await state.removeSymbol('A'); });
    expect(titles()).toContain('移除失敗');
    expect(api.get.mock.calls.length).toBeGreaterThan(reads);
    expect(codes()).toBe('ABC');
    expect(state.serverLists[0]!.contracts).toHaveLength(3);
});

it('伺服器對不到要移除的商品（回應裡還在）：說明失敗，列留著', async () => {
    await mount();
    api.del.mockImplementation(async () => structuredClone(server[0]));
    await act(async () => { await state.removeSymbol('A'); });
    expect(titles()).toContain('移除失敗');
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
    expect(titles()).toEqual(['自選清單同步失敗']);
    expect(codes()).toBe('ABC');
    expect(api.put.mock.calls.every(([, body]) => body.contracts.length === 3)).toBe(true);
});

it('存順序前讀到空陣列：不當成清單被刪掉', async () => {
    await mount();
    api.get.mockResolvedValueOnce([]);
    await act(async () => { state.reorderSymbol('A', 'C'); });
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
