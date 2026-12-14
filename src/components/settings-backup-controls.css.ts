// src/components/settings-backup-controls.css.ts — 設定檔備份與移轉共用元件樣式

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const panel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
});

export const actionRow = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space.sm,
});

export const hiddenInput = style({
    display: 'none',
});

export const importCard = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    padding: vars.space.md,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.md,
    background: vars.color.panel,
});

export const errorAlert = style({
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    padding: `${vars.space.sm} ${vars.space.md}`,
    border: `1px solid ${vars.color.danger}`,
    borderRadius: vars.radius.sm,
    background: vars.color.inset,
    color: vars.color.danger,
    fontSize: '0.72rem',
    lineHeight: 1.5,
});

export const errorText = style({
    flex: 1,
    minWidth: 0,
    overflowWrap: 'anywhere',
});

export const cardHeader = style({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: vars.space.sm,
    borderBottom: `1px solid ${vars.color.border}`,
    paddingBottom: vars.space.xs,
});

export const cardTitle = style({
    fontSize: '0.74rem',
    fontWeight: 600,
    color: vars.color.foreground,
    overflowWrap: 'anywhere',
});

export const cardMeta = style({
    fontSize: '0.64rem',
    fontFamily: vars.font.mono,
    color: vars.color.mutedForeground,
});

export const optionList = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.xs,
});

export const checkRow = style({
    display: 'flex',
    alignItems: 'flex-start',
    gap: vars.space.sm,
    fontSize: '0.72rem',
    lineHeight: 1.5,
    color: vars.color.foreground,
});

export const checkLabel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    flex: 1,
    minWidth: 0,
    cursor: 'pointer',
});

export const checkTitle = style({
    fontWeight: 500,
});

export const checkDetail = style({
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
    overflowWrap: 'anywhere',
});

export const modeRow = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space.xs,
    marginTop: '2px',
});

export const modeLabel = style({
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
});

export const noteText = style({
    fontSize: '0.64rem',
    lineHeight: 1.5,
    color: vars.color.amber,
});

export const reloadNote = style({
    fontSize: '0.64rem',
    lineHeight: 1.5,
    color: vars.color.mutedForeground,
});

export const footerRow = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space.sm,
    paddingTop: vars.space.xs,
    borderTop: `1px solid ${vars.color.border}`,
});
