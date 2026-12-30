// 自選清單的權證（#792）：伺服器回傳的類型可能是 STK，也可能是 WRT；兩種都是同一檔
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), write: vi.fn(), snapshots: vi.fn(), notify: vi.fn(),
    contractEvent: null as null | ((event: { base_changed: boolean; info_changed: boolean }) => void) }));
// 只換掉網路：查詢順序與送出的 payload 走真正的 lib/shioaji 與商品快取
vi.mock('../lib/api', async (original) => ({
    ...await original<typeof import('../lib/api')>(),
    apiGet: mocks.get,
    apiPost: (path: string, body: unknown) => mocks.write('POST', path, body),
    apiPut: (path: string, body: unknown) => mocks.write('PUT', path, body),
    apiDelete: (path: string, body: unknown) => mocks.write('DELETE', path, body),
}));
vi.mock('../lib/stream', () => ({ onContractEvent: (handler: NonNullable<typeof mocks.contractEvent>) => { mocks.contractEvent = handler; return () => undefined; }, registerCodeAlias: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: mocks.notify }));

const { useWatchlist } = await import('./use-watchlist');
const { failedLookups, isExpiredMember, isWaitingMember } = await import('../lib/watchlist-expired');
const { HOLDINGS_ID } = await import('../lib/watchlist-holdings');
const { watchQuote } = await import('../components/watchlist-quotes');

type Member = { security_type: string; region: string; exchange: string; code: string };
type List = { id: string; name: string; contracts: Member[] };
type StoredType = 'STK' | 'WRT';
const tw = (code: string, security_type = 'STK', exchange = 'TSE'): Member => ({ security_type, region: 'TW', exchange, code });

const WARRANTS = [
    ['上市認購', '043693', 'TSE'], ['上市認售', '03001P', 'TSE'],
    ['上櫃認購', '712345', 'OTC'], ['上櫃認售', '70001P', 'OTC'],
] as const;
const CASES = WARRANTS.flatMap(([kind, code, exchange]) => (['STK', 'WRT'] as const).map((type) => [kind, code, exchange, type] as const));

let server: List[] = [];
/** 伺服器新存的權證標成哪一種 */
let stores: StoredType = 'STK';
/** 商品資料裡有的商品 */
let catalog = new Map<string, Member>();
/** GET 失敗：路徑片段 → 狀態（undefined＝斷線、逾時） */
let failing = new Map<string, number | undefined>();
/** 權證查詢先不回應，release() 才放行；不放行就是永不回應 */
let held: (() => void)[] | null = null;
const release = () => act(async () => { const waiting = held!; held = null; waiting.forEach((go) => go()); });
let state!: ReturnType<typeof useWatchlist>;
let root: ReactTestRenderer | undefined;
const data = new Map<string, string>();
const fail = (status?: number) => Object.assign(new Error('request failed'), { status });
const list = (id = 'first') => server.find((candidate) => candidate.id === id)!;
const stored = (id?: string) => list(id).contracts.map((c) => `${c.security_type}:${c.exchange}:${c.code}`);
const rows = () => state.items.map(({ contract }) => `${contract.security_type}:${contract.code}`);
const names = () => state.items.map(({ contract }) => contract.name);
const gets = (part: string) => mocks.get.mock.calls.filter(([path]) => String(path).includes(part)).length;
const sent = (method: string) => mocks.write.mock.calls.filter(([m, path, body]) => m === method && body && String(path).startsWith('/api/v1/watchlist'))
    .map(([, , body]) => (body as { contracts: Member[] }).contracts.map((c) => `${c.security_type}:${c.code}`));

