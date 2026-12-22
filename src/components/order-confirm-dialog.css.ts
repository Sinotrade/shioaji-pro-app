// src/components/order-confirm-dialog.css.ts — 可視化委託確認 modal

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const overlay = style({
    position: 'fixed',
    inset: 0,
    zIndex: 2200,
    background: vars.color.overlay,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
});

export const dialog = style({
    display: 'flex',
    flexDirection: 'column',
    width: 'min(21rem, 92vw)',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.lg,
    boxShadow: vars.shadow.dialog,
    overflow: 'hidden',
});

export const header = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: `${vars.space.md} ${vars.space.lg}`,
    fontFamily: vars.font.display,
    fontSize: '0.82rem',
    fontWeight: 600,
    color: vars.color.foreground,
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

export const body = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: `0 ${vars.space.lg} ${vars.space.md}`,
});

export const actionLine = styleVariants({
    up: {
        display: 'flex',
        alignItems: 'baseline',
        gap: '8px',
        fontFamily: vars.font.display,
        fontSize: '1.05rem',
        fontWeight: 700,
        color: vars.color.up,
    },
    down: {
        display: 'flex',
        alignItems: 'baseline',
        gap: '8px',
        fontFamily: vars.font.display,
        fontSize: '1.05rem',
        fontWeight: 700,
        color: vars.color.down,
    },
});

export const contractName = style({
    fontSize: '0.9rem',
    fontWeight: 600,
    color: vars.color.foreground,
});

export const detailRow = style({
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: '0.78rem',
    color: vars.color.mutedForeground,
});

export const detailValue = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
});

export const note = style({
    fontSize: '0.72rem',
    color: vars.color.mutedForeground,
});

// 拆單：依序列出每一筆（帳戶多時在這裡捲動，按鈕不會被推出畫面）
export const plan = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.xs,
    maxHeight: '40vh',
    overflowY: 'auto',
    padding: vars.space.sm,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
});
export const planParts = style([detailValue, { textAlign: 'right' }]);
export const planNote = style({ fontSize: vars.fontSize[2], color: vars.color.foreground });

export const footer = style({
    display: 'flex',
    gap: '8px',
    padding: `${vars.space.md} ${vars.space.lg}`,
    borderTop: `1px solid ${vars.color.border}`,
});

export const cancelBtn = style({
    flex: 1,
    fontFamily: vars.font.display,
    fontSize: '0.78rem',
    fontWeight: 600,
    color: vars.color.foreground,
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '8px 0',
    cursor: 'pointer',
    ':hover': { borderColor: vars.color.borderBright },
});

export const confirmBtn = styleVariants({
    up: {
        flex: 2,
        fontFamily: vars.font.display,
        fontSize: '0.78rem',
        fontWeight: 700,
        color: vars.color.upForeground,
        background: vars.color.upSolid,
        border: 'none',
        borderRadius: vars.radius.sm,
        padding: '8px 0',
        cursor: 'pointer',
        ':hover': { background: vars.color.upSolidHover },
    },
    down: {
        flex: 2,
        fontFamily: vars.font.display,
        fontSize: '0.78rem',
        fontWeight: 700,
        color: vars.color.downForeground,
        background: vars.color.downSolid,
        border: 'none',
        borderRadius: vars.radius.sm,
        padding: '8px 0',
        cursor: 'pointer',
        ':hover': { background: vars.color.downSolidHover },
    },
});
