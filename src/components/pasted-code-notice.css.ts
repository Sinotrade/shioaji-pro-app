// src/components/pasted-code-notice.css.ts

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

export const box = style({
    display: 'flex',
    gap: vars.space[4],
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
    lineHeight: 1.6,
    color: vars.color.foreground,
    background: tint('warning', 0.08),
    border: `1px solid ${tint('warning', 0.4)}`,
    borderRadius: vars.radius.md,
    padding: `${vars.space[4]} ${vars.space[5]}`,
});

export const icon = style({ marginTop: vars.space[1], color: vars.color.warning });

export const title = style({ fontWeight: 600 });
