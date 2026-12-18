// 零股撿便宜排行榜：候選名單 → 照額度訂閱（零股五檔＋整股或股期 Tick）→ 讀行情暫存 → 兩個排行；換排行換訂閱；關掉面板全部退訂
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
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
}));
const MANY = Array.from({ length: 30 }, (_, i) => String(4101 + i));

vi.mock('../lib/stream', () => ({
    getQuote: (code: string, odd?: boolean) => m.quotes.get(`${code}|${odd ? 'odd' : 'reg'}`),
    registerCodeAlias: (actual: string, alias: string) => m.aliases.push([actual, alias]),
}));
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
    apiGet: () => Promise.resolve({ total: m.marketData, market_data: m.marketData, trade_accounts: 0, by_type: {}, partial: false, unavailable: false }),
}));
vi.mock('../lib/shioaji', () => ({
    fetchWatchlists: () => Promise.resolve([{ id: 'w', name: '自選', contracts: [{ security_type: 'STK', exchange: 'OTC', code: '6488', region: 'TW' }] }]),
    fetchScanner: () => Promise.resolve(m.scan.map((code) => ({ code }))),
    fetchFutures: () =>
        Promise.resolve([
            { code: 'CDFR1', target_code: 'CDFL6', spec_kind: 'stock_fut', underlying_code: '2330', multiplier: 2000, name: '台積電期' },
            { code: 'DHFR1', target_code: 'DHFL6', spec_kind: 'stock_fut', underlying_code: '2890', multiplier: 2000, name: '永豐金期' },
            { code: 'DXFR1', target_code: 'DXFL6', spec_kind: 'stock_fut', underlying_code: '2317', multiplier: 2000, name: '鴻海期' },
        ]),
}));
vi.mock('../lib/stock-index', () => ({
    loadStockCatalog: () =>
        Promise.resolve([
            { code: '2330', name: '台積電', exchange: 'TSE', category: '' },
            { code: '0050', name: '元大台灣50', exchange: 'TSE', category: '', kind: 'ETF' },
            { code: '6488', name: '環球晶', exchange: 'OTC', category: '' },
            { code: '2454', name: '聯發科', exchange: 'TSE', category: '' },
            { code: '2317', name: '鴻海', exchange: 'TSE', category: '' },
            { code: '2890', name: '永豐金', exchange: 'TSE', category: '' },
            { code: '1101', name: '台泥', exchange: 'TSE', category: '' },
            ...Array.from({ length: 30 }, (_, i) => ({ code: String(4101 + i), name: `股${i}`, exchange: 'TSE', category: '' })),
        ]),
}));

const m2 = vi.hoisted(() => ({
    forms: [] as { target: { code: string; name: string; exchange: string; ask: number | null; askVolume: number | null; nonce: number } | null }[],
    market: null as null | Record<string, { close: number | null; market_cap_twd: number | null; shares: number | null }>,
    marketFails: false,
}));
// 下單區另外測（odd-order-form.test.tsx）：這裡只看排行帶了什麼過去
vi.mock('./odd-order-form', () => ({
    OddOrderForm: (props: (typeof m2.forms)[number]) => {
        m2.forms.push(props);
        return null;
    },
}));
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
const oddAsk = (code: string, price: string, vol: number) => m.quotes.set(`${code}|odd`, { bidask: { code, date: D, time: T, bid_price: [], bid_volume: [], ask_price: [price], ask_volume: [vol], intraday_odd: true } });
const last = (code: string, close: string) =>
    m.quotes.set(`${code}|reg`, { tick: { code, date: D, time: T, open: close, high: close, low: close, close, volume: 2, total_volume: 100, tick_type: 1 } as SseTick });
