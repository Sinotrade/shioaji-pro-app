// src/lib/etf-premium-quotes.ts — ETF 折溢價排行的快照（成交值、漲跌）：所有面板共用一份，盤中每分鐘讀一次，
// 收盤後讀最後一次就停，到下一個交易日開盤再讀。另外記下每檔沒調整過的收盤價（最近兩個交易日），
// 昨日溢價用它算（快照的參考價在除權息、分割日已調整，不能當昨收）。

import { taipeiInstant, taipeiParts } from './conditional/session';
import type { EtfQuote } from './etf-premium';
import { confirmEmpty, isQuotaUsedText, noRows, quotaMessage } from './quote-quota';
import { fetchSnapshots } from './shioaji';
import type { ContractBase } from './types/contract';
import type { Snapshot } from './types/market';

export const ETF_QUOTE_REFRESH_MS = 60_000;
/** 間隔從「開始讀」起算，留 1 秒給計時器的誤差（同 ETF_PREM_REFRESH_MS） */
const REFRESH_SLACK_MS = 1_000;
/** 一次最多查幾檔 */
const CHUNK = 200;
const OPEN_MIN = 9 * 60;
/** 盤中讀到 13:35：13:30 收盤集合競價的結果要一點時間才進快照 */
const END_MIN = 13 * 60 + 35;
/** 平日 09:10 後讀到的快照沒有一檔是當天成交的，當成休市，當天不再讀 */
const HOLIDAY_CHECK_MIN = 9 * 60 + 10;
const CLOSES_KEY = 'sj-pro-etfprem-closes-v1';
/** 每檔記最近兩個交易日的收盤價：收盤後記下當天的，還要留著前一天的給當天的列用 */
const CLOSES_PER_CODE = 2;

export interface EtfQuoteData {
    quotes: ReadonlyMap<string, EtfQuote>;
    fetchedAt: number;
    /** 這次有讀不到的（全部或部分）：原因；讀到的照用 */
    error?: string;
}

interface QuoteState {
    key: string;
    startedAt: number;
    fetchedAt: number;
    quotes: Map<string, EtfQuote>;
    error?: string;
    /** 讀到的快照有當天成交的；讀不到時當成有（不據此判斷休市） */
    tradedToday: boolean;
    /** 流量用完：恢復前不讀（面板用 useReloadAfterQuotaReset 叫 force 重讀） */
    blocked: boolean;
}

let state: QuoteState | null = null;
let inflight: { key: string; promise: Promise<EtfQuoteData> } | null = null;

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (ms: number) => {
    const p = taipeiParts(ms);
    return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
};
const minuteOf = (ms: number) => {
    const p = taipeiParts(ms);
    return p.h * 60 + p.mi;
};
const isWeekday = (ms: number) => {
    const { dow } = taipeiParts(ms);
    return dow !== 0 && dow !== 6;
};

/** now 以前最近一次盤中讀取的結束時刻（平日 13:35；不知道國定假日） */
function lastSessionEnd(now: number): number {
    const p = taipeiParts(now);
    for (let back = 0; back < 7; back++) {
        const end = taipeiInstant(p.y, p.mo, p.d - back, 13, 35);
        if (end <= now && isWeekday(end)) return end;
    }
    return -Infinity;
}

/**
 * 要不要再讀：盤中（平日 09:00–13:35）離上一次開始讀滿 1 分鐘就讀；不在盤中時，上一次是收盤前讀的就再讀最後一次
 * （收盤價、全日成交值），之後到下一個交易日開盤都不讀。平日休市（09:10 後讀到的都不是當天成交的）當天不再讀；
 * 流量用完時等恢復。
 */
export function quotesDue(last: Pick<QuoteState, 'startedAt' | 'tradedToday' | 'blocked'> | null, now: number): boolean {
    if (!last) return true;
    if (last.blocked) return false;
    const minute = minuteOf(now);
    if (isWeekday(now) && minute >= OPEN_MIN && minute < END_MIN) {
        const closedToday = dayOf(last.startedAt) === dayOf(now) && minuteOf(last.startedAt) >= HOLIDAY_CHECK_MIN && !last.tradedToday;
        return !closedToday && now - last.startedAt >= ETF_QUOTE_REFRESH_MS - REFRESH_SLACK_MS;
    }
    return last.startedAt < lastSessionEnd(now);
}

// ---- 沒調整過的收盤價：自己記，存在 localStorage ----

type Closes = Record<string, [day: string, close: number][]>;
let closes: Closes | null = null;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const snapDay = (s: Pick<Snapshot, 'datetime'>) => {
    const m = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(String(s.datetime ?? ''));
    return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
};

