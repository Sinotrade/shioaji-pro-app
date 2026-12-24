// src/components/opt-alert.css.ts — 選擇權提醒的設定面板（只用設計變數；提醒本身是右上角的通知，樣式在 event-toasts.css.ts）

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// ── 設定面板 ──
export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    overflow: 'auto',
    fontSize: vars.fontSize[2],
    color: vars.color.foreground,
});
const statusBase = {
    paddingTop: vars.space[3],
    paddingBottom: vars.space[3],
    paddingLeft: vars.space[4],
    paddingRight: vars.space[4],
    borderBottom: `1px solid ${vars.color.border}`,
    lineHeight: 1.6,
} as const;
export const status = styleVariants({
    on: { ...statusBase, background: vars.color.inset, color: vars.color.accent },
    idle: { ...statusBase, background: vars.color.inset, color: vars.color.mutedForeground },
});
export const statusLine = style({ display: 'block' });
export const reading = style({ fontFamily: vars.font.mono, fontWeight: 600 });
export const up = style({ color: vars.color.up });
export const down = style({ color: vars.color.down });
export const form = style({ display: 'flex', flexDirection: 'column', gap: vars.space[5], padding: vars.space[4] });
export const row = style({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: vars.space[3] });
export const check = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[2] });
export const group = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    padding: vars.space[4],
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    background: vars.color.panelRaised,
});
export const groupTitle = style({ fontWeight: 700 });
export const levels = style({ width: '9em' });
export const textInput = style({ flex: 1, minWidth: '10em' });
// 原生下拉選單預設撐滿；這裡只要選項的寬度
export const ttl = style({ width: 'auto' });
export const hint = style({ fontSize: vars.fontSize[1], color: vars.color.mutedForeground, lineHeight: 1.5 });
export const btns = style({ display: 'flex', flexWrap: 'wrap', gap: vars.space[3] });
export const disclaimer = style({
    marginLeft: vars.space[4],
    marginRight: vars.space[4],
    marginBottom: vars.space[4],
    paddingTop: vars.space[3],
    paddingBottom: vars.space[3],
    paddingLeft: vars.space[4],
    paddingRight: vars.space[4],
    borderLeft: `3px solid ${vars.color.warning}`,
    background: vars.color.inset,
    fontSize: vars.fontSize[1],
    lineHeight: 1.6,
    color: vars.color.mutedForeground,
});
