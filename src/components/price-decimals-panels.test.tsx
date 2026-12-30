// 同一個商品、同一個價格，在報價板、五檔、成交明細三處的文字相同，小數位照商品的跳動單位；
// 五檔的價差跟著價格的小數位，價格欄依最長的價格加寬，點價帶出去的仍是原本的數值
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';

vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }; });
const m = vi.hoisted(() => ({ book: null as unknown, close: 0, ticks: [] as number[], picked: [] as [string, number][] }));
vi.mock('../hooks/use-display-book', () => ({ useOddLotBook: () => undefined, useDisplayBook: () => ({ book: m.book }), useSnapshotBaseline: () => ({ snapshot: undefined }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useTradingLive: () => true,
    useQuote: () => ({ tick: { close: String(m.close), price_chg: '0', open: '0', high: '0', low: '0', total_volume: 1, volume: 1, time: '10:00:00', simtrade: false } }) }));
vi.mock('../hooks/use-query', () => ({ useQuery: () => ({ data: undefined, error: null, loading: false, updatedAt: null, refresh: async () => {} }) }));
vi.mock('../lib/price-sync', () => ({ setPickedPrice: (code: string, price: number) => { m.picked.push([code, price]); } }));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => {} }));
vi.mock('../lib/stream', () => ({ onAnyTick: () => () => {} }));
vi.mock('../lib/us/us-tape', async (orig) => ({ ...(await orig<object>()),
    loadUsTapeHistory: async () => m.ticks.map((price, i) => ({ time: `2026-12-28 10:00:0${i}.000000`, tsUs: Date.UTC(2026, 11, 28, 15, 0, i) * 1000, price, volume: 1, tickType: 1, session: 'Regular' })) }));
vi.mock('../lib/shioaji', () => ({ fetchLastTicks: async () => history(), fetchTickBands: () => new Promise(() => {}), fetchKbars: vi.fn(), fetchSnapshots: vi.fn() }));
import { comboContractInfo } from '../lib/combo';
import { clearTickBands, setTickBands } from '../lib/tick-bands';
import { fmtPrice } from '../lib/utils/format';
import { DepthLadder } from './depth-ladder';
import * as depthStyles from './depth-ladder.css';
import { QuoteBoard } from './quote-board';
import { TickTape } from './tick-tape';
import * as tapeStyles from './tick-tape.css';

const history = () => ({ datetime: m.ticks.map((_, i) => `2026-12-28T10:00:0${i}.000000`), close: m.ticks, volume: m.ticks.map(() => 1), tick_type: m.ticks.map(() => 1),
    bid_price: [], ask_price: [], bid_volume: [], ask_volume: [] });
const of = (security_type: string, code: string, extra: Partial<ContractInfo> = {}) => ({ code, name: code, security_type, exchange: 'TAIFEX', target_code: null, currency: 'TWD',
    reference: 0, limit_up: 0, limit_down: 0, ...extra }) as unknown as ContractInfo;
const STOCK_FUT = [{ min: 0, max: 10, tick: 0.01 }, { min: 10, max: 50, tick: 0.05 }, { min: 50, max: 100, tick: 0.1 }, { min: 100, max: 500, tick: 0.5 }, { min: 500, max: 2500, tick: 1 }, { min: 2500, max: null, tick: 5 }];

