// src/lib/number-format-prefs.ts — 「數字千分位」偏好，persisted.
//
// 開啟（預設，和原本相同）：價格、指數、漲跌、量、金額與損益加千分位（23,456）。
// 關閉：一律不分組（23456）。輸入框、圖表價格軸與語音播報不論設定都不分組。
// 只有 src/lib/utils/format.ts 讀這個設定；畫面元件用 useNumberGrouping() 訂閱重畫。

import { useSyncExternalStore } from 'react';

export const NUMBER_GROUPING_KEY = 'sj-pro-number-grouping';

// 存 '0' 才算關；讀不到或其他值都當開
function readStored(): boolean {
    try {
        return localStorage.getItem(NUMBER_GROUPING_KEY) !== '0';
    } catch {
        return true;
    }
}

let enabled = readStored();
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

// 彈出視窗與 Agent 核可視窗：設定在主視窗改，同源 storage 事件同步其他視窗
try {
    window.addEventListener('storage', (e) => {
        if (e.key !== NUMBER_GROUPING_KEY && e.key !== null) return;
        const next = readStored();
        if (next !== enabled) {
            enabled = next;
            emit();
        }
    });
} catch {
    // non-browser environment
}

export function getNumberGrouping(): boolean {
    return enabled;
}

export function setNumberGrouping(v: boolean) {
    if (v === enabled) return;
    enabled = v;
    try {
        localStorage.setItem(NUMBER_GROUPING_KEY, v ? '1' : '0');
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

export function useNumberGrouping(): boolean {
    return useSyncExternalStore(subscribe, getNumberGrouping);
}
