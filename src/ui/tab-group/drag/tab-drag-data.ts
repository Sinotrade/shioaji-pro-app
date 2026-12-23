// src/ui/tab-group/drag/tab-drag-data.ts — 拖曳中的分頁、放置目標（group body）帶的資料。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drag-data.ts
// 和 Orca 的差異：沒有 worktreeId（每個 TabGroupSplitLayout 自己一個 DndContext）；分頁的圖示直接帶 ReactNode

import type { ReactNode } from 'react';
import type { TabGroup, TabSplitDirection } from '../../types';

export type TabDropZone = 'center' | TabSplitDirection;

export interface TabDragItemData {
    kind: 'tab';
    groupId: string;
    tabId: string;
    label: string;
    icon?: ReactNode;
}

export interface TabPaneDropData {
    kind: 'pane-body';
    groupId: string;
}

/** 放進某個 group 的 body：別的 group 都可以；同一個 group 要還有別的分頁才有意義 */
export function canDropTabIntoPaneBody({
    activeDrag,
    groups,
    overGroupId,
}: {
    activeDrag: TabDragItemData | null;
    groups: readonly TabGroup[];
    overGroupId: string;
}): boolean {
    if (!activeDrag) return false;
    const overGroup = groups.find((group) => group.id === overGroupId);
    if (!overGroup) return false;
    return activeDrag.groupId !== overGroupId || overGroup.tabOrder.length > 1;
}

export function isTabDragData(value: unknown): value is TabDragItemData {
    return Boolean(value) && typeof value === 'object' && (value as TabDragItemData).kind === 'tab';
}

export function isPaneDropData(value: unknown): value is TabPaneDropData {
    return Boolean(value) && typeof value === 'object' && (value as TabPaneDropData).kind === 'pane-body';
}