/** 有帶庫存時，清單選單多一份「庫存」 */
let holdings: Parameters<typeof useWatchlist>[0];
function Probe() { state = useWatchlist(holdings); return null; }
const mount = () => act(async () => { root = create(createElement(Probe)); });
const reopen = async () => { await act(async () => { root?.unmount(); }); await mount(); };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
        removeItem: (k: string) => void data.delete(k),
    });
    data.clear();
    failing = new Map();
    held = null;
    holdings = undefined;
    stores = 'STK';
    server = [{ id: 'first', name: '我的自選', contracts: [tw('2330')] }, { id: 'second', name: '第二組', contracts: [tw('2317')] }];
    catalog = new Map([tw('2330'), tw('2317'), ...WARRANTS.map(([, code, exchange]) => tw(code, 'WRT', exchange))].map((c) => [`${c.security_type}:${c.code}`, c]));
    mocks.get.mockReset().mockImplementation(async (path: string) => {
        if (held && /\/contracts\/[^?]+\?.*security_type=WRT/.test(path)) await new Promise<void>((go) => held!.push(go));
        for (const [part, status] of failing) if (path.includes(part)) throw fail(status);
        if (path === '/api/v1/watchlist') return structuredClone(server);
        const url = new URL(path, 'http://x');
        const type = url.searchParams.get('security_type');
        if (url.pathname === '/api/v1/data/contracts') {
            const contracts = [...catalog.values()].filter((c) => c.security_type === type);
            return { contracts: contracts.slice(0, 1), total: contracts.length };
        }
        const [, code, info] = /\/contracts\/([^/]+)(\/info)?$/.exec(url.pathname) ?? [];
        const found = type ? catalog.get(`${type}:${code}`) : ['STK', 'WRT', 'IND'].map((t) => catalog.get(`${t}:${code}`)).find(Boolean);
        if (!found) throw fail(404);
        if (!info) return { ...found, target_code: null };
        if (found.security_type === 'WRT') throw fail(400);
        return { ...found, target_code: null, name: `商品${code}`, reference: 100, limit_up: 110, limit_down: 90 };
    });
    mocks.write.mockReset().mockImplementation(async (method: string, path: string, body?: { name?: string; contracts: Member[] }) => {
        if (path.startsWith('/api/v1/data')) return mocks.snapshots(body);
        const [, id, members] = /^\/api\/v1\/watchlist(?:\/([^/]+))?(\/contracts)?$/.exec(path) ?? [];
        const save = (contracts: Member[]) => contracts.map((c) => c.security_type === 'WRT' ? { ...c, security_type: stores } : c);
        // 伺服器以交易所＋代碼辨識同一檔，不看類型
        const same = (a: Member) => (b: Member) => a.exchange === b.exchange && a.code === b.code;
        if (!id) {
            const created = { id: `new${server.length}`, name: body!.name!, contracts: save(body!.contracts) };
            server = [...server, created];
            return structuredClone(created);
        }
        const target = list(id);
        if (method === 'DELETE' && !members) server = server.filter((candidate) => candidate !== target);
        else if (method === 'PUT') target.contracts = save(body!.contracts);
        else if (method === 'POST') target.contracts = [...target.contracts, ...save(body!.contracts).filter((c) => !target.contracts.some(same(c)))];
        else target.contracts = target.contracts.filter((c) => !body!.contracts.some(same(c)));
        return structuredClone(target);
    });
    mocks.snapshots.mockReset().mockResolvedValue([]);
    mocks.notify.mockReset();
});

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe.each(CASES)('%s %s（%s），伺服器回 %s', (_kind, code, exchange, type) => {
    beforeEach(() => { stores = type; });

    it('加入、重開、再加一次、移除', async () => {
        await mount();
        await act(async () => { await state.addSymbol(code, 'WRT'); });
        expect(stored()).toEqual(['STK:TSE:2330', `${type}:${exchange}:${code}`]);
        expect(rows()).toEqual(['STK:2330', `WRT:${code}`]);
        await act(async () => { await state.addSymbol(code, 'WRT'); });
        expect(sent('POST')).toHaveLength(1);

        await reopen();
        // 商品資料的真正類型是 WRT：下單、訂閱、五檔、跳動價位都看它
        expect(rows()).toEqual(['STK:2330', `WRT:${code}`]);
        expect(state.items.some(({ contract }) => isExpiredMember(contract) || failedLookups.has(contract))).toBe(false);
        await act(async () => { await state.addSymbol(code, 'WRT'); });
        expect(sent('POST')).toHaveLength(1);

        await act(async () => { await state.removeSymbol(state.items[1]!.contract); });
        expect(sent('DELETE')).toEqual([[`${type}:${code}`]]);
        expect(stored()).toEqual(['STK:TSE:2330']);
        expect(rows()).toEqual(['STK:2330']);
        expect(mocks.notify).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'err' }));
    });

    it('排序、移到其他清單、複製、改名都送回伺服器原本存的類型', async () => {
        list().contracts.push(tw(code, type, exchange));
        await mount();
        await act(async () => { state.reorderSymbol(code, '2330'); });
        expect(sent('PUT')).toEqual([[`${type}:${code}`, 'STK:2330']]);
        expect(rows()).toEqual([`WRT:${code}`, 'STK:2330']);
        await act(async () => { await state.createList('副本', true); });
        expect(sent('POST').at(-1)).toEqual([`${type}:${code}`, 'STK:2330']);
        await act(async () => { expect(await state.renameCurrentList('改名')).toBe(true); });
        expect(sent('POST').at(-1)).toEqual([`${type}:${code}`, 'STK:2330']);
        await act(async () => { state.moveToTop(['2330']); });
        expect(sent('PUT').at(-1)).toEqual(['STK:2330', `${type}:${code}`]);
        await act(async () => { await state.transferSymbols([state.items[1]!.contract], 'second', true); });
        // 看送出的內容：伺服器存的類型和送什麼無關
        expect(sent('POST').at(-1)).toEqual([`${type}:${code}`]);
        expect(stored('second')).toEqual(['STK:TSE:2317', `${type}:${exchange}:${code}`]);
        expect(sent('DELETE').at(-1)).toEqual([`${type}:${code}`]);
        expect(rows()).toEqual(['STK:2330']);
        expect(mocks.notify).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'err' }));
    });

    it('真的到期（股票與權證都查無）才標已到期或下市，照原樣存回', async () => {
        catalog.delete(`WRT:${code}`);
        list().contracts.push(tw(code, type, exchange));
        await mount();
        expect(names()).toEqual(['商品2330', '已到期或下市']);
        expect(state.items.some(({ contract }) => failedLookups.has(contract))).toBe(false);
        await act(async () => { state.reorderSymbol(code, '2330'); });
        expect(sent('PUT')).toEqual([[`${type}:${code}`, 'STK:2330']]);
        await act(async () => { await state.removeSymbol(code); });
        expect(stored()).toEqual(['STK:TSE:2330']);
    });
});

