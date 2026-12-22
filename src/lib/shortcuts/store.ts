// src/lib/shortcuts/store.ts — 使用者改過的快捷鍵（只存和預設不同的）
//
// 存在這台電腦的 localStorage，主視窗與彈出視窗用 storage 事件同步。
// 格式：{ v: 1, overrides: { 動作 id: [按鍵] } }；空陣列＝使用者清除。
// 未知的動作與欄位原樣留著；整份是更新的格式（v 不是 1）時不改寫，這裡的修改只在這次執行有效。

import { useSyncExternalStore } from 'react';
import { detectPlatform, type Platform } from './keys';
import { SHORTCUTS, checkBinding, defById, isUsableOverride, sanitizeOverrides, toBinding, yieldDefaults, type BindingCheck, type Overrides, type ShortcutDef } from './registry';

export const SHORTCUTS_STORAGE_KEY = 'sj-pro-shortcuts';

export interface ShortcutState {
    // 使用者改的，加上因此讓出預設鍵的動作（空陣列）
    overrides: Overrides;
    platform: Platform;
    // 存著的是更新版本的格式：修改不會存
    newerData: boolean;
}

type Saved = { v?: unknown; overrides?: unknown } & Record<string, unknown>;
const isRecord = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function load(): Saved {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(SHORTCUTS_STORAGE_KEY) ?? 'null');
        return isRecord(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

// 使用者自己設的，不含讓出預設鍵的
let own: Overrides = {};
// 沒有存進去（寫入失敗或是更新的格式）：只在這次執行有效，不能再用存檔蓋掉
let memoryOnly = false;

function read(platform: Platform): ShortcutState {
    const saved = load();
    const newerData = saved.v !== undefined && saved.v !== 1;
    own = saved.v === 1 ? sanitizeOverrides(saved.overrides, platform) : {};
    memoryOnly = newerData;
    return { overrides: yieldDefaults(own, platform), platform, newerData };
}

let state: ShortcutState = read(detectPlatform());
const listeners = new Set<() => void>();

function emit() {
    for (const l of listeners) l();
}

// 改之前重讀：別的視窗剛改的可能還沒通知到
function refresh() {
    if (!memoryOnly) state = read(state.platform);
}

function commit(next: Overrides) {
    own = next;
    state = { ...state, overrides: yieldDefaults(own, state.platform) };
    if (!state.newerData) {
        try {
            const saved = load();
            const kept = Object.entries(isRecord(saved.overrides) ? saved.overrides : {}).filter(([id, keys]) => !isUsableOverride(id, keys, state.platform));
            const data = { ...saved, v: 1, overrides: { ...Object.fromEntries(kept), ...own } };
            if (Object.keys(data.overrides).length || Object.keys(data).length > 2) localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(data));
            else localStorage.removeItem(SHORTCUTS_STORAGE_KEY);
            memoryOnly = false;
        } catch {
            memoryOnly = true;
        }
    }
    emit();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e) => {
        // key 是 null：整個 localStorage 被清空
        if (e.key !== null && e.key !== SHORTCUTS_STORAGE_KEY) return;
        state = read(state.platform);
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
export function setBinding(id: string, pressed: string, replace = false): BindingCheck {
    const d = defById(id);
    if (!d) return { level: 'block', message: '這個按鍵不能使用' };
    const chord = toBinding(d, pressed);
    refresh();
    const check = checkBinding(d, chord, state.overrides, state.platform);
    if (check.level === 'block' || (check.level === 'conflict' && !replace)) return check;
    let next: Overrides = own;
    if (check.level === 'conflict') for (const o of check.others) next = withKeys(next, o, []);
    commit(withKeys(next, d, [chord]));
    return { level: 'ok' };
}

export function clearBinding(id: string) {
    const d = defById(id);
    if (!d?.editable) return;
    refresh();
    commit(withKeys(own, d, []));
}

// 還原一個。預設鍵已經給了別的動作時和改鍵一樣要先確認
export function resetBinding(id: string, replace = false): BindingCheck {
    const d = defById(id);
    refresh();
    if (!d || !(id in state.overrides)) return { level: 'ok' };
    if (d.keys[0]) return setBinding(id, d.keys[0], replace);
    commit(withKeys(own, d, []));
    return { level: 'ok' };
}

export function resetAllBindings() {
    commit({});
}

export const changedShortcuts = (overrides: Overrides) => SHORTCUTS.filter((d) => d.id in overrides);

/** 測試與截圖用：換平台並重新讀取 */
export function __setShortcutPlatformForTests(p: Platform) {
    state = read(p);
    emit();
}
