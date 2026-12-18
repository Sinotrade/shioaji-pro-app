// src/lib/chart-price-prefs.ts — 圖表「游標移動帶價」（#58）與「十字線自由移動」（#422）偏好，persisted.
//
// 開啟：K 線圖上移動十字線即把價位帶入同商品的下單面板（舊行為）。
// 關閉（預設）：只有點擊圖表或手動輸入才改變下單價格；移動游標只顯示
// 十字線價位。被動的滑鼠移動不應改寫已填好的委託價 — 這是誤掛單的
// 安全問題，因此預設關閉，需要懸停帶價的使用者可在設定中開啟。

import { useSyncExternalStore } from 'react';

export const CHART_HOVER_PRICE_KEY = 'sj-pro-chart-hover-price';
// 十字線自由移動（#422）：開啟＝橫線與價格標籤停在游標所在價位（Normal）；
// 關閉（預設）＝維持 lightweight-charts 的 Magnet，吸到 K 棒收盤價
export const CHART_CROSSHAIR_FREE_KEY = 'sj-pro-chart-crosshair-free';

function readStored(key: string = CHART_HOVER_PRICE_KEY): boolean {
    try {
        return localStorage.getItem(key) === '1';
    } catch {
        return false;
    }
}

let hoverPick = readStored();
let crosshairFree = readStored(CHART_CROSSHAIR_FREE_KEY);
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

// 圖表可能在彈出視窗，設定在主視窗改 — 同源 storage 事件同步其他視窗
try {
    window.addEventListener('storage', (e) => {
        // 只重讀變動的那一個 key（null＝清空全部才兩個都讀）：另一個視窗改十字線
        // 不能把本視窗沒存成功的「游標移動帶價」讀回舊值
        const all = e.key === null;
        if (!all && e.key !== CHART_HOVER_PRICE_KEY && e.key !== CHART_CROSSHAIR_FREE_KEY) return;
        const next = all || e.key === CHART_HOVER_PRICE_KEY ? readStored() : hoverPick;
        const nextFree = all || e.key === CHART_CROSSHAIR_FREE_KEY ? readStored(CHART_CROSSHAIR_FREE_KEY) : crosshairFree;
        if (next !== hoverPick || nextFree !== crosshairFree) {
            hoverPick = next;
            crosshairFree = nextFree;
            emit();
        }
    });
} catch {
    // non-browser environment
}

export function getChartHoverPricePick(): boolean {
    return hoverPick;
}

export function setChartHoverPricePick(v: boolean) {
    hoverPick = v;
    try {
        localStorage.setItem(CHART_HOVER_PRICE_KEY, v ? '1' : '0');
    } catch {
        // session only
    }
    emit();
}

export function getChartCrosshairFree(): boolean {
    return crosshairFree;
}

export function setChartCrosshairFree(v: boolean) {
    crosshairFree = v;
    try {
        localStorage.setItem(CHART_CROSSHAIR_FREE_KEY, v ? '1' : '0');
    } catch {
        // session only
    }
    emit();
}

// module-level so useSyncExternalStore doesn't resubscribe every render
function subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => {
        listeners.delete(l);
    };
}

export function useChartHoverPricePick(): boolean {
    return useSyncExternalStore(subscribe, getChartHoverPricePick);
}

export function useChartCrosshairFree(): boolean {
    return useSyncExternalStore(subscribe, getChartCrosshairFree);
}

/** test-only: re-read storage as a fresh window would at module load */
export function __reloadChartPricePrefsForTest() {
    hoverPick = readStored();
    crosshairFree = readStored(CHART_CROSSHAIR_FREE_KEY);
    emit();
}
