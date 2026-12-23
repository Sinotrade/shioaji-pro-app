// 查不到商品資料的自選成員（沒有權限、讀取失敗…）留在原位：清單照樣能編輯，存回伺服器時照原本存的送回
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    info: vi.fn(), get: vi.fn(), write: vi.fn(), snapshots: vi.fn(), prime: vi.fn(), usSnapshots: vi.fn(), notify: vi.fn(),
    contractEvent: null as null | ((event: { base_changed: boolean; info_changed: boolean; security_type: string | null }) => void),
}));
// 只換掉網路：送出的 payload 走真正的 lib/shioaji，才看得到伺服器收到什麼
vi.mock('../lib/api', async (original) => ({
    ...await original<typeof import('../lib/api')>(),
    apiGet: mocks.get,
    apiPost: (path: string, body: unknown) => mocks.write('POST', path, body),
    apiPut: (path: string, body: unknown) => mocks.write('PUT', path, body),
    apiDelete: (path: string, body: unknown) => mocks.write('DELETE', path, body),
}));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: vi.fn(), primeContract: mocks.prime, refreshCachedContracts: vi.fn() }));
vi.mock('../lib/stream', () => ({
    onContractEvent: (handler: NonNullable<typeof mocks.contractEvent>) => {
        mocks.contractEvent = handler;
        return () => undefined;
    },
}));
vi.mock('../lib/us/us-history', () => ({ fetchUsSnapshots: mocks.usSnapshots }));
vi.mock('../lib/trade', () => ({ notify: mocks.notify }));

const { useWatchlist } = await import('./use-watchlist');
const { failedLookups, isExpiredMember } = await import('../lib/watchlist-expired');

type Member = { security_type: string; region: string; exchange: string; code: string; target_code?: string | null };
type List = { id: string; name: string; contracts: Member[] };
const tw = (code: string, security_type = 'STK', exchange = 'TSE'): Member => ({ security_type, region: 'TW', exchange, code });
const key = (c: Member) => `${c.security_type}:${c.region}:${c.code}`;
const A = tw('A');
const B = tw('B', 'STK', 'OTC');
// 伺服器原樣存的欄位都要留著，包括 target_code
const GONE: Member = { ...tw('TXFL6', 'FUT', 'TAIFEX'), target_code: 'TXFL6-OLD' };

let server: List[] = [];
let failing = new Map<string, number | undefined>();
let state!: ReturnType<typeof useWatchlist>;
let root: ReactTestRenderer | undefined;
const data = new Map<string, string>();
const codes = () => state.items.map(({ contract }) => contract.code);
const placeholders = () => state.items.filter(({ contract }) => isExpiredMember(contract)).map(({ contract }) => [contract.code, contract.name]);
const retryable = () => state.items.filter(({ contract }) => failedLookups.has(contract)).map(({ contract }) => contract.code);
const stored = (id = 'first') => server.find((list) => list.id === id)?.contracts;

function Probe() {
    state = useWatchlist();
    return null;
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
    failing = new Map([['TXFL6', undefined]]);
    server = [{ id: 'first', name: '我的自選', contracts: [A, GONE, B] }, { id: 'second', name: '第二組', contracts: [tw('X')] }];
    mocks.info.mockReset().mockImplementation(async (code: string) => {
        if (failing.has(code)) throw Object.assign(new Error('contract unavailable'), { status: failing.get(code) });
        const member = server.flatMap((list) => list.contracts).find((c) => c.code === code) ?? tw(code);
        return { ...member, target_code: member.security_type === 'FUT' ? `${code}-NEW` : null, name: `商品${code}`, reference: 100 };
    });
    mocks.get.mockReset().mockImplementation(async (path: string) => {
        if (path === '/api/v1/watchlist') return structuredClone(server);
        const info = /contracts\/([^/]+)\/info/.exec(path);
        if (info) return mocks.info(decodeURIComponent(info[1]!));
        throw new Error(`unexpected GET ${path}`);
    });
    mocks.write.mockReset().mockImplementation(async (method: string, path: string, body?: { name?: string; contracts: Member[] }) => {
        if (path.startsWith('/api/v1/data')) return mocks.snapshots(body);
        const [, id, members] = /^\/api\/v1\/watchlist(?:\/([^/]+))?(\/contracts)?$/.exec(path) ?? [];
        if (!id) {
            const created = { id: `new${server.length}`, name: body!.name!, contracts: body!.contracts };
            server = [...server, created];
            return structuredClone(created);
        }
        const list = server.find((candidate) => candidate.id === id)!;
        if (method === 'DELETE' && !members) server = server.filter((candidate) => candidate !== list);
        else if (method === 'PUT') list.contracts = body!.contracts;
        else if (method === 'POST') list.contracts = [...list.contracts, ...body!.contracts];
        else list.contracts = list.contracts.filter((c) => !body!.contracts.some((gone) => key(gone) === key(c)));
        return structuredClone(list);
    });
    mocks.snapshots.mockReset().mockResolvedValue([]);
    mocks.prime.mockReset();
    mocks.notify.mockReset();
    mocks.usSnapshots.mockReset().mockResolvedValue([]);
    mocks.contractEvent = null;
});

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const mount = () => act(async () => { root = create(createElement(Probe)); });

