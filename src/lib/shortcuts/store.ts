// src/lib/shortcuts/store.ts — 使用者改過的快捷鍵（只存和預設不同的）
//
// 存在這台電腦的 localStorage，主視窗與彈出視窗用 storage 事件同步。
// 格式：{ v: 1, overrides: { 動作 id: [按鍵] } }；空陣列＝使用者清除。

import { useSyncExternalStore } from 'react';
import { detectPlatform, type Platform } from './keys';
import { SHORTCUTS, checkBinding, defById, sanitizeOverrides, type BindingCheck, type Overrides, type ShortcutDef } from './registry';

export const SHORTCUTS_STORAGE_KEY = 'sj-pro-shortcuts';

export interface ShortcutState {
    overrides: Overrides;
    platform: Platform;
}

function read(platform: Platform): Overrides {
    try {
        const parsed = JSON.parse(localStorage.getItem(SHORTCUTS_STORAGE_KEY) ?? 'null') as { v?: number; overrides?: unknown } | null;
        return parsed?.v === 1 ? sanitizeOverrides(parsed.overrides, platform) : {};
    } catch {
        return {};
    }
}

const platform = detectPlatform();
let state: ShortcutState = { overrides: read(platform), platform };
const listeners = new Set<() => void>();

function emit() {
    for (const l of listeners) l();
}

function commit(overrides: Overrides) {
    state = { ...state, overrides };
    try {
        if (Object.keys(overrides).length) localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify({ v: 1, overrides }));
        else localStorage.removeItem(SHORTCUTS_STORAGE_KEY);
    } catch {
        // 寫不進去就只在這次執行有效
    }
    emit();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e) => {
        // key 是 null：整個 localStorage 被清空
        if (e.key !== null && e.key !== SHORTCUTS_STORAGE_KEY) return;
        state = { ...state, overrides: read(state.platform) };
        emit();
    });
}

export const getShortcutState = () => state;

function subscribe(l: () => void) {
    listeners.add(l);
    return () => {
        listeners.delete(l);
    };
}

export const useShortcutState = () => useSyncExternalStore(subscribe, getShortcutState, getShortcutState);

// 把 d 設成 keys；和預設一樣就不存
function withKeys(overrides: Overrides, d: ShortcutDef, keys: readonly string[]): Record<string, readonly string[]> {
    const next = { ...overrides };
    if (keys.join() === d.keys.join()) delete next[d.id];
    else next[d.id] = keys;
    return next;
}

// 套用改鍵。replace：已經用這個鍵的動作改成未設定。沒有傳 replace 又有衝突、或不能用時不改，回傳檢查結果
export function setBinding(id: string, chord: string, replace = false): BindingCheck {
    const d = defById(id);
    if (!d) return { level: 'block', message: '這個按鍵不能使用' };
    const check = checkBinding(d, chord, state.overrides, state.platform);
    if (check.level === 'block' || (check.level === 'conflict' && !replace)) return check;
    let next: Overrides = state.overrides;
    if (check.level === 'conflict') for (const o of check.others) next = withKeys(next, o, []);
    commit(withKeys(next, d, [chord]));
    return { level: 'ok' };
}

export function clearBinding(id: string) {
    const d = defById(id);
    if (d?.editable) commit(withKeys(state.overrides, d, []));
}

// 還原一個。預設鍵已經給了別的動作時和改鍵一樣要先確認
export function resetBinding(id: string, replace = false): BindingCheck {
    const d = defById(id);
    if (!d || !(id in state.overrides)) return { level: 'ok' };
    if (d.keys[0]) return setBinding(id, d.keys[0], replace);
    commit(withKeys(state.overrides, d, []));
    return { level: 'ok' };
}

export function resetAllBindings() {
    commit({});
}

export const changedShortcuts = (overrides: Overrides) => SHORTCUTS.filter((d) => d.id in overrides);

/** 測試與截圖用：換平台並重新讀取 */
export function __setShortcutPlatformForTests(p: Platform) {
    state = { overrides: read(p), platform: p };
    emit();
}
