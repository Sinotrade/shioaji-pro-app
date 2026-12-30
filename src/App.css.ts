// src/App.css.ts — app shell

import { style } from '@vanilla-extract/css';
import { vars } from './theme.css';

export const shell = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    background: vars.color.background,
});

// 借用閃電彈窗標題列的剩餘空間。窄窗提示換行也不參與列高計算，以免游標下的梯價改變。
export const flashSwitchNotice = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flex: '1 1 auto',
    minWidth: 0,
    height: 0,
    pointerEvents: 'none',
    fontSize: '0.62rem', // 與閃電下單的固定提示列相同
    fontFamily: vars.font.mono,
    wordBreak: 'keep-all',
    letterSpacing: 'normal',
    lineHeight: 1.1,
    textAlign: 'center',
    color: vars.color.foreground,
});

export const blockPlaceholder = style({
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: vars.space.xs,
    color: vars.color.mutedForeground,
    fontSize: '0.72rem',
});

export const loading = style({
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: vars.space.md,
    fontFamily: vars.font.display,
    fontWeight: 600,
    letterSpacing: '0.04em',
    color: vars.color.mutedForeground,
});