it('查不到的成員留在原位並標出原因，清單不鎖住', async () => {
    await mount();
    expect(state).toMatchObject({ loading: false, loadError: false });
    expect(codes()).toEqual(['A', 'TXFL6', 'B']);
    expect(placeholders()).toEqual([['TXFL6', '資料讀取失敗']]);
    expect(retryable()).toEqual(['TXFL6']);
    // 不進商品快取，也不抓快照
    expect(mocks.prime.mock.calls.map(([contract]) => contract.code)).toEqual(['A', 'B']);
    expect(JSON.stringify(mocks.snapshots.mock.calls)).not.toContain('TXFL6');
});

it.each([[403, '沒有查詢權限'], [404, '已到期或下市']])('重試不會好的原因（%i）只標在那一列，不要求重試', async (status, reason) => {
    failing.set('TXFL6', status);
    await mount();
    expect(state.loadError).toBe(false);
    expect(placeholders()).toEqual([['TXFL6', reason]]);
    expect(retryable()).toEqual([]);
});

it.each([undefined, 403, 404])('調整順序時照伺服器原本存的內容送回查不到的成員（狀態 %s）', async (status) => {
    failing.set('TXFL6', status);
    await mount();
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()).toMatchObject([B, A, GONE]);
    expect(codes()).toEqual(['B', 'A', 'TXFL6']);
    // 查不到的那一檔自己也能移動
    await act(async () => { state.moveToTop(['TXFL6']); });
    expect(stored()).toMatchObject([GONE, B, A]);
    expect(state.loadError).toBe(false);
});

it('可以移除查不到的成員，其他成員不變', async () => {
    await mount();
    await act(async () => { await state.removeSymbol('TXFL6'); });
    expect(stored()).toEqual([A, B]);
    expect(codes()).toEqual(['A', 'B']);
    expect(retryable()).toEqual([]);
});

it('可以複製清單、建立新清單與改名，查不到的成員都在', async () => {
    await mount();
    await act(async () => { await state.createList('副本', true); });
    expect(stored('new2')).toMatchObject([A, GONE, B]);
    expect(codes()).toEqual(['A', 'TXFL6', 'B']);
    await act(async () => { expect(await state.renameCurrentList('改名')).toBe(true); });
    expect(server.find((list) => list.name === '改名')?.contracts).toMatchObject([A, GONE, B]);
});

it('全部查不到時照樣列出每一檔，重試成功後換回正常的列', async () => {
    failing = new Map([['A', 503], ['TXFL6', 503], ['B', 503]]);
    await mount();
    expect(state).toMatchObject({ loading: false, loadError: false });
    expect(retryable()).toEqual(['A', 'TXFL6', 'B']);
    failing.clear();
    await act(async () => { state.retryLoad(); });
    expect(codes()).toEqual(['A', 'TXFL6', 'B']);
    expect(placeholders()).toEqual([]);
    expect(retryable()).toEqual([]);
    expect(mocks.write.mock.calls.filter(([method]) => method === 'PUT')).toEqual([]);
});

it('重新讀取時暫時失敗，沿用畫面上原本的商品資料並提供重試', async () => {
    failing.clear();
    await mount();
    failing.set('A', 503);
    await act(async () => { await state.reloadFromServer({ source: 'user' }); });
    expect(placeholders()).toEqual([]);
    expect(state.items[0]?.contract.name).toBe('商品A');
    expect(retryable()).toEqual(['A']);
    // 沿用的是舊資料，不能蓋掉商品快取裡可能較新的
    expect(mocks.prime.mock.calls.filter(([contract]) => contract.code === 'A')).toHaveLength(1);
    failing.clear();
    await act(async () => { await state.reloadFromServer({ source: 'user' }); });
    expect(retryable()).toEqual([]);
});

it('重新讀取時變成沒有權限：換成標出原因的列，不沿用舊資料', async () => {
    failing.clear();
    await mount();
    failing.set('A', 403);
    await act(async () => { await state.reloadFromServer({ source: 'user' }); });
    expect(placeholders()).toEqual([['A', '沒有查詢權限']]);
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()?.map((c) => c.code)).toEqual(['B', 'A', 'TXFL6']);
});

it('商品檔異動後重新查詢：查不到的成員仍照原樣存回，查得到時換回正常的列', async () => {
    vi.useFakeTimers();
    await mount();
    const event = () => act(async () => {
        mocks.contractEvent!({ base_changed: true, info_changed: true, security_type: 'FUT' });
        await vi.advanceTimersByTimeAsync(300);
    });
    await event();
    expect(placeholders()).toHaveLength(1);
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()).toMatchObject([B, A, GONE]);
    failing.clear();
    await event();
    expect(placeholders()).toEqual([]);
});

