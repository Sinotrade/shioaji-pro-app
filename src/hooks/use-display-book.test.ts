import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { Snapshot } from '../lib/types/market';
import type { ContractBase } from '../lib/types/contract';
const mocks = vi.hoisted(() => ({ cold: false, fetch: vi.fn(), quote: { bidask: undefined }, contract: (code: string) => ({ code, target_code: code === 'TXFR1' ? 'TXFI6' : null, security_type: 'FUT' as const, exchange: 'TAIFEX' as const }) }));
vi.mock('../lib/runtime', () => ({ getApiBase: () => 'fixture' }));
vi.mock('../lib/contracts-cache', () => ({ useContract: (code: string) => mocks.cold ? undefined : mocks.contract(code) }));
vi.mock('../lib/shioaji', () => ({ fetchSnapshots: mocks.fetch }));
vi.mock('./use-stream', () => ({ useQuote: () => mocks.quote }));
vi.mock('./use-us-snapshot', () => ({ useUsSnapshot: () => undefined }));
const roots: ReactTestRenderer[] = [];
let hook: typeof import('./use-display-book').useDisplayBook;
const values = new Map<string, ReturnType<typeof hook>>();
function Probe({ code, supplied, contract }: { code: string; supplied?: Snapshot; contract?: ContractBase }) { values.set(code, hook(code, supplied, contract)); return null; }
async function mount(code: string) { let root!: ReactTestRenderer; await act(async () => { root = create(createElement(Probe, { code })); }); roots.push(root); return root; }
const snap = (code: string) => ({ code, datetime: '2026-09-12 09:00:00', buy_price: 100, buy_volume: 2, sell_price: 101, sell_volume: 3 }) as Snapshot;
beforeEach(async () => { vi.resetModules(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); values.clear(); mocks.fetch.mockReset().mockImplementation(async (cs: { code: string; target_code: string | null }[]) => cs.map(c => snap(c.target_code || c.code))); hook = (await import('./use-display-book')).useDisplayBook; });
afterEach(async () => { await act(async () => { for (const r of roots.splice(0)) r.unmount(); }); vi.unstubAllGlobals(); });
it('shares one fetch for alias/physical consumers without injecting fallback into stream', async () => {
    await mount('TXFR1'); await mount('TXFI6');
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(values.get('TXFR1')!.book!.source).toBe('snapshot'); expect(values.get('TXFI6')!.book!.source).toBe('snapshot');
    expect(values.get('TXFI6')!.quote).toBe(mocks.quote); expect(mocks.quote.bidask).toBeUndefined();
});
it('waits for an existing batch instead of issuing another fetch', async () => {
    const store = await import('../lib/market-snapshot-store'); let resolve!: (v: Snapshot[]) => void;
    const pending = new Promise<Snapshot[]>(r => { resolve = r; });
    store.observeMarketSnapshots([mocks.contract('TXFI6')], pending);
    await mount('TXFI6'); expect(mocks.fetch).not.toHaveBeenCalled();
    await act(async () => { resolve([snap('TXFI6')]); await pending; });
    expect(values.get('TXFI6')!.book!.bids).toEqual([{ price: 100, vol: 2 }]); expect(mocks.fetch).not.toHaveBeenCalled();
});
it('does not display late A data after switching to B', async () => {
    let resolve!: (v: Snapshot[]) => void; mocks.fetch.mockImplementationOnce(() => new Promise<Snapshot[]>(r => { resolve = r; }));
    const root = await mount('TXFI6'); await act(async () => { root.update(createElement(Probe, { code: 'TXFJ6' })); });
    await act(async () => { resolve([snap('TXFI6')]); });
    expect(values.get('TXFJ6')!.snapshot!.code).toBe('TXFJ6');
});
it('keeps zero and negative combo L1 with a supplied contract when the contract cache is cold', async () => {
    mocks.cold = true;
    const contract = { ...mocks.contract('TXFI6/J6'), combo: { legs: [], combo_type: 'Spread' } };
    const supplied = { ...snap(contract.code), buy_price: -1, sell_price: 0 };
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Probe, { code: contract.code, contract, supplied })); }); roots.push(root);
    expect(values.get(contract.code)!.book).toMatchObject({ source: 'snapshot', bids: [{ price: -1, vol: 2 }], asks: [{ price: 0, vol: 3 }] });
    expect(mocks.fetch).not.toHaveBeenCalled(); expect(mocks.quote.bidask).toBeUndefined();
    mocks.cold = false;
});
it('keeps five stream levels when a parent tick projection has a later synthetic timestamp', async () => {
    const store = await import('../lib/market-snapshot-store');
    await store.observeMarketSnapshots([mocks.contract('TXFI6')], Promise.resolve([snap('TXFI6')]));
    Object.assign(mocks.quote, { bidask: { code: 'TXFI6', date: '2026-09-12', time: '09:01:00',
        bid_price: ['100', '99', '98', '97', '96'], bid_volume: [1, 2, 3, 4, 5],
        ask_price: ['101', '102', '103', '104', '105'], ask_volume: [6, 7, 8, 9, 10] } });
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Probe, { code: 'TXFI6', supplied: { ...snap('TXFI6'), datetime: '2026-09-12 09:02:00' } })); });
    roots.push(root);
    expect(values.get('TXFI6')!.book!.source).toBe('stream');
    expect(values.get('TXFI6')!.book!.bids).toHaveLength(5);
    expect(values.get('TXFI6')!.book!.asks).toHaveLength(5);
    expect(mocks.fetch).not.toHaveBeenCalled();
    Object.assign(mocks.quote, { bidask: undefined });
});
// 價格 0 的檔位（市價委託量）只有上市櫃整股股票才算：其他商品不顯示市價、不算進合計
async function streamBook(code: string, contract: ContractBase, bidask: Record<string, unknown>) {
    Object.assign(mocks.quote, { bidask });
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Probe, { code, contract })); });
    roots.push(root);
    const book = values.get(code)!.book!;
    Object.assign(mocks.quote, { bidask: undefined });
    return book;
}
const withMarketLevel = (code: string) => ({ code, date: '2026-12-03', time: '11:30:35', bid_price: ['0', '134.5', '134'], bid_volume: [1172, 1369, 4], ask_price: ['0'], ask_volume: [500] });
it.each([
    ['權證 WRT 030392', '030392', { code: '030392', exchange: 'TSE', security_type: 'WRT', target_code: null }],
    ['標成 STK 的權證代號', '030392', { code: '030392', exchange: 'TSE', security_type: 'STK', target_code: null }],
    ['興櫃股票', '7777', { code: '7777', exchange: 'OES', security_type: 'STK', target_code: null }],
    ['期貨 TXFL6', 'TXFL6', { code: 'TXFL6', exchange: 'TAIFEX', security_type: 'FUT', target_code: null }],
    ['美股', 'US:AAPL', { region: 'US', code: 'AAPL', exchange: 'NASDAQ', security_type: 'STK', target_code: null }],
])('%s：價格 0 的檔位不算市價量', async (_name, code, contract) => {
    const book = await streamBook(code, contract as ContractBase, withMarketLevel(code));
    expect(book.source).toBe('stream');
    expect(book.bids).toEqual([{ price: 134.5, vol: 1369 }, { price: 134, vol: 4 }]);
    expect(book.asks).toEqual([]);
    expect(book.bidMarket).toBeUndefined();
    expect(book.askMarket).toBeUndefined();
});
it('上市股票 2316、7765：價格 0 的檔位照算市價量', async () => {
    const tse = (code: string) => ({ code, exchange: 'TSE', security_type: 'STK', target_code: null }) as ContractBase;
    expect(await streamBook('2316', tse('2316'), withMarketLevel('2316'))).toMatchObject({ bidMarket: 1172, askMarket: 500 });
    // 7765 2026-12-03 鎖漲停 369（時間為測試值）
    const book = await streamBook('7765', tse('7765'), { code: '7765', date: '2026-12-03', time: '13:00:00',
        bid_price: ['0', '369', '368.5', '367', '366'], bid_volume: [1539, 368, 1, 1, 4], ask_price: [], ask_volume: [] });
    expect(book.bidMarket).toBe(1539);
    expect(book.bids).toEqual([{ price: 369, vol: 368 }, { price: 368.5, vol: 1 }, { price: 367, vol: 1 }, { price: 366, vol: 4 }]);
});

it('since: a stored snapshot from before is not used and the server is asked once (#659)', async () => {
    const { useSnapshotBaseline } = await import('./use-display-book');
    const store = await import('../lib/market-snapshot-store');
    const c = mocks.contract('TXO1');
    const at = (datetime: string, close: number) => ({ ...snap('TXO1'), datetime, close }) as Snapshot;
    const day = Promise.resolve([at('2026-12-22 13:44:00', 500)]);
    store.observeMarketSnapshots([c], day);
    await day;
    mocks.fetch.mockResolvedValue([at('2026-12-22 19:00:00', 300)]);
    let shown: Snapshot | undefined;
    function Night({ since }: { since: number }) { shown = useSnapshotBaseline('TXO1', undefined, c, since).snapshot; return null; }
    let root!: ReactTestRenderer;
    const since = Date.parse('2026-12-22T15:00:00+08:00');
    await act(async () => { root = create(createElement(Night, { since })); }); roots.push(root);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(shown?.close).toBe(300);
    await act(async () => { root.update(createElement(Night, { since: since + 86_400_000 })); }); // 下一晚：再問一次，舊的不算
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(shown).toBeUndefined();
});