/** 買一到買五、賣一到賣五的價格與文字；extra＝最長的價格比六個字多幾個字 */
const CASES: { name: string; contract: ContractInfo; bids: number[]; asks: number[]; bidTexts: string[]; askTexts: string[]; spread: string; extra: number }[] = [
    { name: '匯率期貨 0.0001', contract: of('FUT', 'XEFR1', { tick: 0.0001 }), spread: '0.0001', extra: 0,
        bids: [1.0821, 1.082, 1.0819, 1.0818, 1.0817], asks: [1.0822, 1.0823, 1.0824, 1.0825, 1.0826],
        bidTexts: ['1.0821', '1.0820', '1.0819', '1.0818', '1.0817'], askTexts: ['1.0822', '1.0823', '1.0824', '1.0825', '1.0826'] },
    { name: '電子期 0.05', contract: of('FUT', 'EXFR1', { tick: 0.05 }), spread: '0.05', extra: 2,
        bids: [1205.4, 1205.35, 1205.3, 1205.25, 1205.2], asks: [1205.45, 1205.5, 1205.55, 1205.6, 1205.65],
        bidTexts: ['1,205.40', '1,205.35', '1,205.30', '1,205.25', '1,205.20'], askTexts: ['1,205.45', '1,205.50', '1,205.55', '1,205.60', '1,205.65'] },
    { name: '金融期 0.2', contract: of('FUT', 'FXFR1', { tick: 0.2 }), spread: '0.2', extra: 1,
        bids: [2101, 2100.8, 2100.6, 2100.4, 2100.2], asks: [2101.2, 2101.4, 2101.6, 2101.8, 2102],
        bidTexts: ['2,101.0', '2,100.8', '2,100.6', '2,100.4', '2,100.2'], askTexts: ['2,101.2', '2,101.4', '2,101.6', '2,101.8', '2,102.0'] },
    { name: '台指期 1', contract: of('FUT', 'TXFR1', { tick: 1 }), spread: '1', extra: 0,
        bids: [23286, 23285, 23284, 23283, 23282], asks: [23287, 23288, 23289, 23290, 23291],
        bidTexts: ['23,286', '23,285', '23,284', '23,283', '23,282'], askTexts: ['23,287', '23,288', '23,289', '23,290', '23,291'] },
    { name: '個股期 0.01（低於 10 元）', contract: of('FUT', 'CHFR1', { tick: 0.01, tick_rule: 'stock_fut', underlying_kind: 'S' }), spread: '0.01', extra: 0,
        bids: [9.5, 9.49, 9.48, 9.47, 9.46], asks: [9.51, 9.52, 9.53, 9.54, 9.55],
        bidTexts: ['9.50', '9.49', '9.48', '9.47', '9.46'], askTexts: ['9.51', '9.52', '9.53', '9.54', '9.55'] },
    { name: '選擇權 1（低於 500）', contract: of('OPT', 'TXO23000A7', { tick: 1 }), spread: '1.00', extra: 0,
        bids: [123, 122, 121, 120, 119], asks: [124, 125, 126, 127, 128],
        bidTexts: ['123.00', '122.00', '121.00', '120.00', '119.00'], askTexts: ['124.00', '125.00', '126.00', '127.00', '128.00'] },
    { name: '個股低於 500', contract: of('STK', '2454', { exchange: 'TSE' }), spread: '0.50', extra: 0,
        bids: [369.5, 369, 368.5, 368, 367.5], asks: [370, 370.5, 371, 371.5, 372],
        bidTexts: ['369.50', '369.00', '368.50', '368.00', '367.50'], askTexts: ['370.00', '370.50', '371.00', '371.50', '372.00'] },
    { name: '個股高於 500', contract: of('STK', '2454', { exchange: 'TSE' }), spread: '1', extra: 0,
        bids: [612, 611, 610, 609, 608], asks: [613, 614, 615, 616, 617],
        bidTexts: ['612', '611', '610', '609', '608'], askTexts: ['613', '614', '615', '616', '617'] },
    { name: '美股未滿 1 美元', contract: of('STK', 'PENNY', { exchange: 'NASDAQ', region: 'US' }), spread: '0.0002', extra: 0,
        bids: [0.5123], asks: [0.5125], bidTexts: ['0.5123'], askTexts: ['0.5125'] },
    { name: '美股 1 美元以上', contract: of('STK', 'AAPL', { exchange: 'NASDAQ', region: 'US' }), spread: '0.07', extra: 0,
        bids: [612.5], asks: [612.57], bidTexts: ['612.50'], askTexts: ['612.57'] },
];

const roots: ReactTestRenderer[] = [];
const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
const byClass = (r: ReactTestRenderer, cls: string) => r.root.findAll(n => typeof n.type === 'string' && n.props.className === cls);
const mount = async (el: Parameters<typeof create>[0]) => {
    let r!: ReactTestRenderer;
    await act(async () => { r = create(el); });
    roots.push(r);
    return r;
};
const setBook = (bids: number[], asks: number[]) => { m.book = { source: 'stream', time: 't', bids: bids.map(price => ({ price, vol: 3 })), asks: asks.map(price => ({ price, vol: 2 })) }; };
const depth = async (contract: ContractInfo) => {
    const r = await mount(createElement(DepthLadder, { code: contract.code, contract }));
    return { r, bids: () => byClass(r, depthStyles.priceBid).map(text), asks: () => byClass(r, depthStyles.priceAsk).map(text), spread: () => text(byClass(r, depthStyles.spread)[0]!) };
};
/** 成交明細由上到下（新到舊）的價格 */
const tapePrices = (r: ReactTestRenderer) => byClass(r, tapeStyles.tapeRow).map(row => text(row.children[1] as ReactTestInstance));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    m.book = null; m.close = 0; m.ticks = []; m.picked = [];
    clearTickBands();
    setTickBands('stock_fut', STOCK_FUT);
});
afterEach(() => { for (const r of roots.splice(0)) act(() => r.unmount()); clearTickBands(); vi.unstubAllGlobals(); });

