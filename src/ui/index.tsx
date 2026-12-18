// src/ui/index.tsx — 對話框、分頁、編輯器式分頁、選單、開關、滑桿、分段切換、單選、浮出內容、點開的浮層、展開收合、選項有色塊的下拉選單
// 一律從這裡取用（docs/design/README.md〈介面規範〉的 UI-KIT-1）。頁面不直接引用 UI 套件。
// 選項只有文字的下拉選單用原生 <select>（docs/design/ui-design-system.md〈現在必須用什麼〉）。
// 背後是 Base UI（@base-ui/react，版本鎖定 1.9.0，實作在 base.tsx）。

export {
    Collapsible,
    Dialog,
    DialogTitle,
    EditorTabs,
    HoverPopover,
    Menu,
    Popover,
    RadioGroup,
    Segmented,
    Select,
    Slider,
    Switch,
    Tabs,
} from './base';
export type { EditorTabItem, MenuActionGroup, MenuGroup, MenuItem, MenuRadioGroup, MenuRadioItem } from './types';