function tab(label: string) {
    return view!.root.findAll((n) => n.type === 'button' && n.props.role === 'tab' && n.children.includes(label))[0]!;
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
    __resetOddRankCache();
    m2.forms = [];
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
    it('零股比整股便宜：候選照順序訂零股五檔＋整股 Tick；便宜的列出來（整股現價、零股委賣、折價幅度、委賣量）；點一列換商品；關掉全部退訂', async () => {
        const picked: string[] = [];
        await mount((c) => picked.push(c));
        // 自選 6488 → 熱門 0050、2330、2454、2317、2890 → 排行 1101
        expect(m.retained.filter((r) => r.odd && r.type === 'BidAsk').map((r) => r.code)).toEqual(['6488', '0050', '2330', '2454', '2317', '2890', '1101']);
        expect(m.retained.filter((r) => !r.odd && r.type === 'Tick').map((r) => r.code)).toEqual(['6488', '0050', '2330', '2454', '2317', '2890', '1101']);
        expect(text()).toContain('等待委賣');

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
        for (const s of ['點擊下方切換', '零股比整股便宜排行', '股期與零股正價差排行', '整股現價', '零股委賣', '折價幅度', '委賣量(股)', '合規防呆：盤中零股每 5 秒集合競價']) expect(t).toContain(s);
        expect(t).toContain('2,130');
        expect(t).toContain('2,120');
        expect(t).toContain('-0.47%');
        expect(t).toContain('3,200');
        // 便宜越多越前面：2330 −0.47%、2317 −0.44%、2890 −0.41%、0050 −0.34%；聯發科不列
        const order = ['2330', '2317', '2890', '0050'].map((c) => t.indexOf(`"${c}"`));
        expect(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1]!))).toBe(true);
        expect(t).not.toContain('"2454"');

        const row = view!.root.findAll((n) => n.type === 'div' && typeof n.props.onClick === 'function' && String(n.props.title ?? '').startsWith('2890'))[0]!;
        act(() => row.props.onClick());
        expect(picked).toEqual(['2890']);

        act(() => view!.unmount());
        view = undefined;
        expect(m.released.length).toBe(m.retained.length);
    });

    it('股期與零股正價差：只訂有個股期貨的（股期近月掛別名、訂 Tick）；股期比零股委賣高的才列；切回便宜排行時股期退訂、整股訂回來', async () => {
        await mount();
        await act(async () => {
            tab('股期與零股正價差排行').props.onClick();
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
        for (const s of ['股期現價', '正價差幅度', '個股期貨是期貨合約']) expect(t).toContain(s);
        expect(t).toContain('+0.71%');
        expect(t).toContain('+0.68%');
        expect(t.indexOf('"2330"')).toBeLessThan(t.indexOf('"2890"'));
        expect(t).not.toContain('"2317"');

        await act(async () => {
            tab('零股比整股便宜排行').props.onClick();
            await flush();
        });
        expect(held().filter((k) => k.startsWith('CD') || k.startsWith('DH') || k.startsWith('DX'))).toEqual([]);
        expect(held().filter((k) => k.endsWith(':Tick:false'))).toHaveLength(7);
    });

    it('前幾名：每榜列幾檔，也決定最多訂閱幾檔（檔數 × 4，一檔兩個）', async () => {
        m.scan = MANY;
        await mount();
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
        const rows = view!.root.findAll((n) => n.type === 'div' && typeof n.props.onClick === 'function' && /^\d{4} /.test(String(n.props.title ?? '')));
        expect(rows).toHaveLength(5);

        // 前 50 名 → 最多 160 個，但別人用剩 135 個 → 67 檔：候選 36 檔全部訂回來
        await act(async () => {
            select().props.onChange({ target: { value: '50' } });
            await flush();
        });
        expect(held().filter((k) => k.endsWith(':BidAsk:true'))).toHaveLength(36);
        expect(held().filter((k) => k.endsWith(':Tick:false'))).toHaveLength(36);
    });

    it('下單：每一列最右邊有「下單」，按了右邊的零股下單區換成那一檔（帶委賣價、委賣量），也會換商品；同一檔再按一次重新帶入', async () => {
        const picked: string[] = [];
        await mount((c) => picked.push(c));
        expect(text()).toContain('下單');
        expect(m2.forms.at(-1)!.target).toBeNull();
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond();
        const orderBtn = () => view!.root.findAll((n) => n.type === 'button' && String(n.props.title ?? '').startsWith('2330 台積電'))[0]!;
        let stopped = 0;
        act(() => orderBtn().props.onClick({ stopPropagation: () => stopped++ }));
        expect(stopped).toBe(1);
        expect(picked).toEqual(['2330']);
        expect(m2.forms.at(-1)!.target).toEqual({ code: '2330', name: '台積電', exchange: 'TSE', ask: 2120, askVolume: 420, nonce: 1 });
        act(() => orderBtn().props.onClick({ stopPropagation: () => stopped++ }));
        expect(m2.forms.at(-1)!.target!.nonce).toBe(2);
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
        expect(text()).toContain('市值讀不到，先不篩');
    });

    it('更新頻率：選每 5 秒，新行情 5 秒後才重排；選項從「一有就更新」到每 30 秒', async () => {
        localStorage.setItem('sj-oddrank-refresh', '5');
        await mount();
        const select = view!.root.findAll((n) => n.type === 'select' && n.props.id === 'oddrank-refresh')[0]!;
        expect(select.props.value).toBe(5);
        expect(select.findAllByType('option').map((o) => o.children.join(''))).toEqual(['一有就更新', '每 2 秒', '每 3 秒', '每 5 秒', '每 10 秒', '每 30 秒']);
        oddAsk('2330', '2120', 420);
        last('2330', '2130');
        await tickSecond();
        expect(text()).not.toContain('-0.47%');
        for (let i = 0; i < 4; i++) await tickSecond();
        expect(text()).toContain('-0.47%');

        await act(async () => {
            select.props.onChange({ target: { value: '1' } });
            await flush();
        });
        expect(localStorage.getItem('sj-oddrank-refresh')).toBe('1');
    });
});
