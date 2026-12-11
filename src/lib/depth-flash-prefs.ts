// src/lib/depth-flash-prefs.ts — 「五檔點價開閃電下單」偏好，persisted.
//
// 關閉（預設，和原本相同）：點五檔價格只把價格帶入同商品的下單匣。
// 開啟：帶價之外，另外開（或沿用）這檔的閃電下單彈出視窗並對準該價（lib/flash-focus.ts）；
// 視窗收到點價先鎖定，不會送單。會多開一個能下單的視窗，所以預設關閉（UX-TRADE-10）。

import { useSyncExternalStore } from 'react';

export const DEPTH_CLICK_FLASH_KEY = 'sj-pro-depth-click-flash';

function readStored(): boolean {
    try {
        return localStorage.getItem(DEPTH_CLICK_FLASH_KEY) === '1';
    } catch {
        return false;
    }
}

let enabled = readStored();
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

// 五檔可能在彈出視窗，設定在主視窗改：同源 storage 事件同步其他視窗
try {
    window.addEventListener('storage', (e) => {
        if (e.key !== DEPTH_CLICK_FLASH_KEY && e.key !== null) return;
        const next = readStored();
        if (next !== enabled) {
            enabled = next;
            emit();
        }
    });
} catch {
    // non-browser environment
}

export function getDepthClickFlash(): boolean {
    return enabled;
}

export function setDepthClickFlash(v: boolean) {
    enabled = v;
    try {
        localStorage.setItem(DEPTH_CLICK_FLASH_KEY, v ? '1' : '0');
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

export function useDepthClickFlash(): boolean {
    return useSyncExternalStore(subscribe, getDepthClickFlash);
}