it('剛加入就排序：送回伺服器這次回傳的類型，不是送出的 WRT', async () => {
    await mount();
    await act(async () => { await state.addSymbol('043693', 'WRT'); });
    await act(async () => { state.reorderSymbol('043693', '2330'); });
    expect(sent('PUT')).toEqual([['STK:043693', 'STK:2330']]);
});

it('寫入前重讀到別處存的類型不同：照伺服器目前的送回', async () => {
    list().contracts.push(tw('043693', 'WRT'));
    await mount();
    list().contracts[1]!.security_type = 'STK';
    await act(async () => { state.reorderSymbol('043693', '2330'); });
    expect(sent('PUT')).toEqual([['STK:043693', 'STK:2330']]);
});

it('目的清單已有同一檔（類型不同）：移動時不重複加入，來源保留', async () => {
    list().contracts.push(tw('043693', 'WRT'));
    list('second').contracts.push(tw('043693', 'STK'));
    await mount();
    await act(async () => { await state.transferSymbols(['043693'], 'second', true); });
    expect(sent('POST')).toEqual([]);
    expect(stored('second')).toEqual(['STK:TSE:2317', 'STK:TSE:043693']);
    expect(stored()).toContain('WRT:TSE:043693');
});

// 權證一檔只查一次股票、一次權證；股票查詢不是 404 就不改查權證
it.each([[undefined, '資料讀取失敗'], [500, '資料讀取失敗'], [503, '資料讀取失敗'], [403, '沒有查詢權限']])(
    '股票查詢失敗（%s）不改查權證，也不標下市', async (status, reason) => {
        list().contracts.push(tw('043693'));
        failing.set('043693/info', status);
        await mount();
        expect(names()).toEqual(['商品2330', reason]);
        expect(gets('043693')).toBe(1);
    });

