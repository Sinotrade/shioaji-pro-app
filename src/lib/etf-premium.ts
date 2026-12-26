// src/lib/etf-premium.ts — ETF 折溢價排行的資料：證交所 MIS「ETF 預估淨值」（一次回全部上市、上櫃 ETF 的市價、
// 預估淨值與折溢價），經固定的同源路徑讀取（public-metadata.ts）；加上股票目錄的名稱、快照的成交值與漲跌
// （etf-premium-quotes.ts），分類、篩選、排序。畫面在 components/etf-premium.tsx。

import { fetchPublicJson, isPublicMetadataUnavailable } from './public-metadata';
import { ETF_PREMIUM_ROUTE } from './public-metadata-routes';
import { isTauri } from './runtime';

export interface EtfPremRow {
    code: string;
    /** MIS 的名稱；含亂碼（U+FFFD）時是 null，畫面改用股票目錄的名稱 */
    name: string | null;
    /** 市價 */
    price: number | null;
    /** 預估淨值 */
    nav: number | null;
    /** 預估折溢價 %（正＝溢價），MIS 算好的值 */
    prem: number | null;
    /** 前一營業日淨值 */
    prevNav: number | null;
    /** 這一列的資料日期（YYYY-MM-DD，MIS 的 i 欄）；沒有或格式不對時是空字串 */
    date: string;
    /** 這家投信最後更新預估淨值的時間（hh:mm:ss） */
    time: string;
}

export interface EtfPremData {
    rows: EtfPremRow[];
    fetchedAt: number;
    /** 這次沒讀到，顯示的是 fetchedAt 那次的資料 */
    stale?: boolean;
    error?: string;
}

const num = (v: unknown): number | null => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    if (s === '' || s === '-' || s === '--') return null;
    const n = Number(s.replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
};

/** MIS 的日期欄（20261223）→ 2026-12-23；不是 8 碼數字時是空字串 */
const misDate = (v: unknown): string => {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(v ?? '').trim());
    return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
};

/** MIS 的 JSON（{ a1: [{ msgArray: [...] }, ...] }，每家投信一個區塊；有的區塊沒有 msgArray）→ 一列一檔 */
export function parseMis(data: unknown): EtfPremRow[] {
    const blocks = Array.isArray((data as { a1?: unknown } | null)?.a1) ? ((data as { a1: unknown[] }).a1) : [];
    const rows: EtfPremRow[] = [];
    const seen = new Set<string>();
    for (const block of blocks) {
        const list = (block as { msgArray?: unknown } | null)?.msgArray;
        if (!Array.isArray(list)) continue;
        for (const item of list) {
            const r = (item ?? {}) as Record<string, unknown>;
            const code = String(r.a ?? '').trim();
            if (!/^[0-9A-Z]{4,7}$/.test(code) || seen.has(code)) continue;
            seen.add(code);
            const name = String(r.b ?? '').trim();
            rows.push({
                code,
                name: name && !name.includes('\uFFFD') ? name : null,
                price: num(r.e),
                nav: num(r.f),
                prem: num(r.g),
                prevNav: num(r.h),
                date: misDate(r.i),
                time: String(r.j ?? ''),
            });
        }
    }
    return rows;
}

// ---- 讀取：所有面板共用一份，每 15 秒一次（MIS 自己的網頁也是 15 秒更新） ----

export const ETF_PREM_REFRESH_MS = 15_000;
// 間隔從「開始讀」起算，再留 1 秒給計時器的誤差：面板每 15 秒問一次就讀一次，
// 不會因為上一次讀了 0.2 秒，第二次問的時候只過了 14.8 秒而拿舊的
const REFRESH_SLACK_MS = 1_000;
let last: { rows: EtfPremRow[]; fetchedAt: number } | null = null;
let lastTry: { startedAt: number; error?: string } | null = null;
let inflight: Promise<EtfPremData> | null = null;

/** 桌面版還不讀證交所的資料（由公司伺服器轉供的做法確認前），面板直接寫這句 */
export const ETF_PREM_DESKTOP_TEXT = '桌面版暫不提供 ETF 折溢價排行';

