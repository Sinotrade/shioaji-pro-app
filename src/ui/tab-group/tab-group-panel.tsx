// src/ui/tab-group/tab-group-panel.tsx — 分割版面裡的一格（group）：上面是分頁列（通常是 EditorTabs），下面是 body。
// body 是 RetainedPaneHost 疊上來的位置（CSS anchor）、拖曳時「放進這個 group」的放置目標；按下或聚焦這一格時呼叫 onFocusGroup。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/TabGroupPanel.tsx
// 和 Orca 的差異：分頁列與 body 的內容由頁面給（strip、children）；狀態從 TabGroupSplitLayout 的 context 拿（D11）；
// Orca 的選擇頁、編輯器槽、bot 橫幅、外框屬性不搬（D9）；按在 keepFocusPressProps 的控制項上不設焦點（照 Orca）

import { useDroppable } from '@dnd-kit/core';
import { useCallback, useMemo, type CSSProperties, type PointerEvent } from 'react';
import type { TabGroupPanelProps } from '../types';
import { getTabPaneBodyDroppableId } from './drag/use-tab-drag-split';
import { isFocusKeepingPress } from './focus-keeping-press';
import { tabGroupBodyAnchorName } from './tab-group-body-anchor';
import { registerTabGroupBody } from './tab-group-body-geometry';
import { useTabGroupLayoutContext } from './tab-group-context';
import * as css from './tab-group.css';

export function TabGroupPanel<G extends string>({ groupId, strip, children }: TabGroupPanelProps<G>) {
    const ctx = useTabGroupLayoutContext();
    const hasSplitGroups = ctx?.hasSplitGroups ?? false;
    const isFocused = ctx?.focusedGroupId === groupId;
    const onFocusGroup = ctx?.onFocusGroup;
    const focusGroup = useCallback(() => onFocusGroup?.(groupId), [groupId, onFocusGroup]);
    // 按在「按了不搶焦點」的控制項上（例：格子裡的「關閉分割」）時不設成焦點 group：這一格可能馬上就關掉
    const focusGroupOnPress = useCallback(
        (event: PointerEvent) => {
            if (!isFocusKeepingPress(event.target)) focusGroup();
        },
        [focusGroup],
    );

    const { setNodeRef: setBodyDropRef } = useDroppable({
        id: getTabPaneBodyDroppableId(groupId),
        data: { kind: 'pane-body', groupId },
        // 只在拖曳中才當放置目標
        disabled: !ctx?.isTabDragActive,
    });
    const setBodyRef = useCallback(
        (node: HTMLDivElement | null) => {
            setBodyDropRef(node);
            if (!node) return undefined;
            const unregisterBody = registerTabGroupBody(groupId, node);
            return () => {
                unregisterBody();
                setBodyDropRef(null);
            };
        },
        [groupId, setBodyDropRef],
    );
    // 每個 group 一個 anchor 名稱：RetainedPaneHost 疊上來，分割改變時重的內容不重掛
    const bodyAnchorStyle = useMemo(() => ({ anchorName: tabGroupBodyAnchorName(groupId) }) as CSSProperties, [groupId]);

    return (
        <div
            className={css.panel}
            data-tab-group-panel-id={groupId}
            // 焦點 group 是頁面的狀態，不是 DOM 焦點：點到側欄或對話框時，選中分頁的外觀不變
            data-unfocused-split-group={hasSplitGroups && !isFocused ? '' : undefined}
            data-split-group={hasSplitGroups ? '' : undefined}
            onPointerDown={focusGroupOnPress}
            // 用鍵盤或輔助技術進到這一格時沒有指標事件
            onFocusCapture={focusGroup}
        >
            <div className={css.strip}>{strip}</div>
            <div ref={setBodyRef} className={css.body} data-tab-group-body-id={groupId} style={bodyAnchorStyle}>
                {children}
            </div>
        </div>
    );
}