it.each([[undefined, '資料讀取失敗'], [500, '資料讀取失敗'], [503, '資料讀取失敗'], [403, '沒有查詢權限']])(
    '股票 404、權證查詢失敗（%s）不標下市', async (status, reason) => {
        list().contracts.push(tw('03001P'));
        failing.set('03001P?security_type=WRT', status);
        await mount();
        expect(names()).toEqual(['商品2330', reason]);
        expect(state.items.map(({ contract }) => failedLookups.has(contract))).toEqual([false, status !== 403]);
        failing.clear();
        await act(async () => { state.retryLoad(); });
        expect(rows()).toEqual(['STK:2330', 'WRT:03001P']);
        expect(state.items.some(({ contract }) => isExpiredMember(contract))).toBe(false);
    });

it.each([['還是空的', () => { for (const [, code] of WARRANTS) catalog.delete(`WRT:${code}`); }],
    ['讀不到', () => { catalog.delete('WRT:043693'); failing.set('/contracts?', 503); }]])('權證資料%s：查無也不能當成下市', async (_name, arrange) => {
    list().contracts.push(tw('043693'), tw('03001P'));
    arrange();
    await mount();
    const row = state.items.find(({ contract }) => contract.code === '043693')!.contract;
    expect(row.name).toBe('資料讀取失敗');
    expect(failedLookups.has(row)).toBe(true);
});

it('多檔到期權證只確認一次權證資料；一般股票下市不查權證', async () => {
    list().contracts.push(tw('030001'), tw('030002'), tw('700003', 'STK', 'OTC'), tw('9999'));
    await mount();
    expect(names().slice(1)).toEqual(Array(4).fill('已到期或下市'));
    expect(gets('/contracts?')).toBe(1);
    expect(gets('030001')).toBe(2);
    expect(gets('9999')).toBe(1);
});

it('只憑代碼查到的權證：名稱是代碼，漲跌照報價算，不拿 0 當參考價', async () => {
    list().contracts.push(tw('712345', 'STK', 'OTC'));
    mocks.snapshots.mockResolvedValue([{ code: '712345', close: 1.1, change_price: 0.1, change_rate: 10, datetime: '2026-12-30T10:00:00', total_volume: 5 }]);
    await mount();
    const item = state.items[1]!;
    expect(item.contract).toMatchObject({ code: '712345', name: '712345', security_type: 'WRT', exchange: 'OTC' });
    // 行情查詢用真正的類型
    expect(JSON.stringify(mocks.snapshots.mock.calls)).toContain('"security_type":"WRT","region":"TW","exchange":"OTC","code":"712345"');
    const clock = {} as Parameters<typeof watchQuote>[2];
    const { values } = watchQuote(item, undefined, clock);
    expect(values.price).toBe(1.1);
    expect(values.chg).toBeCloseTo(0.1);
    expect(values.pct).toBeCloseTo(10);
    expect(watchQuote({ contract: item.contract }, undefined, clock).values).toMatchObject({ chg: undefined, pct: undefined });
});

it('同代碼的指數與股票：清單已有股票時加指數，當成已在清單，不送出也不跳結果未確認', async () => {
    catalog.set('IND:2330', tw('2330', 'IND'));
    await mount();
    await act(async () => { await state.addSymbol('2330', 'IND'); });
    expect(sent('POST')).toEqual([]);
    expect(rows()).toEqual(['STK:2330']);
    expect(mocks.notify).not.toHaveBeenCalled();
});