function book(): Closes {
    if (closes) return closes;
    const read: Closes = {};
    try {
        const raw: unknown = JSON.parse(localStorage.getItem(CLOSES_KEY) ?? '{}');
        for (const [code, list] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
            if (!Array.isArray(list)) continue;
            const ok = list.filter((e): e is [string, number] =>
                Array.isArray(e) && typeof e[0] === 'string' && DAY_RE.test(e[0]) && typeof e[1] === 'number' && e[1] > 0);
            if (ok.length > 0) read[code] = ok.slice(0, CLOSES_PER_CODE);
        }
    } catch {
        /* 讀不到：從頭記 */
    }
    closes = read;
    return read;
}

/** 那一天已經收完的收盤價記下來（讀的時候已過 13:35，或快照是前幾天的成交）；只留目前清單裡的代號 */
function remember(rows: readonly Snapshot[], fetchedAt: number, codes: ReadonlySet<string>): void {
    const all = book();
    const today = dayOf(fetchedAt);
    const todayDone = minuteOf(fetchedAt) >= END_MIN;
    let changed = false;
    for (const s of rows) {
        const day = snapDay(s);
        if (!day || !(s.close > 0) || day > today || (day === today && !todayDone)) continue;
        const list = all[s.code] ?? [];
        if (list.some(([d, close]) => d === day && close === s.close)) continue;
        all[s.code] = [[day, s.close] as [string, number], ...list.filter(([d]) => d !== day)]
            .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
            .slice(0, CLOSES_PER_CODE);
        changed = true;
    }
    if (!changed) return;
    for (const code of Object.keys(all)) if (!codes.has(code)) delete all[code];
    try {
        localStorage.setItem(CLOSES_KEY, JSON.stringify(all));
    } catch {
        /* 存不進去：這次開著有效 */
    }
}

/** 記下來的、比 day 早的最近一個收盤價 */
const closeBefore = (code: string, day: string): number | null => book()[code]?.find(([d]) => d < day)?.[1] ?? null;

function toQuote(s: Snapshot): EtfQuote {
    const day = snapDay(s);
    return {
        day,
        close: s.close,
        changePrice: s.change_price,
        changeRate: s.change_rate,
        amount: s.total_amount,
        prevClose: day ? closeBefore(s.code, day) : null,
    };
}

// ---- 讀取 ----

const keyOf = (contracts: readonly ContractBase[]) => contracts.map((c) => `${c.exchange}:${c.code}`).sort().join(',');
const view = (st: QuoteState): EtfQuoteData => ({ quotes: st.quotes, fetchedAt: st.fetchedAt, error: st.error });

/**
 * 所有面板共用一份：同一份清單在讀就等那一次，不到時間（quotesDue）就給上一次的結果；force 不看時間
 * （重試、流量恢復）。不會丟錯：讀不到的原因放在 error，讀到的照用。
 */
export function loadEtfQuotes(contracts: readonly ContractBase[], now: () => number = Date.now, force = false): Promise<EtfQuoteData> {
    const key = keyOf(contracts);
    if (inflight?.key === key) return inflight.promise;
    if (!force && state?.key === key && !quotesDue(state, now())) return Promise.resolve(view(state));
    const startedAt = now();
    const previous = state?.key === key ? state.quotes : undefined;
    const promise = (async (): Promise<EtfQuoteData> => {
        const rows: Snapshot[] = [];
        let error: string | undefined;
        let blocked = false;
        for (let i = 0; i < contracts.length; i += CHUNK) {
            try {
                rows.push(...(await confirmEmpty(fetchSnapshots(contracts.slice(i, i + CHUNK)), noRows)));
            } catch (e) {
                // 流量用完（快照回空的）寫出何時恢復；其他寫暫時讀不到，下一輪再試
                error = quotaMessage(e) ?? '成交值暫時讀不到';
                if (isQuotaUsedText(e)) {
                    blocked = true;
                    break;
                }
            }
        }
        const fetchedAt = now();
        remember(rows, fetchedAt, new Set(contracts.map((c) => c.code)));
        const quotes = new Map(previous);
        for (const s of rows) quotes.set(s.code, toQuote(s));
        const today = dayOf(fetchedAt);
        state = {
            key,
            startedAt,
            fetchedAt,
            quotes,
            error,
            blocked,
            tradedToday: error !== undefined || rows.some((s) => snapDay(s) === today),
        };
        return view(state);
    })();
    inflight = { key, promise };
    const done = () => {
        if (inflight?.promise === promise) inflight = null;
    };
    promise.then(done, done);
    return promise;
}

/** 測試用：清掉共用的快取與記下的收盤價（localStorage 由測試自己清） */
export function resetEtfQuotesCache() {
    state = null;
    inflight = null;
    closes = null;
}
