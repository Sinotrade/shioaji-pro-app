// src/ui/tab-group/tab-group-split-layout.tsx — 分頁群組分割（TabGroupSplitLayout）：依分割版面樹遞迴畫出每一格（group），
// 兩格之間是分隔線；整棵樹包在同一個分頁拖曳範圍（dnd-kit 的 DndContext）裡：分頁可以在分頁列裡排序、拖到別格、
// 拖到某一格的邊緣開新的分割。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/TabGroupSplitLayout.tsx、TabGroupSplitNodeTree.tsx、WorkspaceTabDragLayer.tsx
// 和 Orca 的差異：版面與分頁狀態由 props 給，改動經回呼交給頁面（D11）；每一格畫什麼由 renderGroup 決定；
// 只在自己的根元素裡找 group（D7）；拖曳小卡也放到 body 底下（面板可能有 transform 與 overflow:hidden，fixed 會被切掉）；
// 拿掉 worktree、teammate 橫幅、BotHomeChat、右上角視窗按鈕的保留寬（D9）

import { DndContext, DragOverlay, type Announcements, type Active } from '@dnd-kit/core';
import { useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { vars } from '../../theme.css';
import type { TabGroupLayoutNode, TabGroupSplitLayoutProps } from '../types';
import { isTabDragData } from './drag/tab-drag-data';
import { TabDragPreview } from './drag/tab-drag-preview';
import { TabPaneColumnSplitDragOverlay } from './drag/tab-pane-column-split-drag-overlay';
import { TAB_GROUP_LAYOUT_ATTRIBUTE } from './drag/tab-group-panel-split-target';
import { useTabDragSplit, type TabDragSplitState } from './drag/use-tab-drag-split';
import { ResizeHandle } from './resize-handle';
import { TabGroupLayoutContext, type TabGroupLayoutContextValue } from './tab-group-context';
import * as css from './tab-group.css';

const labelOf = (active: Active) => {
    const data = active.data.current;
    return isTabDragData(data) ? data.label : '分頁';
};

// 螢幕閱讀器的拖曳播報（dnd-kit 預設是英文、念 id）
const ANNOUNCEMENTS: Announcements = {
    onDragStart: ({ active }) => `拿起分頁「${labelOf(active)}」`,
    onDragOver: () => undefined,
    onDragEnd: ({ active }) => `放下分頁「${labelOf(active)}」`,
    onDragCancel: ({ active }) => `取消拖曳，分頁「${labelOf(active)}」回到原位`,
};
// 分頁只能用滑鼠或觸控拖（沒有鍵盤拖曳）；分頁也不接 dnd-kit 的說明（aria-describedby）
const ACCESSIBILITY = { announcements: ANNOUNCEMENTS, screenReaderInstructions: { draggable: '' } };

function SplitNode<G extends string>({
    node,
    nodePath,
    renderGroup,
    onSplitRatioChange,
}: {
    node: TabGroupLayoutNode<G>;
    nodePath: string;
    renderGroup: (groupId: G) => React.ReactNode;
    onSplitRatioChange: (nodePath: string, ratio: number) => void;
}) {
    if (node.type === 'leaf') return <>{renderGroup(node.groupId)}</>;
    const isHorizontal = node.direction === 'horizontal';
    // 缺省 0.5；畫的時候不 clamp（還原的比例照畫）
    const ratio = node.ratio ?? 0.5;
    const child = (which: 'first' | 'second') => (nodePath.length > 0 ? `${nodePath}.${which}` : which);
    return (
        <div className={css.splitNode} style={{ flexDirection: isHorizontal ? 'row' : 'column' }}>
            <div className={css.splitPane} style={{ flex: `${ratio} 1 0%` }}>
                <SplitNode node={node.first} nodePath={child('first')} renderGroup={renderGroup} onSplitRatioChange={onSplitRatioChange} />
            </div>
            <ResizeHandle
                direction={node.direction}
                ratio={ratio}
                avoidTabRows={isHorizontal}
                layoutKey={node.second}
                onRatioChange={(next) => onSplitRatioChange(nodePath, next)}
            />
            <div className={css.splitPane} style={{ flex: `${1 - ratio} 1 0%` }}>
                <SplitNode node={node.second} nodePath={child('second')} renderGroup={renderGroup} onSplitRatioChange={onSplitRatioChange} />
            </div>
        </div>
    );
}

export function TabGroupSplitLayout<G extends string, T extends string>(p: TabGroupSplitLayoutProps<G, T>) {
    const rootRef = useRef<HTMLDivElement | null>(null);
    // 拖曳中讀最新的 props（回呼裡不能拿舊的版面與選中）
    const stateRef = useRef<TabDragSplitState>(null as unknown as TabDragSplitState);
    stateRef.current = {
        layout: p.layout,
        groups: p.groups,
        focusedGroupId: p.focusedGroupId,
        onDropTab: p.onDropTab as TabDragSplitState['onDropTab'],
        onReorderTabs: p.onReorderTabs as TabDragSplitState['onReorderTabs'],
        onPreviewDragActiveTab: p.onPreviewDragActiveTab as TabDragSplitState['onPreviewDragActiveTab'],
        onFocusGroup: p.onFocusGroup as TabDragSplitState['onFocusGroup'],
    };
    const drag = useTabDragSplit({ stateRef, rootRef });

    const { onFocusGroup } = p;
    const focusGroup = useCallback((groupId: string) => onFocusGroup(groupId as G), [onFocusGroup]);
    const context = useMemo<TabGroupLayoutContextValue>(
        () => ({
            focusedGroupId: p.focusedGroupId,
            hasSplitGroups: p.layout.type === 'split',
            isTabDragActive: drag.activeDrag !== null,
            activeDragTabId: drag.activeDrag?.tabId ?? null,
            hoveredTabInsertion: drag.hoveredTabInsertion,
            onFocusGroup: focusGroup,
            cancelTabDrag: drag.cancelTabDrag,
        }),
        [p.focusedGroupId, p.layout.type, drag.activeDrag, drag.hoveredTabInsertion, focusGroup, drag.cancelTabDrag],
    );

    const hovered = drag.hoveredDropTarget;
    return (
        <TabGroupLayoutContext.Provider value={context}>
            <DndContext
                sensors={drag.sensors}
                collisionDetection={drag.collisionDetection}
                onDragStart={drag.onDragStart}
                onDragMove={drag.onDragMove}
                // dnd-kit 換目標（over）比移動事件晚一步：換了目標也重算預覽與插入線
                onDragOver={drag.onDragMove}
                onDragEnd={drag.onDragEnd}
                onDragCancel={drag.onDragCancel}
                // 分頁一動，落點就重算；自動捲動會在多個 group 之間來回觸發
                autoScroll={false}
                accessibility={ACCESSIBILITY}
            >
                <div
                    ref={rootRef}
                    className={`${css.layoutRoot} ${p.className ?? ''}`}
                    {...{ [TAB_GROUP_LAYOUT_ATTRIBUTE]: '' }}
                    // group 在 pointerdown 時改焦點：先拍下拖曳前的選中
                    onPointerDownCapture={drag.onPointerDownCapture}
                >
                    <SplitNode node={p.layout} nodePath='' renderGroup={p.renderGroup} onSplitRatioChange={p.onSplitRatioChange} />
                </div>
                {/* 來源分頁留在原位，另一張小卡跟著指標，拖出分頁列也看得到 */}
                {typeof document !== 'undefined' &&
                    createPortal(
                        <DragOverlay dropAnimation={null} style={{ zIndex: vars.z.panelOverlay }}>
                            {drag.activeDrag ? <TabDragPreview drag={drag.activeDrag} /> : null}
                        </DragOverlay>,
                        document.body,
                    )}
                {hovered && hovered.zone !== 'center' && hovered.panelRect ? (
                    <TabPaneColumnSplitDragOverlay panelRect={hovered.panelRect} zone={hovered.zone} />
                ) : null}
            </DndContext>
        </TabGroupLayoutContext.Provider>
    );
}