/** 讀不到時的說明：桌面版還沒開放、環境沒有轉送路徑、或證交所暫時讀不到 */
export function etfPremErrorText(): string {
    if (isTauri) return ETF_PREM_DESKTOP_TEXT;
    if (isPublicMetadataUnavailable(ETF_PREMIUM_ROUTE)) return '這個環境沒有證交所資料的轉送路徑';
    return '證交所的 ETF 預估淨值暫時讀不到';
}

/** 這次讀不到時：讀過就留著上一次的資料並標明時間，從沒讀到過就丟錯 */
function answer(error?: string): Promise<EtfPremData> {
    if (last && !error) return Promise.resolve({ ...last });
    if (last) return Promise.resolve({ ...last, stale: true, error });
    return Promise.reject(new Error(error ?? etfPremErrorText()));
}

export function loadEtfPremium(now: () => number = Date.now): Promise<EtfPremData> {
    if (inflight) return inflight;
    if (lastTry && now() - lastTry.startedAt < ETF_PREM_REFRESH_MS - REFRESH_SLACK_MS) return answer(lastTry.error);
    const startedAt = now();
    const request = (async (): Promise<EtfPremData> => {
        let error: string | undefined;
        try {
            // 環境沒有這條路徑（回過 404 等）：重新整理頁面前不再打，跟 ETF 名稱一樣
            if (isPublicMetadataUnavailable(ETF_PREMIUM_ROUTE)) throw new Error('no route');
            const rows = parseMis(await fetchPublicJson(ETF_PREMIUM_ROUTE));
            if (rows.length === 0) throw new Error('empty');
            last = { rows, fetchedAt: now() };
        } catch {
            error = etfPremErrorText();
        }
        lastTry = { startedAt, error };
        return answer(error);
    })();
    inflight = request;
    const done = () => {
        if (inflight === request) inflight = null;
    };
    request.then(done, done);
    return request;
}

/** 測試用：清掉共用的快取 */
export function resetEtfPremiumCache() {
    last = null;
    lastTry = null;
    inflight = null;
}

// ---- 分類：照代號字尾（證交所的編碼） ----

export type EtfKind = 'stock' | 'bond' | 'balanced' | 'lev' | 'futures' | 'active';

export const ETF_KINDS: { value: EtfKind | 'all'; label: string }[] = [
    { value: 'all', label: '全部類型' },
    { value: 'stock', label: '股票' },
    { value: 'bond', label: '債券' },
    { value: 'balanced', label: '平衡' },
    { value: 'lev', label: '槓桿反向' },
    { value: 'futures', label: '期貨商品' },
    { value: 'active', label: '主動式' },
];

// B 債券、C 外幣計價債券、D 主動式債券（債券、主動式兩邊都列）、T 平衡、L 槓桿、R 反向、U 期貨、A 主動式；
// 其他（含 K 外幣計價的股票型）算股票。tag 是名稱旁的短標籤，股票型不標
const SUFFIX: Record<string, { kinds: readonly EtfKind[]; tag: string }> = {
    B: { kinds: ['bond'], tag: '債' },
    C: { kinds: ['bond'], tag: '債' },
    D: { kinds: ['bond', 'active'], tag: '主動債' },
    T: { kinds: ['balanced'], tag: '平衡' },
    L: { kinds: ['lev'], tag: '槓反' },
    R: { kinds: ['lev'], tag: '槓反' },
    U: { kinds: ['futures'], tag: '期' },
    A: { kinds: ['active'], tag: '主動' },
};
const STOCK = { kinds: ['stock'] as const, tag: '' };

export const etfKinds = (code: string): readonly EtfKind[] => (SUFFIX[code.slice(-1)] ?? STOCK).kinds;
export const etfTag = (code: string): string => (SUFFIX[code.slice(-1)] ?? STOCK).tag;

/** 折溢價的程度（看絕對值）：高於 3% 是證交所 MIS 標紅底的門檻（剛好 3.00% 不算），1% 也是「高於」 */
export const ALERT_PCT = 3;
export const WATCH_PCT = 1;
export function premLevel(p: number | null): 'alert' | 'watch' | null {
    if (p === null || !Number.isFinite(p)) return null;
    const a = Math.abs(p);
    return a > ALERT_PCT ? 'alert' : a > WATCH_PCT ? 'watch' : null;
}

