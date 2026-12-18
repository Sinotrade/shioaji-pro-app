// src/ui/tab-group/drag/use-tab-drag-split.ts — 分頁拖曳的狀態與 dnd-kit 事件：開始時拍下各 group 的位置與選中，
// 拖曳中算落點（分割色塊或插入線）與預覽選中，放開時呼叫頁面給的回呼，取消（含 Esc）時還原。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/useTabDragSplit.ts、tab-drag-hover-preview.ts、tab-drag-drop-commit.ts、
//   tab-drag-gesture-lifecycle.ts、tab-drag-preview-activation.ts，以及 src/renderer/src/store/slices/tabs/tabs-drag-preview-actions.ts
// 和 Orca 的差異：狀態不在 store，改由 props 回呼（D11：onDropTab、onReorderTabs、onPreviewDragActiveTab）；
// 沒有 Electron <webview> 穿透（D8）、沒有 worktree 與 layout owner；跨 group 放下時，還原來源 group 的選中先於 onDropTab 呼叫
// （回呼要帶焦點 group，先還原再放下，焦點才會停在頁面放下後設定的 group）；
// 拖曳前的選中在按下（pointerdown capture）時就拍下，取消時還原到按下之前的焦點 group；還原時略過已不存在的 group 與分頁；
// 落點在 onDragOver 也重算（dnd-kit 換目標比移動事件晚一步），放開時再用放開的位置核對（不在任何 group 裡、
// 或和目標的 group 不同就不放）；版面卸載時立即結束拖曳（TabDragGestures），之後不呼叫任何回呼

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
import { TabDragGestures, TabDragPointerSensor, type TabDragPointerSensorOptions } from './tab-drag-pointer-sensor';
import { resolveDragPreviewTabId, resolveSourceGroupRestoreOnDrop } from './tab-drag-preview-target';
import { reorderWithinDisplayedOrder, storedIndexForDisplayedDrop } from './tab-drop-displayed-order';
import {
    captureTabGroupPanelGeometrySnapshot,
    findTabGroupPanelUnderPointer,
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
    // 按下時（焦點還沒被這一下改掉）拍的選中：拖曳開始時用它當拖曳前的狀態
    const pointerDownSnapshotRef = useRef<TabDragActivationSnapshot | null>(null);
    const mountedRef = useRef(false);
    const [gestures] = useState(() => new TabDragGestures());
    const { hoveredTabInsertion, update: updateInsertion, clear: clearInsertion } = useHoveredTabInsertion(getDragPointer);
    // 卸載時結束進行中的拖曳、拿掉全部監聽（dnd-kit 不會替自訂 sensor 收尾），之後的事件不再呼叫頁面的回呼
    useEffect(() => {
        mountedRef.current = true;
        gestures.mount();
        return () => {
            mountedRef.current = false;
            gestures.terminateAll();
            releaseMissedEndRef.current?.();
            releaseMissedEndRef.current = null;
        };
    }, [gestures]);

    const collisionDetection = useCallback<CollisionDetection>((args) => resolveTabDragCollisions(args, dragGeometryRef.current), []);

    // 選項每次都換新的話，每個分頁的拖曳監聽都會重建
    const pointerSensorOptions = useMemo<TabDragPointerSensorOptions>(
        () => ({ activationConstraint: { distance: TAB_DRAG_ACTIVATION_DISTANCE_PX }, gestures }),
        [gestures],
    );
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
        // 拖曳中 group 或分頁可能被外部關掉：只還原還在的
        const focus = snapshot.activeGroupId !== null && s.groups.some((g) => g.id === snapshot.activeGroupId) ? snapshot.activeGroupId : null;
        let restored = false;
        for (const group of s.groups) {
            if (!(group.id in snapshot.activeTabIdByGroup)) continue;
            const tabId = snapshot.activeTabIdByGroup[group.id] ?? null;
            if (tabId !== null && !group.tabOrder.includes(tabId)) continue;
            if (group.activeTabId === tabId) continue;
            s.onPreviewDragActiveTab({ groupId: group.id, tabId, activeGroupId: focus ?? group.id });
            restored = true;
        }
        if (!restored && focus !== null && s.focusedGroupId !== focus) {
            // 只換焦點：選中照目前的（拖曳前選中的分頁可能已不在）
            const focusGroup = s.groups.find((g) => g.id === focus);
            s.onPreviewDragActiveTab({ groupId: focus, tabId: focusGroup?.activeTabId ?? null, activeGroupId: focus });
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
            if (preDragActiveTabId !== null && !source.tabOrder.includes(preDragActiveTabId)) return;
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

    const takeSnapshot = useCallback((): TabDragActivationSnapshot => {
        const s = stateRef.current;
        return {
            activeGroupId: s.focusedGroupId ?? null,
            activeTabIdByGroup: Object.fromEntries(s.groups.map((g) => [g.id, g.activeTabId])),
        };
    }, [stateRef]);

    /** 掛在版面根元素的 onPointerDownCapture：在 group 因這一下改焦點之前拍下選中 */
    const onPointerDownCapture = useCallback(() => {
        if (!tabDragActiveRef.current) pointerDownSnapshotRef.current = takeSnapshot();
    }, [takeSnapshot]);

    const onDragStart = useCallback(
        (event: DragStartEvent) => {
            if (!mountedRef.current) return;
            const dragData = event.active.data.current;
            if (!isTabDragData(dragData)) {
                clearDragState();
                return;
            }
            setActiveDrag(dragData);
            tabDragActiveRef.current = true;
            const pointerId = (event.activatorEvent as Partial<PointerEvent> | null)?.pointerId;
            releaseMissedEndRef.current?.();
            releaseMissedEndRef.current = installTabDragMissedEndListeners(
                () => {
                    if (tabDragActiveRef.current) clearDragState();
                },
                typeof pointerId === 'number' ? pointerId : null,
            );
            dragGeometryRef.current = captureTabGroupPanelGeometrySnapshot(rootRef.current);
            snapshotRef.current = pointerDownSnapshotRef.current ?? takeSnapshot();
            pointerDownSnapshotRef.current = null;
        },
        [clearDragState, rootRef, takeSnapshot],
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
            if (!mountedRef.current || !tabDragActiveRef.current) return;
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
            if (!mountedRef.current) return;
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
                // 用放開的位置核對：不在任何 group 裡（含 6px 容差）就不放；dnd-kit 的目標還停在別的 group 時也不放
                const pointer = getDragPointer(e);
                const geometry = dragGeometryRef.current;
                const panelHit = pointer && geometry && geometry.entries.length > 0 ? findTabGroupPanelUnderPointer(pointer, geometry) : undefined;
                if (panelHit === null) {
                    restorePreDragActivation();
                    return;
                }
                const overGroupId = isTabDragData(overData) || isPaneDropData(overData) ? overData.groupId : null;
                if (panelHit && overGroupId !== null && overGroupId !== panelHit.groupId) {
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
        if (!mountedRef.current) return;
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
        onPointerDownCapture,
        sensors,
    };
}

export type { HoveredTabInsertion };
