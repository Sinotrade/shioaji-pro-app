// src/components/settings-backup-controls.css.ts — 設定檔備份與移轉共用元件樣式

import { style, type StyleRule } from '@vanilla-extract/css';
import { vars } from '../theme.css';

const componentLayout = (rule: StyleRule) => style({ selectors: { '&&': rule } });

export const panel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
});

export const actionRow = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: vars.space.sm,
    '@media': {
        'screen and (max-width: 480px)': {
            gridTemplateColumns: 'minmax(0, 1fr)',
        },
    },
});

export const actionBtn = componentLayout({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '7px',
    width: '100%',
    minHeight: '2.1rem',
    padding: '7px 14px',
    fontFamily: vars.font.display,
    fontSize: '0.74rem',
    fontWeight: 600,
    cursor: 'pointer',
});

export const cardActionBtn = componentLayout({
    padding: '4px 10px',
    minHeight: '1.65rem',
    fontSize: '0.7rem',
    gap: '5px',
    cursor: 'pointer',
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