it('有舊代碼要轉換時，查不到的成員照原樣一起存回，轉換後仍可編輯', async () => {
    const info = mocks.info.getMockImplementation()!;
    mocks.info.mockImplementation(async (code: string) => ({ ...await info(code), code: code === 'A' ? 'A2' : code }));
    await mount();
    expect(stored()).toMatchObject([tw('A2'), GONE, B]);
    expect(state.loadError).toBe(false);
    await act(async () => { state.reorderSymbol('B', 'A2'); });
    expect(stored()).toMatchObject([B, tw('A2'), GONE]);
});

it('存檔失敗後復原順序與改名，不因為查不到的成員卡住', async () => {
    await mount();
    const write = mocks.write.getMockImplementation()!;
    mocks.write.mockImplementation(async (method: string, ...rest: unknown[]) => {
        if (method === 'PUT') throw new Error('PUT failed');
        return write(method, ...rest);
    });
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '自選清單同步結果未確認' }));
    expect(stored()).toEqual([A, GONE, B]);
    expect(codes()).toEqual(['A', 'TXFL6', 'B']);
    mocks.write.mockImplementation(write);
    await act(async () => { expect(await state.renameCurrentList('改名')).toBe(true); });
    expect(server.find((list) => list.name === '改名')?.contracts).toMatchObject([A, GONE, B]);
    await act(async () => { state.retryLoad(); });
    expect(codes()).toEqual(['A', 'TXFL6', 'B']);
    expect(state.loadError).toBe(false);
});

it('別處改過清單時取消這次存檔，查不到的成員不會被舊畫面蓋掉', async () => {
    await mount();
    server[0]!.contracts = [A, GONE, B, tw('C')];
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()).toEqual([A, GONE, B, tw('C')]);
    expect(codes()).toEqual(['A', 'TXFL6', 'B', 'C']);
});

const contractEvent = () => act(async () => {
    mocks.contractEvent!({ base_changed: true, info_changed: true, security_type: 'FUT' });
    await vi.advanceTimersByTimeAsync(300);
});

it.each([403, 404, 503])('原本查得到的成員在商品檔異動後變成查不到（%i），存回時仍帶伺服器存的 target_code', async (status) => {
    vi.useFakeTimers();
    failing.clear();
    await mount();
    failing.set('TXFL6', status);
    await contractEvent();
    await act(async () => { state.reorderSymbol('B', 'A'); });
    // 503 沿用先前的商品資料，和一般成員一樣送商品資料裡的 target_code
    expect(stored()?.find((c) => c.code === 'TXFL6')?.target_code).toBe(status === 503 ? 'TXFL6-NEW' : 'TXFL6-OLD');
});

it('伺服器沒有存 target_code 的成員變成查不到後，不會多送商品資料裡的值；存過就以存進去的為準', async () => {
    vi.useFakeTimers();
    failing.clear();
    server[0]!.contracts = [A, tw('TXFL6', 'FUT', 'TAIFEX'), B];
    await mount();
    failing.set('TXFL6', 403);
    await contractEvent();
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()?.find((c) => c.code === 'TXFL6')?.target_code ?? null).toBeNull();
    failing.clear();
    await contractEvent();
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()?.find((c) => c.code === 'TXFL6')?.target_code).toBe('TXFL6-NEW');
    failing.set('TXFL6', 403);
    await contractEvent();
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()?.find((c) => c.code === 'TXFL6')?.target_code).toBe('TXFL6-NEW');
});

it('沒有交易所又查不到資料的美股成員可以移動、移除，不抓快照', async () => {
    const us: Member = { security_type: 'STK', region: 'US', exchange: '', code: 'QQQX' };
    server[0]!.contracts = [A, us, B];
    await mount();
    expect(placeholders()).toEqual([['QQQX', '資料讀取失敗']]);
    await act(async () => { state.reorderSymbol('B', 'A'); });
    expect(stored()).toMatchObject([B, A, us]);
    expect(state.loadError).toBe(false);
    await act(async () => { await state.removeSymbol('US:QQQX'); });
    expect(stored()).toMatchObject([B, A]);
    expect(stored()).toHaveLength(2);
    expect(mocks.usSnapshots).not.toHaveBeenCalled();
});

it('重試時畫面上的列留著，不先清空', async () => {
    await mount();
    let answer!: () => void;
    const info = mocks.info.getMockImplementation()!;
    mocks.info.mockImplementation((code: string) => new Promise((resolve, reject) => { const last = answer; answer = () => { last?.(); info(code).then(resolve, reject); }; }));
    await act(async () => { state.retryLoad(); });
    expect(state.loading).toBe(true);
    expect(codes()).toEqual(['A', 'TXFL6', 'B']);
    failing.clear();
    await act(async () => { answer(); });
    expect(state.loading).toBe(false);
    expect(placeholders()).toEqual([]);
});
