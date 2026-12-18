// src/lib/chart-intervals.ts — K 線週期的顯示資料與收藏（全域偏好，所有圖表共用）
// 週期的存檔值（ChartInterval）定義在 workspace.ts

import { useSyncExternalStore } from 'react';
import { MONTH_MINUTES, WEEK_MINUTES } from './utils/kbars';
import { CHART_INTERVALS, isChartInterval, type ChartInterval } from './workspace';

export type ChartIntervalGroup = 'minute' | 'hour' | 'day';

export interface ChartIntervalMeta {
    id: ChartInterval;
    minutes: number;
    group: ChartIntervalGroup;
    /** 上方橫列 */
    short: string;
    /** 下拉選單 */
    long: string;
}

const meta = (id: ChartInterval, minutes: number, group: ChartIntervalGroup, short: string, long: string): ChartIntervalMeta =>
    ({ id, minutes, group, short, long });
const minute = (n: number) => meta(`${n}m` as ChartInterval, n, 'minute', `${n}分`, `${n} 分鐘`);
const hour = (n: number) => meta(`${n * 60}m` as ChartInterval, n * 60, 'hour', `${n}h`, `${n} 小時`);

/** 由短到長 */
export const CHART_INTERVAL_METAS: readonly ChartIntervalMeta[] = [
    ...[1, 2, 3, 5, 10, 15, 20, 30, 45].map(minute),
    ...[1, 2, 3, 4].map(hour),
    meta('1D', 1440, 'day', 'D', '1 天'),
    meta('1W', WEEK_MINUTES, 'day', 'W', '1 週'),
    meta('1M', MONTH_MINUTES, 'day', 'M', '1 月'),
];

export const CHART_INTERVAL_GROUPS: readonly { key: ChartIntervalGroup; label: string }[] = [
    { key: 'minute', label: '分' },
    { key: 'hour', label: '小時' },
    { key: 'day', label: '天' },
];

export const CHART_INTERVAL_FAVORITES_KEY = 'sj-pro-chart-interval-favorites';
/** 使用者沒有自行設定過才套用 */
export const DEFAULT_INTERVAL_FAVORITES: readonly ChartInterval[] = ['1m', '5m', '15m', '60m', '1D'];

const sorted = (ids: readonly ChartInterval[]) => CHART_INTERVALS.filter((id) => ids.includes(id));

function read(): readonly ChartInterval[] {
    try {
        const raw = localStorage.getItem(CHART_INTERVAL_FAVORITES_KEY);
        if (raw === null) return DEFAULT_INTERVAL_FAVORITES;
        const value: unknown = JSON.parse(raw);
        // 全部取消收藏（[]）也是使用者的設定
        return Array.isArray(value) ? sorted(value.filter(isChartInterval)) : DEFAULT_INTERVAL_FAVORITES;
    } catch {
        return DEFAULT_INTERVAL_FAVORITES;
    }
}

let cache: { raw: string; value: readonly ChartInterval[] } | null = null;
function snapshot(): readonly ChartInterval[] {
    let raw: string;
    try {
        raw = localStorage.getItem(CHART_INTERVAL_FAVORITES_KEY) ?? '';
    } catch {
        raw = '';
    }
    if (!cache || cache.raw !== raw) cache = { raw, value: read() };
    return cache.value;
}

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
function subscribe(listener: () => void) {
    listeners.add(listener);
    // 別的視窗（彈出視窗／主視窗）改了收藏
    const onStorage = (e: StorageEvent) => {
        if (e.key === CHART_INTERVAL_FAVORITES_KEY || e.key === null) listener();
    };
    window.addEventListener?.('storage', onStorage);
    return () => {
        listeners.delete(listener);
        window.removeEventListener?.('storage', onStorage);
    };
}

export function toggleIntervalFavorite(id: ChartInterval) {
    const current = snapshot();
    const next = sorted(current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
    try {
        localStorage.setItem(CHART_INTERVAL_FAVORITES_KEY, JSON.stringify(next));
    } catch {
        // 寫不進去：本次仍照使用者的選擇顯示
        cache = { raw: '', value: next };
    }
    emit();
}

export const useIntervalFavorites = () => useSyncExternalStore(subscribe, snapshot);
