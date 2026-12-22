// src/lib/chart-interval.ts — K 線週期（#444）：週期 id、顯示名稱、載入天數，以及全域的「常用週期」偏好。
//
// 週期 id：`<N>m`（N 為 1–240 的整數，不補零）或 `1D`。面板存在 Block.chartInterval，
// 彈出視窗的 URL 參數 interval= 同值域。行動版用同一組 id 與 key（pm/drafts/pro-kline-interval-picker.md）。
// 常用週期（sj-pro-chart-intervals）與工具列直接顯示幾個（sj-pro-chart-interval-chips）是全域偏好，所有 K 線圖共用。
// N 分 K 的起算點（sj-pro-chart-bucket-anchor：clock 整點對齊／session 從開盤起算，#421）也是全域偏好；
// 切法本身在 chart-bucket-anchor。

import { useSyncExternalStore } from 'react';
import type { ChartBucketAnchor } from './chart-bucket-anchor';

export type ChartInterval = `${number}m` | '1D';

export const CHART_INTERVAL_MAX_MINUTES = 240;
/** 預設的週期（選單「常用」沒放的列在「其他」） */
export const CHART_INTERVALS = ['1m', '5m', '15m', '30m', '60m', '1D'] as const satisfies readonly ChartInterval[];
export const DEFAULT_CHART_INTERVAL: ChartInterval = '5m';
/** 常用週期的預設（＝改版前工具列的五顆） */
export const DEFAULT_CHART_FAVORITES: readonly ChartInterval[] = ['1m', '5m', '15m', '60m', '1D'];
export const CHART_FAVORITES_MAX = 12;
export const CHART_INTERVAL_CHIPS_MAX = 5;
export const CHART_INTERVALS_KEY = 'sj-pro-chart-intervals';
export const CHART_INTERVAL_CHIPS_KEY = 'sj-pro-chart-interval-chips';
export const CHART_BUCKET_ANCHOR_KEY = 'sj-pro-chart-bucket-anchor';
export const DEFAULT_CHART_BUCKET_ANCHOR: ChartBucketAnchor = 'clock';

const MINUTE_ID = /^([1-9]\d{0,2})m$/;

/** 合法的週期 id 才回傳，否則 null */
export function parseChartInterval(v: unknown): ChartInterval | null {
    if (v === '1D') return '1D';
    if (typeof v !== 'string') return null;
    const m = MINUTE_ID.exec(v);
    if (!m) return null;
    return Number(m[1]) <= CHART_INTERVAL_MAX_MINUTES ? (v as ChartInterval) : null;
}

export function isChartInterval(v: unknown): v is ChartInterval {
    return parseChartInterval(v) !== null;
}

/** 自訂分鐘數（輸入框的字）→ 週期 id；不是 1–240 的整數就 null */
export function customMinutesInterval(text: string): ChartInterval | null {
    const s = text.trim();
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return n >= 1 && n <= CHART_INTERVAL_MAX_MINUTES ? (`${n}m` as ChartInterval) : null;
}

export function intervalMinutes(id: ChartInterval): number {
    return id === '1D' ? 1440 : parseInt(id, 10);
}

export function intervalLabel(id: ChartInterval): string {
    return id === '1D' ? '日K' : `${parseInt(id, 10)}分`;
}

export function isPresetInterval(id: ChartInterval): boolean {
    return (CHART_INTERVALS as readonly string[]).includes(id);
}

// 只抓 1 分 K、前端聚合：取不小於 N 的最小預設週期的天數；60 分以上最多 120 天。
// 日 K 台股 240 天、美股 120 天；美股 1 分 K 多一天（週末連假）
export function fetchDaysFor(minutes: number, us: boolean): number {
    if (minutes >= 1440) return us ? 120 : 240;
    if (minutes <= 1) return us ? 4 : 3;
    if (minutes <= 5) return 10;
    if (minutes <= 15) return 20;
    if (minutes <= 30) return 30;
    if (minutes <= 60) return 60;
    return Math.min(minutes, 120);
}

// ---- 全域偏好：常用週期、工具列直接顯示幾個 ----

function readFavorites(): ChartInterval[] {
    try {
        const raw = localStorage.getItem(CHART_INTERVALS_KEY);
        if (raw === null) return [...DEFAULT_CHART_FAVORITES];
        const arr: unknown = JSON.parse(raw);
        if (!Array.isArray(arr)) return [...DEFAULT_CHART_FAVORITES];
        const out: ChartInterval[] = [];
        for (const v of arr) {
            const id = parseChartInterval(v);
            if (id && !out.includes(id) && out.length < CHART_FAVORITES_MAX) out.push(id);
        }
        return out.length ? out : [...DEFAULT_CHART_FAVORITES];
    } catch {
        return [...DEFAULT_CHART_FAVORITES];
    }
}

