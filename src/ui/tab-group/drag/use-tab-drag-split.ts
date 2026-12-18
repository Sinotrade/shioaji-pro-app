// src/ui/tab-group/drag/use-tab-drag-split.ts — 分頁拖曳的狀態與 dnd-kit 事件：開始時拍下各 group 的位置與選中，
// 拖曳中算落點（分割色塊或插入線）與預覽選中，放開時呼叫頁面給的回呼，取消（含 Esc）時還原。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/useTabDragSplit.ts、tab-drag-hover-preview.ts、tab-drag-drop-commit.ts、
//   tab-drag-gesture-lifecycle.ts、tab-drag-preview-activation.ts，以及 src/renderer/src/store/slices/tabs/tabs-drag-preview-actions.ts
// 和 Orca 的差異：狀態不在 store，改由 props 回呼（D11：onDropTab、onReorderTabs、onPreviewDragActiveTab）；
// 沒有 Electron <webview> 穿透（D8）、沒有 worktree 與 layout owner；跨 group 放下時，還原來源 group 的選中先於 onDropTab 呼叫
// （回呼要帶焦點 group，先還原再放下，焦點才會停在頁面放下後設定的 group）

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
    useSensor,
    useSensors,
    type CollisionDetection,
    type DragEndEvent,
    type DragMoveEvent,
    type DragOverEvent,
    type DragStartEvent,
    type UniqueIdentifier,
} from '@dnd-kit/core';
import type { TabGroup, TabGroupLayoutNode, TabSplitDirection } from '../../types';
import { resolveTabDragCollisions } from './tab-drag-collision';
import { isPaneDropData, isTabDragData, type TabDragItemData, type TabDropZone } from './tab-drag-data';
import { installTabDragMissedEndListeners } from './tab-drag-missed-end-listeners';
import { getDragPointer } from './tab-drag-pointer';
import { TabDragPointerSensor } from './tab-drag-pointer-sensor';
import { resolveDragPreviewTabId, resolveSourceGroupRestoreOnDrop } from './tab-drag-preview-target';
import { reorderWithinDisplayedOrder, storedIndexForDisplayedDrop } from './tab-drop-displayed-order';
import {
    captureTabGroupPanelGeometrySnapshot,
    resolveActivePaneColumnSplitTarget,
    type ActivePaneColumnSplitTarget,
    type TabGroupPanelGeometrySnapshot,
} from './tab-group-panel-split-target';
import { resolveTabInsertion, useHoveredTabInsertion, type HoveredTabInsertion } from './tab-insertion';

/** 分頁移動超過 12px 才開始拖曳（點分頁要到放開才換頁，允許手抖） */
export const TAB_DRAG_ACTIVATION_DISTANCE_PX = 12;

export function getTabPaneBodyDroppableId(groupId: string): UniqueIdentifier {
    return `tab-group-pane-body:${groupId}`;
}

export interface HoveredTabDropTarget {
    groupId: string;
    zone: TabDropZone;
    panelRect?: DOMRect;
}

interface TabDragActivationSnapshot {
    activeGroupId: string | null;
    activeTabIdByGroup: Record<string, string | null>;
}

/** 拖曳要讀的最新 props（每次 render 更新） */
export interface TabDragSplitState {
    layout: TabGroupLayoutNode;
    groups: readonly TabGroup[];
    focusedGroupId: string | undefined;
    onDropTab: (tabId: string, target: { groupId: string; index?: number; splitDirection?: TabSplitDirection }) => void;
    onReorderTabs: (groupId: string, tabOrder: string[]) => void;
    onPreviewDragActiveTab?: (args: { groupId: string; tabId: string | null; activeGroupId: string }) => void;
}

