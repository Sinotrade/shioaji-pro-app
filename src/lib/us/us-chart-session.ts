// src/lib/us/us-chart-session.ts — 美股圖表（K 線、當日走勢）的盤別選擇
//
// 五個選項，單選：全時段（夜盤＋盤前＋一般盤＋盤後）、一般盤（預設）、盤前、
// 盤後、夜盤。時間一律美東 ET：
//   - 夜盤：前一天 21:00–04:00（Nasdaq 23x5，2026-12-07 交易日起；更早沒有資料）
//   - 盤前 04:00–09:30、一般盤 09:30–16:00、盤後 16:00–20:00
//   - 20:00–21:00 維護暫停；交易日在 21:00 換日
// 盤別一律看成交（tick）與歷史 K 線（Session 欄）的 session，不用時間推。
//
// 存檔值沿用兩個圖表既有的時段欄位（workspace Block.chartSession／
// intradaySession、彈出視窗的 session 參數）：一般盤是各自的預設值（K 線 'all'、
// 走勢 'auto'），其餘是美股專用值。舊版的「含盤前盤後」存的是 'ext'，直接讀成
// 全時段（存檔不必改寫）。

import type { ChartSessionMode, IntradaySessionMode, SessionKind, SessionWindow } from '../intraday-session';
import type { UsHistorySession } from './us-history';
import { isUsExtendedTrade, isUsRegularTrade, US_TRADING_DAY_SHIFT_SEC } from './us-quotes';

export type UsChartSession = 'all' | 'regular' | 'pre' | 'after' | 'overnight';

/** 「全時段」是暫定名稱：改名只改這裡 */
export const US_ALL_SESSIONS_LABEL = '全時段';

export const US_CHART_SESSIONS: readonly { key: UsChartSession; label: string; title: string }[] = [
    { key: 'all', label: US_ALL_SESSIONS_LABEL, title: '美東時間・夜盤＋盤前＋一般盤＋盤後（前一天 21:00 到 20:00）' },
    { key: 'regular', label: '一般盤', title: '美東時間・一般盤 09:30–16:00' },
    { key: 'pre', label: '盤前', title: '美東時間・盤前 04:00–09:30' },
    { key: 'after', label: '盤後', title: '美東時間・盤後 16:00–20:00' },
    { key: 'overnight', label: '夜盤', title: '美東時間・夜盤 21:00–隔天 04:00（2026-12-07 交易日起）' },
];

export function usChartSessionLabel(s: UsChartSession): string {
    return US_CHART_SESSIONS.find((x) => x.key === s)!.label;
}

export function usChartSessionTitle(s: UsChartSession): string {
    return US_CHART_SESSIONS.find((x) => x.key === s)!.title;
}

/** 存檔值（K 線或走勢的時段欄位）→ 美股盤別；不認得的值（含台股的日盤／夜盤）都是一般盤 */
export function usChartSessionOf(v: unknown): UsChartSession {
    switch (v) {
        case 'ext':
            return 'all';
        case 'pre':
            return 'pre';
        case 'after':
            return 'after';
        case 'overnight':
            return 'overnight';
        default:
            return 'regular';
    }
}

/** 美股盤別 → K 線的存檔值（一般盤＝K 線預設 all） */
export function usChartSessionValue(s: UsChartSession): ChartSessionMode {
    return s === 'regular' ? 'all' : s === 'all' ? 'ext' : s;
}

/** 美股盤別 → 走勢的存檔值（一般盤＝走勢預設 auto） */
export function usIntradaySessionValue(s: UsChartSession): IntradaySessionMode {
    return s === 'regular' ? 'auto' : s === 'all' ? 'ext' : s;
}

/** 盤別的時段框架種類（intraday-session sessionWindowFor） */
export function usSessionKind(s: UsChartSession): SessionKind {
    switch (s) {
        case 'all':
            return 'US_ALL';
        case 'pre':
            return 'US_PRE';
        case 'after':
            return 'US_AFTER';
        case 'overnight':
            return 'US_NIGHT';
        default:
            return 'US';
    }
}

const KBAR_SESSIONS: Record<Exclude<UsChartSession, 'regular'>, readonly UsHistorySession[]> = {
    all: ['Overnight', 'PreMarket', 'Regular', 'AfterHours'],
    pre: ['PreMarket'],
    after: ['AfterHours'],
    overnight: ['Overnight'],
};

/** kbars 要帶的 sessions；一般盤不帶（伺服器預設就是一般盤，舊 sidecar 也一樣） */
export function usKbarSessions(s: UsChartSession): readonly UsHistorySession[] | undefined {
    return s === 'regular' ? undefined : KBAR_SESSIONS[s];
}

/** 舊 sidecar 沒給延長時段歷史時，從記憶體補的盤別（一般盤以外） */
export function usLiveFallbackSessions(s: UsChartSession): readonly UsHistorySession[] {
    return s === 'regular' ? [] : KBAR_SESSIONS[s].filter((x) => x !== 'Regular');
}

/**
 * 這筆即時成交要不要畫進這個盤別（只看 session）：
 * - 一般盤：Regular，加上收盤競價那幾秒的 AfterHours（歷史 16:00 那根有含它）
 * - 盤後：AfterHours，但不含收盤競價
 * - 盤前／夜盤：PreMarket／Overnight
 * - 全時段：以上全部；session 不明（Unknown）的成交一律不畫
 */
export function usSessionAcceptsTrade(s: UsChartSession, session: string | null | undefined, wallSec: number): boolean {
    switch (s) {
        case 'regular':
            return isUsRegularTrade(session, wallSec);
        case 'all':
            return isUsRegularTrade(session, wallSec) || isUsExtendedTrade(session, wallSec);
        case 'pre':
            return session === 'PreMarket';
        case 'after':
            return session === 'AfterHours' && !isUsRegularTrade(session, wallSec);
        case 'overnight':
            return session === 'Overnight';
    }
}

/**
 * 參考價退路的截止點：框架所屬交易日（框架結束日）的開始，即前一天 21:00。
 * 參考價是前一個交易日的一般盤收盤，所以只能找這之前的一般盤 K；用盤別框架
 * 的開始（例如盤後的當天 16:00）會拿到當天自己的收盤。
 */
export function usReferenceCutoff(win: SessionWindow): number {
    return Math.floor(win.end / 86400) * 86400 - US_TRADING_DAY_SHIFT_SEC;
}
