// src/hooks/use-esc-close.ts — modal 的 Esc 關閉（modal stack）
//
// 兩個保證：
// 1. 只關最上層 — 疊層 modal（指標選單上再開自訂指標編輯器）按一次
//    Esc 只收最上面那層，不會連鎖全關（未存的編輯內容不會被帶走）。
// 2. 一律 preventDefault — use-hotkeys 的 Esc-Esc 全刪單（escCancelAll）
//    以 e.defaultPrevented 判斷「這下 Esc 已被 dialog 吃掉」，關閉
//    dialog 的那一下絕不能武裝刪單視窗（settings-dialog 同一模式）。
// 新寫的元件用這裡或 src/ui（docs/design/README.md〈介面規範〉的 UX-KEY-1）；既有元件改用這裡時，
// Esc 的結果要和 main 相同，照〈Esc 對照驗收〉在 main 與分支各做一次（UX-KEY-1）。

import { useEffect, useRef } from 'react';

type Handler = () => void;

const stack: Handler[] = [];
let listener: ((e: KeyboardEvent) => void) | null = null;

function onKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || stack.length === 0) return;
    // 按住 Esc 的 OS 連發不往下層級聯（一次按鍵只關一層）
    if (e.repeat) {
        e.preventDefault();
        return;
    }
    e.preventDefault();
    stack[stack.length - 1]!();
}

// exported for tests（元件一律走 useEscClose）；src/ui/tab-group 的拖曳鍵盤隔離（drag-keyboard-guard.ts）也用它：
// 拖曳是 pointer 事件開始的，不是 React 狀態，拖曳期間直接疊在最上層
export function pushEscHandler(h: Handler): () => void {
    if (!listener) {
        listener = onKeydown;
        // capture：搶在 use-hotkeys 的 bubble listener 之前標記
        window.addEventListener('keydown', listener, true);
    }
    stack.push(h);
    return () => {
        const i = stack.lastIndexOf(h);
        if (i >= 0) stack.splice(i, 1);
        if (stack.length === 0 && listener) {
            window.removeEventListener('keydown', listener, true);
            listener = null;
        }
    };
}

// 預設 mount 即入栈（modal 多是條件渲染，mount = 開啟）；一直掛著、用 open
// 控制顯示的元件（例如 src/ui 的 Dialog）傳 active，開著才入栈 — 關著也入栈
// 會吃掉每一下 Esc，刪單熱鍵就失效。close callback 走 ref，父層 re-render
// 換新 closure 不用重掛
export function useEscClose(onClose: Handler, active = true) {
    const ref = useRef(onClose);
    ref.current = onClose;
    useEffect(
        // 無 DOM 的環境（node 測試）沒有 window，不入栈
        () =>
            typeof window === 'undefined' || !active
                ? undefined
                : pushEscHandler(() => ref.current()),
        [active],
    );
}

// 目前疊了幾層 modal。測試用，也給需要「有 modal 開著就別搶鍵盤」的
// 面板層 hook 判斷（例如 K 線圖的畫圖工具）。
export function escStackDepth() {
    return stack.length;
}
