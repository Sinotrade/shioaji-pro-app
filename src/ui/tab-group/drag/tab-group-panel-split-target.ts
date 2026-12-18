// src/ui/tab-group/drag/tab-group-panel-split-target.ts — 拖曳開始時拍下每個 group 的位置，之後判斷指標在哪個 group、
// 會不會開新的分割。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-group-panel-split-target.ts
// 和 Orca 的差異：只在 TabGroupSplitLayout 自己的根元素裡找 group（D7，不用 document 查 worktree）；
// 分頁列高度量實際的 [data-tab-group-strip-id]（D6）；沒有 Orca 伺服器端工作區的判斷；分頁列上一律不分割（照指標位置，D15）

import type { DragEndEvent, DragMoveEvent, DragOverEvent } from '@dnd-kit/core';
import type { TabGroup, TabGroupLayoutNode } from '../../types';
import { isPaneColumnSplitDropNoOp } from '../tab-group-layout-tree';
import { resolvePaneColumnEdgeZone, type PaneColumnSplitTarget } from './tab-drop-zone';
import { canDropTabIntoPaneBody, isPaneDropData, isTabDragData, type TabDragItemData } from './tab-drag-data';

export const TAB_GROUP_BODY_ATTRIBUTE = 'data-tab-group-body-id';
export const TAB_GROUP_STRIP_ATTRIBUTE = 'data-tab-group-strip-id';
export const TAB_GROUP_LAYOUT_ATTRIBUTE = 'data-tab-group-split-layout';

export interface TabGroupPanelGeometryEntry {
    groupId: string;
    panelRect: DOMRect;
    bodyRect: DOMRect;
    /** 分頁列的實際高度（字級放大時跟著變） */
    stripHeight: number;
}

export interface TabGroupPanelGeometrySnapshot {
    entries: TabGroupPanelGeometryEntry[];
    byGroupId: Map<string, TabGroupPanelGeometryEntry>;
}

export type ActivePaneColumnSplitTarget = PaneColumnSplitTarget & { panelRect?: DOMRect };

/** 這個版面自己的 group body（巢狀在別的版面裡的不算） */
export function layoutGroupBodies(root: HTMLElement | null): HTMLElement[] {
    if (!root) return [];
    return [...root.querySelectorAll<HTMLElement>(`[${TAB_GROUP_BODY_ATTRIBUTE}]`)].filter(
        (body) => body.closest(`[${TAB_GROUP_LAYOUT_ATTRIBUTE}]`) === root,
    );
}

function measureStripHeight(panel: HTMLElement, panelRect: DOMRect, bodyRect: DOMRect): number {
    const strip = panel.querySelector<HTMLElement>(`[${TAB_GROUP_STRIP_ATTRIBUTE}]`);
    const height = strip?.getBoundingClientRect().height ?? 0;
    return height > 0 ? height : Math.max(0, bodyRect.top - panelRect.top);
}

export function captureTabGroupPanelGeometrySnapshot(root: HTMLElement | null): TabGroupPanelGeometrySnapshot {
    const entries: TabGroupPanelGeometryEntry[] = [];
    for (const body of layoutGroupBodies(root)) {
        const groupId = body.getAttribute(TAB_GROUP_BODY_ATTRIBUTE);
        const panel = body.parentElement;
        if (!groupId || !panel) continue;
        const panelRect = panel.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        entries.push({ groupId, panelRect, bodyRect, stripHeight: measureStripHeight(panel, panelRect, bodyRect) });
    }
    return { entries, byGroupId: new Map(entries.map((entry) => [entry.groupId, entry])) };
}

// 指標在兩個 group 之間的縫上（或剛超出一點）時，算最近的那個
const GUTTER_DROP_REACH_PX = 6;

function distanceToPanel(pointer: { x: number; y: number }, rect: DOMRect): number {
    const dx = Math.max(rect.left - pointer.x, 0, pointer.x - rect.right);
    const dy = Math.max(rect.top - pointer.y, 0, pointer.y - rect.bottom);
    return Math.hypot(dx, dy);
}

function nearestPanel(
    panels: readonly TabGroupPanelGeometryEntry[],
    pointer: { x: number; y: number },
    reachPx: number,
): TabGroupPanelGeometryEntry | null {
    let nearest: TabGroupPanelGeometryEntry | null = null;
    let nearestDistance = reachPx;
    for (const panel of panels) {
        const distance = distanceToPanel(pointer, panel.panelRect);
        if (distance === 0) return panel;
        if (distance <= nearestDistance) {
            nearest = panel;
            nearestDistance = distance;
        }
    }
    return nearest;
}

