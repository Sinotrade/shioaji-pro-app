// src/components/post-watch.css.ts — 名人發文面板。
// 只排版：按鈕、輸入框、下拉選單、標籤、圖示用 controls.css.ts（docs/design/README.md〈介面規範〉UI-KIT-1）。
// 顏色、字級、圓角、間距一律用設計變數。

import { style } from '@vanilla-extract/css';
import { TOUCH } from '../lib/breakpoints';
import { vars } from '../theme.css';

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[6],
    padding: vars.space[5],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
});

export const section = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[4],
    minWidth: 0,
});

export const sectionHead = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[3],
    minWidth: 0,
});

export const sectionTitle = style({
    margin: 0,
    fontFamily: vars.font.display,
    fontSize: vars.fontSize[3],
    fontWeight: 600,
});

export const count = style({
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[2],
    fontVariantNumeric: 'tabular-nums',
});

export const spacer = style({ flex: 1 });

export const hint = style({
    margin: 0,
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
});

// 名單
export const list = style({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderTop: `1px solid ${vars.color.border}`,
});

export const row = style({
    display: 'flex',
    alignItems: 'flex-start',
    gap: vars.space[3],
    padding: `${vars.space[3]} 0`,
    borderBottom: `1px solid ${vars.color.border}`,
    minWidth: 0,
});

export const rowMain = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[2],
    flex: 1,
    minWidth: 0,
});

export const name = style({
    fontWeight: 600,
    overflowWrap: 'anywhere',
});

export const links = style({
    display: 'flex',
    flexWrap: 'wrap',
    gap: vars.space[2],
});

// 名單上的網址：看起來像標籤、按了用瀏覽器開
export const link = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[1],
    padding: `${vars.space[1]} ${vars.space[3]}`,
    fontSize: vars.fontSize[2],
    lineHeight: 1.2,
    color: vars.color.foreground,
    textDecoration: 'none',
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    transition: 'border-color 0.12s, background-color 0.12s',
    selectors: {
        '&:hover': { borderColor: vars.color.borderBright, background: vars.color.muted },
    },
    ':focus-visible': { outline: '2px solid transparent', outlineOffset: '2px', boxShadow: `0 0 0 3px ${vars.color.ring}` },
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

export const rowActions = style({
    display: 'flex',
    gap: vars.space[1],
    flexShrink: 0,
});

// 新增／修改
export const form = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[2],
    padding: vars.space[4],
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
});

export const field = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[1],
    minWidth: 0,
});

export const textarea = style({
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    padding: `${vars.space[3]} ${vars.space[4]}`,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    lineHeight: 1.5,
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.input}`,
    borderRadius: vars.radius.sm,
    boxShadow: vars.shadow.xs,
    resize: 'vertical',
    transition: 'border-color 0.12s, box-shadow 0.12s',
    selectors: {
        '&::placeholder': { color: vars.color.mutedForeground },
        '&:hover:not(:focus):not([readonly])': { borderColor: vars.color.borderBright },
        '&[aria-invalid="true"]': { borderColor: vars.color.danger },
    },
    ':focus-visible': { outline: '2px solid transparent', outlineOffset: '2px', borderColor: vars.color.accent, boxShadow: `0 0 0 3px ${vars.color.ring}` },
});

export const formActions = style({
    display: 'flex',
    justifyContent: 'flex-end',
    gap: vars.space[3],
});

// 交給 AI Agent
export const askActions = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space[3],
});

export const status = style({
    margin: 0,
    minHeight: '1.5em',
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
    color: vars.color.mutedForeground,
});

export const note = style({
    margin: 0,
    paddingTop: vars.space[4],
    borderTop: `1px solid ${vars.color.border}`,
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[1],
    lineHeight: 1.6,
});
