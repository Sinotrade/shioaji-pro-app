// src/lib/odd-rank.ts — 零股撿便宜排行榜（盤中零股）：候選名單、訂閱額度、兩個排行的算法。
// 這裡都是純函式；訂閱與讀行情在 hooks/use-odd-rank-feed.ts，畫面在 components/odd-rank.tsx。
//
// 兩個排行：
//   零股比整股便宜：零股委賣一（現在掛著最便宜的零股賣單）比整股最新成交價低多少
//                   折價幅度＝（零股委賣 − 整股現價）÷ 整股現價，負的才列，越負越前面
//   股期與零股正價差：個股期貨近月的最新成交價比零股委賣一高多少
//                   正價差幅度＝（股期現價 − 零股委賣）÷ 零股委賣，正的才列，越大越前面
// 資料只能靠逐檔訂閱：Shioaji 的快照（snapshots）和排行（scanner）都沒有零股參數，
// 零股五檔只能 subscribe(BidAsk, intraday_odd)，而一個連線最多 200 個訂閱，
// 所以只排得了有訂閱的幾十檔，畫面要寫清楚「依 N 檔」，不是全市場。

import { planLeg, type FeeSettings, type OddSpreadPrefs } from './odd-spread';
import { SHARES_PER_LOT } from './odd-lot';
import type { ContractBase, ContractInfo } from './types/contract';
import type { SseBidAsk, SseTick } from './types/market';
import { stockTaxRate } from './utils/contract-cost';

export type CheapTab = 'cheap' | 'futures';

export const CHEAP_TABS: { key: CheapTab; label: string; title: string }[] = [
    { key: 'cheap', label: '比整股便宜', title: '零股委賣一比整股最新成交價便宜的股票，便宜越多排越前面' },
    { key: 'futures', label: '股期正價差', title: '有個股期貨的股票：股期近月最新成交價比零股委賣一高（正價差），差越多排越前面' },
];

/** 一檔股票的零股委賣一（現在掛著最便宜的零股賣單）與那一檔的量（股） */
export interface OddAsk {
    price: number;
    volume: number;
    at: number;
    date: string;
}

/** 整股或個股期貨的最新一筆真成交 */
export interface LastTrade {
    close: number;
    at: number;
    date: string;
}

/** 整股最新成交要在市場時鐘 60 秒內，才拿來跟零股委賣比 */
export const FRESH_MS = 60_000;
/** 個股期貨成交比較少：5 分鐘內的成交才拿來比 */
export const FUT_FRESH_MS = 5 * 60_000;
/** 零股委賣一也要在市場時鐘 60 秒內更新過：面板不顯示委賣價，舊的委賣排上去看不出來 */
export const ODD_FRESH_MS = 60_000;

/** 'YYYY-MM-DD'（或 YYYY/MM/DD）＋'HH:MM:SS(.ffffff)'，台北時間 → epoch ms；格式不對回 NaN */
export function tickTimeMs(date: string | undefined, time: string | undefined): number {
    const d = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(date ?? '');
    const t = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?/.exec(time ?? '');
    if (!d || !t) return NaN;
    const ms = t[4] ? Math.floor(Number(t[4].padEnd(6, '0')) / 1000) : 0;
    return Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]) - 8, Number(t[2]), Number(t[3]), ms);
}

/** 交易日統一寫成 YYYY-MM-DD */
export function tradeDate(date: string | undefined): string {
    const d = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(date ?? '');
    return d ? `${d[1]}-${d[2]}-${d[3]}` : '';
}

/** 零股五檔 → 委賣一；試算（simtrade）、沒有賣單、欄位壞掉回 null */
export function oddAskFromBidAsk(b: SseBidAsk | undefined | null): OddAsk | null {
    if (!b || b.simtrade) return null;
    const price = Number(b.ask_price?.[0]);
    const volume = Number(b.ask_volume?.[0]);
    const at = tickTimeMs(b.date, b.time);
    if (!(price > 0) || !(volume > 0) || !Number.isFinite(at)) return null;
    return { price, volume, at, date: tradeDate(b.date) };
}

/** 整股或期貨的 tick → 最新成交；試撮、量 0、欄位壞掉回 null */
export function lastTradeFromTick(t: SseTick | undefined | null): LastTrade | null {
    if (!t || t.simtrade || !(t.volume > 0)) return null;
    const close = Number(t.close);
    const at = tickTimeMs(t.date, t.time);
    if (!(close > 0) || !Number.isFinite(at)) return null;
    return { close, at, date: tradeDate(t.date) };
}

