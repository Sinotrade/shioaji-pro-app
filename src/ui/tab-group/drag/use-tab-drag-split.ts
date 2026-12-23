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
import { resolveTabInsertion, resolveTabInsertionFromStrip, useHoveredTabInsertion, type HoveredTabInsertion } from './tab-insertion';
import { collectLayoutGroupIds } from '../tab-group-layout-tree';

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
    onFocusGroup: (groupId: string) => void;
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
    // 依指標分開記：別的指標裝置（例：觸控拖曳時滑鼠也按下）不能蓋掉開始拖曳那根指標的快照
    const pointerDownSnapshotsRef = useRef(new Map<number, TabDragActivationSnapshot>());
    // 開始拖曳時的來源（dnd-kit 的 active 資料可能換成外部搬動後重新掛上的分頁的）
    const dragOriginRef = useRef<TabDragItemData | null>(null);
    const mountedRef = useRef(false);
    const gestureSettledRef = useRef<() => void>(() => undefined);
    const [gestures] = useState(() => new TabDragGestures(() => gestureSettledRef.current()));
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
            // 拍下的選中可能已被外部關掉：照目前的狀態核對，不在的分頁改用目前的選中
            const group = s.groups.find((g) => g.id === groupId);
            if (!group || !s.groups.some((g) => g.id === activeGroupId)) return;
            const validTabId = tabId === null || group.tabOrder.includes(tabId) ? tabId : group.activeTabId;
            if (group.activeTabId === validTabId && s.focusedGroupId === activeGroupId) return;
            s.onPreviewDragActiveTab?.({ groupId, tabId: validTabId, activeGroupId });
        },
        [stateRef],
    );

    const restorePreDragActivation = useCallback(() => {
        const snapshot = snapshotRef.current;
        const s = stateRef.current;
        if (!snapshot) return;
        // 拖曳中 group 或分頁可能被外部關掉：只還原還在的
        const focus = snapshot.activeGroupId !== null && s.groups.some((g) => g.id === snapshot.activeGroupId) ? snapshot.activeGroupId : null;
        // 頁面沒給預覽回呼時選中沒被改過，只還原焦點
        if (!s.onPreviewDragActiveTab) {
            if (focus !== null && s.focusedGroupId !== focus) s.onFocusGroup(focus);
            return;
        }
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
        dragOriginRef.current = null;
        pointerDownSnapshotsRef.current.clear();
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
    const onPointerDownCapture = useCallback(
        (event: { isPrimary?: boolean; pointerId?: number }) => {
            // 只看主要指標：第一指按下、還沒開始拖之前，第二指按下不能蓋掉快照
            if (event.isPrimary === false || tabDragActiveRef.current) return;
            const snapshots = pointerDownSnapshotsRef.current;
            const key = event.pointerId ?? -1;
            snapshots.delete(key);
            snapshots.set(key, takeSnapshot());
            // 只留最近幾根指標的
            if (snapshots.size > 4) snapshots.delete(snapshots.keys().next().value!);
        },
        [takeSnapshot],
    );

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
            dragOriginRef.current = dragData;
            const pointerId = (event.activatorEvent as Partial<PointerEvent> | null)?.pointerId;
            releaseMissedEndRef.current?.();
            releaseMissedEndRef.current = installTabDragMissedEndListeners(
                () => {
                    if (!tabDragActiveRef.current) return;
                    // 真的取消拖曳（sensor 的監聽、鍵盤隔離、預覽都收掉），不只清畫面
                    gestures.cancelAll();
                    if (tabDragActiveRef.current) {
                        restorePreDragActivation();
                        clearDragState();
                    }
                },
                typeof pointerId === 'number' ? pointerId : null,
            );
            dragGeometryRef.current = captureTabGroupPanelGeometrySnapshot(rootRef.current);
            snapshotRef.current = pointerDownSnapshotsRef.current.get(typeof pointerId === 'number' ? pointerId : -1) ?? takeSnapshot();
            pointerDownSnapshotsRef.current.clear();
        },
        [clearDragState, gestures, restorePreDragActivation, rootRef, takeSnapshot],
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
            // 頁面的回呼拋錯也要收掉拖曳狀態
            try {
                commitTabDragDrop(event);
            } finally {
                clearDragState();
            }

            function commitTabDragDrop(e: DragEndEvent): void {
                const current = e.active.data.current;
                const origin = dragOriginRef.current;
                const overData = e.over?.data.current;
                const s = stateRef.current;
                if (!isTabDragData(current) || !origin || current.tabId !== origin.tabId) {
                    restorePreDragActivation();
                    return;
                }
                // 來源照開始拖曳時的格子（dnd-kit 的 active 資料可能已換成外部搬到別格後的）
                const activeData: TabDragItemData = { ...current, groupId: origin.groupId };
                const layoutGroupIds = collectLayoutGroupIds(s.layout);
                const isLiveGroup = (groupId: string) => layoutGroupIds.has(groupId) && s.groups.some((g) => g.id === groupId);
                // 拖曳中版面可能被外部改掉：來源分頁要還在原來的格子、那一格還在版面裡，目標格也要還在，不然取消
                const source = s.groups.find((g) => g.id === activeData.groupId);
                if (!source || !source.tabOrder.includes(activeData.tabId) || !isLiveGroup(source.id)) {
                    restorePreDragActivation();
                    return;
                }

                // 落點照放開的位置：不在任何格子裡（含 6px 容差）不放；分頁列＝插入、body＝放進那一格或開新的一格
                const pointer = getDragPointer(e);
                const geometry = dragGeometryRef.current;
                const panelHit = pointer && geometry && geometry.entries.length > 0 ? findTabGroupPanelUnderPointer(pointer, geometry) : undefined;
                if (panelHit === null || (panelHit && !isLiveGroup(panelHit.groupId))) {
                    restorePreDragActivation();
                    return;
                }
                const split = resolveActivePaneColumnSplitTarget({ event: e, groups: s.groups, layout: s.layout, getDragPointer, geometry });
                if (split) {
                    if (!isLiveGroup(split.groupId)) {
                        restorePreDragActivation();
                        return;
                    }
                    if (resolveSourceGroupRestoreOnDrop(activeData, split.groupId, false)) restoreSourceGroupBeforeDrop(activeData, split.groupId);
                    s.onDropTab(activeData.tabId, { groupId: split.groupId, splitDirection: split.zone });
                    return;
                }

                let target: { kind: 'tab'; groupId: string; tabId: string; side: 'left' | 'right' } | { kind: 'pane'; groupId: string } | null = null;
                if (panelHit && pointer) {
                    const inStrip = Math.max(pointer.y, panelHit.panelRect.top) < panelHit.panelRect.top + panelHit.stripHeight;
                    if (!inStrip) target = { kind: 'pane', groupId: panelHit.groupId };
                    else {
                        // 分頁列：照放開位置上實際的分頁算（dnd-kit 的目標可能還停在快速移動前的分頁）；量不到才照 dnd-kit 的目標
                        const group = s.groups.find((g) => g.id === panelHit.groupId);
                        const fromStrip = group ? resolveTabInsertionFromStrip(rootRef.current, panelHit.groupId, group.tabOrder, pointer) : null;
                        if (fromStrip) target = { kind: 'tab', groupId: panelHit.groupId, tabId: fromStrip.tabId, side: fromStrip.side };
                        else if (isTabDragData(overData) && overData.groupId === panelHit.groupId) {
                            const insertion = resolveTabInsertion(e, getDragPointer);
                            target = insertion ? { kind: 'tab', groupId: insertion.groupId, tabId: insertion.tabId, side: insertion.side } : null;
                        }
                    }
                } else if (isTabDragData(overData)) {
                    // 量不到格子的位置：照 dnd-kit 的目標
                    const insertion = resolveTabInsertion(e, getDragPointer);
                    target = insertion ? { kind: 'tab', groupId: insertion.groupId, tabId: insertion.tabId, side: insertion.side } : null;
                } else if (isPaneDropData(overData)) {
                    target = { kind: 'pane', groupId: overData.groupId };
                }
                if (!target || !isLiveGroup(target.groupId)) {
                    restorePreDragActivation();
                    return;
                }
                const targetGroup = s.groups.find((g) => g.id === target.groupId)!;
                if (target.kind === 'tab') {
                    if (activeData.tabId === target.tabId || !targetGroup.tabOrder.includes(target.tabId)) {
                        restorePreDragActivation();
                        return;
                    }
                    if (activeData.groupId === target.groupId) {
                        const nextOrder = reorderWithinDisplayedOrder(targetGroup.tabOrder, activeData.tabId, target.tabId, target.side);
                        if (nextOrder) s.onReorderTabs(target.groupId, nextOrder);
                        restorePreDragActivation();
                        return;
                    }
                    restoreSourceGroupBeforeDrop(activeData, target.groupId);
                    s.onDropTab(activeData.tabId, {
                        groupId: target.groupId,
                        index: storedIndexForDisplayedDrop(targetGroup.tabOrder, targetGroup.tabOrder, target.tabId, target.side),
                    });
                    return;
                }
                if (activeData.groupId !== target.groupId) {
                    restoreSourceGroupBeforeDrop(activeData, target.groupId);
                    s.onDropTab(activeData.tabId, { groupId: target.groupId });
                    return;
                }
                restorePreDragActivation();
            }
        },
        [clearDragState, restorePreDragActivation, restoreSourceGroupBeforeDrop, rootRef, stateRef],
    );

    // Esc 或中途放棄的拖曳不會到 onDragEnd：清掉預覽、還原拖曳前的選中
    const onDragCancel = useCallback(() => {
        if (!mountedRef.current) return;
        try {
            restorePreDragActivation();
        } finally {
            clearDragState();
        }
    }, [clearDragState, restorePreDragActivation]);

    // sensor 結束後拖曳狀態還在：dnd-kit 剛開始就被取消時沒呼叫 onDragEnd／onDragCancel，照取消收尾（重複呼叫沒事）
    useEffect(() => {
        gestureSettledRef.current = () => {
            if (!mountedRef.current || !tabDragActiveRef.current) return;
            onDragCancel();
        };
    }, [onDragCancel]);

    const cancelTabDrag = useCallback(() => gestures.cancelAll(), [gestures]);

    return {
        activeDrag,
        cancelTabDrag,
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
