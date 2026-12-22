import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// 固定高度：文字出現或改變都不移動下面的按鈕
export const row = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    height: '22px',
    minWidth: 0,
    flexShrink: 0,
    overflow: 'hidden',
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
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
    gap: '5px',
    flexShrink: 0,
    padding: 0,
    border: 'none',
    background: 'none',
    font: 'inherit',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
});
const track = style({
    position: 'relative',
    width: '24px',
    height: '14px',
    borderRadius: '7px',
    background: vars.color.border,
    transition: 'background 120ms',
    '::after': {
        content: '',
        position: 'absolute',
        top: '2px',
        left: '2px',
        width: '10px',
        height: '10px',
        borderRadius: '50%',
        background: vars.color.mutedForeground,
        transition: 'left 120ms',
    },
});
export const trackState = styleVariants({
    off: [track],
    on: [track, { background: vars.color.accent, '::after': { left: '12px', background: vars.color.accentForeground } }],
});

export const dismiss = style({
    display: 'inline-flex',
    flexShrink: 0,
    padding: '2px',
    border: 'none',
    background: 'none',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
});