// ---- 訂閱額度 ----

/** 跟 T 字一樣：網頁各面板、模組、Python 主機的行情訂閱合計壓在 180 以內（一個連線上限 200） */
export const ODD_SUB_TARGET = 180;
export const ODD_SUB_MIN = 20;
export const ODD_SUB_MAX = 160;
/** 每一檔要訂兩個：零股五檔＋整股 Tick（便宜排行）或股期 Tick（正價差排行） */
export const SUBS_PER_STOCK = 2;

/** 別人用掉 marketData − mine 個訂閱時，這個排行最多能訂幾個（ODD_SUB_MIN～ODD_SUB_MAX） */
export function oddBudgetFor(marketData: number, mine: number): number {
    const others = Math.max(0, marketData - mine);
    return Math.max(ODD_SUB_MIN, Math.min(ODD_SUB_MAX, ODD_SUB_TARGET - others));
}

/**
 * 每個排行列幾檔（使用者選）：也決定最多訂幾個行情＝檔數 × TOP_SUB_RATIO，
 * 夾在 ODD_SUB_MIN～ODD_SUB_MAX：5 檔→20、10→40、15→60、20→80、30→120、50→160。
 * 一檔訂兩個，所以候選股數＝訂閱數 ÷ 2（前 10 名→20 檔候選）。
 * 排行只排有訂閱的股票，所以檔數越少訂閱越少，排行涵蓋的範圍也越小（候選名單從前面取）。
 */
export const TOP_OPTIONS: readonly number[] = [5, 10, 15, 20, 30, 50];
export const TOP_DEFAULT = 20;
export const TOP_SUB_RATIO = 4;

/** 存著的值（字串或數字）不是選項之一就用預設 */
export function normTop(v: unknown): number {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return TOP_OPTIONS.includes(n) ? n : TOP_DEFAULT;
}

/** 每榜 top 檔時，這個排行最多訂幾個 */
export function subCapFor(top: number): number {
    return Math.max(ODD_SUB_MIN, Math.min(ODD_SUB_MAX, Math.round(normTop(top) * TOP_SUB_RATIO)));
}

/** 額度可以排幾檔股票（一檔訂兩個） */
export function stocksFor(budget: number): number {
    return Math.max(0, Math.floor(budget / SUBS_PER_STOCK));
}

// ---- 候選名單 ----

export type PoolSource = 'watch' | 'hot' | 'scan';

export interface PoolEntry {
    code: string;
    exchange: 'TSE' | 'OTC';
    name: string;
    etf: boolean;
    from: PoolSource;
}

export interface CatalogRow {
    code: string;
    name: string;
    exchange: string;
    kind?: 'ETF';
}

/**
 * 零股常見的熱門標的：定期定額常見的 ETF、權值與高價股。只決定「先訂誰」（候選順序），
 * 不影響排名；代號不在商品檔裡的會自己略過。
 */
export const HOT_ODD_CODES: readonly string[] = [
    // ETF
    '0050', '006208', '0056', '00878', '00919', '00929', '00713', '00940', '00692', '00850',
    '00881', '00891', '00900', '00915', '00918', '00927', '00934', '00936', '00939', '00946',
    '00757', '00646', '00662', '00830', '00631L', '00981A', '00679B', '00687B', '00937B',
    // 個股
    '2330', '2454', '2317', '2308', '2382', '2412', '2881', '2882', '2891', '2886',
    '2884', '2892', '2890', '5880', '3008', '2303', '3711', '2603', '3231', '2357', '6669',
    '3661', '5269', '2379', '3034', '2345', '2327', '6505', '2002', '1301', '1216',
];

// ---- 熱門名單：使用者可以改，預設是上面那份（存在 localStorage） ----

export const HOT_CODES_KEY = 'sj-oddrank-hot';
/** 熱門名單最多幾檔（再多也訂不到：訂閱額度只夠幾十檔） */
export const HOT_MAX = 150;

