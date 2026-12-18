// src/components/opt-alert.css.ts — 選擇權提醒的樣式：頂欄標籤的狀態字、跑馬燈、設定面板（只用設計變數）

import { keyframes, style, styleVariants } from '@vanilla-extract/css';
import { REDUCED_MOTION } from '../lib/breakpoints';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

// ── 頂欄標籤的狀態字 ──
export const chipState = styleVariants({
    on: { color: vars.color.accent },
    idle: { color: vars.color.mutedForeground },
});

// ── 跑馬燈：頂欄的標籤展開，跟頂欄的控制項同高；警示色（danger）的淡底、外框與字 ──
const scroll = keyframes({
    from: { transform: 'translateX(0)' },
    to: { transform: 'translateX(-50%)' },
});

export const marquee = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[3],
    boxSizing: 'border-box',
    height: vars.controlHeight.sm,
    width: 'clamp(16rem, 36vw, 42rem)',
    minWidth: 0,
    flexShrink: 1,
    paddingLeft: vars.space[3],
    paddingRight: vars.space[1],
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.danger}`,
    background: tint('danger', 0.14),
    color: vars.color.danger,
    fontSize: vars.fontSize[2],
    fontWeight: 600,
});
export const marqueeTag = style({ flexShrink: 0, fontWeight: 700 });
export const marqueeTrack = style({ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' });
export const marqueeRun = style({
    display: 'inline-block',
    whiteSpace: 'nowrap',
    animationName: scroll,
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
    selectors: { [`${marquee}:hover &`]: { animationPlayState: 'paused' } },
    '@media': {
        [REDUCED_MOTION]: { animation: 'none', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis' },
    },
});
export const marqueeCopy = style({
    paddingRight: vars.space[8],
    '@media': { [REDUCED_MOTION]: { paddingRight: 0 } },
});
export const marqueeDup = style({
    '@media': { [REDUCED_MOTION]: { display: 'none' } },
});
export const marqueeSep = style({ paddingLeft: vars.space[5], paddingRight: vars.space[5], opacity: 0.6 });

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
    alert: { ...statusBase, background: tint('danger', 0.1), color: vars.color.danger },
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
