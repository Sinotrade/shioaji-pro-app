// src/components/grid-lite.css.ts — 簡易蛛網面板樣式

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const root = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    boxSizing: 'border-box',
    fontSize: '0.74rem',
    color: vars.color.foreground,
});

export const bar = style({
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
});

export const title = style({ fontWeight: 600 });

export const meta = style({ color: vars.color.mutedForeground, fontSize: '0.68rem', flex: 1, minWidth: 0 });

export const btn = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    fontSize: '0.7rem',
    color: vars.color.foreground,
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '2px 8px',
    cursor: 'pointer',
    textDecoration: 'none',
    ':hover': { borderColor: vars.color.borderBright },
});

export const frame = style({ flex: 1, minHeight: 0, width: '100%', border: 0, background: vars.color.panel });

export const note = style({ padding: vars.space.md, color: vars.color.mutedForeground, lineHeight: 1.7 });