describe('伺服器這次回的類型和送出的不同：之後照它現在存的送回', () => {
    beforeEach(() => { list().contracts.push(tw('043693', 'WRT')); stores = 'STK'; });
    const remove = () => act(async () => { await state.removeSymbol('043693'); });

    it('排序後移除', async () => {
        await mount();
        await act(async () => { state.reorderSymbol('043693', '2330'); });
        expect(sent('PUT')).toEqual([['WRT:043693', 'STK:2330']]);
        await remove();
        expect(sent('DELETE')).toEqual([['STK:043693']]);
    });
    it('改名後移除', async () => {
        await mount();
        await act(async () => { expect(await state.renameCurrentList('改名')).toBe(true); });
        await remove();
        expect(sent('DELETE')).toEqual([['STK:043693']]);
    });
});

it('商品檔異動後重新載入，仍記得伺服器存的類型', async () => {
    list().contracts.push(tw('043693'));
    await mount();
    vi.useFakeTimers();
    await act(async () => {
        mocks.contractEvent!({ base_changed: true, info_changed: true });
        await vi.advanceTimersByTimeAsync(300);
    });
    expect(gets('043693/info')).toBe(2);
    await act(async () => { await state.removeSymbol('043693'); });
    expect(sent('DELETE')).toEqual([['STK:043693']]);
});

describe.each(['STK', 'WRT'] as const)('權證查詢很慢（伺服器存 %s）', (type) => {
    const waiting = () => state.items.filter(({ contract }) => isWaitingMember(contract)).map(({ contract }) => contract.code);
    beforeEach(() => {
        list().contracts = [tw('2330'), tw('043693', type), tw('2317')];
        held = [];
        stores = type;
    });

    it('永不回應：其他列照常顯示，權證留一列只有代碼，不標下市或讀取失敗，清單可以編輯', async () => {
        await mount();
        expect(state).toMatchObject({ loading: false, loadError: false });
        expect(names()).toEqual(['商品2330', '043693', '商品2317']);
        expect(waiting()).toEqual(['043693']);
        expect(state.items.some(({ contract }) => failedLookups.has(contract))).toBe(false);
        expect(JSON.stringify(mocks.snapshots.mock.calls)).not.toContain('043693');
        await act(async () => { await state.addSymbol('9001', 'STK', { ...tw('9001'), target_code: null, name: '商品9001' } as never); });
        await act(async () => { state.reorderSymbol('2317', '2330'); });
        // 整份存回不漏掉還在查的，類型照伺服器原本的
        expect(sent('PUT')).toEqual([['STK:2317', 'STK:2330', `${type}:043693`, 'STK:9001']]);
        await act(async () => { state.moveToTop(['043693']); });
        expect(sent('PUT').at(-1)).toEqual([`${type}:043693`, 'STK:2317', 'STK:2330', 'STK:9001']);
        await act(async () => { await state.removeSymbol('2330'); });
        expect(state.items.map(({ contract }) => contract.code)).toEqual(['043693', '2317', '9001']);
        await act(async () => { expect(await state.renameCurrentList('改名')).toBe(true); });
        expect(sent('POST').at(-1)).toEqual([`${type}:043693`, 'STK:2317', 'STK:9001']);
        expect(mocks.notify).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'err' }));
    });

    it('晚回應：補成正常的列並抓快照', async () => {
        await mount();
        mocks.snapshots.mockClear();
        await release();
        expect(rows()).toEqual(['STK:2330', 'WRT:043693', 'STK:2317']);
        expect(waiting()).toEqual([]);
        expect(isExpiredMember(state.items[1]!.contract)).toBe(false);
        expect(mocks.snapshots).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(mocks.snapshots.mock.calls)).toContain('"code":"043693"');
    });

    it.each([['查無', 404, '已到期或下市', false], ['失敗', 503, '資料讀取失敗', true]] as const)('晚回應但%s：這時才標原因', async (_name, status, reason, retry) => {
        if (status === 404) catalog.delete('WRT:043693');
        await mount();
        expect(names()[1]).toBe('043693');
        if (status === 503) failing.set('043693?security_type=WRT', 503);
        await release();
        expect(names()[1]).toBe(reason);
        expect(failedLookups.has(state.items[1]!.contract)).toBe(retry);
    });

    it('晚回應前排序：補到新的位置，之後存回仍是原本的類型', async () => {
        await mount();
        await act(async () => { state.reorderSymbol('043693', '2330'); });
        await release();
        expect(rows()).toEqual(['WRT:043693', 'STK:2330', 'STK:2317']);
        await act(async () => { state.moveToTop(['2317']); });
        expect(sent('PUT').at(-1)).toEqual(['STK:2317', `${type}:043693`, 'STK:2330']);
        expect(rows()).toEqual(['STK:2317', 'WRT:043693', 'STK:2330']);
    });

    it('晚回應前移除：不會又出現', async () => {
        await mount();
        await act(async () => { await state.removeSymbol('043693'); });
        expect(sent('DELETE')).toEqual([[`${type}:043693`]]);
        mocks.snapshots.mockClear();
        await release();
        expect(rows()).toEqual(['STK:2330', 'STK:2317']);
        expect(mocks.snapshots).not.toHaveBeenCalled();
    });

    it('晚回應前切換清單：結果丟掉；切回來重新查', async () => {
        await mount();
        await act(async () => { state.setActiveList('second'); });
        mocks.snapshots.mockClear();
        await release();
        expect(rows()).toEqual(['STK:2317']);
        expect(mocks.snapshots).not.toHaveBeenCalled();
        await act(async () => { state.setActiveList('first'); });
        expect(rows()).toEqual(['STK:2330', 'WRT:043693', 'STK:2317']);
    });

    it('晚回應前重新讀取：舊的結果不用，照新的那次', async () => {
        await mount();
        const old = held!;
        held = [];
        await act(async () => { await state.reloadFromServer({ source: 'user' }); });
        mocks.snapshots.mockClear();
        await act(async () => { old.forEach((go) => go()); });
        expect(waiting()).toEqual(['043693']);
        expect(mocks.snapshots).not.toHaveBeenCalled();
        await release();
        expect(rows()).toEqual(['STK:2330', 'WRT:043693', 'STK:2317']);
    });

    it('查過的權證重新讀取時很慢：先留著原本的資料', async () => {
        held = null;
        await mount();
        const before = state.items[1]!.contract;
        held = [];
        await act(async () => { await state.reloadFromServer({ source: 'user' }); });
        expect(state.loading).toBe(false);
        expect(state.items[1]!.contract).toBe(before);
        await release();
        expect(rows()).toEqual(['STK:2330', 'WRT:043693', 'STK:2317']);
    });
});

