// src/components/portfolio-bubbles.css.ts — 持股泡泡

import { globalStyle, keyframes, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

const mono = { fontFamily: vars.font.mono, fontVariantNumeric: 'tabular-nums' } as const;
const reduce = { '@media': { '(prefers-reduced-motion: reduce)': { transition: 'none', animation: 'none' } } } as const;

export const root = style({ position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden' });
export const svg = style({ position: 'absolute', inset: 0, display: 'block' });

export const bar = style({
    position: 'absolute',
    top: '2px',
    left: '12px',
    right: '12px',
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    zIndex: 2,
    pointerEvents: 'none',
});
export const barControls = style({ pointerEvents: 'auto' });
export const barHint = style({ fontSize: '0.62rem', color: vars.color.mutedForeground, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });

export const grid = style({ stroke: tint('border', 0.38) });
export const axis = style({ stroke: tint('mutedForeground', 0.38) });
export const diagonal = style({ stroke: tint('mutedForeground', 0.4), strokeDasharray: '3 4', fill: 'none' });
export const tick = style({ fill: vars.color.mutedForeground, fontSize: '10.5px', fontFamily: vars.font.mono });
export const caption = style({ fill: vars.color.mutedForeground, fontSize: '11px', fontFamily: vars.font.body });
export const corner = style({ fill: vars.color.mutedForeground, fontSize: '11px', fontWeight: 600, fontFamily: vars.font.body, opacity: 0.8 });

// group columns: every stock of a group shares the group's x
export const guide = style({
    stroke: tint('mutedForeground', 0.26),
    strokeDasharray: '2 4',
    transition: 'stroke 0.3s ease',
});
export const guideOn = style({ stroke: tint('accent', 0.7), strokeDasharray: 'none' });
export const groupTag = style({ cursor: 'pointer' });
export const groupName = style({
    fill: vars.color.foreground,
    fontSize: '10.5px',
    fontWeight: 600,
    fontFamily: vars.font.body,
    paintOrder: 'stroke',
    stroke: vars.color.panel,
    strokeWidth: 3,
    strokeLinejoin: 'round',
});
export const groupNameDim = style({ opacity: 0.35 });
export const groupWeight = style({
    fill: vars.color.mutedForeground,
    fontSize: '9.5px',
    fontFamily: vars.font.mono,
    paintOrder: 'stroke',
    stroke: vars.color.panel,
    strokeWidth: 3,
});
export const groupFlowDot = styleVariants({
    up: { fill: vars.color.upMuted },
    down: { fill: vars.color.downMuted },
    flat: { fill: vars.color.mutedForeground },
});

export const bubble = style({ cursor: 'pointer', outline: 'none' });
// the fill sits back (upMuted / downMuted), the rim keeps the plain hue
const tone = (fillColor: string, strokeColor: string) => ({
    fill: fillColor,
    stroke: strokeColor,
    strokeWidth: 1,
    transition: 'r 900ms cubic-bezier(0.22, 1, 0.36, 1), fill-opacity 600ms ease, stroke 600ms ease',
    selectors: { [`${bubble}:hover &, ${bubble}:focus-visible &`]: { strokeWidth: 1.6 } },
    ...reduce,
});
export const fill = styleVariants({
    up: tone(vars.color.upMuted, vars.color.up),
    down: tone(vars.color.downMuted, vars.color.down),
    flat: { ...tone(vars.color.mutedForeground, vars.color.mutedForeground), fill: tint('mutedForeground', 0.4) },
});
const ring = keyframes({ from: { transform: 'scale(1)', opacity: 0.6 }, to: { transform: 'scale(1.7)', opacity: 0 } });
export const pulse = style({
    fill: 'none',
    stroke: vars.color.warning,
    strokeWidth: 1.2,
    transformBox: 'fill-box',
    transformOrigin: 'center',
    animation: `${ring} 1.4s ease-out forwards`,
    ...reduce,
});
export const selected = style({ fill: 'none', stroke: tint('accent', 0.85), strokeWidth: 1.4 });

export const nameIn = style({ fill: vars.color.foreground, fontWeight: 650, fontFamily: vars.font.body, pointerEvents: 'none' });
export const valueIn = style({ fill: vars.color.foreground, opacity: 0.8, fontFamily: vars.font.mono, pointerEvents: 'none' });
export const nameOut = style({
    fill: vars.color.foreground,
    fontSize: '9.5px',
    fontWeight: 600,
    fontFamily: vars.font.body,
    pointerEvents: 'none',
    paintOrder: 'stroke',
    stroke: vars.color.panel,
    strokeWidth: 3,
    strokeLinejoin: 'round',
});
export const label = style({ pointerEvents: 'none' });

export const side = style({
    position: 'absolute',
    right: '12px',
    bottom: '66px',
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
    padding: '6px 8px',
    borderRadius: '6px',
    background: tint('panelRaised', 0.88),
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
    zIndex: 2,
});
export const sideRow = style({ display: 'flex', gap: '8px', justifyContent: 'space-between', cursor: 'pointer', border: 0, background: 'none', padding: 0, color: 'inherit', font: 'inherit' });
export const sideName = style({ color: vars.color.foreground, fontWeight: 600 });
export const sideNum = style({ ...mono });
export const toneText = styleVariants({
    up: { color: vars.color.up },
    down: { color: vars.color.down },
    flat: { color: vars.color.mutedForeground },
});

export const empty = style({
    position: 'absolute',
    left: '50%',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    padding: '8px 14px',
    borderRadius: '6px',
    background: tint('panelRaised', 0.9),
    color: vars.color.mutedForeground,
    fontSize: '0.7rem',
    textAlign: 'center',
    maxWidth: '360px',
    zIndex: 3,
});

// ── grouped (A2): one enclosing circle per held group ──
export const sector = style({ cursor: 'pointer', outline: 'none' });
// rim in the river's flow tone (upMuted / downMuted, the colour with 20 % grey, as the 排行 and
// 通道 bands), kept translucent like a band
const sectorTone = (c: 'up' | 'down' | 'mutedForeground', rim: string) => ({
    fill: tint(c, 0.07),
    stroke: rim,
    strokeOpacity: 0.62,
    strokeWidth: 1,
    transition: 'r 900ms cubic-bezier(0.22, 1, 0.36, 1), fill 600ms ease, stroke 600ms ease',
    selectors: { [`${sector}:hover &, ${sector}:focus-visible &`]: { fill: tint(c, 0.12), strokeOpacity: 1 } },
    ...reduce,
});
export const sectorRim = styleVariants({
    up: sectorTone('up', vars.color.upMuted),
    down: sectorTone('down', vars.color.downMuted),
    flat: sectorTone('mutedForeground', vars.color.mutedForeground),
});
// a strong flow (|net ÷ turnover| ≥ 20 %) glows like the river's band head
export const sectorGlow = styleVariants({
    up: { filter: `drop-shadow(0 0 5px ${tint('up', 0.4)})` },
    down: { filter: `drop-shadow(0 0 5px ${tint('down', 0.4)})` },
    flat: {},
});
export const sectorSelected = style({ fill: 'none', stroke: tint('accent', 0.85), strokeWidth: 1.5 });
export const sectorLabel = style({ pointerEvents: 'none' });
const halo = {
    paintOrder: 'stroke',
    stroke: vars.color.panel,
    strokeWidth: 3.5,
    strokeLinejoin: 'round',
} as const;
export const sectorName = style({ ...halo, fill: vars.color.foreground, fontSize: '11.5px', fontWeight: 650, fontFamily: vars.font.body });
export const sectorMeta = style({ ...halo, fill: vars.color.mutedForeground, fontSize: '10px', fontFamily: vars.font.mono, fontWeight: 500 });
export const sectorFlow = styleVariants({
    up: { ...halo, fill: vars.color.upMuted, fontSize: '10px', fontFamily: vars.font.mono, fontWeight: 600 },
    down: { ...halo, fill: vars.color.downMuted, fontSize: '10px', fontFamily: vars.font.mono, fontWeight: 600 },
    flat: { ...halo, fill: vars.color.mutedForeground, fontSize: '10px', fontFamily: vars.font.mono, fontWeight: 600 },
});
export const cornerSoft = style({ fill: vars.color.mutedForeground, fontSize: '10.5px', fontFamily: vars.font.body, opacity: 0.55 });
export const member = style({ cursor: 'pointer', outline: 'none' });
// keyboard focus on a holding: a clear ring on its circle (the group's own focus tints the rim)
globalStyle(`${member}:focus-visible > circle`, { stroke: vars.color.accent, strokeWidth: 2.2 });
