// 自選清單裡有查不到的商品（下市、過期合約…）或行情訂閱失敗時：
// 清單結構（排序、刪除、新增）不能被永久鎖住；查不到的商品留在清單裡、
// 存回伺服器時不弄丟；錯誤提示說出是哪幾檔、什麼原因
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    resolve: vi.fn(),
    info: vi.fn(),
    sync: vi.fn(),
    fetchLists: vi.fn(),
    create: vi.fn(),
    rename: vi.fn(),
    add: vi.fn(),
    remove: vi.fn(),
    snapshots: vi.fn(),
    prime: vi.fn(),
    contractEvent: null as null | ((event: { base_changed: boolean; info_changed: boolean; security_type: string }) => void),
}));
vi.mock('../lib/shioaji', () => ({
    fetchWatchlists: mocks.fetchLists,
    resolveContract: mocks.resolve,
    fetchContractInfo: mocks.info,
    syncWatchlist: mocks.sync,
    createWatchlist: mocks.create,
    renameWatchlist: mocks.rename,
    addWatchlistContracts: mocks.add,
    removeWatchlistContracts: mocks.remove,
    fetchSnapshots: mocks.snapshots,
}));
vi.mock('../lib/contracts-cache', () => ({
    ensureContract: mocks.resolve,
    primeContract: mocks.prime,
    refreshCachedContracts: vi.fn(),
}));
vi.mock('../lib/stream', () => ({
    onContractEvent: (handler: NonNullable<typeof mocks.contractEvent>) => {
        mocks.contractEvent = handler;
        return () => { if (mocks.contractEvent === handler) mocks.contractEvent = null; };
    },
    registerCodeAlias: vi.fn(),
}));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));

const { useWatchlist } = await import('./use-watchlist');
type State = ReturnType<typeof useWatchlist>;
let state!: State;
let root: ReactTestRenderer | undefined;
const data = new Map<string, string>();

function Probe() {
    state = useWatchlist();
    return null;
}

const stk = (code: string, securityType = 'STK') => ({
    code, security_type: securityType, exchange: securityType === 'FUT' ? 'TAIFEX' : 'TSE', target_code: null,
});
const codes = (rows: { contract: { code: string } }[]) => rows.map((row) => row.contract.code);

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
    });
    data.clear();
    mocks.contractEvent = null;
    mocks.resolve.mockReset().mockImplementation(async (code: string, securityType?: string) => stk(code, securityType));
    mocks.info.mockReset().mockImplementation(async (code: string) => {
        if (code === 'TXFL5') throw new Error('contract not found');
        return stk(code);
    });
    mocks.sync.mockReset().mockResolvedValue(undefined);
    mocks.create.mockReset().mockResolvedValue(undefined);
    mocks.rename.mockReset().mockResolvedValue(undefined);
    mocks.add.mockReset().mockResolvedValue(undefined);
    mocks.remove.mockReset().mockResolvedValue(undefined);
    mocks.snapshots.mockReset().mockResolvedValue([]);
    mocks.prime.mockReset();
    // 清單裡有一檔已過期的期貨合約：伺服器存著，但查不到商品資料
    mocks.fetchLists.mockReset().mockResolvedValue([
        { id: 'first', name: '我的自選', contracts: [
            { code: 'A', security_type: 'STK', exchange: 'TSE' },
            { code: 'TXFL5', security_type: 'FUT', exchange: 'TAIFEX' },
            { code: 'B', security_type: 'STK', exchange: 'TSE' },
        ] },
    ]);
});

afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('does not lock editing when one member cannot be resolved; the member stays in its place', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    expect(state).toMatchObject({ loading: false, loadError: false });
    // 清單面板顯示完整清單（含查不到的那一檔），其他面板只拿得到查得到的
    expect(codes(state.listItems)).toEqual(['A', 'TXFL5', 'B']);
    expect(state.listItems.map((item) => !!item.unavailable)).toEqual([false, true, false]);
    expect(codes(state.items)).toEqual(['A', 'B']);
    expect(state.issues).toEqual([{ key: 'TXFL5', code: 'TXFL5', reason: 'resolve' }]);
});

it('saves a reorder with the unresolved member kept exactly as the server stored it', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.reorderSymbol('B', 'A'); });
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    const saved = mocks.sync.mock.calls[0]?.[1] as Array<{ code: string; security_type: string; exchange: string }>;
    expect(saved.map((contract) => contract.code)).toEqual(['B', 'A', 'TXFL5']);
    expect(saved[2]).toMatchObject({ code: 'TXFL5', security_type: 'FUT', exchange: 'TAIFEX' });
    expect(codes(state.listItems)).toEqual(['B', 'A', 'TXFL5']);
    expect(state.loadError).toBe(false);
});

