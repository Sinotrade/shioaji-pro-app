// 零股撿便宜排行榜：候選名單 → 照額度訂閱（零股五檔＋整股或股期 Tick）→ 讀行情暫存 → 兩個排行；換排行換訂閱；關掉面板全部退訂
import { createElement, useSyncExternalStore } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseBidAsk, SseTick } from '../lib/types/market';

type Q = { bidask?: SseBidAsk; tick?: SseTick };
const m = vi.hoisted(() => ({
    retained: [] as { code: string; type: string; odd: boolean; sec: string }[],
    released: [] as { code: string; type: string; odd: boolean; sec: string }[],
    aliases: [] as [string, string][],
    quotes: new Map<string, Q>(),
    marketData: 45,
    scan: ['2454', '1101'] as string[],
    /** 讀了幾次行情暫存（getQuote）、查了幾次訂閱數 */
    reads: 0,
    subChecks: 0,
    /** 讀不到：自選清單、成交值排行、個股期貨清單 */
    watchFails: false,
    scanFails: false,
    futuresFails: false,
    /** 換掉股票目錄的讀法（rows＝平常讀到的那一份）；null＝照常 */
    loadCatalog: null as null | ((rows: unknown[]) => Promise<unknown[]>),
}));
const MANY = Array.from({ length: 30 }, (_, i) => String(4101 + i));
// 商品目錄版本（行情第一次連上時會換版）：測試自己換
const ver = vi.hoisted(() => ({ version: 0, listeners: new Set<() => void>() }));

vi.mock('../lib/stream', () => ({
    getQuote: (code: string, odd?: boolean) => {
        m.reads++;
        return m.quotes.get(`${code}|${odd ? 'odd' : 'reg'}`);
    },
    registerCodeAlias: (actual: string, alias: string) => m.aliases.push([actual, alias]),
}));
vi.mock('../lib/product-catalog-version', () => ({
    getProductCatalogVersion: () => ver.version,
    useProductCatalogVersion: () =>
        useSyncExternalStore(
            (listener) => {
                ver.listeners.add(listener);
                return () => {
                    ver.listeners.delete(listener);
                };
            },
            () => ver.version,
            () => 0,
        ),
}));
vi.mock('../hooks/use-product-names-version', () => ({ useProductNamesVersion: () => '0:0' }));
vi.mock('../lib/quote-ownership', () => ({
    retainQuote: (c: { code: string; security_type: string }, type: string, opts?: { oddLot?: boolean }) => {
        const rec = { code: c.code, type, odd: !!opts?.oddLot, sec: c.security_type };
        m.retained.push(rec);
        return () => {
            m.released.push(rec);
        };
    },
}));
vi.mock('../lib/api', () => ({
    apiGet: () => {
        m.subChecks++;
        return Promise.resolve({ total: m.marketData, market_data: m.marketData, trade_accounts: 0, by_type: {}, partial: false, unavailable: false });
    },
}));
const offline = () => Promise.reject(new Error('offline'));
vi.mock('../lib/shioaji', () => ({
    fetchWatchlists: () =>
        m.watchFails ? offline() : Promise.resolve([{ id: 'w', name: '自選', contracts: [{ security_type: 'STK', exchange: 'OTC', code: '6488', region: 'TW' }] }]),
    fetchScanner: () => (m.scanFails ? offline() : Promise.resolve(m.scan.map((code) => ({ code })))),
    fetchFutures: () =>
        m.futuresFails
            ? offline()
            : Promise.resolve([
                  { code: 'CDFR1', target_code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000, name: '台積電期' },
                  { code: 'DHFR1', target_code: 'DHFL6', spec_kind: 'stock_fut', underlying_code: '2890', multiplier: 2000, name: '永豐金期' },
                  { code: 'DXFR1', target_code: 'DXFL6', spec_kind: 'stock_fut', underlying_code: '2317', multiplier: 2000, name: '鴻海期' },
              ]),
}));
vi.mock('../lib/stock-index', () => {
    const rows = [
        { code: '2330', name: '台積電', exchange: 'TSE', category: '' },
        { code: '0050', name: '元大台灣50', exchange: 'TSE', category: '', kind: 'ETF' },
        { code: '6488', name: '環球晶', exchange: 'OTC', category: '' },
        { code: '2454', name: '聯發科', exchange: 'TSE', category: '' },
        { code: '2317', name: '鴻海', exchange: 'TSE', category: '' },
        { code: '2890', name: '永豐金', exchange: 'TSE', category: '' },
        { code: '1101', name: '台泥', exchange: 'TSE', category: '' },
        ...Array.from({ length: 30 }, (_, i) => ({ code: String(4101 + i), name: `股${i}`, exchange: 'TSE', category: '' })),
    ];
    return { loadStockCatalog: () => (m.loadCatalog ? m.loadCatalog(rows) : Promise.resolve(rows)) };
});