/** 指標所在的 group；不在任何 group 裡時，6px 內最近的（只有一個 group 時不算） */
export function findTabGroupPanelUnderPointer(
    pointer: { x: number; y: number },
    geometry: TabGroupPanelGeometrySnapshot,
): TabGroupPanelGeometryEntry | null {
    return nearestPanel(geometry.entries, pointer, geometry.entries.length > 1 ? GUTTER_DROP_REACH_PX : 0);
}

/** 縫上的指標當成在它歸屬那個 group 最近的邊上 */
function clampToPanel(pointer: { x: number; y: number }, rect: DOMRect): { x: number; y: number } {
    return { x: Math.min(Math.max(pointer.x, rect.left), rect.right), y: Math.min(Math.max(pointer.y, rect.top), rect.bottom) };
}

export function resolvePanelEdgePaneColumnSplit({
    activeDrag,
    targetGroupId,
    pointer,
    groups,
    layout,
    entry,
}: {
    activeDrag: TabDragItemData;
    targetGroupId: string;
    pointer: { x: number; y: number };
    groups: readonly TabGroup[];
    layout: TabGroupLayoutNode | undefined;
    entry: TabGroupPanelGeometryEntry | undefined;
}): PaneColumnSplitTarget | null {
    if (!entry) return null;
    const { panelRect, bodyRect, stripHeight } = entry;
    // 指標要在 group 裡：dnd-kit 離開後可能還留著最近的目標
    if (
        pointer.x < panelRect.left ||
        pointer.x > panelRect.left + panelRect.width ||
        pointer.y < panelRect.top ||
        pointer.y > panelRect.top + panelRect.height
    ) {
        return null;
    }
    const zone = resolvePaneColumnEdgeZone(panelRect, pointer, { bodyRect, tabStripHeightPx: stripHeight });
    if (!zone) return null;
    const sourceGroup = groups.find((group) => group.id === activeDrag.groupId);
    if (
        isPaneColumnSplitDropNoOp({
            sourceGroupId: activeDrag.groupId,
            targetGroupId,
            splitDirection: zone,
            sourceTabCount: sourceGroup?.tabOrder.length ?? 0,
            layout,
        })
    ) {
        return null;
    }
    if (activeDrag.groupId === targetGroupId && !canDropTabIntoPaneBody({ activeDrag, groups, overGroupId: targetGroupId })) return null;
    return { groupId: targetGroupId, zone };
}

export function resolveActivePaneColumnSplitTarget({
    event,
    groups,
    layout,
    getDragPointer,
    geometry,
}: {
    event: DragMoveEvent | DragOverEvent | DragEndEvent;
    groups: readonly TabGroup[];
    layout: TabGroupLayoutNode | undefined;
    getDragPointer: (event: DragMoveEvent | DragOverEvent | DragEndEvent) => { x: number; y: number } | null;
    geometry: TabGroupPanelGeometrySnapshot | null;
}): ActivePaneColumnSplitTarget | null {
    const activeData = event.active.data.current;
    const rawPointer = getDragPointer(event);
    if (!isTabDragData(activeData) || !rawPointer || !geometry) return null;

    const overData = event.over?.data.current;
    const panelHit = findTabGroupPanelUnderPointer(rawPointer, geometry);
    const pointer = panelHit ? clampToPanel(rawPointer, panelHit.panelRect) : rawPointer;

    // 分頁列上留給插入與排序；只有 body 的邊緣才開新的分割。照指標的位置判斷，不看 dnd-kit 的目標
    // （剛從 body 移到分頁列時目標還停在 body，Orca 這時會開分割）
    if (panelHit && pointer.y < panelHit.panelRect.top + panelHit.stripHeight) return null;
    if (isTabDragData(overData) && !panelHit) return null;

    const targetGroupId =
        panelHit?.groupId ?? (isTabDragData(overData) ? overData.groupId : null) ?? (isPaneDropData(overData) ? overData.groupId : null);
    if (!targetGroupId) return null;

    const entry = panelHit?.groupId === targetGroupId ? panelHit : geometry.byGroupId.get(targetGroupId);
    const splitTarget = resolvePanelEdgePaneColumnSplit({ activeDrag: activeData, targetGroupId, pointer, groups, layout, entry });
    return splitTarget ? { ...splitTarget, panelRect: entry?.panelRect } : null;
}
