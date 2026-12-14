// src/lib/chart-grid-prefs.ts — 圖表背景格線樣式偏好（全域單一選項，跨視窗即時同步）
//
// none ：關閉背景格線，畫面最純淨
// horz ：僅極淡水平價位格線（預設）
// both ：極淡縱橫稀疏點狀格線

import type { LineStyle } from 'lightweight-charts';
import { useSyncExternalStore } from 'react';

export type ChartGridStyle = 'none' | 'horz' | 'both';

export const CHART_GRID_KEY = 'sj-pro-chart-grid-style';
export const CHART_GRID_STYLES: ChartGridStyle[] = ['none', 'horz', 'both'];
const DEFAULT_STYLE: ChartGridStyle = 'horz';

export const CHART_GRID_OPTIONS: { key: ChartGridStyle; label: string; title: string }[] = [
    { key: 'none', label: '關閉', title: '不顯示背景格線，畫面最純淨' },
    { key: 'horz', label: '僅橫線', title: '僅顯示極淡水平價位格線（預設）' },
    { key: 'both', label: '淡方格', title: '顯示極淡縱橫點狀格線' },
];

function readStored(): ChartGridStyle {
    try {
        const v = localStorage.getItem(CHART_GRID_KEY);
        return CHART_GRID_STYLES.includes(v as ChartGridStyle) ? (v as ChartGridStyle) : DEFAULT_STYLE;
    } catch {
        return DEFAULT_STYLE;
    }
}

let current: ChartGridStyle = readStored();
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

try {
    window.addEventListener('storage', (e) => {
        if (e.key !== CHART_GRID_KEY && e.key !== null) return;
        const next = readStored();
        if (next !== current) {
            current = next;
            emit();
        }
    });
} catch {
    // non-browser environment
}

export function getChartGridStyle(): ChartGridStyle {
    return current;
}

export function setChartGridStyle(v: ChartGridStyle): void {
    current = v;
    try {
        localStorage.setItem(CHART_GRID_KEY, v);
    } catch {
        // session only
    }
    emit();
}

export function subscribeChartGridStyle(l: () => void): () => void {
    listeners.add(l);
    return () => {
        listeners.delete(l);
    };
}

export function useChartGridStyle(): ChartGridStyle {
    return useSyncExternalStore(subscribeChartGridStyle, getChartGridStyle, getChartGridStyle);
}

export function nextChartGridStyle(cur: ChartGridStyle): ChartGridStyle {
    if (cur === 'horz') return 'both';
    if (cur === 'both') return 'none';
    return 'horz';
}

export function chartGridOptions(style: ChartGridStyle, color: string) {
    if (style === 'none') {
        return {
            vertLines: { visible: false, color },
            horzLines: { visible: false, color },
        };
    }
    if (style === 'both') {
        return {
            vertLines: { visible: true, color, style: 4 as LineStyle },
            horzLines: { visible: true, color, style: 4 as LineStyle },
        };
    }
    return {
        vertLines: { visible: false, color },
        horzLines: { visible: true, color, style: 0 as LineStyle },
    };
}
