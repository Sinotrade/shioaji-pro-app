// src/components/chart-interval-picker.css.ts — K 線週期選單的對話框版面（#444）
import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const triggerInner = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[1],
});

export const body = style({
    display: 'grid',
    gap: vars.space[4],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
});

export const row = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space[3],
});

export const minutesInput = style({
    width: '6em',
});

export const hint = style({
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
});

export const checkRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[4],
    cursor: 'pointer',
});

export const favRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[2],
});

export const favLabel = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[4],
    flex: 1,
    cursor: 'pointer',
});

export const favName = style({
    fontFamily: vars.font.mono,
});

export const separator = style({
    height: '1px',
    background: vars.color.border,
});

export const chipsSelect = style({
    justifySelf: 'start',
    minWidth: '10em',
});

export const suggestion = style({
    flex: '0 0 auto',
});

// 「N 分 K 從開盤起算」開關列：名稱靠左、開關靠右
export const switchRow = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space[4],
});