/** 把使用者打的名單拆成股票代號：空白、逗號、頓號、換行都可以分開；重複的只留一個，最多 HOT_MAX 檔 */
export function parseHotCodes(text: string): string[] {
    const out: string[] = [];
    for (const raw of text.split(/[\s,，、;；]+/)) {
        const code = raw.trim().toUpperCase();
        if (!/^[0-9][0-9A-Z]{3,5}$/.test(code) || out.includes(code)) continue;
        out.push(code);
        if (out.length >= HOT_MAX) break;
    }
    return out;
}

/** 讀使用者的熱門名單；沒改過（或讀不到）就是預設那份 */
export function loadHotCodes(): string[] {
    try {
        const raw = localStorage.getItem(HOT_CODES_KEY);
        if (raw === null) return [...HOT_ODD_CODES];
        const v: unknown = JSON.parse(raw);
        return Array.isArray(v) ? parseHotCodes(v.filter((x) => typeof x === 'string').join(' ')) : [...HOT_ODD_CODES];
    } catch {
        return [...HOT_ODD_CODES];
    }
}

/** 存熱門名單；codes 跟預設一模一樣時拿掉設定（之後預設名單更新也跟得到） */
export function saveHotCodes(codes: readonly string[]): void {
    try {
        if (sameCodes(codes, HOT_ODD_CODES)) localStorage.removeItem(HOT_CODES_KEY);
        else localStorage.setItem(HOT_CODES_KEY, JSON.stringify(codes));
    } catch {
        /* 記不住也沒關係，這次照用 */
    }
}

export function sameCodes(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((c, i) => c === b[i]);
}

/** 排行範圍：訂到的股票各來自哪裡（自選、熱門、整股成交值排行） */
export function scopeOf(list: readonly Pick<PoolEntry, 'from'>[]): Record<PoolSource, number> {
    const n: Record<PoolSource, number> = { watch: 0, hot: 0, scan: 0 };
    for (const p of list) n[p.from] += 1;
    return n;
}

/** 外幣計價的 ETF（第 6 碼 K／M／S／C）：零股成交價不是台幣，先不排 */
export function isForeignCurrencyEtf(code: string): boolean {
    return /^\d{5}[KMSC]$/.test(code);
}

/** 權證（6 碼、0 開頭但不是 00）不能零股交易 */
function isWarrantLike(code: string): boolean {
    return /^0[1-9]\d{4}$/.test(code) || /^[7-8]\d{5}$/.test(code);
}

/**
 * 候選名單：自選 → 熱門 → 整股成交值排行，依序去重。
 * 只收上市、上櫃的股票與 ETF（不收興櫃、權證、外幣 ETF、商品檔裡沒有的代號）。
 */
export function buildPool(
    sources: { watch: readonly string[]; hot: readonly string[]; scan: readonly string[] },
    catalog: ReadonlyMap<string, CatalogRow>,
): PoolEntry[] {
    const out: PoolEntry[] = [];
    const seen = new Set<string>();
    const add = (code: string, from: PoolSource) => {
        if (seen.has(code)) return;
        const row = catalog.get(code);
        if (!row || (row.exchange !== 'TSE' && row.exchange !== 'OTC')) return;
        if (isForeignCurrencyEtf(code) || isWarrantLike(code)) return;
        seen.add(code);
        out.push({ code, exchange: row.exchange, name: row.name || code, etf: row.kind === 'ETF' || code.startsWith('00'), from });
    };
    for (const c of sources.watch) add(c, 'watch');
    for (const c of sources.hot) add(c, 'hot');
    for (const c of sources.scan) add(c, 'scan');
    return out;
}

export function contractOf(code: string, exchange: 'TSE' | 'OTC'): ContractBase {
    return { region: 'TW', exchange, code, security_type: 'STK', target_code: null };
}

// ---- 個股期貨近月 ----

/** 期貨合約清單裡用得到的欄位（/api/v1/data/contracts/futures） */
export interface FutListRow {
    code: string;
    target_code?: string | null;
    spec_kind?: string;
    underlying_code?: string;
    multiplier?: number;
    name?: string;
    last_trading_date?: string;
}

/** 一檔股票的個股期貨近月：合約用實際月份的代號（CDFL6，不是 CDFR1），換月時代號會變，才會退舊訂新 */
export interface FutLeg {
    contract: ContractBase;
    name: string;
    multiplier: number;
    /** 最後交易日 YYYY-MM-DD（'' 清單沒寫）：那天只交易到 13:30 */
    lastDay: string;
}