const m2 = vi.hoisted(() => ({
    market: null as null | Record<string, { close: number | null; market_cap_twd: number | null; shares: number | null }>,
    marketFails: false,
}));
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/company-data', () => ({
    companyData: {
        getMarket: () =>
            m2.marketFails ? Promise.reject(new Error('offline')) : Promise.resolve({ data: { as_of: { twse: '2026-12-15' }, quotes: m2.market ?? {} }, meta: {} }),
    },
}));

import { __resetOddRankCache } from '../hooks/use-odd-rank-feed';
import { OddRankPanel } from './odd-rank';

let view: ReactTestRenderer | undefined;
const text = () => JSON.stringify(view!.toJSON());
const flush = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
};
const D = '2026-12-16';
const T = '11:00:00.000000';
const oddAsk = (code: string, price: string, vol: number, time = T) =>
    m.quotes.set(`${code}|odd`, { bidask: { code, date: D, time, bid_price: [], bid_volume: [], ask_price: [price], ask_volume: [vol], intraday_odd: true } });
const last = (code: string, close: string, time = T) =>
    m.quotes.set(`${code}|reg`, { tick: { code, date: D, time, open: close, high: close, low: close, close, volume: 2, total_volume: 100, tick_type: 1 } as SseTick });
const textOf = (n: ReactTestInstance): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
/** 排行的一列（表格的 tr，帶 data-code） */
const rows = () => view!.root.findAll((n) => n.type === 'tr' && typeof n.props['data-code'] === 'string');
const rowOf = (code: string) => rows().find((n) => n.props['data-code'] === code)!;
/** 表格下面固定顯示的範圍與風險提醒：直接寫在段落裡，後面才接「說明」 */
const footnote = () => view!.root.findAll((n) => n.type === 'p')[0]!.children.filter((x) => typeof x === 'string').join('').replace(/\u00a0/g, ' ').trim();
const heads = () => view!.root.findAll((n) => n.type === 'th').map(textOf);
const settingsButton = () => view!.root.findAll((n) => n.type === 'button' && String(n.props['aria-label'] ?? '').startsWith('排行設定'))[0]!;
/** 選項都在「排行設定」對話框裡 */
const openSettings = () => act(() => settingsButton().props.onClick());
function tab(label: string) {
    return view!.root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.children.includes(label))[0]!;
}
const codes = () => rows().map((r) => r.props['data-code']);
const cells = (code: string) => rowOf(code).findAll((n) => n.type === 'td').map(textOf);
const list = () => view!.root.findAllByType('tbody')[0]!;
/** 「重試」按鈕（表格裡的讀取錯誤、表格下面的讀不到提示） */
const retryButtons = () => view!.root.findAll((n) => n.type === 'button' && textOf(n) === '重試');
async function retry() {
    await act(async () => {
        retryButtons()[0]!.props.onClick();
        await flush();
    });
}
/** 視窗看得到／藏起來：node 沒有 document，換一個只有 visibilityState 與事件的 */
function stubPage() {
    let state: 'visible' | 'hidden' = 'visible';
    const listeners = new Set<() => void>();
    vi.stubGlobal('document', {
        get visibilityState() {
            return state;
        },
        get hidden() {
            return state === 'hidden';
        },
        addEventListener: (type: string, fn: () => void) => {
            if (type === 'visibilitychange') listeners.add(fn);
        },
        removeEventListener: (type: string, fn: () => void) => {
            if (type === 'visibilitychange') listeners.delete(fn);
        },
    });
    const set = (next: 'visible' | 'hidden') => {
        state = next;
        for (const fn of [...listeners]) fn();
    };
    return { hide: () => set('hidden'), show: () => set('visible') };
}
/** 目前還訂著的（訂了沒退的） */
function held() {
    const live = new Map<string, number>();
    const key = (r: { code: string; type: string; odd: boolean }) => `${r.code}:${r.type}:${r.odd}`;
    for (const r of m.retained) live.set(key(r), (live.get(key(r)) ?? 0) + 1);
    for (const r of m.released) live.set(key(r), (live.get(key(r)) ?? 0) - 1);
    return [...live].filter(([, n]) => n > 0).map(([k]) => k);
}
async function mount(onPick: (c: string) => void = () => undefined) {
    await act(async () => {
        view = create(createElement(OddRankPanel, { onPick }));
        await flush();
    });
}
async function tickSecond() {
    await act(async () => {
        vi.advanceTimersByTime(1000);
        await flush();
    });
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // 測試環境（node）沒有 localStorage：用記憶體版的，記設定的那幾個值看得到
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, String(v)),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T03:00:05Z')); // 台北 11:00:05
    m.retained = [];
    m.released = [];
    m.aliases = [];
    m.quotes = new Map();
    m.marketData = 45;
    m.scan = ['2454', '1101'];
    m.reads = 0;
    m.subChecks = 0;
    m.watchFails = false;
    m.scanFails = false;
    m.futuresFails = false;
    m.loadCatalog = null;
    ver.version = 0;
    ver.listeners.clear();
    __resetOddRankCache();
    m2.market = null;
    m2.marketFails = false;
    try {
        localStorage.clear(); // 上一個測試選的排行、檔數不要帶過來
    } catch {
        /* 測試環境沒有 localStorage */
    }
});
afterEach(() => {
    act(() => view?.unmount());
    view = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('零股撿便宜排行榜', () => {
    it('零股比整股便宜：候選照順序訂零股五檔＋整股 Tick；便宜的列出來（整股現價、折價）；點一列換商品；關掉全部退訂', async () => {
        const picked: string[] = [];
        await mount((c) => picked.push(c));
        // 自選 6488 → 熱門 0050、2330、2454、2317、2890 → 排行 1101
        expect(m.retained.filter((r) => r.odd && r.type === 'BidAsk').map((r) => r.code)).toEqual(['6488', '0050', '2330', '2454', '2317', '2890', '1101']);
        expect(m.retained.filter((r) => !r.odd && r.type === 'Tick').map((r) => r.code)).toEqual(['6488', '0050', '2330', '2454', '2317', '2890', '1101']);
        expect(text()).toContain('等待零股行情');

        // 設計稿那四檔＋聯發科（零股比較貴，不列）
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        oddAsk('0050', '203.8', 1850);
        last('0050', '204.5');
        oddAsk('2890', '36.7', 3200);
        last('2890', '36.85');
        oddAsk('2317', '227', 680);
        last('2317', '228');
        oddAsk('2454', '1505', 50);
        last('2454', '1500');
        await tickSecond();
        const t = text();
        for (const s of ['比整股便宜', '股期正價差']) expect(t).toContain(s);
        // 只有三欄：委賣價、委賣量點個股看，不放在排行裡
        expect(heads()).toEqual(['標的', '整股現價', '折價']);
        expect(rowOf('2330').findAll((n) => n.type === 'td').map(textOf)).toEqual(['台積電2330', '2,130', '0.47%']);
        // 範圍與風險提醒：下面固定寫著，完整原文在「說明」
        expect(footnote()).toBe('只排自選、熱門、成交值共 7 檔，不是全市場。盤中零股每 5 秒撮合一次，看到的價差不一定成交得到，折價也還沒扣手續費。');
        expect(t).toContain('盤中零股每 5 秒集合競價、整股逐筆撮合，存在時間差與手續費成本；掛賣的股數可能很少，想買的量不一定都買得到。');
        // 便宜越多越前面：2330 −0.47%、2317 −0.44%、2890 −0.41%、0050 −0.34%；聯發科不列
        const order = ['2330', '2317', '2890', '0050'].map((c) => t.indexOf(`"${c}"`));
        expect(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1]!))).toBe(true);
        expect(t).not.toContain('"2454"');

        act(() => rowOf('2890').props.onClick());
        expect(picked).toEqual(['2890']);
        expect(rowOf('2890').props['aria-selected']).toBe(true);

        act(() => view!.unmount());
        view = undefined;
        expect(m.released.length).toBe(m.retained.length);
    });

    it('股期與零股正價差：只訂有個股期貨的（股期近月掛別名、訂 Tick）；股期比零股委賣高的才列；切回便宜排行時股期退訂、整股訂回來', async () => {
        await mount();
        await act(async () => {
            tab('股期正價差').props.onClick();
            await flush();
        });
        expect(held().sort()).toEqual(
            ['2330:BidAsk:true', '2317:BidAsk:true', '2890:BidAsk:true', 'CDFR1:Tick:false', 'DXFR1:Tick:false', 'DHFR1:Tick:false'].sort(),
        );
        expect(m.retained.filter((r) => r.sec === 'FUT').map((r) => r.code)).toEqual(['CDFR1', 'DXFR1', 'DHFR1']);
        expect(m.aliases).toEqual([
            ['CDFL6', 'CDFR1'],
            ['DXFL6', 'DXFR1'],
            ['DHFL6', 'DHFR1'],
        ]);

        oddAsk('2330', '2120', 420);
        oddAsk('2890', '36.7', 3200);
        oddAsk('2317', '227', 680);
        last('CDFR1', '2135');
        last('DHFR1', '36.95');
        last('DXFR1', '226'); // 股期比零股便宜：不列
        await tickSecond();
        const t = text();
        expect(heads()).toEqual(['標的', '股期現價', '正價差']);
        expect(footnote()).toBe('只排熱門共 3 檔，不是全市場。個股期貨有到期日、保證金與槓桿，正價差不代表零股比較划算。');
        expect(t).toContain(
            '個股期貨是期貨合約（有到期日、保證金與槓桿），價格含持有成本，正價差不代表零股一定比較划算；盤中零股每 5 秒集合競價，存在時間差與手續費成本；掛賣的股數可能很少，想買的量不一定都買得到。',
        );
        expect(t).toContain('"0.71%"');
        expect(t).toContain('"0.68%"');
        expect(t.indexOf('"2330"')).toBeLessThan(t.indexOf('"2890"'));
        expect(t).not.toContain('"2317"');

        await act(async () => {
            tab('比整股便宜').props.onClick();
            await flush();
        });
        expect(held().filter((k) => k.startsWith('CD') || k.startsWith('DH') || k.startsWith('DX'))).toEqual([]);
        expect(held().filter((k) => k.endsWith(':Tick:false'))).toHaveLength(7);
    });

    it('前幾名：每榜列幾檔，也決定最多訂閱幾檔（檔數 × 4，一檔兩個）', async () => {
        m.scan = MANY;
        await mount();
        openSettings();
        const select = () => view!.root.findAll((n) => n.type === 'select' && n.props.id === 'oddrank-top')[0]!;
        // 預設前 20 名 → 最多 80 個＝40 檔；候選只有 36 檔（自選 1＋熱門 5＋排行 30）：全部訂（零股 36＋整股 36）
        expect(select().props.value).toBe(20);
        expect(select().findAllByType('option').map((o) => o.props.value)).toEqual([5, 10, 15, 20, 30, 50]);
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(36);
        expect(held().filter((k) => k.endsWith(':Tick:false'))).toHaveLength(36);

        // 前 5 名 → 最多 20 個＝10 檔（多的退訂）
        await act(async () => {
            select().props.onChange({ target: { value: '5' } });
            await flush();
        });
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(10);
        expect(held().filter((k) => k.endsWith(':Tick:false'))).toHaveLength(10);

        // 有委賣的 8 檔都比整股便宜：每榜只列 5 檔
        for (const c of ['6488', '0050', '2330', '2454', '2317', '2890', '1101', '4101']) {
            oddAsk(c, '99', 100);
            last(c, '100');
        }
        await tickSecond();
        expect(rows()).toHaveLength(5);

        // 前 50 名 → 最多 160 個，但別人用剩 135 個 → 67 檔：候選 36 檔全部訂回來
        await act(async () => {
            select().props.onChange({ target: { value: '50' } });
            await flush();
        });
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(36);
        expect(held().filter((k) => k.endsWith(':Tick:false'))).toHaveLength(36);
    });

    it('點個股只換主畫面的商品：點名稱（鍵盤用的按鈕）也一樣，不會換兩次；面板沒有下單區，每一列只有這一個按鈕', async () => {
        const picked: string[] = [];
        await mount((c) => picked.push(c));
        expect(view!.root.findAll((n) => n.type === 'aside')).toHaveLength(0);
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond();
        const buttons = rowOf('2330').findAll((n) => n.type === 'button');
        expect(buttons.map((b) => b.props['aria-label'])).toEqual(['2330 台積電：換主畫面的商品']);
        let stopped = 0;
        act(() => buttons[0]!.props.onClick({ stopPropagation: () => stopped++ }));
        expect(stopped).toBe(1);
        expect(picked).toEqual(['2330']);
    });

    it('時間：盤中寫到秒；收盤後寫「已收盤」和最後一筆是幾點，隔天寫日期', async () => {
        await mount();
        expect(text()).toContain('"—"');
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond();
        expect(text()).toContain('"11:00:00"');
        const at = async (iso: string) => {
            vi.setSystemTime(new Date(iso));
            await act(async () => {
                vi.advanceTimersByTime(15_000);
                await flush();
            });
        };
        await at('2026-12-16T06:00:00Z'); // 台北 14:00
        expect(text()).toContain('"已收盤 11:00"');
        await at('2026-12-17T06:00:00Z');
        expect(text()).toContain('"已收盤 12/16"');
    });

    it('滑鼠停在列表上時排序暫停：欄名的箭頭換成暫停，順序不動；離開才重排', async () => {
        await mount();
        oddAsk('2330', '2120', 420); // 0.47%
        last('2330', '2130');
        oddAsk('2317', '227', 680); // 0.44%
        last('2317', '228');
        await tickSecond();
        const codes = () => rows().map((r) => r.props['data-code']);
        const paused = () => view!.root.findAll((n) => typeof n.type === 'string' && n.props['aria-label'] === '排序暫停').length > 0;
        const list = () => view!.root.findAllByType('tbody')[0]!;
        expect(codes()).toEqual(['2330', '2317']);
        expect(paused()).toBe(false);

        act(() => list().props.onMouseEnter());
        expect(paused()).toBe(true);
        oddAsk('2317', '226', 680); // 0.88%，本來該排第一
        await tickSecond();
        expect(codes()).toEqual(['2330', '2317']);

        act(() => list().props.onMouseLeave());
        expect(paused()).toBe(false);
        expect(codes()).toEqual(['2317', '2330']);
    });

    it('範圍：寫出這次排的是自選＋熱門＋成交值共幾檔；熱門名單可以自己改（存起來，候選照新名單重排）', async () => {
        await mount();
        openSettings();
        const t = text();
        // 自選 6488 → 熱門 0050、2330、2454、2317、2890 → 排行 1101
        expect(t).toContain('自選 1＋熱門 5＋成交值 1');
        expect(footnote()).toContain('只排自選、熱門、成交值共 7 檔，不是全市場。');
        expect(t).toContain('熱門名單 60 檔（預設）');
        expect(settingsButton().props['aria-label']).toBe('排行設定');
        const area = view!.root.findAll((n) => n.type === 'textarea' && n.props.id === 'oddrank-hot')[0]!;
        act(() => area.props.onChange({ target: { value: '2330、1101, abc 2330' } }));
        expect(text()).toContain('2 檔（最多 150）');
        const save = view!.root.findAll((n) => n.type === 'button' && n.children.includes('套用'))[0]!;
        await act(async () => {
            save.props.onClick();
            await flush();
        });
        expect(localStorage.getItem('sj-oddrank-hot')).toBe('["2330","1101"]');
        // 自選 6488 → 熱門 2330、1101 → 排行 2454
        expect(text()).toContain('自選 1＋熱門 2＋成交值 1');
        expect(text()).toContain('熱門名單 2 檔（改過）');
        // 不用打開設定也知道改過；「已套用」1.4 秒後換回「套用」
        expect(settingsButton().props['aria-label']).toBe('排行設定・熱門名單改過');
        expect(text()).toContain('已套用');
        await act(async () => {
            vi.advanceTimersByTime(1400);
            await flush();
        });
        expect(text()).not.toContain('已套用');
        expect(held().filter((k) => k.endsWith(':BidAsk:true')).sort()).toEqual(['1101:BidAsk:true', '2330:BidAsk:true', '2454:BidAsk:true', '6488:BidAsk:true']);
    });

    it('買零賣整：預設收起來，在設定打開才多一欄（記住）；跟整零價差同一套手續費與證交稅，費用吃掉折價時寫「賠」，說明寫出用的費用', async () => {
        await mount();
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond();
        openSettings();
        const netSwitch = () => view!.root.findAll((n) => n.type === 'button' && n.props['aria-label'] === '顯示買零賣整');
        expect(heads()).not.toContain('買零賣整');
        expect(rowOf('2330').findAll((n) => n.type === 'td').map(textOf)).not.toContain('賠 0.11%');
        expect(netSwitch()[0]!.props['aria-checked']).toBe(false);

        act(() => netSwitch()[0]!.props.onClick());
        expect(localStorage.getItem('sj-oddrank-net')).toBe('1');
        const t = text();
        expect(heads()).toContain('買零賣整');
        // 零股 2120 買 1,000 股（999＋1 兩筆）手續費 3,021、整股 2130 賣 1 張手續費 3,035＋證交稅 6,390：每股 −2.446 元 → 賠 0.11%
        expect(rowOf('2330').findAll((n) => n.type === 'td').map(textOf)).toContain('賠 0.11%');
        expect(t).toContain('扣兩邊手續費與賣出證交稅後，賺或賠幾 %');
        expect(t).toContain('目前手續費沒有打折、每筆最低整股 20 元與零股 1 元、證交稅照商品');

        // 股期排行沒有這一欄，也不放開關
        await act(async () => {
            tab('股期正價差').props.onClick();
            await flush();
        });
        expect(heads()).not.toContain('買零賣整');
        expect(netSwitch()).toHaveLength(0);
        await act(async () => {
            tab('比整股便宜').props.onClick();
            await flush();
        });

        // 關掉面板再打開還記得；關掉開關就收起來
        act(() => view!.unmount());
        await mount();
        expect(heads()).toContain('買零賣整');
        openSettings();
        act(() => netSwitch()[0]!.props.onClick());
        expect(localStorage.getItem('sj-oddrank-net')).toBe('0');
        expect(heads()).not.toContain('買零賣整');
    });

    it('市值：只訂市值夠的股票（ETF 不篩、查不到市值的股票不列）；讀不到市值先不篩', async () => {
        localStorage.setItem('sj-oddrank-capmin', '3000');
        m2.market = {
            '2330': { close: 2130, market_cap_twd: 55_000_000_000_000, shares: null },
            '2454': { close: 1500, market_cap_twd: null, shares: 1_600_000_000 },
            '2317': { close: 228, market_cap_twd: 3_100_000_000_000, shares: null },
            '2890': { close: 36.85, market_cap_twd: 470_000_000_000, shares: null },
            '6488': { close: 450, market_cap_twd: 200_000_000_000, shares: null },
        };
        await mount();
        // 6488（2,000 億）不夠、1101 查不到：不訂；0050 是 ETF 不篩
        expect(held().filter((k) => k.endsWith(':BidAsk:true')).sort()).toEqual(['0050:BidAsk:true', '2317:BidAsk:true', '2330:BidAsk:true', '2454:BidAsk:true', '2890:BidAsk:true']);
        expect(text()).toContain('留');
        // 有篩的時候，表格下面一直看得到門檻
        expect(footnote()).toContain('只排熱門（市值 ≥ 3000 億）共 5 檔，不是全市場。');
        openSettings();
        const cap = view!.root.findAll((n) => n.type === 'input' && n.props.id === 'oddrank-capmin')[0]!;
        expect(cap.props.value).toBe('3000');

        // 清掉門檻＝不篩：7 檔都訂回來
        act(() => cap.props.onChange({ target: { value: '' } }));
        await act(async () => {
            view!.root.findAll((n) => n.type === 'input' && n.props.id === 'oddrank-capmin')[0]!.props.onBlur();
            await flush();
        });
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(7);
        expect(localStorage.getItem('sj-oddrank-capmin')).toBe('0');
    });

    it('市值資料讀不到：先不篩，畫面寫出來', async () => {
        localStorage.setItem('sj-oddrank-capmin', '500');
        m2.marketFails = true;
        await mount();
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(7);
        expect(footnote()).toContain('只排自選、熱門、成交值（市值讀不到，先不篩）共 7 檔，不是全市場。');
    });

    it('更新頻率：選每 5 秒，新行情 5 秒後才重排；選項從「一有就更新」到每 30 秒', async () => {
        localStorage.setItem('sj-oddrank-refresh', '5');
        await mount();
        openSettings();
        const select = view!.root.findAll((n) => n.type === 'select' && n.props.id === 'oddrank-refresh')[0]!;
        expect(select.props.value).toBe(5);
        expect(select.findAllByType('option').map((o) => o.children.join(''))).toEqual(['一有就更新', '每 2 秒', '每 3 秒', '每 5 秒', '每 10 秒', '每 30 秒']);
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond();
        expect(text()).not.toContain('"0.47%"');
        for (let i = 0; i < 4; i++) await tickSecond();
        expect(text()).toContain('"0.47%"');

        await act(async () => {
            select.props.onChange({ target: { value: '1' } });
            await flush();
        });
        expect(localStorage.getItem('sj-oddrank-refresh')).toBe('1');
    });
});

