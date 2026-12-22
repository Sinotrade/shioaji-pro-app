// src/hooks/use-dialog-focus.ts — 自己畫的視窗（不是 src/ui 的 Dialog）開著時，焦點留在視窗裡
//
// 打開時焦點移到視窗本身（會送單、刪單或平倉的視窗用 autoFocus 放在「取消」或「關閉」），Tab 在視窗裡繞，不會走到後面的面板：焦點落在後面的
// 「確認買進」時，按 Enter 會在視窗後面送單（UX-TRADE-6）。
// 新的視窗用 src/ui 的 Dialog，它已經做到這些。

import { useEffect, type RefObject } from 'react';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]';
const LAYER = '[aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const PANEL = '[data-block-id]';

export function useDialogFocus(ref: RefObject<HTMLElement | null>, open: boolean) {
    useEffect(() => {
        const node = ref.current;
        if (!open || !node) return;
        const previous = document.activeElement as HTMLElement | null;
        // 視窗用 autoFocus 把焦點放在「取消」或「關閉」時照它的
        if (!node.contains(previous)) node.focus({ preventScroll: true });
        const onKeydown = (e: KeyboardEvent) => {
            if (e.key !== 'Tab' || e.defaultPrevented) return;
            const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.getClientRects().length);
            const first = items[0], last = items.at(-1);
            const at = document.activeElement;
            if (!first || !last) {
                e.preventDefault();
                node.focus();
            } else if (e.shiftKey ? at === first || at === node : at === last) {
                e.preventDefault();
                (e.shiftKey ? last : first).focus();
            }
        };
        // 其他走出去的路：焦點所在的按鈕消失後再按 Tab、開啟它的選單關閉時把焦點拿回去。
        // 疊在上面的視窗與選單（例如委託確認）照常拿焦點
        const onFocusIn = (e: FocusEvent) => {
            const el = e.target as Element | null;
            if (!el || node.contains(el) || el.closest?.(LAYER)) return;
            const above = [...document.querySelectorAll('[aria-modal="true"]')].some((m) => m !== node && !m.contains(node));
            if (!above) node.focus({ preventScroll: true });
        };
        node.addEventListener('keydown', onKeydown);
        document.addEventListener('focusin', onFocusIn);
        return () => {
            node.removeEventListener('keydown', onKeydown);
            document.removeEventListener('focusin', onFocusIn);
            // 不回到面板裡：用 Enter 關掉視窗、手還按著時，連發的 Enter 會按到那個按鈕
            if (previous?.isConnected && !previous.closest(PANEL)) previous.focus({ preventScroll: true });
        };
    }, [ref, open]);
}