/**
 * 從期貨合約清單挑出個股期貨近月（R1、有現貨代號）：現貨代號 → 期貨。
 * 只收標準契約（代號第 3 碼是 F）：除權息後的調整契約（第 3 碼是數字，例如智邦 OP1R1）股數、價格、月份會不一樣。
 * 同一檔現貨有一般（每口 2000 股）和小型（100 股）兩種時，用一般的。
 */
export function stockFutMap(list: readonly FutListRow[]): Map<string, FutLeg> {
    const out = new Map<string, FutLeg>();
    // 近月代號那一列不一定有最後交易日：看實際月份那一列
    const lastDay = new Map(list.map((c) => [c.code, c.last_trading_date]));
    for (const c of list) {
        if (c.spec_kind !== 'stock_fut' || !/^..FR1$/.test(c.code) || !c.underlying_code) continue;
        const mult = Number(c.multiplier) || 2000;
        const had = out.get(c.underlying_code);
        if (had && had.multiplier >= mult) continue;
        out.set(c.underlying_code, {
            contract: { region: 'TW', exchange: 'TAIFEX', code: c.target_code || c.code, security_type: 'FUT', target_code: null },
            name: c.name || c.code,
            multiplier: mult,
            lastDay: tradeDate(lastDay.get(c.target_code || c.code)),
        });
    }
    return out;
}

// ---- 排行 ----

export interface CheapRow {
    code: string;
    name: string;
    exchange: 'TSE' | 'OTC';
    etf: boolean;
    /** 零股委賣一與量 */
    ask: OddAsk;
    /** 比的價格：整股現價（便宜排行）或股期現價（正價差排行） */
    ref: LastTrade;
    /** 便宜排行＝折價幅度（負的）；正價差排行＝正價差幅度（正的）；單位 % */
    pct: number;
    /** 正價差排行：期貨的名稱 */
    futName?: string;
}

type Stock = Pick<PoolEntry, 'code' | 'name' | 'exchange' | 'etf'>;

/** ms 那個時間，但最晚只到同一個交易日（台北）的 hms；早上 8 點前算前一天的（股期夜盤到隔天 5:00） */
export function noLaterThan(ms: number, hms: string): number {
    return Math.min(ms, tickTimeMs(twDate(ms - 8 * 3_600_000), hms));
}

/** 零股委賣夠不夠新。最晚跟 13:30 比：股期交易到 13:45，零股收盤時的委賣才不會被它擠成過期 */
export const askIsFresh = (a: OddAsk, clock: number) => noLaterThan(clock, '13:30:00') - a.at <= ODD_FRESH_MS;

/**
 * 整股、股期的成交夠不夠新。整股最晚跟 13:25 比：13:25～13:30 收盤集合競價沒有成交，不能把 13:25 前的都當成過期。
 * 股期最後交易日（lastDay）只交易到 13:30，那天最晚跟 13:30 比。夜盤（台積電 17:25～隔天 5:00）比市場時鐘晚很多，那時沒有零股可以比，也不算。
 */
export const refIsFresh = (t: LastTrade, clock: number, tab: CheapTab, lastDay?: string) =>
    tab === 'futures'
        ? Math.abs(noLaterThan(clock, t.date === lastDay ? '13:30:00' : '13:45:00') - t.at) <= FUT_FRESH_MS
        : noLaterThan(clock, '13:25:00') - t.at <= FRESH_MS;

/**
 * 零股比整股便宜：整股成交、零股委賣都要在市場時鐘 60 秒內，而且是同一個交易日；
 * 只留零股委賣比整股現價低的，便宜越多越前面（一樣多時委賣量大的在前），取前 limit 名。
 */
export function rankCheap(stocks: readonly Stock[], ask: ReadonlyMap<string, OddAsk>, reg: ReadonlyMap<string, LastTrade>, clock: number, limit: number): CheapRow[] {
    const out: CheapRow[] = [];
    for (const s of stocks) {
        const a = ask.get(s.code);
        const r = reg.get(s.code);
        if (!a || !r || a.date !== r.date || !askIsFresh(a, clock) || !refIsFresh(r, clock, 'cheap')) continue;
        const pct = ((a.price - r.close) / r.close) * 100;
        if (!(pct < 0)) continue;
        out.push({ ...s, ask: a, ref: r, pct });
    }
    return out.sort((x, y) => (x.pct - y.pct) || (y.ask.volume - x.ask.volume)).slice(0, Math.max(0, limit));
}

