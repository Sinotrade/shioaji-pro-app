// src/lib/shortcuts/panels.ts — 快捷鍵切到面板、切面板裡的分頁（#406）
//
// 焦點放在面板本身（或面板裡標了 data-panel-focus 的容器），不放在按鈕或輸入框：
// 切過去後按 Enter、空白鍵不會按到送單鈕（UX-TRADE-6）。

import { useEffect, useRef } from 'react';
import type { BlockType } from '../workspace';
import { getFocusedPanel } from './guards';

export type DockTab = 'positions' | 'orders' | 'account';
export interface PanelTarget {
    type: BlockType;
    tab?: DockTab;
    // 版面上沒有 type 時改找這一種。只放焦點，不換面板裡的模式，也不啟用閃電下單
    fallback?: BlockType;
}

/** 登錄表的動作 id → 面板 */
export const PANEL_SHORTCUTS: Readonly<Record<string, PanelTarget>> = {
    'panel.watchlist': { type: 'watchlist' },
    'panel.chart': { type: 'chart' },
    'panel.ticket': { type: 'ticket', fallback: 'flash' },
    'panel.flash': { type: 'flash' },
    'panel.positions': { type: 'dock', tab: 'positions' },
    'panel.orders': { type: 'dock', tab: 'orders' },
    'panel.account': { type: 'dock', tab: 'account' },
    'panel.depth': { type: 'depth' },
    'panel.tape': { type: 'tape' },
    'panel.conditional': { type: 'conditional' },
    'panel.assistant': { type: 'assistant' },
};

const DOCK_TAB_EVENT = 'sj-dock-tab';

/** 持倉／委託／帳務面板：只換分頁，不動篩選（待確認卡的「開啟委託查詢」才會重設，見 dock-events.ts） */
export function useDockTabRequest(onTab: (tab: DockTab) => void) {
    const latest = useRef(onTab);
    latest.current = onTab;
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const handler = (e: Event) => latest.current((e as CustomEvent<DockTab>).detail);
        window.addEventListener(DOCK_TAB_EVENT, handler);
        return () => window.removeEventListener(DOCK_TAB_EVENT, handler);
    }, []);
}

function focusBox(cell: HTMLElement) {
    const el = cell.querySelector<HTMLElement>('[data-panel-focus]') ?? cell;
    // 只在這一次給 tabindex：平常點面板空白處時，焦點的去向和以前一樣
    if (!el.hasAttribute('tabindex')) {
        el.tabIndex = -1;
        el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true });
    }
    el.focus({ preventScroll: true });
}

// 由上到下、由左到右
function cellsOf(type: BlockType): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>(`[data-block-type="${type}"]`)]
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)
        .map(({ el }) => el);
}

/** 切到版面上的面板，回傳那一格的 id；沒有這種面板是 null。目前就在這種面板時換下一個（由上到下、由左到右） */
export function focusPanel({ type, tab, fallback }: PanelTarget): string | null {
    const cells = cellsOf(type);
    if (!cells.length) return fallback ? focusPanel({ type: fallback }) : null;
    const at = cells.findIndex((el) => el.dataset.blockId === getFocusedPanel()?.id);
    const cell = cells[(at + 1) % cells.length]!;
    if (tab) window.dispatchEvent(new CustomEvent(DOCK_TAB_EVENT, { detail: tab }));
    focusBox(cell);
    return cell.dataset.blockId!;
}

/** 等面板畫出來再處理：剛加的面板要等格線再更新一次才會出現，下一格畫面還找不到。最多找 30 格 */
export function whenPanelShown(id: string, run: (cell: HTMLElement) => void, tries = 30) {
    requestAnimationFrame(() => {
        const cell = document.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
        if (cell) run(cell);
        else if (tries > 1) whenPanelShown(id, run, tries - 1);
    });
}

/** 目前面板的上一個／下一個分頁（頭尾相接）。等於點那個分頁 */
export function stepPanelTab(step: 1 | -1) {
    const id = getFocusedPanel()?.id;
    const cell = id && document.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
    if (!cell) return;
    // 有好幾排分頁（Agent 的分割畫面）時用焦點附近的那一排
    let list: Element | null = null;
    for (let el = document.activeElement; el && cell.contains(el) && !list; el = el.parentElement) list = el.querySelector('[role="tablist"]');
    list ??= cell.querySelector('[role="tablist"]');
    const tabs = [...(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])]
        .filter((t) => !t.hasAttribute('disabled') && t.getAttribute('aria-disabled') !== 'true');
    if (tabs.length < 2) return;
    const at = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    const next = tabs[(Math.max(at, 0) + step + tabs.length) % tabs.length]!;
    const onTab = tabs.includes(document.activeElement as HTMLElement);
    next.click();
    // 焦點原本在分頁上就跟著走；原本在被換掉的內容裡會掉到 body，放回面板
    requestAnimationFrame(() => {
        if (onTab) next.focus();
        else if (!cell.contains(document.activeElement)) focusBox(cell);
    });
}