// 12-25 review：合併前要修的 5 項＋建議的 1 項
describe('零股撿便宜排行榜：舊價格、視窗隱藏、讀取失敗、暫停時的列、股票目錄、等待股期成交', () => {
    it('舊價格：整股還在成交、零股委賣停在 1 分鐘前的不排（面板不顯示委賣價，排上去看不出來）', async () => {
        await mount();
        oddAsk('2330', '2120', 420, '10:58:59'); // 比最新一筆早 61 秒
        last('2330', '2130');
        oddAsk('2317', '227', 680);
        last('2317', '228');
        await tickSecond();
        expect(codes()).toEqual(['2317']);
        // 說明寫出兩邊的時間門檻
        expect(text()).toContain('整股 60 秒內要有成交，零股委賣要是 60 秒內的');
    });

    it('舊價格：整條行情停住（電腦時間超過 1 分鐘沒有新的一筆，行情自己的時間也停著）時排行先不列、寫出最後一筆的時間；新行情進來就恢復', async () => {
        await mount();
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond(); // 台北 11:00:06 看到 11:00:00 的行情
        expect(codes()).toEqual(['2330']);
        await act(async () => {
            vi.advanceTimersByTime(60_000); // 11:01:06：剛好 60 秒，還不算
            await flush();
        });
        expect(codes()).toEqual(['2330']);
        await tickSecond(); // 11:01:07：超過 60 秒
        expect(codes()).toEqual([]);
        expect(text()).toContain('行情超過 1 分鐘沒有更新（最後一筆 11:00:00），先不排；有新行情會自動重排。');
        const alert = view!.root.findAll((n) => n.props.role === 'alert');
        expect(alert.map(textOf).join('')).toContain('行情超過 1 分鐘沒有更新');

        oddAsk('2330', '2120', 420, '11:01:07');
        last('2330', '2130', '11:01:07');
        await tickSecond();
        expect(codes()).toEqual(['2330']);
        expect(text()).not.toContain('行情超過');
    });

    it('舊價格：盤中暫存裡只有前一天的行情（隔夜開著）時不排，等今天的行情', async () => {
        await mount();
        m.quotes.set('2330|odd', { bidask: { code: '2330', date: '2026-12-15', time: '13:30:00.000000', bid_price: [], bid_volume: [], ask_price: ['2120'], ask_volume: [420], intraday_odd: true } });
        m.quotes.set('2330|reg', { tick: { code: '2330', date: '2026-12-15', time: '13:30:00.000000', open: '2130', high: '2130', low: '2130', close: '2130', volume: 2, total_volume: 100, tick_type: 1 } as SseTick });
        await tickSecond();
        expect(codes()).toEqual([]);
        expect(text()).toContain('已訂閱 7 檔，等待今天的零股行情…');
    });

    it('視窗藏起來時不讀行情、不查訂閱數（UX-PERF-1）：訂閱留著；回到前景馬上照新行情重排、補查一次訂閱數', async () => {
        const page = stubPage();
        await mount();
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond();
        expect(codes()).toEqual(['2330']);
        const subs = held().sort();
        act(() => page.hide());
        const reads = m.reads;
        const checks = m.subChecks;
        await act(async () => {
            vi.advanceTimersByTime(60_000);
            await flush();
        });
        expect(m.reads).toBe(reads);
        expect(m.subChecks).toBe(checks);
        expect(held().sort()).toEqual(subs);

        // 藏起來的時候行情照樣進來（訂閱沒退）
        oddAsk('2330', '2110', 420, '11:01:05');
        last('2330', '2130', '11:01:05');
        await act(async () => {
            page.show();
            await flush();
        });
        expect(m.reads).toBeGreaterThan(reads);
        expect(m.subChecks).toBe(checks + 1);
        expect(cells('2330')).toEqual(['台積電2330', '2,130', '0.94%']);
    });

    it('讀不到個股期貨清單：股期排行寫「個股期貨清單讀不到」、給重試（不是「沒有個股期貨的股票」）；便宜排行不受影響；重試讀到就訂股期', async () => {
        m.futuresFails = true;
        await mount();
        expect(text()).not.toContain('讀不到');
        await act(async () => {
            tab('股期正價差').props.onClick();
            await flush();
        });
        expect(text()).toContain('個股期貨清單讀不到，排不出股期正價差。');
        expect(text()).not.toContain('候選名單裡沒有個股期貨的股票');
        expect(retryButtons()).toHaveLength(1);

        m.futuresFails = false;
        await retry();
        expect(text()).not.toContain('讀不到');
        expect(held().filter((k) => k.endsWith(':Tick:false')).sort()).toEqual(['CDFR1:Tick:false', 'DHFR1:Tick:false', 'DXFR1:Tick:false']);
    });

    it('讀不到自選清單、成交值排行：照樣排熱門名單，表格下面寫哪一份讀不到、給重試；重試讀到的就補進來', async () => {
        m.watchFails = true;
        m.scanFails = true;
        await mount();
        expect(held().filter((k) => k.endsWith(':BidAsk:true')).sort()).toEqual(['0050:BidAsk:true', '2317:BidAsk:true', '2330:BidAsk:true', '2454:BidAsk:true', '2890:BidAsk:true']);
        expect(text()).toContain('自選清單、成交值排行讀不到，這次只排熱門名單。');
        expect(footnote()).toContain('只排熱門共 5 檔，不是全市場。');

        m.watchFails = false;
        await retry();
        expect(text()).toContain('成交值排行讀不到，這次沒排成交值前 200 名。');
        expect(held()).toContain('6488:BidAsk:true');

        m.scanFails = false;
        await retry();
        expect(text()).not.toContain('讀不到');
        expect(retryButtons()).toHaveLength(0);
        expect(held()).toContain('1101:BidAsk:true');
    });

    it('讀不到股票目錄：寫「股票目錄讀不到」、給重試，不當成空的排行；重試讀到就照常訂閱', async () => {
        m.loadCatalog = () => Promise.reject(new Error('offline'));
        await mount();
        expect(text()).toContain('股票目錄讀不到，排不出候選名單。');
        expect(text()).not.toContain('等待零股行情');
        expect(held()).toEqual([]);

        m.loadCatalog = null;
        await retry();
        expect(text()).not.toContain('股票目錄讀不到');
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(7);
    });

    it('滑鼠停在列表上：不再便宜的那一列留在原位、折價寫「—」，點下去換的還是那一檔；移開才拿掉', async () => {
        const picked: string[] = [];
        await mount((c) => picked.push(c));
        oddAsk('2330', '2120', 420); // 0.47%
        last('2330', '2130');
        oddAsk('2317', '227', 680); // 0.44%
        last('2317', '228');
        await tickSecond();
        act(() => list().props.onMouseEnter());
        oddAsk('2330', '2140', 420); // 零股比整股貴了：不在排行裡
        await tickSecond();
        expect(codes()).toEqual(['2330', '2317']);
        expect(cells('2330')).toEqual(['台積電2330', '2,130', '—']);
        expect(cells('2317')).toEqual(['鴻海2317', '228.0', '0.44%']);
        act(() => rowOf('2330').props.onClick());
        expect(picked).toEqual(['2330']);

        act(() => list().props.onMouseLeave());
        expect(codes()).toEqual(['2317']);
    });

    it('開程式時股票目錄換版（行情第一次連上）：換版前還在讀的那一次丟掉、照新版重讀，不顯示讀取失敗（useStockCatalog）', async () => {
        let first: ((e: Error) => void) | undefined;
        m.loadCatalog = (rows) =>
            first
                ? Promise.resolve(rows)
                : new Promise<unknown[]>((_, reject) => {
                      first = reject;
                  });
        await mount();
        expect(text()).toContain('挑選零股名單…');
        // 目錄換版：照新版重讀；舊的那一次之後才失敗（stock-index：股票目錄載入期間伺服器已切換）
        await act(async () => {
            ver.version += 1;
            for (const listener of [...ver.listeners]) listener();
            await flush();
        });
        await act(async () => {
            first!(new Error('股票目錄載入期間伺服器已切換'));
            await flush();
        });
        expect(text()).not.toContain('讀不到');
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(7);
    });

    it('切到股期排行時，股期第一筆成交還沒到：寫等待中，不是「目前沒有」；成交到了才排', async () => {
        await mount();
        oddAsk('2330', '2120', 420);
        oddAsk('2890', '36.7', 3200);
        last('2330', '2130');
        await tickSecond();
        await act(async () => {
            tab('股期正價差').props.onClick();
            await flush();
        });
        await tickSecond();
        expect(text()).toContain('已訂閱 3 檔股期，等待股期成交…');
        expect(text()).not.toContain('目前沒有股期比零股貴');

        last('CDFR1', '2135');
        await tickSecond();
        expect(codes()).toEqual(['2330']);
    });
});