/**
 * 股期與零股正價差：股期要在市場時鐘 5 分鐘內有成交、零股委賣要在 60 秒內，而且是同一個交易日；
 * 只留股期現價比零股委賣高的，差越多越前面（一樣多時委賣量大的在前），取前 limit 名。
 */
export function rankFutures(
    stocks: readonly Stock[],
    ask: ReadonlyMap<string, OddAsk>,
    fut: ReadonlyMap<string, LastTrade>,
    futs: ReadonlyMap<string, FutLeg>,
    clock: number,
    limit: number,
): CheapRow[] {
    const out: CheapRow[] = [];
    for (const s of stocks) {
        const a = ask.get(s.code);
        const f = fut.get(s.code);
        const leg = futs.get(s.code);
        if (!a || !f || !leg || a.date !== f.date || !askIsFresh(a, clock) || !refIsFresh(f, clock, 'futures', leg.lastDay)) continue;
        const pct = ((f.close - a.price) / a.price) * 100;
        if (!(pct > 0)) continue;
        out.push({ ...s, ask: a, ref: f, pct, futName: leg.name });
    }
    return out.sort((x, y) => (y.pct - x.pct) || (y.ask.volume - x.ask.volume)).slice(0, Math.max(0, limit));
}

// ---- 時段 ----

export type OddPhase = 'pre' | 'live' | 'auction' | 'closed';

/** 台北時間的時段：開盤前、盤中、整股收盤集合競價（13:25～13:30）、收盤後；週六、週日整天算收盤後。股期盤中到 13:45，沒有收盤集合競價 */
export function phaseAt(ms: number, tab: CheapTab = 'cheap'): OddPhase {
    const tw = new Date(ms + 8 * 3_600_000);
    if (tw.getUTCDay() % 6 === 0) return 'closed';
    const sec = tw.getUTCHours() * 3600 + tw.getUTCMinutes() * 60 + tw.getUTCSeconds();
    if (sec < 9 * 3600) return 'pre';
    if (tab === 'futures') return sec < 13 * 3600 + 45 * 60 ? 'live' : 'closed';
    if (sec < 13 * 3600 + 25 * 60) return 'live';
    if (sec < 13 * 3600 + 30 * 60) return 'auction';
    return 'closed';
}

/**
 * 股期排行現在算幾點：最新一筆的時間（at）加上它來了多久（waited），最晚到那天的 13:45。
 * 零股收盤後只剩股期成交，行情停住時市場時鐘也停著，不加的話十幾分鐘前的價格會一直列到收盤。
 */
export function futClock(at: number, waited: number): number {
    return Math.min(at + Math.max(0, waited), tickTimeMs(twDate(at), '13:45:00'));
}

/** 台北時間的日期 YYYY-MM-DD */
export function twDate(ms: number): string {
    return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);
}

/** 台北時間 HH:MM:SS */
export function twClock(ms: number): string {
    return Number.isFinite(ms) ? new Date(ms + 8 * 3_600_000).toISOString().slice(11, 19) : '';
}

/** 盤中超過這麼久（電腦時間）沒有收到新的一筆行情，就當作行情停住，排行先不列 */
export const FEED_STALL_MS = 60_000;

/** 行情是舊的：old＝最新一筆不是今天的；quiet＝今天的行情停住了 */
export type FeedStale = 'old' | 'quiet';

/**
 * 行情是不是舊的，用電腦時間判斷：行情自己的時間在整條行情停住時也跟著停，拿它來比看不出來。
 * dataDate＝最新一筆的交易日；seenAt＝最後一次看到新行情時的電腦時間（9:00 以前看到的從 9:00 算）。
 * 只看盤中（9:00～13:25）停了多久；盤中就停住的，收盤後還是停住，不當成收盤的排行。股期 13:25 後的看 futClock。
 * 還沒有行情（dataDate 空的）回 null。
 */
export function feedStaleAt(now: number, dataDate: string, seenAt: number): FeedStale | null {
    if (!dataDate) return null;
    const phase = phaseAt(now);
    if (dataDate < twDate(now) && (phase === 'live' || phase === 'auction')) return 'old';
    const until = Math.min(now, tickTimeMs(dataDate, '13:25:00'));
    return until - Math.max(seenAt, tickTimeMs(dataDate, '09:00:00')) > FEED_STALL_MS ? 'quiet' : null;
}

