// src/lib/shortcuts/guards.ts — 快捷鍵觸發前的共用判斷

import { useSyncExternalStore } from 'react';
import { escStackDepth } from '../../hooks/use-esc-close';

// 注音、倉頡等輸入法正在組字。Safari（WKWebView）確認組字的那一下 isComposing 已經是 false，要一起看 keyCode 229
export const isComposingKey = (e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>) => !!e.isComposing || e.keyCode === 229;

export function isTypingElement(el: EventTarget | null | undefined): boolean {
    const e = el as Partial<HTMLElement> | null | undefined;
    return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable === true);
}

// 焦點在輸入框時還能不能用：要有 ⌘／Ctrl，或是 F 鍵。
// AltGr 在 Windows 會同時報 Ctrl＋Alt，是在打字
export function worksWhileTyping(e: KeyboardEvent): boolean {
    if (e.getModifierState?.('AltGraph')) return false;
    return e.metaKey || e.ctrlKey || /^F\d+$/.test(e.code ?? '');
}

// ---- 對話框 ----

// 設定、指令面板沒有 role，用 data-blocks-shortcuts 標示
const LAYER = '[aria-modal="true"], [role="dialog"], [role="alertdialog"], [data-blocks-shortcuts]';

// 委託確認、對話框、選單或浮層開著，或正在拖曳分頁：快捷鍵不作用
export function layerOpen(): boolean {
    if (escStackDepth() > 0) return true;
    return typeof document !== 'undefined' && !!document.querySelector?.(LAYER);
}

// 設定視窗不會自己把焦點移走。用按鍵打開時焦點可能還在「確認買進」按鈕上，
// 再按 Enter 或空白鍵會在視窗後面送單，所以打開前先離開（用滑鼠打開時，點擊本來就會移走焦點）
export function openAwayFromFocus(open: () => void): () => void {
    return () => {
        (document.activeElement as HTMLElement | null)?.blur?.();
        open();
    };
}

// ---- 錄製新按鍵時，鍵盤只歸錄製 ----

let holders = 0;

export function holdKeyboard(): () => void {
    holders += 1;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        holders -= 1;
    };
}

export const keyboardHeld = () => holders > 0;

// ---- 目前的面板：最後點選或聚焦的那一格（App.tsx 的 data-block-id／data-block-type）----

export interface FocusedPanel {
    id: string;
    type: string;
}

let focused: FocusedPanel | null = null;
const listeners = new Set<() => void>();

export const getFocusedPanel = () => focused;
export const useFocusedPanel = () => useSyncExternalStore(
    (l) => {
        listeners.add(l);
        return () => {
            listeners.delete(l);
        };
    },
    getFocusedPanel,
    getFocusedPanel,
);

export function setFocusedPanel(next: FocusedPanel | null) {
    if (next?.id === focused?.id && next?.type === focused?.type) return;
    focused = next;
    for (const l of listeners) l();
}

export function trackFocusedPanel(): () => void {
    const onEvent = (e: Event) => {
        const cell = (e.target as Element | null)?.closest?.('[data-block-id]');
        const id = cell?.getAttribute('data-block-id');
        const type = cell?.getAttribute('data-block-type');
        // 點在面板以外（頂欄、對話框）不改變
        if (id && type) setFocusedPanel({ id, type });
    };
    window.addEventListener('pointerdown', onEvent, true);
    window.addEventListener('focusin', onEvent, true);
    return () => {
        window.removeEventListener('pointerdown', onEvent, true);
        window.removeEventListener('focusin', onEvent, true);
        setFocusedPanel(null);
    };
}

// ---- 一覽的「修改快捷鍵」→ 設定的快捷鍵分頁 ----

const OPEN_EVENT = 'sj-open-shortcut-settings';
export const requestShortcutSettings = () => window.dispatchEvent(new Event(OPEN_EVENT));
export function onShortcutSettingsRequest(fn: () => void): () => void {
    // 沒有瀏覽器的測試環境
    if (typeof window === 'undefined') return () => undefined;
    window.addEventListener(OPEN_EVENT, fn);
    return () => window.removeEventListener(OPEN_EVENT, fn);
}
