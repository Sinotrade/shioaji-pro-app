// src/components/us-ticket.css.ts — 下單面板的美股分支（樣式取自原美股下單面板）

import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { fieldLabel, fieldRow, numInput, ticketBox } from './order-ticket.css';

export const header = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    flexWrap: 'wrap',
});

export const accountSelect = style({
    flex: 1,
    minWidth: 0,
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '3px 6px',
});

export const infoCard = style({
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    gap: '2px 8px',
    padding: '6px 8px',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
});

export const infoName = style({
    fontSize: '0.74rem',
    fontWeight: 600,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});

export const infoMeta = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
});

export const refLabel = style({
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    textAlign: 'right',
});

export const refValue = style({
    fontFamily: vars.font.mono,
    fontSize: '0.92rem',
    fontWeight: 700,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
});

export const notice = style({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 6,
    fontSize: '0.7rem',
    lineHeight: 1.45,
    color: vars.color.mutedForeground,
    padding: '6px 8px',
    border: `1px dashed ${vars.color.border}`,
    borderRadius: vars.radius.sm,
});

export const warn = style({
    color: vars.color.warning,
});

export const unit = style({
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    flexShrink: 0,
});

export const smallBtn = style({
    fontFamily: vars.font.display,
    fontSize: '0.62rem',
    padding: '3px 6px',
    cursor: 'pointer',
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
    ':hover': { borderColor: vars.color.borderBright },
    ':disabled': { opacity: 0.4, cursor: 'not-allowed' },
});

// 價格、數量（列尾有單位）：價格最多 4 位小數，一列放不下 8 個字（123.4567）加帶入鈕與單位時，
// 標題和單位移到上面一行；帶入鈕在輸入框旁邊還放不下再換行，靠右
const NARROW = `${ticketBox} (max-width: calc(14.45rem + 32px))`;
globalStyle(`${fieldRow}:has(> ${unit})`, { '@container': { [NARROW]: { position: 'relative', flexWrap: 'wrap', justifyContent: 'flex-end' } } });
globalStyle(`${fieldLabel}:has(~ ${unit})`, { '@container': { [NARROW]: { width: '100%' } } });
globalStyle(`${fieldLabel} ~ ${unit}`, { '@container': { [NARROW]: { position: 'absolute', top: 0, right: 0 } } });
globalStyle(`${fieldLabel} + ${numInput}`, { '@container': { [NARROW]: { flexBasis: 'calc(8ch + 10px)' } } });
// 還沒輸入時的提示字（市價 219.92）比數字長，縮小才放得下
globalStyle(`${fieldLabel} + ${numInput}::placeholder`, { '@container': { [NARROW]: { fontSize: vars.fontSize[1] } } });
// 帳戶：帳號留在標題右邊折行，不整段換到下一列
globalStyle(`${fieldRow} > ${infoMeta}`, { flex: 1 });

// ---- 委託／庫存區段（底部 dock） ----

export const priceLine = style({
    gridColumn: '1 / -1',
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    flexWrap: 'wrap',
});

export const quoteMeta = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    fontVariantNumeric: 'tabular-nums',
});