// ── 更新頻率：排行多久重算一次（看得很花時可以放慢） ──

/** 排行幾秒重算一次；1＝一有就更新（原本的做法） */
export const REFRESH_OPTIONS: readonly number[] = [1, 2, 3, 5, 10, 30];
export const REFRESH_DEFAULT = 1;

export function normRefresh(v: unknown): number {
    const n = Number(v);
    return REFRESH_OPTIONS.includes(n) ? n : REFRESH_DEFAULT;
}

export function refreshLabel(sec: number): string {
    return sec === 1 ? '一有就更新' : `每 ${sec} 秒`;
}

// ── 市值篩選（股票市值至少幾億元） ──

const YI = 100_000_000;
/** 市值門檻上限（億元） */
export const CAP_MIN_MAX = 100_000;

/** 使用者打的門檻（億元）→ 數字；0、空白、亂打＝不篩 */
export function normCapMin(v: unknown): number {
    const n = Number(String(v ?? '').replace(/[,，\s億]/g, ''));
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Math.round(n * 100) / 100, CAP_MIN_MAX);
}

/** 公開資料（shioaji-data 的 tw/market）裡一檔的收盤、市值、股數 */
export interface CapQuote {
    close: number | null;
    market_cap_twd: number | null;
    shares: number | null;
}

/** 收盤市值（元）：有現成的用現成的，沒有就收盤 × 股數；都沒有回 null */
export function capOf(q: CapQuote | undefined): number | null {
    if (!q) return null;
    if (q.market_cap_twd !== null && q.market_cap_twd > 0) return q.market_cap_twd;
    if (q.close !== null && q.shares !== null && q.close > 0 && q.shares > 0) return q.close * q.shares;
    return null;
}

/** 市值夠不夠：門檻 0 不篩；ETF 不篩（篩的是股票市值）；查不到市值的股票不列 */
export function capPasses(p: Pick<PoolEntry, 'etf'>, capTwd: number | null, minYi: number): boolean {
    if (minYi <= 0 || p.etf) return true;
    return capTwd !== null && capTwd >= minYi * YI;
}

// ---- 扣費後折價：跟「整零價差」同一套費用（lib/odd-spread） ----

/**
 * 扣費後的折價幅度（%）：照整零價差「零股賣一 → 整股買一」的算法，零股照委賣一買 1,000 股、
 * 整股照現價賣 1 張，扣兩邊手續費（折數、每筆最低手續費照整零價差的設定）與賣出證交稅後，
 * 每股還剩多少，再除以整股現價。負的＝扣完費用還是比較便宜；正的＝費用吃掉了折價。
 * 證交稅率沒設時照商品（一般股票 0.3%、ETF 0.1%、債券 ETF 停徵期間 0）。
 */
export function netCheapPct(row: Pick<CheapRow, 'code' | 'ask' | 'ref'>, prefs: OddSpreadPrefs, now: number = Date.now()): number | null {
    if (!(row.ask.price > 0) || !(row.ref.close > 0)) return null;
    // 證交稅率只看代號與商品別（股票、ETF、債券 ETF）
    const taxRate = prefs.taxRate ?? stockTaxRate({ code: row.code, security_type: 'STK' } as ContractInfo, now);
    const fees: FeeSettings = { discount: prefs.discount, taxRate, minFeeRound: prefs.minFeeRound, minFeeOdd: prefs.minFeeOdd };
    // 只算最佳一檔的價格（量當成夠），跟整零價差面板「淨價差」那一格同一個算法
    const buy = planLeg({ bids: [], asks: [{ price: row.ask.price, vol: SHARES_PER_LOT }] }, true, 'Buy', SHARES_PER_LOT, fees);
    const sell = planLeg({ bids: [{ price: row.ref.close, vol: 1 }], asks: [] }, false, 'Sell', SHARES_PER_LOT, fees);
    if (buy.short || sell.short) return null;
    const pnl = Math.round((sell.notionalCents - buy.notionalCents) / 100) - buy.fee - sell.fee - buy.tax - sell.tax;
    const netPerShare = pnl / SHARES_PER_LOT;
    return Math.round((-netPerShare / row.ref.close) * 10_000) / 100;
}
