// src/ui/index.tsx — 對話框、分頁、編輯器式分頁、選單、右鍵選單、提示框、確認對話框、開關、滑桿、分段切換、單選、浮出內容、展開收合、選項有色塊的下拉選單、
// 分頁群組分割（TabGroupSplitLayout、TabGroupPanel、RetainedPaneHost 與分割版面樹的函式）
// 一律從這裡取用（docs/design/README.md〈介面規範〉的 UI-KIT-1）。頁面不直接引用 UI 套件。
// 選項只有文字的下拉選單用原生 <select>（docs/design/ui-design-system.md〈現在必須用什麼〉）。
// 背後是 Base UI（@base-ui/react，版本鎖定 1.9.0，實作在 base.tsx）；分頁拖曳是 dnd-kit（@dnd-kit/core 6.3.1、
// @dnd-kit/sortable 10.0.0，實作在 tab-group/，照 Orca 的 tab group 改寫）。

export {
    Collapsible, ConfirmDialog, ContextMenu, Tooltip, TooltipProvider,
    Dialog,
    DialogTitle,
    EditorTabs,
    HoverPopover,
    Menu,
    RadioGroup,
    Segmented,
    Select,
    Slider,
    Switch,
    Tabs,
} from './base';
export { RetainedPaneHost } from './tab-group/retained-pane-host';
export { TabGroupPanel } from './tab-group/tab-group-panel';
export { TabGroupSplitLayout } from './tab-group/tab-group-split-layout';
export { MAX_SPLIT_RATIO, MIN_SPLIT_RATIO } from './tab-group/pane-split-drag-ratio';
export { TAB_DRAG_ACTIVATION_DISTANCE_PX } from './tab-group/drag/use-tab-drag-split';
export { resolvePaneColumnEdgeZone } from './tab-group/drag/tab-drop-zone';
export { isFocusKeepingPress, keepFocusPressProps } from './tab-group/focus-keeping-press';
export {
    buildSplitNode,
    collapseGroupLayout,
    collectLayoutGroupIds,
    findClosedGroupSuccessorId,
    findLayoutSiblingOnSplitSide,
    findSiblingGroupId,
    isPaneColumnSplitDropNoOp,
    moveGroupLeafBeside,
    moveGroupLeafBesideBranch,
    removeGroupLayoutLeaf,
    replaceLeaf,
    updateSplitRatio,
} from './tab-group/tab-group-layout-tree';
export type {
    EditorTabItem, ContextMenuProps, ConfirmDialogProps, TooltipProps, MenuProps,
    MenuActionGroup,
    MenuGroup,
    MenuItem,
    MenuRadioGroup,
    MenuRadioItem,
    RetainedPaneHostProps,
    TabGroup,
    TabGroupLayoutNode,
    TabGroupPanelProps,
    TabGroupSplitDirection,
    TabGroupSplitLayoutProps,
    TabSplitDirection,
} from './types';