function readChips(): number {
    try {
        const raw = localStorage.getItem(CHART_INTERVAL_CHIPS_KEY);
        const n = raw === null ? 0 : Number(raw);
        return Number.isInteger(n) && n >= 0 && n <= CHART_INTERVAL_CHIPS_MAX ? n : 0;
    } catch {
        return 0;
    }
}

// 缺省或不認得的值＝整點對齊（升級前的行為）
function readBucketAnchor(): ChartBucketAnchor {
    try {
        return localStorage.getItem(CHART_BUCKET_ANCHOR_KEY) === 'session' ? 'session' : DEFAULT_CHART_BUCKET_ANCHOR;
    } catch {
        return DEFAULT_CHART_BUCKET_ANCHOR;
    }
}

let favorites = readFavorites();
let chips = readChips();
let bucketAnchor = readBucketAnchor();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

// 彈出視窗：設定在別的視窗改，同源 storage 事件同步
try {
    window.addEventListener('storage', (e) => {
        if (e.key !== null && e.key !== CHART_INTERVALS_KEY && e.key !== CHART_INTERVAL_CHIPS_KEY && e.key !== CHART_BUCKET_ANCHOR_KEY) return;
        favorites = readFavorites();
        chips = readChips();
        bucketAnchor = readBucketAnchor();
        emit();
    });
} catch {
    // non-browser environment
}

export function getChartFavorites(): readonly ChartInterval[] {
    return favorites;
}

/** 存常用週期：去掉不合法與重複的，最多 12 個；空清單不存（至少留一個） */
export function setChartFavorites(next: readonly ChartInterval[]) {
    const clean: ChartInterval[] = [];
    for (const v of next) {
        const id = parseChartInterval(v);
        if (id && !clean.includes(id) && clean.length < CHART_FAVORITES_MAX) clean.push(id);
    }
    if (!clean.length) return;
    favorites = clean;
    try {
        localStorage.setItem(CHART_INTERVALS_KEY, JSON.stringify(clean));
    } catch {
        // session only
    }
    emit();
}

export function resetChartFavorites() {
    favorites = [...DEFAULT_CHART_FAVORITES];
    chips = 0;
    try {
        localStorage.removeItem(CHART_INTERVALS_KEY);
        localStorage.removeItem(CHART_INTERVAL_CHIPS_KEY);
    } catch {
        // session only
    }
    emit();
}

export function getChartIntervalChips(): number {
    return chips;
}

export function setChartIntervalChips(n: number) {
    if (!Number.isInteger(n) || n < 0 || n > CHART_INTERVAL_CHIPS_MAX || n === chips) return;
    chips = n;
    try {
        localStorage.setItem(CHART_INTERVAL_CHIPS_KEY, String(n));
    } catch {
        // session only
    }
    emit();
}

export function getChartBucketAnchor(): ChartBucketAnchor {
    return bucketAnchor;
}

/** 存 N 分 K 起算點；預設值（整點對齊）不存，移除 key */
export function setChartBucketAnchor(next: ChartBucketAnchor) {
    const v: ChartBucketAnchor = next === 'session' ? 'session' : DEFAULT_CHART_BUCKET_ANCHOR;
    if (v === bucketAnchor) return;
    bucketAnchor = v;
    try {
        if (v === DEFAULT_CHART_BUCKET_ANCHOR) localStorage.removeItem(CHART_BUCKET_ANCHOR_KEY);
        else localStorage.setItem(CHART_BUCKET_ANCHOR_KEY, v);
    } catch {
        // session only
    }
    emit();
}

function subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => {
        listeners.delete(l);
    };
}

export function useChartFavorites(): readonly ChartInterval[] {
    return useSyncExternalStore(subscribe, getChartFavorites, getChartFavorites);
}

export function useChartIntervalChips(): number {
    return useSyncExternalStore(subscribe, getChartIntervalChips, getChartIntervalChips);
}

export function useChartBucketAnchor(): ChartBucketAnchor {
    return useSyncExternalStore(subscribe, getChartBucketAnchor, getChartBucketAnchor);
}

/** 測試用：重新讀 localStorage */
export function reloadChartIntervalPrefsForTest() {
    favorites = readFavorites();
    chips = readChips();
    bucketAnchor = readBucketAnchor();
    emit();
}
