// src/approval/approval.css.ts — Agent 核可視窗（獨立 window 小頁）

import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

globalStyle('html, body, #root', {
    margin: 0,
    height: '100%',
    background: vars.color.background,
    color: vars.color.foreground,
    fontFamily: vars.font.body,
});

export const shell = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    height: '100%',
    boxSizing: 'border-box',
    padding: '14px 16px',
    overflow: 'auto',
});

export const empty = style({
    margin: 'auto',
    fontSize: '0.82rem',
    color: vars.color.mutedForeground,
});

export const error = style({
    padding: '8px 10px',
    fontSize: '0.72rem',
    color: vars.color.danger,
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.danger}`,
    borderRadius: vars.radius.sm,
});

export const header = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontFamily: vars.font.display,
    fontSize: '0.9rem',
    fontWeight: 600,
});

export const envBadge = styleVariants({
    sim: {
        fontSize: '0.66rem',
        fontWeight: 600,
        padding: '2px 8px',
        borderRadius: vars.radius.sm,
        color: vars.color.mutedForeground,
        border: `1px solid ${vars.color.border}`,
    },
    // 正式環境固定用 danger 紅實心徽章（與頂列、帳號列表一致），
    // 不用漲跌色：down 在台股配色是綠、國際配色是紅，會隨配色翻轉
    prod: {
        fontSize: '0.66rem',
        fontWeight: 700,
        padding: '2px 8px',
        borderRadius: vars.radius.sm,
        color: vars.color.dangerSolidForeground,
        background: vars.color.dangerSolid,
        border: `1px solid ${vars.color.dangerSolid}`,
    },
});

// Agent Station：後面還有幾筆
export const queue = style({
    flex: 1,
    marginLeft: vars.space[4],
    fontFamily: vars.font.body,
    fontWeight: 400,
    fontSize: vars.fontSize[3],
    color: vars.color.mutedForeground,
    fontVariantNumeric: 'tabular-nums',
});

export const card = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.lg,
    padding: '12px 14px',
});

export const actionLine = styleVariants({
    up: {
        display: 'flex',
        alignItems: 'baseline',
        gap: '8px',
        fontFamily: vars.font.display,
        fontSize: '1.1rem',
        fontWeight: 700,
        color: vars.color.up,
    },
    down: {
        display: 'flex',
        alignItems: 'baseline',
        gap: '8px',
        fontFamily: vars.font.display,
        fontSize: '1.1rem',
        fontWeight: 700,
        color: vars.color.down,
    },
});

export const code = style({
    fontFamily: vars.font.mono,
    fontSize: '0.95rem',
    color: vars.color.foreground,
});

export const opLine = style({
    fontFamily: vars.font.display,
    fontSize: '1rem',
    fontWeight: 600,
});

export const row = style({
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: '0.78rem',
    color: vars.color.mutedForeground,
});

export const value = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
});

// 對話標題可能很長：靠右換行，欄名不斷行
export const rowLabel = style({ flexShrink: 0, whiteSpace: 'nowrap' });

export const sessionTitle = style({
    minWidth: 0,
    marginLeft: vars.space[4],
    textAlign: 'right',
    overflowWrap: 'anywhere',
    color: vars.color.mutedForeground,
});

export const conditions = style([value, { minWidth: 0, marginLeft: vars.space[4], textAlign: 'right' }]);

// Agent Station：畫面說不清楚的單，不能核准的原因
export const blocked = style({ fontSize: vars.fontSize[3], color: vars.color.danger });

export const ttl = style({
    marginTop: '4px',
    fontSize: '0.7rem',
    color: vars.color.mutedForeground,
});

export const ttlExpiring = style([ttl, { color: vars.color.warning, fontWeight: 600 }]);

export const detailToggle = style({
    alignSelf: 'flex-start',
    fontSize: '0.72rem',
    color: vars.color.mutedForeground,
    background: 'transparent',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    textDecoration: 'underline',
    ':hover': { color: vars.color.foreground },
});

export const detail = style({
    margin: 0,
    padding: '10px',
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
    lineHeight: 1.5,
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
    maxHeight: '220px',
    overflow: 'auto',
});

export const footer = style({
    display: 'flex',
    gap: '8px',
    marginTop: 'auto',
});

export const denyBtn = style({
    flex: 1,
    fontFamily: vars.font.display,
    fontSize: '0.8rem',
    fontWeight: 600,
    color: vars.color.foreground,
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '9px 0',
    cursor: 'pointer',
    ':hover': { borderColor: vars.color.borderBright },
    ':disabled': { opacity: 0.4, cursor: 'not-allowed' },
});

export const approveBtn = style({
    flex: 1,
    fontFamily: vars.font.display,
    fontSize: '0.8rem',
    fontWeight: 700,
    color: vars.color.accentForeground,
    background: vars.color.accent,
    border: 'none',
    borderRadius: vars.radius.sm,
    padding: '9px 0',
    cursor: 'pointer',
    selectors: { '&:hover:not(:disabled)': { background: vars.color.accentHover } },
    ':disabled': { opacity: 0.5, cursor: 'default' },
});

export const hint = style({
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
});