describe('價格的小數位照商品的跳動單位', () => {
    it.each(CASES)('$name：五檔的價格與價差，價格欄依最長的價格加寬', async ({ contract, bids, asks, bidTexts, askTexts, spread, extra }) => {
        setBook(bids, asks);
        const d = await depth(contract);
        expect(d.bids()).toEqual(bidTexts);
        expect(d.asks()).toEqual(askTexts);
        expect(d.spread()).toBe(`價差 ${spread}`);
        expect(byClass(d.r, depthStyles.grid)[0]!.props.style).toEqual({ '--depth-price-extra': String(extra) });
    });

    it.each(CASES)('$name：成交明細和五檔的文字相同', async ({ contract, bids, bidTexts }) => {
        m.ticks = [...bids].reverse();
        expect(tapePrices(await mount(createElement(TickTape, { contract })))).toEqual(bidTexts);
    });

    it.each(CASES)('$name：報價板和五檔的文字相同', async ({ contract, bids, bidTexts }) => {
        m.close = bids[0]!;
        const r = await mount(createElement(QuoteBoard, { contract }));
        expect(r.root.findAll(n => typeof n.type === 'string' && text(n) === bidTexts[0]).length).toBeGreaterThan(0);
    });

    it('成交明細寬度不夠時縮的是時間：滑過看得到完整的時間', async () => {
        m.ticks = [1.0821];
        const r = await mount(createElement(TickTape, { contract: CASES[0]!.contract }));
        const time = byClass(r, tapeStyles.tapeRow)[0]!.children[0] as ReactTestInstance;
        expect(time.props).toMatchObject({ className: tapeStyles.timeCell, title: '10:00:00.000000' });
        expect(text(time)).toBe('10:00:00.000000');
    });

    it('五檔、成交明細在級距表到了以後重畫（盤後沒有新行情也會更新）', async () => {
        const contract = of('FUT', 'ZZCR1', { tick: 0.5, tick_rule: 'late' });
        setBook([1.0821], [1.0822]);
        m.ticks = [1.0821];
        const d = await depth(contract);
        const tape = await mount(createElement(TickTape, { contract }));
        expect(d.bids()[0]).toBe('1.08');
        expect(tapePrices(tape)).toEqual(['1.08']);
        await act(async () => { setTickBands('late', [{ min: 0, max: null, tick: 0.0001 }]); });
        expect([d.bids()[0], d.asks()[0], d.spread()]).toEqual(['1.0821', '1.0822', '價差 0.0001']);
        expect(tapePrices(tape)).toEqual(['1.0821']);
    });

    it('組合單的負價、價差和原本相同', async () => {
        const contract = comboContractInfo({ code: 'TXFA7/B7', legs: [], combo_type: 'TimeSpread' } as unknown as Parameters<typeof comboContractInfo>[0], 'TXFA7/B7');
        setBook([-12, -13, -14, -15, -16], [-10, -9, -8, -0.5, 0]);
        const d = await depth(contract);
        expect(d.bids()).toEqual(['-12.00', '-13.00', '-14.00', '-15.00', '-16.00']);
        expect(d.asks()).toEqual(['-10.00', '-9.00', '-8.00', '-0.50', '0.00']);
        expect(d.spread()).toBe('價差 2.00');
        // 500 以上沒有跳動單位可查：有小數就照寫，不四捨五入
        setBook([-612.5], [-611]);
        const far = await depth(contract);
        expect([far.bids()[0], far.asks()[0], far.spread()]).toEqual([fmtPrice(-612.5), fmtPrice(-611), '價差 1.5']);
    });

    it('沒有合約時照 fmtPrice 的預設', async () => {
        setBook([369.5], [612]);
        const r = await mount(createElement(DepthLadder, { code: '2454' }));
        expect([...byClass(r, depthStyles.priceBid), ...byClass(r, depthStyles.priceAsk)].map(text).filter(Boolean)).toEqual(['369.50', '612']);
    });

    it('點五檔的價格：帶出去的是行情的數值，不是畫面文字', async () => {
        const { contract, bids, asks } = CASES[0]!;
        setBook(bids, asks);
        const flash: number[] = [];
        const r = await mount(createElement(DepthLadder, { code: contract.code, contract, onPickPrice: (p: number) => { flash.push(p); } }));
        for (const t of byClass(r, depthStyles.barTrack)) act(() => { t.props.onClick(); });
        const clicked = bids.flatMap((b, i) => [b, asks[i]!]);
        expect(flash).toEqual(clicked);
        expect(m.picked).toEqual(clicked.map(p => ['XEFR1', p]));
    });
});
