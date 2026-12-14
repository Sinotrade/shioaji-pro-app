// src/components/chart-ai-panel.css.ts — AI Agent 常駐面板頂欄與排版樣式

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const topBar = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    padding: `${vars.space.xs} ${vars.space.md}`,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    minWidth: 0,
});

export const topLeft = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    minWidth: 0,
    flex: 1,
    overflow: 'hidden',
});

export const targetLabel = style({
    fontSize: '0.72rem',
    fontWeight: 600,
    color: vars.color.foreground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});

export const mutedLabel = style({
    fontSize: '0.72rem',
    color: vars.color.mutedForeground,
});