it('剛加入就移除：送出伺服器這次回傳的類型', async () => {
    await mount();
    await act(async () => { await state.addSymbol('043693', 'WRT'); });
    await act(async () => { await state.removeSymbol('043693'); });
    expect(sent('DELETE')).toEqual([['STK:043693']]);
});

describe('60 檔權證＋1 檔股票：快照請求數不隨檔數增加', () => {
    const codes = Array.from({ length: 60 }, (_, i) => `04${String(3000 + i)}`);
    const asked = () => mocks.snapshots.mock.calls.map(([body]) => (body as { contracts: Member[] }).contracts.map((c) => c.code));
    const shown = () => state.items.filter(({ contract }) => contract.security_type === 'WRT' && !isWaitingMember(contract)).length;
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    /** 逐檔放行權證查詢：網路一次只送幾檔，放行後會再補上後面的 */
    const answer = async (count: number, gap: number) => {
        for (let i = 0; i < count; i++) {
            await act(async () => { held!.shift()!(); });
            await wait(gap);
        }
    };
    beforeEach(() => {
        vi.useFakeTimers();
        codes.forEach((code) => catalog.set(`WRT:${code}`, tw(code, 'WRT')));
        list().contracts = [tw('2330'), ...codes.map((code) => tw(code))];
    });

    it('權證資料已就緒：載入與重新載入各最多 2 次', async () => {
        await mount();
        await wait(0);
        expect(shown()).toBe(60);
        expect(asked().length).toBeLessThanOrEqual(2);
        expect(new Set(asked().flat())).toEqual(new Set(['2330', ...codes]));
        mocks.snapshots.mockClear();
        await act(async () => { await state.reloadFromServer({ source: 'user' }); });
        await wait(0);
        expect(asked().length).toBeLessThanOrEqual(2);
    });

    it('全部晚到、一起回來：第一批只有股票，權證合成一批', async () => {
        held = [];
        await mount();
        await release();
        expect(asked()).toEqual([['2330'], codes]);
        expect(shown()).toBe(60);
    });

    it('分散回來、其中一檔不回應：陸續顯示，次數有上限', async () => {
        held = [];
        mocks.snapshots.mockImplementation(async (body: { contracts: Member[] }) => body.contracts.map(({ code }) => ({ code, close: 1, datetime: '2026-12-30T10:00:00' })));
        await mount();
        const silent = held!.pop()!;
        await answer(3, 100);
        await wait(200);
        // 不等最慢的：先回來的先顯示
        expect(shown()).toBe(3);
        expect(asked()).toHaveLength(2);
        await answer(56, 1_000);
        await wait(60_000);
        expect(shown()).toBe(59);
        expect(asked().length).toBeLessThanOrEqual(9);
        // 每檔只查一次快照
        expect(asked().flat().sort()).toEqual(['2330', ...codes.slice(0, 59)].sort());
        const before = asked().length;
        await act(async () => { silent(); });
        await wait(0);
        expect(shown()).toBe(60);
        expect(asked()).toHaveLength(before + 1);
    });

    it('分散回來的都已到期：只確認一次權證資料，不查快照', async () => {
        codes.forEach((code) => catalog.delete(`WRT:${code}`));
        const confirms = () => gets('/contracts?');
        held = [];
        await mount();
        while (held!.length) await answer(1, 100);
        await wait(60_000);
        expect(names().slice(1)).toEqual(Array(60).fill('已到期或下市'));
        expect(confirms()).toBe(1);
        expect(asked().flat().filter((code) => codes.includes(code))).toEqual([]);
    });

    it.each([
        ['切換清單', async () => { state.setActiveList('second'); }],
        ['切到庫存', async () => { state.setActiveList(HOLDINGS_ID); }],
        ['重新載入', async () => { held = []; await state.reloadFromServer({ source: 'user' }); }],
        ['卸載', async () => { root!.unmount(); root = undefined; }],
    ])('合批等待期間%s：等待中的結果丟掉', async (_name, leave) => {
        held = [];
        holdings = { keys: [], phase: 'ready', retained: false, reconcile: false, unread: 0, options: [], selected: '', select: vi.fn(), retry: vi.fn(), read: vi.fn() };
        await mount();
        await answer(3, 0);
        expect(shown()).toBe(0);
        await act(leave);
        mocks.snapshots.mockClear();
        await wait(10_000);
        expect(asked().flat().filter((code) => codes.includes(code))).toEqual([]);
        if (root) expect(shown()).toBe(0);
    });

    it('合批等待期間改名：查到的補進改名後的清單', async () => {
        held = [];
        await mount();
        await answer(3, 0);
        await act(async () => { expect(await state.renameCurrentList('改名')).toBe(true); });
        await wait(10_000);
        expect(shown()).toBe(3);
        await release();
        expect(shown()).toBe(60);
    });

    it('合批等待期間移除其中一檔：不會又出現，也不查它的快照', async () => {
        held = [];
        await mount();
        await answer(3, 0);
        await act(async () => { await state.removeSymbol(codes[1]!); });
        mocks.snapshots.mockClear();
        await wait(10_000);
        expect(asked()).toEqual([[codes[0], codes[2]]]);
        expect(state.items.some(({ contract }) => contract.code === codes[1])).toBe(false);
    });
});
