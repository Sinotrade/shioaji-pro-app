// src/components/broadcast-panel.css.ts — 語音播報面板（設定頁＋選配的診斷頁）。
// 只排版：按鈕、輸入框、下拉選單、分頁、標籤、圖示用 controls.css.ts，開關與分頁用 src/ui
//（docs/design/README.md〈介面規範〉UI-KIT-1）。顏色、字級、圓角、間距一律用設計變數。

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    background: vars.color.panel,
    overflow: 'hidden',
});

export const header = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[4],
    padding: `${vars.space[3]} ${vars.space[5]}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const spacer = style({ flex: 1 });

export const switchLabel = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[3],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
    cursor: 'pointer',
});

export const tabs = style({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
});

export const tabList = style({
    padding: `${vars.space[4]} ${vars.space[5]} 0`,
    flexShrink: 0,
});

export const pane = style({
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[4],
    padding: vars.space[5],
});

// 一組設定（1px 外框，不加陰影：新面板只用邊框）
export const section = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[4],
    padding: vars.space[5],
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
});

export const sectionTitle = style({
    margin: 0,
    fontFamily: vars.font.display,
    fontSize: vars.fontSize[3],
    fontWeight: 600,
    color: vars.color.foreground,
});

// 一列設定：左邊名稱與說明，右邊控制項
export const row = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[4],
    minHeight: vars.controlHeight.md,
});

// 「行情狀態」底下的子選項：縮排並以左邊線表示從屬
export const subRows = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    paddingLeft: vars.space[5],
    borderLeft: `1px solid ${vars.color.border}`,
});

export const rowText = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[1],
    flex: 1,
    minWidth: 0,
});

export const rowLabel = style({
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
});

export const hint = style({
    margin: 0,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
    color: vars.color.mutedForeground,
});

export const slider = style({
    flex: 1,
    minWidth: 0,
    accentColor: vars.color.accent,
});

export const value = style({
    minWidth: '3.5em',
    textAlign: 'right',
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[2],
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
});

export const selectWrap = style({ flex: 1, minWidth: 0 });

export const actions = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space[3],
});

// 提示：圖示＋文字（不只靠顏色）
const noteBase = {
    display: 'flex',
    alignItems: 'flex-start',
    gap: vars.space[3],
    margin: 0,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
} as const;

export const note = styleVariants({
    warning: { ...noteBase, color: vars.color.warning },
    danger: { ...noteBase, color: vars.color.danger },
    muted: { ...noteBase, color: vars.color.mutedForeground },
});

// ---- 播報商品 ----

export const list = style({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
});

export const targetRow = style({
    display: 'grid',
    gridTemplateColumns: '5em minmax(0, 1fr) auto auto',
    alignItems: 'center',
    columnGap: vars.space[4],
    minHeight: vars.rowHeight.base,
    fontSize: vars.fontSize[2],
    borderBottom: `1px solid ${vars.color.border}`,
});

export const code = style({
    fontFamily: vars.font.mono,
    fontWeight: 600,
    color: vars.color.foreground,
});

export const name = style({
    fontFamily: vars.font.body,
    color: vars.color.mutedForeground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});

export const price = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'right',
    color: vars.color.foreground,
});

export const addRow = style({ position: 'relative' });

// 搜尋建議：面板內的浮層，層級寫 1–9（UI-KIT-1）
export const suggestBox = style({
    position: 'absolute',
    zIndex: 2,
    left: 0,
    right: 0,
    top: '100%',
    marginTop: vars.space[1],
    maxHeight: '12em',
    overflowY: 'auto',
    padding: vars.space[1],
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
});

export const suggestRow = style({
    display: 'grid',
    gridTemplateColumns: '5em minmax(0, 1fr) auto',
    alignItems: 'center',
    columnGap: vars.space[4],
    width: '100%',
    minHeight: vars.controlHeight.sm,
    padding: `0 ${vars.space[3]}`,
    textAlign: 'left',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
    color: vars.color.foreground,
    background: 'transparent',
    border: 'none',
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    selectors: { '&:hover, &:focus-visible': { background: vars.color.muted } },
});

export const suggestDetail = style({ color: vars.color.mutedForeground });

// ---- 最近播報 ----

export const logRow = style({
    display: 'flex',
    gap: vars.space[4],
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
});

export const logTime = style({
    flexShrink: 0,
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.mutedForeground,
});

export const logText = style({
    fontFamily: vars.font.body,
    color: vars.color.foreground,
    wordBreak: 'break-word',
});

// ---- 診斷頁 ----

export const facts = style({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr)',
    gap: `${vars.space[2]} ${vars.space[4]}`,
    margin: 0,
    fontSize: vars.fontSize[2],
});

export const factKey = style({
    fontFamily: vars.font.body,
    color: vars.color.mutedForeground,
});

export const factValue = style({
    margin: 0,
    fontFamily: vars.font.mono,
    color: vars.color.foreground,
    wordBreak: 'break-word',
});

export const counters = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(6em, 1fr))',
    gap: vars.space[3],
    margin: 0,
});

export const counter = style({
    display: 'flex',
    flexDirection: 'column-reverse',
    gap: vars.space[1],
    padding: vars.space[3],
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
});

export const counterKey = style({
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
});

export const counterValue = style({
    margin: 0,
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[4],
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
});

export const targetDetail = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[1],
    padding: `${vars.space[3]} 0`,
    fontSize: vars.fontSize[2],
    borderBottom: `1px solid ${vars.color.border}`,
});
