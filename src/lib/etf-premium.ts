// src/lib/etf-premium.ts — ETF 溢價排行的資料：證交所 MIS「ETF 預估淨值」（一次回全部上市、上櫃 ETF 的市價、
// 預估淨值與折溢價），經固定的同源路徑讀取（public-metadata.ts）；加上股票目錄的名稱、快照的成交值與昨收，
// 分類、篩選、排序。畫面在 components/etf-premium.tsx。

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
                time: String(r.j ?? ''),
            });
        }
    }
    return rows;
}

// ---- 讀取：所有面板共用一份，15 秒內不重讀（MIS 自己的網頁也是 15 秒更新） ----

export const ETF_PREM_REFRESH_MS = 15_000;
let last: { rows: EtfPremRow[]; fetchedAt: number } | null = null;
let inflight: Promise<EtfPremData> | null = null;

/** 讀不到時的說明：桌面版還沒開放、環境沒有轉送路徑、或證交所暫時讀不到 */
export function etfPremErrorText(): string {
    if (isTauri) return '桌面版還不能讀證交所的 ETF 預估淨值';
    if (isPublicMetadataUnavailable()) return '這個環境沒有證交所資料的轉送路徑';
    return '證交所的 ETF 預估淨值暫時讀不到';
}

export function loadEtfPremium(now: () => number = Date.now): Promise<EtfPremData> {
    if (last && now() - last.fetchedAt < ETF_PREM_REFRESH_MS) return Promise.resolve({ ...last });
    if (inflight) return inflight;
    inflight = (async (): Promise<EtfPremData> => {
        try {
            const rows = parseMis(await fetchPublicJson(ETF_PREMIUM_ROUTE));
            if (rows.length === 0) throw new Error('empty');
            last = { rows, fetchedAt: now() };
            return { ...last };
        } catch {
            // 讀過一次就留著上一次的資料，標明是哪個時間的
            if (last) return { ...last, stale: true, error: etfPremErrorText() };
            throw new Error(etfPremErrorText());
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

/** 測試用：清掉共用的快取 */
export function resetEtfPremiumCache() {
    last = null;
    inflight = null;
}

// ---- 分類：照代號字尾 ----

export type EtfKind = 'stock' | 'bond' | 'lev' | 'futures' | 'active';

export const ETF_KINDS: { value: EtfKind | 'all'; label: string }[] = [
    { value: 'all', label: '全部類型' },
    { value: 'stock', label: '股票' },
    { value: 'bond', label: '債券' },
    { value: 'lev', label: '槓桿反向' },
    { value: 'futures', label: '期貨商品' },
    { value: 'active', label: '主動式' },
];

/** 名稱旁的短標籤；股票型不標 */
export const KIND_TAG: Record<EtfKind, string> = { stock: '', bond: '債', lev: '槓反', futures: '期', active: '主動' };

export function etfKind(code: string): EtfKind {
    const suffix = code.slice(-1);
    if (suffix === 'B') return 'bond';
    if (suffix === 'L' || suffix === 'R') return 'lev';
    if (suffix === 'U') return 'futures';
    if (suffix === 'A') return 'active';
    return 'stock';
}

/** 折溢價的程度（看絕對值）：3% 以上是證交所 MIS 標紅底的門檻 */
export const ALERT_PCT = 3;
export const WATCH_PCT = 1;
export function premLevel(p: number | null): 'alert' | 'watch' | null {
    if (p === null || !Number.isFinite(p)) return null;
    const a = Math.abs(p);
    return a >= ALERT_PCT ? 'alert' : a >= WATCH_PCT ? 'watch' : null;
}

// ---- 加上快照：成交值、漲跌、昨收 → 昨日溢價 ----

export interface EtfQuote {
    close: number;
    changePrice: number;
    changeRate: number;
    amount: number;
}

export interface EtfView extends EtfPremRow {
    kind: EtfKind;
    displayName: string;
    changeRate: number | null;
    amount: number | null;
    /** 昨收對前一營業日淨值的溢價 % */
    yPrem: number | null;
    /** 這家投信的預估淨值比最新的一家晚 3 分鐘以上（多半是停止更新了） */
    late: boolean;
}

const secOf = (hms: string): number | null => {
    const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(hms.trim());
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
};

export function buildViews(
    rows: readonly EtfPremRow[],
    names: ReadonlyMap<string, string>,
    quotes: ReadonlyMap<string, EtfQuote>,
): EtfView[] {
    let newest = -1;
    for (const r of rows) {
        const s = secOf(r.time);
        if (s !== null && s > newest) newest = s;
    }
    return rows.map((r) => {
        const q = quotes.get(r.code);
        const yClose = q && q.close > 0 ? q.close - q.changePrice : null;
        const s = secOf(r.time);
        return {
            ...r,
            kind: etfKind(r.code),
            displayName: names.get(r.code) || r.name || r.code,
            changeRate: q && q.close > 0 ? q.changeRate : null,
            amount: q ? q.amount : null,
            yPrem: yClose !== null && yClose > 0 && r.prevNav !== null && r.prevNav > 0 ? (yClose / r.prevNav - 1) * 100 : null,
            late: s !== null && newest >= 0 && newest - s > 180,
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
        if (f.kind !== 'all' && v.kind !== f.kind) return false;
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
