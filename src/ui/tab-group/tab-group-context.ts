// src/ui/tab-group/tab-group-context.ts — TabGroupSplitLayout 傳給 TabGroupPanel 與 EditorTabs 的內部狀態（不匯出給頁面）：
// 焦點 group、有沒有分割、拖曳中的插入線。對應 Orca 由 SplitNode 一路傳下去的 props（isFocused、hasSplitGroups、
// isTabDragActive、hoveredTabInsertion），Pro 的 TabGroupPanel 由頁面在 renderGroup 裡畫，所以改走 context。

import { createContext, useContext } from 'react';
import type { HoveredTabInsertion } from './drag/tab-insertion';

export interface TabGroupLayoutContextValue {
    focusedGroupId: string | undefined;
    hasSplitGroups: boolean;
    isTabDragActive: boolean;
    /** 拖曳中的分頁 */
    activeDragTabId: string | null;
    hoveredTabInsertion: HoveredTabInsertion | null;
    onFocusGroup: (groupId: string) => void;
    /** 結束進行中的分頁拖曳（含按下還沒開始拖的），照一般取消還原 */
    cancelTabDrag: () => void;
}

export const TabGroupLayoutContext = createContext<TabGroupLayoutContextValue | null>(null);

/** 在 TabGroupSplitLayout 裡才有值；EditorTabs 用它判斷要不要讓分頁可以拖 */
export function useTabGroupLayoutContext(): TabGroupLayoutContextValue | null {
    return useContext(TabGroupLayoutContext);
}