it('moves the unresolved member itself', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { state.reorderSymbol('TXFL5', 'A'); });
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
    expect(mocks.sync.mock.calls[0]?.[1].map((contract: { code: string }) => contract.code))
        .toEqual(['TXFL5', 'A', 'B']);
});

it('removes the unresolved member from the server and clears its issue', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { await state.removeSymbol('TXFL5'); });
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(mocks.remove.mock.calls[0]?.[1]).toEqual([
        expect.objectContaining({ code: 'TXFL5', security_type: 'FUT', exchange: 'TAIFEX' }),
    ]);
    expect(codes(state.listItems)).toEqual(['A', 'B']);
    expect(state.issues).toEqual([]);
});

it('still adds symbols while a member is unresolved', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { await state.addSymbol('C'); });
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(codes(state.listItems)).toEqual(['A', 'TXFL5', 'B', 'C']);
});

it('never primes, subscribes or snapshots the unresolved member', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    expect(mocks.prime.mock.calls.map(([contract]) => contract.code)).not.toContain('TXFL5');
    const asked = mocks.snapshots.mock.calls.flatMap(([contracts]) => contracts.map((c: { code: string }) => c.code));
    expect(asked).not.toContain('TXFL5');
});

it('a quote subscription failure does not lock editing and is reported by symbol', async () => {
    mocks.info.mockImplementation(async (code: string, securityType?: string) => stk(code, securityType));
    mocks.prime.mockImplementation((contract: { code: string }) => {
        if (contract.code === 'B') throw new Error('subscription limit');
    });
    await act(async () => { root = create(createElement(Probe)); });
    expect(state).toMatchObject({ loading: false, loadError: false });
    expect(codes(state.items)).toEqual(['A', 'TXFL5', 'B']);
    expect(state.issues).toEqual([{ key: 'B', code: 'B', reason: 'subscribe' }]);
    await act(async () => { state.reorderSymbol('B', 'A'); });
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
});

it('retry resolves the member again and clears the issue', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    expect(state.issues).toHaveLength(1);
    mocks.info.mockImplementation(async (code: string, securityType?: string) => stk(code, securityType));
    await act(async () => { state.retryLoad(); });
    expect(state.issues).toEqual([]);
    expect(codes(state.items)).toEqual(['A', 'TXFL5', 'B']);
});

it('keeps an already-resolved member when a contract refresh fails for it', async () => {
    mocks.info.mockImplementation(async (code: string, securityType?: string) => stk(code, securityType));
    await act(async () => { root = create(createElement(Probe)); });
    mocks.info.mockImplementation(async (code: string, securityType?: string) => {
        if (code === 'B') throw new Error('broker unavailable');
        return stk(code, securityType);
    });
    vi.useFakeTimers();
    await act(async () => {
        mocks.contractEvent?.({ base_changed: false, info_changed: true, security_type: 'STK' });
        await vi.advanceTimersByTimeAsync(300);
    });
    expect(codes(state.items)).toEqual(['A', 'TXFL5', 'B']);
    expect(state.issues).toEqual([]);
});

it('still refuses to overwrite the server while the list is loading', async () => {
    let finishSlow!: (value: unknown) => void;
    mocks.info.mockImplementation((code: string) => code === 'B'
        ? new Promise((resolve) => { finishSlow = resolve; })
        : code === 'TXFL5' ? Promise.reject(new Error('contract not found')) : Promise.resolve(stk(code)));
    await act(async () => { root = create(createElement(Probe)); });
    expect(state.loading).toBe(true);
    await act(async () => { state.reorderSymbol('TXFL5', 'A'); });
    expect(mocks.sync).not.toHaveBeenCalled();
    await act(async () => { finishSlow(stk('B')); });
    expect(state.loading).toBe(false);
});

it('still locks editing after a server save fails', async () => {
    await act(async () => { root = create(createElement(Probe)); });
    mocks.sync.mockRejectedValueOnce(new Error('server unavailable'));
    mocks.fetchLists.mockRejectedValue(new Error('server unavailable'));
    await act(async () => { state.reorderSymbol('B', 'A'); });
    await vi.waitFor(() => expect(state.loadError).toBe(true));
    await act(async () => { state.reorderSymbol('A', 'B'); });
    expect(mocks.sync).toHaveBeenCalledTimes(1);
});
