// src/components/odd-order-form.css.ts — 零股撿便宜排行榜右邊的零股下單區

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    gap: 7,
    padding: vars.space.sm,
    fontSize: '0.72rem',
    color: vars.color.foreground,
    minWidth: 0,
});
export const head = style({ display: 'flex', alignItems: 'center', gap: 6 });
export const title = style({ fontWeight: 700, fontSize: '0.78rem' });
export const spacer = style({ flex: 1 });
const tag = { fontSize: '0.6rem', fontWeight: 700, padding: '1px 5px', borderRadius: vars.radius.sm, color: '#fff' } as const;
export const prodTag = style({ ...tag, background: vars.color.dangerSolid });
export const simTag = style({ ...tag, background: vars.color.mutedForeground });
export const closeBtn = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 22,
    height: 22,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: 'transparent',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
});

export const field = style({ display: 'flex', alignItems: 'center', gap: 6 });
export const label = style({ flexShrink: 0, minWidth: '2.6em', color: vars.color.mutedForeground });
export const select = style({
    flex: 1,
    minWidth: 0,
    padding: '3px 4px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
    color: vars.color.foreground,
    fontSize: '0.7rem',
    fontFamily: vars.font.mono,
});

export const target = style({ display: 'flex', alignItems: 'baseline', gap: 6, minHeight: '1.3em' });
export const code = style({ fontFamily: vars.font.mono, fontWeight: 700, fontSize: '0.86rem' });
export const name = style({ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
export const muted = style({ color: vars.color.mutedForeground });
export const quote = style({
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 4,
    padding: '4px 6px',
    borderRadius: vars.radius.sm,
    background: vars.color.inset,
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
});
export const askText = style({ color: vars.color.up });

const sideBase = {
    flex: 1,
    padding: '5px 0',
    borderRadius: vars.radius.sm,
    fontWeight: 700,
    fontSize: '0.74rem',
    cursor: 'pointer',
    border: `1px solid ${vars.color.border}`,
} as const;
export const sides = style({ display: 'flex', gap: 6 });
export const side = styleVariants({
    buyOn: { ...sideBase, background: vars.color.up, borderColor: vars.color.up, color: '#fff' },
    sellOn: { ...sideBase, background: vars.color.down, borderColor: vars.color.down, color: '#fff' },
    off: { ...sideBase, background: 'transparent', color: vars.color.mutedForeground },
});

export const stepper = style({ flex: 1, display: 'flex', alignItems: 'stretch', minWidth: 0 });
export const stepBtn = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.panelRaised,
    color: vars.color.foreground,
    cursor: 'pointer',
    selectors: {
        '&:first-child': { borderRadius: `${vars.radius.sm} 0 0 ${vars.radius.sm}` },
        '&:last-child': { borderRadius: `0 ${vars.radius.sm} ${vars.radius.sm} 0` },
        '&:disabled': { opacity: 0.4, cursor: 'default' },
    },
});
export const input = style({
    flex: 1,
    minWidth: 0,
    padding: '4px 6px',
    border: `1px solid ${vars.color.border}`,
    borderLeft: 'none',
    borderRight: 'none',
    background: vars.color.inset,
    color: vars.color.foreground,
    fontFamily: vars.font.mono,
    fontSize: '0.8rem',
    textAlign: 'right',
    ':focus': { outline: `1px solid ${vars.color.accent}` },
});
export const inputSmall = style({
    width: '3.4em',
    padding: '2px 4px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: vars.color.inset,
    color: vars.color.foreground,
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    textAlign: 'right',
});
export const chips = style({ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: -2 });
export const chip = style({
    padding: '2px 7px',
    borderRadius: 999,
    border: `1px solid ${vars.color.border}`,
    background: 'transparent',
    color: vars.color.mutedForeground,
    fontSize: '0.64rem',
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground, borderColor: vars.color.borderBright },
    ':disabled': { opacity: 0.4, cursor: 'default' },
});
export const amount = style({ display: 'flex', justifyContent: 'space-between', gap: 6, fontFamily: vars.font.mono, fontSize: '0.7rem' });

const submitBase = {
    padding: '7px 6px',
    borderRadius: vars.radius.sm,
    border: '1px solid transparent',
    color: '#fff',
    fontWeight: 700,
    fontSize: '0.78rem',
    cursor: 'pointer',
    lineHeight: 1.35,
    selectors: { '&:disabled': { opacity: 0.45, cursor: 'default' } },
} as const;
export const submit = styleVariants({
    buy: { ...submitBase, background: vars.color.up },
    sell: { ...submitBase, background: vars.color.down },
    buyArmed: { ...submitBase, background: vars.color.up, boxShadow: `0 0 0 2px ${vars.color.panel}, 0 0 0 4px ${vars.color.up}` },
    sellArmed: { ...submitBase, background: vars.color.down, boxShadow: `0 0 0 2px ${vars.color.panel}, 0 0 0 4px ${vars.color.down}` },
});
export const problem = style({ fontSize: '0.66rem', color: vars.color.warning });
export const msg = styleVariants({
    ok: { fontSize: '0.66rem', lineHeight: 1.5, color: vars.color.foreground },
    err: { fontSize: '0.66rem', lineHeight: 1.5, color: vars.color.danger },
    info: { fontSize: '0.66rem', lineHeight: 1.5, color: vars.color.mutedForeground },
});
export const defaults = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 4,
    paddingTop: 6,
    borderTop: `1px dashed ${vars.color.border}`,
    fontSize: '0.66rem',
});
export const check = style({ display: 'inline-flex', alignItems: 'center', gap: 3, marginLeft: 4 });
export const note = style({ fontSize: '0.6rem', lineHeight: 1.55, color: vars.color.mutedForeground });
