import { style, styleVariants } from '@vanilla-extract/css';
import { TOUCH } from '../lib/breakpoints';
import { vars } from '../theme.css';

export const trigger = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    '@media': { [TOUCH]: { minWidth: '44px', minHeight: '44px' } },
});

// 上方收藏列：外觀沿用工具列的 tfBtn，這裡只補觸控尺寸
export const favorite = style({
    '@media': { [TOUCH]: { minWidth: '44px', minHeight: '44px' } },
});

export const groupTrigger = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    minHeight: vars.controlHeight.sm,
    padding: `0 ${vars.space[4]}`,
    border: 0,
    background: 'transparent',
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[2],
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

export const row = style({ display: 'flex', alignItems: 'center', gap: vars.space[2] });

const itemBase = style({
    flex: 1,
    minHeight: vars.controlHeight.sm,
    padding: `0 ${vars.space[4]}`,
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    background: 'transparent',
    color: vars.color.foreground,
    fontSize: vars.fontSize[3],
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { background: vars.color.muted },
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

export const item = styleVariants({
    normal: [itemBase],
    active: [itemBase, {
        color: vars.color.accent,
        borderColor: vars.color.accent,
        background: vars.color.accentDim,
        fontWeight: 600,
    }],
});

export const starred = style({ fill: 'currentColor' });
