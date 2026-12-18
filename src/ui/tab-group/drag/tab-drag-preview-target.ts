// src/ui/tab-group/drag/tab-drag-preview-target.ts — 拖曳中每個 group 先顯示哪個分頁（預覽），放開後要不要還原來源 group 的選中。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drag-preview-target.ts

import { isPaneDropData, isTabDragData, type TabDragItemData } from './tab-drag-data';

export interface DragPreviewTabTarget {
    groupId: string;
    tabId: string | null;
}

export function resolveDragPreviewTabId({
    activeDrag,
    overData,
    preDragActiveTabIdByGroup,
    lastHoveredTabPreview = null,
}: {
    activeDrag: TabDragItemData;
    overData: unknown;
    preDragActiveTabIdByGroup: Record<string, string | null>;
    lastHoveredTabPreview?: DragPreviewTabTarget | null;
}): DragPreviewTabTarget {
    const sourceGroupId = activeDrag.groupId;
    const sourcePreDragTabId = preDragActiveTabIdByGroup[sourceGroupId] ?? null;
    // 在分頁列上時維持來源的內容：預覽指到的分頁會讓人以為要分割那個分頁
    if (isTabDragData(overData) && overData.tabId !== activeDrag.tabId) return { groupId: sourceGroupId, tabId: sourcePreDragTabId };
    if (isPaneDropData(overData)) {
        if (lastHoveredTabPreview?.groupId === overData.groupId && lastHoveredTabPreview.tabId) return lastHoveredTabPreview;
        if (overData.groupId === sourceGroupId) return { groupId: sourceGroupId, tabId: sourcePreDragTabId };
        return { groupId: overData.groupId, tabId: preDragActiveTabIdByGroup[overData.groupId] ?? null };
    }
    return { groupId: sourceGroupId, tabId: sourcePreDragTabId };
}

/** 跨 group 放下後要還原來源 group 的選中；同一個 group 的分割保留預覽的選中 */
export function resolveSourceGroupRestoreOnDrop(activeData: TabDragItemData, targetGroupId: string, restoreSnapshot: boolean): TabDragItemData | undefined {
    if (restoreSnapshot || activeData.groupId === targetGroupId) return undefined;
    return activeData;
}
