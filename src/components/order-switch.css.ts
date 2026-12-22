// src/components/order-switch.css.ts — 同一格切換一般／閃電下單

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const bar = style({ display: 'flex', alignItems: 'center', gap: vars.space.sm, minWidth: 0, flex: 1 });
export const code = style({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600, minWidth: 0 });

export const body = style({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 });

// 一般下單：表單照內容高度，下面剩的高度夠放完整五檔時才顯示五檔
export const ticket = style({ display: 'flex', flexDirection: 'column', flex: '0 1 auto', minHeight: 0 });
export const rest = style({ flex: '1 1 0', minHeight: 0, containerType: 'size' });
const depthBase = {
    display: 'none',
    height: '100%',
    flexDirection: 'column',
    borderTop: `1px solid ${vars.color.border}`,
} as const;
export const depth = styleVariants({
    plain: [{ ...depthBase, '@container': { '(min-height: 210px)': { display: 'flex' } } }],
    captioned: [{ ...depthBase, '@container': { '(min-height: 230px)': { display: 'flex' } } }],
});
// 哪一種五檔：單位和整股不同時一定要寫
export const depthCaption = style({
    height: '20px',
    lineHeight: '20px',
    padding: `0 ${vars.space.sm}`,
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});
