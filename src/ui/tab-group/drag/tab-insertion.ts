// src/ui/tab-group/drag/tab-insertion.ts — 分頁列上的插入位置：分頁不位移，只在指到的分頁左半邊或右半邊畫插入線。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-insertion.ts
// 和 Orca 的差異：沒有固定在最前面的分頁（fixedFirst）；多了 resolveTabInsertionFromStrip（在分頁列上放開時照實際位置算，不等 dnd-kit 的目標跟上）

import { useCallback, useState } from 'react';
import type { DragEndEvent, DragMoveEvent, DragOverEvent } from '@dnd-kit/core';
import { isTabDragData } from './tab-drag-data';

export interface HoveredTabInsertion {
    groupId: string;
    tabId: string;
    side: 'left' | 'right';
}

export interface TabIndicatorEdge {
    tabId: string;
    side: 'left' | 'right';
}

type DragCenter = (event: DragMoveEvent | DragOverEvent | DragEndEvent) => { x: number; y: number } | null;

export function resolveTabInsertion(event: DragMoveEvent | DragOverEvent | DragEndEvent, getDragCenter: DragCenter): HoveredTabInsertion | null {
    const overData = event.over?.data.current;
    const activeData = event.active.data.current;
    if (!event.over || !isTabDragData(activeData) || !isTabDragData(overData)) return null;
    if (activeData.tabId === overData.tabId) return null;
    const center = getDragCenter(event);
    if (!center) return null;
    const midpoint = event.over.rect.left + event.over.rect.width / 2;
    return { groupId: overData.groupId, tabId: overData.tabId, side: center.x < midpoint ? 'left' : 'right' };
}

/**
 * 照分頁列上實際的分頁位置算插入位置（分頁列上放開時用，不等 dnd-kit 的目標跟上）：分頁列的捲動層底下依序是每個分頁的外框，
 * 順序和 tabOrder 相同。規則和拖曳中的落點（tab-drag-collision.ts）一樣：只算捲動層看得到的部分，
 * 指標所在的分頁優先，不在任何分頁上時取最近的；左半邊插在左邊、右半邊插在右邊。數不合或都看不到時回傳 null
 */
export function resolveTabInsertionFromStrip(
    root: Element | null,
    groupId: string,
    tabOrder: readonly string[],
    pointer: { x: number; y: number },
): { tabId: string; side: 'left' | 'right' } | null {
    if (!root || tabOrder.length === 0) return null;
    const strip = [...root.querySelectorAll('[data-tab-group-strip-id]')].find((el) => el.getAttribute('data-tab-group-strip-id') === groupId);
    const scroller = strip?.querySelector('[data-tab-strip-scroller]');
    if (!scroller || scroller.children.length !== tabOrder.length) return null;
    const view = scroller.getBoundingClientRect();
    let best: { index: number; rect: DOMRect; distance: number } | null = null;
    for (const [index, frame] of [...scroller.children].entries()) {
        const rect = frame.getBoundingClientRect();
        const left = Math.max(rect.left, view.left);
        const right = Math.min(rect.right, view.right);
        // 捲出去的分頁不算（view 沒有寬度時是量不到，照全部算）
        if (view.width > 0 && right <= left) continue;
        const distance = Math.max(left - pointer.x, 0, pointer.x - right);
        if (!best || distance < best.distance) best = { index, rect, distance };
        if (distance === 0) break;
    }
    if (!best) return null;
    const midpoint = best.rect.left + best.rect.width / 2;
    return { tabId: tabOrder[best.index]!, side: pointer.x < midpoint ? 'left' : 'right' };
}

/** 插入線畫在哪個分頁的哪一邊：一律畫在插入位置後面那個分頁的左邊，最後一個才畫在右邊 */
export function resolveTabIndicatorEdges(orderedTabIds: readonly string[], hovered: HoveredTabInsertion | null): TabIndicatorEdge[] {
    if (!hovered || orderedTabIds.length === 0) return [];
    const hoveredIndex = orderedTabIds.indexOf(hovered.tabId);
    if (hoveredIndex === -1) return [];
    const insertionIndex = hoveredIndex + (hovered.side === 'right' ? 1 : 0);
    if (insertionIndex < orderedTabIds.length) return [{ tabId: orderedTabIds[insertionIndex]!, side: 'left' }];
    return [{ tabId: orderedTabIds[insertionIndex - 1]!, side: 'right' }];
}

function equal(a: HoveredTabInsertion | null, b: HoveredTabInsertion | null): boolean {
    if (a === b) return true;
    return a !== null && b !== null && a.groupId === b.groupId && a.tabId === b.tabId && a.side === b.side;
}

export function useHoveredTabInsertion(getDragCenter: DragCenter): {
    hoveredTabInsertion: HoveredTabInsertion | null;
    update: (event: DragMoveEvent | DragOverEvent) => void;
    clear: () => void;
} {
    const [hoveredTabInsertion, setHoveredTabInsertion] = useState<HoveredTabInsertion | null>(null);
    const update = useCallback(
        (event: DragMoveEvent | DragOverEvent) => {
            const next = resolveTabInsertion(event, getDragCenter);
            setHoveredTabInsertion((prev) => (equal(prev, next) ? prev : next));
        },
        [getDragCenter],
    );
    const clear = useCallback(() => setHoveredTabInsertion(null), []);
    return { hoveredTabInsertion, update, clear };
}