export function useTabDragSplit({
    stateRef,
    rootRef,
}: {
    stateRef: RefObject<TabDragSplitState>;
    rootRef: RefObject<HTMLElement | null>;
}) {
    const [activeDrag, setActiveDrag] = useState<TabDragItemData | null>(null);
    const [hoveredDropTarget, setHoveredDropTarget] = useState<HoveredTabDropTarget | null>(null);
    const snapshotRef = useRef<TabDragActivationSnapshot | null>(null);
    const tabDragActiveRef = useRef(false);
    const dragGeometryRef = useRef<TabGroupPanelGeometrySnapshot | null>(null);
    const lastPreviewRef = useRef<{ groupId: string; tabId: string | null } | null>(null);
    const lastHoveredTabPreviewRef = useRef<{ groupId: string; tabId: string } | null>(null);
    const releaseMissedEndRef = useRef<(() => void) | null>(null);
    const { hoveredTabInsertion, update: updateInsertion, clear: clearInsertion } = useHoveredTabInsertion(getDragPointer);
    // 卸載時拿掉漏接結束的監聽（dnd-kit 自己會取消 sensor）
    useEffect(() => () => releaseMissedEndRef.current?.(), []);

    const collisionDetection = useCallback<CollisionDetection>((args) => resolveTabDragCollisions(args, dragGeometryRef.current), []);

    // 選項每次都換新的話，每個分頁的拖曳監聽都會重建
    const pointerSensorOptions = useMemo(() => ({ activationConstraint: { distance: TAB_DRAG_ACTIVATION_DISTANCE_PX } }), []);
    const sensors = useSensors(useSensor(TabDragPointerSensor, pointerSensorOptions));

    // ---- 預覽與還原選中（Orca 的 store 動作，這裡只在真的有變時呼叫 onPreviewDragActiveTab） ----
    const preview = useCallback(
        (groupId: string, tabId: string | null, activeGroupId: string) => {
            const s = stateRef.current;
            const group = s.groups.find((g) => g.id === groupId);
            if (group?.activeTabId === tabId && s.focusedGroupId === activeGroupId) return;
            s.onPreviewDragActiveTab?.({ groupId, tabId, activeGroupId });
        },
        [stateRef],
    );

    const restorePreDragActivation = useCallback(() => {
        const snapshot = snapshotRef.current;
        const s = stateRef.current;
        if (!snapshot || !s.onPreviewDragActiveTab) return;
        const focus = snapshot.activeGroupId;
        let restored = false;
        for (const group of s.groups) {
            const tabId = snapshot.activeTabIdByGroup[group.id] ?? null;
            if (group.activeTabId === tabId) continue;
            s.onPreviewDragActiveTab({ groupId: group.id, tabId, activeGroupId: focus ?? group.id });
            restored = true;
        }
        if (!restored && focus !== null && s.focusedGroupId !== focus) {
            s.onPreviewDragActiveTab({ groupId: focus, tabId: snapshot.activeTabIdByGroup[focus] ?? null, activeGroupId: focus });
        }
    }, [stateRef]);

    const restoreSourceGroupBeforeDrop = useCallback(
        (activeData: TabDragItemData, targetGroupId: string) => {
            const snapshot = snapshotRef.current;
            if (!snapshot) return;
            const preDragActiveTabId = snapshot.activeTabIdByGroup[activeData.groupId] ?? null;
            // 移走的就是來源選中的分頁時，由頁面在 onDropTab 裡挑下一個
            if (preDragActiveTabId === activeData.tabId) return;
            const source = stateRef.current.groups.find((g) => g.id === activeData.groupId);
            if (!source || source.activeTabId === preDragActiveTabId) return;
            stateRef.current.onPreviewDragActiveTab?.({ groupId: activeData.groupId, tabId: preDragActiveTabId, activeGroupId: targetGroupId });
        },
        [stateRef],
    );

    const clearDragState = useCallback(() => {
        tabDragActiveRef.current = false;
        releaseMissedEndRef.current?.();
        releaseMissedEndRef.current = null;
        setActiveDrag(null);
        setHoveredDropTarget(null);
        clearInsertion();
        snapshotRef.current = null;
        dragGeometryRef.current = null;
        lastPreviewRef.current = null;
        lastHoveredTabPreviewRef.current = null;
    }, [clearInsertion]);

    const onDragStart = useCallback(
        (event: DragStartEvent) => {
            const dragData = event.active.data.current;
            if (!isTabDragData(dragData)) {
                clearDragState();
                return;
            }
            const s = stateRef.current;
            setActiveDrag(dragData);
            tabDragActiveRef.current = true;
            releaseMissedEndRef.current?.();
            releaseMissedEndRef.current = installTabDragMissedEndListeners(() => {
                if (tabDragActiveRef.current) clearDragState();
            });
            dragGeometryRef.current = captureTabGroupPanelGeometrySnapshot(rootRef.current);
            snapshotRef.current = {
                activeGroupId: s.focusedGroupId ?? null,
                activeTabIdByGroup: Object.fromEntries(s.groups.map((g) => [g.id, g.activeTabId])),
            };
        },
        [clearDragState, rootRef, stateRef],
    );

    const updateHoveredDropTarget = useCallback((splitTarget: ActivePaneColumnSplitTarget | null) => {
        setHoveredDropTarget((prev) => {
            if (!splitTarget) return prev === null ? prev : null;
            if (prev?.groupId === splitTarget.groupId && prev.zone === splitTarget.zone) return prev;
            return { groupId: splitTarget.groupId, zone: splitTarget.zone, panelRect: splitTarget.panelRect };
        });
    }, []);

    const onDragMove = useCallback(
        (event: DragMoveEvent | DragOverEvent) => {
            // 漏接結束的收尾可能比 dnd-kit 最後一個移動事件先跑
            if (!tabDragActiveRef.current) return;
            const activeData = event.active.data.current;
            const snapshot = snapshotRef.current;
            if (isTabDragData(activeData) && snapshot) {
                const overData = event.over?.data.current;
                if (isTabDragData(overData) && overData.tabId !== activeData.tabId) {
                    lastHoveredTabPreviewRef.current = { groupId: overData.groupId, tabId: overData.tabId };
                }
                const next = resolveDragPreviewTabId({
                    activeDrag: activeData,
                    overData,
                    preDragActiveTabIdByGroup: snapshot.activeTabIdByGroup,
                    lastHoveredTabPreview: lastHoveredTabPreviewRef.current,
                });
                const last = lastPreviewRef.current;
                if (last?.groupId !== next.groupId || last.tabId !== next.tabId) {
                    lastPreviewRef.current = next;
                    preview(next.groupId, next.tabId, next.groupId);
                }
            }
            const s = stateRef.current;
            const splitTarget = resolveActivePaneColumnSplitTarget({
                event,
                groups: s.groups,
                layout: s.layout,
                getDragPointer,
                geometry: dragGeometryRef.current,
            });
            updateHoveredDropTarget(splitTarget);
            if (splitTarget) clearInsertion();
            else updateInsertion(event);
        },
        [clearInsertion, preview, stateRef, updateHoveredDropTarget, updateInsertion],
    );

    const onDragEnd = useCallback(
        (event: DragEndEvent) => {
            if (!tabDragActiveRef.current) {
                restorePreDragActivation();
                clearDragState();
                return;
            }
            commitTabDragDrop(event);
            clearDragState();

            function commitTabDragDrop(e: DragEndEvent): void {
                const activeData = e.active.data.current;
                const overData = e.over?.data.current;
                const s = stateRef.current;
                if (!isTabDragData(activeData)) {
                    restorePreDragActivation();
                    return;
                }
                const split = resolveActivePaneColumnSplitTarget({
                    event: e,
                    groups: s.groups,
                    layout: s.layout,
                    getDragPointer,
                    geometry: dragGeometryRef.current,
                });
                if (split) {
                    if (resolveSourceGroupRestoreOnDrop(activeData, split.groupId, false)) restoreSourceGroupBeforeDrop(activeData, split.groupId);
                    s.onDropTab(activeData.tabId, { groupId: split.groupId, splitDirection: split.zone });
                    return;
                }
                if (!e.over) {
                    restorePreDragActivation();
                    return;
                }
                if (isTabDragData(overData)) {
                    const targetGroup = s.groups.find((g) => g.id === overData.groupId);
                    // 放開時重算插入的那一邊，和畫出來的插入線一致
                    const insertion = resolveTabInsertion(e, getDragPointer);
                    if (activeData.tabId === overData.tabId || !targetGroup || !insertion) {
                        restorePreDragActivation();
                        return;
                    }
                    if (activeData.groupId === overData.groupId) {
                        const nextOrder = reorderWithinDisplayedOrder(targetGroup.tabOrder, activeData.tabId, overData.tabId, insertion.side);
                        if (nextOrder) s.onReorderTabs(overData.groupId, nextOrder);
                        restorePreDragActivation();
                        return;
                    }
                    restoreSourceGroupBeforeDrop(activeData, overData.groupId);
                    s.onDropTab(activeData.tabId, {
                        groupId: overData.groupId,
                        index: storedIndexForDisplayedDrop(targetGroup.tabOrder, targetGroup.tabOrder, overData.tabId, insertion.side),
                    });
                    return;
                }
                if (isPaneDropData(overData) && activeData.groupId !== overData.groupId) {
                    restoreSourceGroupBeforeDrop(activeData, overData.groupId);
                    s.onDropTab(activeData.tabId, { groupId: overData.groupId });
                    return;
                }
                restorePreDragActivation();
            }
        },
        [clearDragState, restorePreDragActivation, restoreSourceGroupBeforeDrop, stateRef],
    );

    // Esc 或中途放棄的拖曳不會到 onDragEnd：清掉預覽、還原拖曳前的選中
    const onDragCancel = useCallback(() => {
        restorePreDragActivation();
        clearDragState();
    }, [clearDragState, restorePreDragActivation]);

    return {
        activeDrag,
        collisionDetection,
        hoveredDropTarget,
        hoveredTabInsertion,
        onDragCancel,
        onDragEnd,
        onDragMove,
        onDragStart,
        sensors,
    };
}

export type { HoveredTabInsertion };
