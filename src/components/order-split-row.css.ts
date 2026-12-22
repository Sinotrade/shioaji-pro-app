import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// 固定高度：文字出現或改變都不移動下面的按鈕
export const row = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    height: vars.controlHeight.sm,
    minWidth: 0,
    flexShrink: 0,
    overflow: 'hidden',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    whiteSpace: 'nowrap',
});
export const inPanel = style({ padding: `0 ${vars.space.sm}`, borderBottom: `1px solid ${vars.color.border}` });

const text = style({ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' });
export const line = styleVariants({
    muted: [text, { color: vars.color.mutedForeground }],
    info: [text, { color: vars.color.foreground }],
    warn: [text, { color: vars.color.warning }],
});

export const toggle = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[3],
    flexShrink: 0,
    padding: 0,
    border: 'none',
    background: 'none',
    font: 'inherit',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
});
export const dismiss = style({
    display: 'inline-flex',
    flexShrink: 0,
    padding: vars.space[1],
    border: 'none',
    background: 'none',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
});
