// src/components/custom-theme-editor.css.ts

import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const editor = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    padding: vars.space.sm,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    background: vars.color.inset,
});

export const presets = style({ display: 'flex', flexWrap: 'wrap', gap: vars.space.xs });

const presetBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '3px 10px 3px 4px',
    borderRadius: 999,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
    color: vars.color.foreground,
    fontFamily: vars.font.body,
    fontSize: '0.7rem',
    cursor: 'pointer',
});

export const preset = styleVariants({
    off: [presetBase, { ':hover': { borderColor: vars.color.borderBright } }],
    on: [presetBase, { borderColor: vars.color.accent, color: vars.color.accent }],
});

export const presetChip = style({
    display: 'inline-flex',
    borderRadius: 999,
    overflow: 'hidden',
    border: `1px solid ${vars.color.borderBright}`,
});
globalStyle(`${presetChip} > span`, { width: 8, height: 14 });

export const swatches = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))',
    gap: vars.space.xs,
});

export const swatch = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    padding: '4px 8px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: vars.color.panel,
    fontFamily: vars.font.body,
    fontSize: '0.7rem',
    color: vars.color.foreground,
    cursor: 'pointer',
    selectors: { '&:focus-within': { outline: `2px solid ${vars.color.accent}`, outlineOffset: 1 } },
});

export const colorInput = style({
    width: 20,
    height: 20,
    padding: 0,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: 4,
    background: 'none',
    cursor: 'pointer',
    flex: 'none',
    selectors: {
        '&::-webkit-color-swatch-wrapper': { padding: 0 },
        '&::-webkit-color-swatch': { border: 'none', borderRadius: 3 },
    },
});

export const hex = style({
    marginLeft: 'auto',
    fontFamily: vars.font.mono,
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
});

export const preview = style({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: vars.space.sm,
    padding: '6px 10px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: vars.color.panel,
    color: vars.color.foreground,
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
});

export const swatchCell = style({ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 });

// 色票下方的「會影響：…」
export const affects = style({
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    lineHeight: 1.4,
    color: vars.color.mutedForeground,
});

// 對比提示：只提示，不擋儲存
export const hints = style({
    margin: 0,
    padding: 0,
    listStyle: 'none',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
    color: vars.color.foreground,
});
globalStyle(`${hints} > li`, { display: 'flex', alignItems: 'center', gap: 6 });
globalStyle(`${hints} svg`, { color: vars.color.warning, flex: 'none' });

export const previewLabel = style({ fontFamily: vars.font.body, color: vars.color.mutedForeground });
export const previewRow = style({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: vars.space.sm });

const chipBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 8px',
    borderRadius: vars.radius.sm,
    border: '1px solid transparent',
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
    fontWeight: 600,
});

export const previewPrimary = style([chipBase, { background: vars.color.accent, color: vars.color.accentForeground }]);
export const previewSegment = style({ display: 'inline-flex', gap: 2 });
export const previewSegOn = style([chipBase, { borderColor: vars.color.accent, background: vars.color.accentDim, color: vars.color.accent }]);
export const previewSegOff = style([chipBase, { borderColor: vars.color.border, color: vars.color.mutedForeground, fontWeight: 500 }]);
export const previewInput = style([chipBase, {
    borderColor: vars.color.accent,
    boxShadow: `0 0 0 3px ${vars.color.ring}`,
    background: vars.color.inset,
    color: vars.color.foreground,
    fontWeight: 400,
}]);
export const previewSwitch = style({
    position: 'relative',
    display: 'inline-block',
    width: 26,
    height: 14,
    borderRadius: 999,
    border: `1px solid ${vars.color.accent}`,
    background: vars.color.accentDim,
});
globalStyle(`${previewSwitch} > span`, {
    position: 'absolute',
    top: 1,
    right: 1,
    width: 10,
    height: 10,
    borderRadius: 999,
    background: vars.color.accent,
});
export const previewBuy = style([chipBase, { background: vars.color.upSolid, color: vars.color.upForeground }]);
export const previewSell = style([chipBase, { background: vars.color.downSolid, color: vars.color.downForeground }]);
export const previewChart = style({ width: 72, height: 24, flex: 'none' });
export const previewCross = style({ stroke: vars.color.mutedForeground, strokeWidth: 1, strokeDasharray: '2 2' });
export const previewCandleUp = style({ fill: vars.color.up });
export const previewCandleDown = style({ fill: vars.color.down });
export const previewTag = styleVariants({
    warning: [chipBase, { background: vars.color.warningBg, color: vars.color.warningForeground }],
    danger: [chipBase, { background: vars.color.dangerBg, color: vars.color.dangerForeground }],
    info: [chipBase, { background: vars.color.infoBg, color: vars.color.infoForeground }],
});
export const previewNote = style({ fontFamily: vars.font.body, fontSize: '0.62rem', color: vars.color.mutedForeground });

export const reset = style({
    alignSelf: 'flex-end',
    padding: '3px 10px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: vars.color.panel,
    color: vars.color.mutedForeground,
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
    cursor: 'pointer',
    selectors: { '&:disabled': { opacity: 0.5, cursor: 'default' } },
});