// ---- 資料時間：資料是哪一天、哪幾家投信停更 ----

const DAY_MS = 86_400_000;
const TW_OFFSET_MS = 8 * 3_600_000;
const SESSION_OPEN = 9 * 3600;
const SESSION_CLOSE = 13 * 3600 + 30 * 60;
/** 預估淨值比基準時間早這麼多秒，算停更 */
const LATE_SEC = 180;

const pad = (n: number) => String(n).padStart(2, '0');
/** 台北的日期（YYYY-MM-DD）與當天第幾秒 */
const twDay = (ms: number) => new Date(ms + TW_OFFSET_MS).toISOString().slice(0, 10);
const twSec = (ms: number) => Math.floor((((ms + TW_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS / 1000);

const secOf = (hms: string): number | null => {
    const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(hms.trim());
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};
const hm = (sec: number) => `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}`;
/** 2026-12-23 → 12/23 */
export const fmtMonthDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

export interface EtfAsOf {
    /** 這份資料的日期（最新一列的 i）；都沒有日期時是讀取那天 */
    day: string;
    /** 讀取那天（台北） */
    fetchDay: string;
    /** 最新一筆預估淨值的時間（hh:mm）；沒有時是空字串 */
    newest: string;
    /** 盤中所有投信都停更：最新一筆也比讀取時間早 3 分鐘以上 */
    allLate: boolean;
}

/** 這份資料的日期：最新一列的 i；都沒有日期時當成讀取那天 */
const latestDay = (rows: readonly EtfPremRow[], fetchDay: string) => rows.reduce((d, r) => (r.date > d ? r.date : d), '') || fetchDay;

/**
 * 停更的基準（當天第幾秒）：盤中是讀取的時間；收盤後、或資料是前幾天的，是那天的 13:30
 * （收盤後只有 13:27 前就停的才算，不會整片變灰）；開盤前與日期對不上時不比（null）。
 */
function lateBase(day: string, fetchedAt: number): number | null {
    const fetchDay = twDay(fetchedAt);
    const sec = twSec(fetchedAt);
    if (day < fetchDay || (day === fetchDay && sec >= SESSION_CLOSE)) return SESSION_CLOSE;
    return day === fetchDay && sec >= SESSION_OPEN ? sec : null;
}

export function dataAsOf(rows: readonly EtfPremRow[], fetchedAt: number): EtfAsOf {
    const fetchDay = twDay(fetchedAt);
    const day = latestDay(rows, fetchDay);
    let newest: number | null = null;
    for (const r of rows) {
        const s = (r.date || day) === day ? secOf(r.time) : null;
        if (s !== null && (newest === null || s > newest)) newest = s;
    }
    const base = lateBase(day, fetchedAt);
    // 盤中才提示：收盤後各家停的時間本來就不同
    const allLate = day === fetchDay && base !== null && base < SESSION_CLOSE && newest !== null && base - newest > LATE_SEC;
    return { day, fetchDay, newest: newest === null ? '' : hm(newest), allLate };
}

// ---- 加上快照：成交值、漲跌、前一個交易日的收盤價 → 昨日溢價 ----

export interface EtfQuote {
    /** 快照那筆成交的日期（YYYY-MM-DD）；讀不到時是空字串 */
    day: string;
    close: number;
    changePrice: number;
    changeRate: number;
    amount: number;
    /** 自己記下來的前一個交易日收盤價（沒有調整過除權息）；沒記到是 null */
    prevClose: number | null;
}

export interface EtfView extends EtfPremRow {
    kinds: readonly EtfKind[];
    tag: string;
    displayName: string;
    changeRate: number | null;
    amount: number | null;
    /** 前一個交易日收盤價對前一營業日淨值的溢價 % */
    yPrem: number | null;
    /** 這家投信的預估淨值停更：比基準時間早 3 分鐘以上，或是前幾天的 */
    late: boolean;
    /** 停更時寫在淨值前面的時間（hh:mm）；是前幾天的寫日期（12/22）。沒停更是空字串 */
    since: string;
    /** 完整檢視「時間」欄：hh:mm:ss；是前幾天的寫日期 */
    when: string;
}

/**
 * 昨日溢價＝前一個交易日收盤價 ÷ 前一營業日淨值 − 1。收盤價用自己記下來的（沒調整過）；
 * 今天的參考價（收盤價 − 漲跌）跟它不同時不算：除權息、分割日參考價已調整，記的又可能不是前一個交易日的
 */
function yPremOf(q: EtfQuote | undefined, prevNav: number | null): number | null {
    if (!q || q.prevClose === null || !(q.prevClose > 0) || prevNav === null || !(prevNav > 0)) return null;
    if (Math.abs(q.close - q.changePrice - q.prevClose) > 1e-4) return null;
    return (q.prevClose / prevNav - 1) * 100;
}

export function buildViews(
    rows: readonly EtfPremRow[],
    names: ReadonlyMap<string, string>,
    quotes: ReadonlyMap<string, EtfQuote>,
    fetchedAt: number,
): EtfView[] {
    const day = latestDay(rows, twDay(fetchedAt));
    const base = lateBase(day, fetchedAt);
    return rows.map((r) => {
        const rowDay = r.date || day;
        const q = quotes.get(r.code);
        // 快照是這一列那天的成交才算：今天還沒成交的，快照是前一天的漲跌與成交值
        const sameDay = q && (q.day === '' || q.day === rowDay) ? q : undefined;
        const traded = sameDay && sameDay.close > 0 ? sameDay : undefined;
        const s = secOf(r.time);
        const older = rowDay < day;
        const late = older || (base !== null && s !== null && base - s > LATE_SEC);
        return {
            ...r,
            kinds: etfKinds(r.code),
            tag: etfTag(r.code),
            displayName: names.get(r.code) || r.name || r.code,
            changeRate: traded ? traded.changeRate : null,
            amount: sameDay ? sameDay.amount : null,
            yPrem: traded && traded.day === rowDay ? yPremOf(traded, r.prevNav) : null,
            late,
            since: !late ? '' : older ? fmtMonthDay(rowDay) : s !== null ? hm(s) : '',
            when: older ? fmtMonthDay(rowDay) : r.time,
        };
    });
}

// ---- 篩選、排序 ----

export type EtfSort = 'prem' | 'disc' | 'abs';

export const ETF_SORTS: { value: EtfSort; label: string }[] = [
    { value: 'prem', label: '溢價' },
    { value: 'disc', label: '折價' },
    { value: 'abs', label: '差距' },
];

export const MIN_AMOUNTS: { value: number; label: string }[] = [
    { value: 0, label: '成交值不限' },
    { value: 1e6, label: '成交值 100 萬以上' },
    { value: 1e7, label: '成交值 1,000 萬以上' },
    { value: 1e8, label: '成交值 1 億以上' },
];

export interface EtfFilter {
    kind: EtfKind | 'all';
    /** 成交值下限（元）；0＝不限 */
    minAmount: number;
    query: string;
}

/** 溢價：溢價最多的在前；折價：折價最多的在前；差距：離淨值最遠的在前。沒有折溢價的排最後 */
export function filterSort(views: readonly EtfView[], f: EtfFilter, sort: EtfSort): EtfView[] {
    const q = f.query.trim().toUpperCase();
    const out = views.filter((v) => {
        if (f.kind !== 'all' && !v.kinds.includes(f.kind)) return false;
        if (f.minAmount > 0 && !(v.amount !== null && v.amount >= f.minAmount)) return false;
        if (q && !v.code.toUpperCase().includes(q) && !v.displayName.toUpperCase().includes(q)
            && !(v.name ?? '').toUpperCase().includes(q)) return false;
        return true;
    });
    const key = (v: EtfView): number => {
        if (v.prem === null) return -Infinity;
        return sort === 'prem' ? v.prem : sort === 'disc' ? -v.prem : Math.abs(v.prem);
    };
    return out.sort((a, b) => key(b) - key(a) || a.code.localeCompare(b.code));
}
