// src/components/pasted-code-notice.css.ts

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

export const box = style({
    display: 'flex',
    gap: '8px',
    fontFamily: vars.font.body,
    fontSize: '0.74rem',
    lineHeight: 1.6,
    color: vars.color.foreground,
    background: tint('warning', 0.08),
    border: `1px solid ${tint('warning', 0.4)}`,
    borderRadius: vars.radius.md,
    padding: '8px 12px',
});

export const icon = style({ flex: 'none', marginTop: '2px', color: vars.color.warning });

export const title = style({ fontWeight: 600 });
