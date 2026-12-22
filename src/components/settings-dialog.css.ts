// src/components/settings-dialog.css.ts — 統一設定 dialog：置中、左側分類
// 欄＋右內容；窄視窗時分類欄轉為頂部橫向 chips。視覺語彙沿用 server
// manager 的 srvDialog 家族（hud-header.css.ts）。

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

const NARROW = 'screen and (max-width: 640px)';

export const backdrop = style({
    position: 'fixed',
    inset: 0,
    zIndex: 209,
    background: vars.color.overlay,
});

export const dialog = style({
    position: 'fixed',
    top: '7vh',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 210,
    width: 'min(38rem, calc(100vw - 32px))',
    // fixed-ish height so switching categories doesn't bounce the layout
    height: 'min(30rem, 84vh)',
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.md,
    background: vars.color.panelRaised,
    boxShadow: vars.shadow.dialog,
    padding: vars.space.md,
    // 焦點在視窗本身，不是可以按的東西
    outline: 'none',
});

export const body = style({
    display: 'flex',
    gap: vars.space.md,
    flex: 1,
    minHeight: 0,
    '@media': {
        [NARROW]: { flexDirection: 'column', gap: vars.space.sm },
    },
});

export const nav = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    width: '9.5rem',
    flexShrink: 0,
    borderRight: `1px solid ${vars.color.border}`,
    paddingRight: vars.space.sm,
    '@media': {
        [NARROW]: {
            flexDirection: 'row',
            width: '100%',
            borderRight: 'none',
            borderBottom: `1px solid ${vars.color.border}`,
            paddingRight: 0,
            paddingBottom: vars.space.sm,
            overflowX: 'auto',
        },
    },
});

const navItemBase = style({
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    fontFamily: vars.font.body,
    fontSize: '0.74rem',
    fontWeight: 500,
    textAlign: 'left',
    padding: '6px 9px',
    cursor: 'pointer',
    background: 'transparent',
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    transition: 'all 0.12s',
    flexShrink: 0,
});

export const navItem = styleVariants({
    off: [navItemBase, { ':hover': { color: vars.color.foreground, background: vars.color.muted } }],
    on: [
        navItemBase,
        {
            color: vars.color.accent,
            background: vars.color.accentDim,
            borderColor: vars.color.accent,
            fontWeight: 600,
        },
    ],
});

export const content = style({
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    paddingRight: '2px',
});

// unsigned account row (issue #16): visible but never selectable
export const acctUnsigned = style({
    opacity: 0.55,
    cursor: 'not-allowed',
});

export const unsignedTag = style({
    marginLeft: '6px',
    fontSize: '0.6rem',
    color: vars.color.warning,
});

export const signLinks = style({
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px 12px',
    marginTop: '4px',
});

export const signLink = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    color: vars.color.accent,
    // 連結一律加底線：強調色預設是中性色，只靠顏色分不出連結
    textDecoration: 'underline',
    textUnderlineOffset: '0.2em',
    selectors: {
        '&:hover': { textDecorationThickness: '2px' },
    },
});

export const errorText = style({
    fontSize: '0.68rem',
    color: vars.color.danger,
    whiteSpace: 'pre-wrap',
});

// ---- 單選清單（每個選項帶一行說明）：行情 → 美股成交資料 ----
export const radioList = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
});

const radioItemBase = style({
    display: 'grid',
    gridTemplateColumns: '14px 1fr',
    columnGap: '8px',
    rowGap: '2px',
    alignItems: 'start',
    textAlign: 'left',
    fontFamily: vars.font.body,
    padding: '7px 9px',
    cursor: 'pointer',
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    transition: 'all 0.12s',
});

export const radioItem = styleVariants({
    off: [radioItemBase, { ':hover': { borderColor: vars.color.borderBright } }],
    on: [radioItemBase, { borderColor: vars.color.accent, background: vars.color.accentDim }],
});

export const radioDot = styleVariants({
    off: {
        width: '12px',
        height: '12px',
        marginTop: '1px',
        borderRadius: '999px',
        border: `1px solid ${vars.color.mutedForeground}`,
    },
    on: {
        width: '12px',
        height: '12px',
        marginTop: '1px',
        borderRadius: '999px',
        border: `4px solid ${vars.color.accent}`,
    },
});

export const radioTitle = style({
    fontSize: '0.72rem',
    fontWeight: 600,
});

export const radioDesc = style({
    gridColumn: '2',
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    lineHeight: 1.5,
});

// 帳號：還沒有正式帳號時的「申請正式 API Key」捷徑
export const prodShortcut = style({
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    marginTop: 8,
    padding: '8px 10px',
    border: `1px dashed ${vars.color.borderBright}`,
    borderRadius: vars.radius.sm,
});
