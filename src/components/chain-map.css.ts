// src/components/chain-map.css.ts — 產業鏈資金流向（流向時間軸＋鏈內流向＋聚焦個股）
//
// Hairline structure, tabular mono figures, colour only where it carries
// meaning: up/down for flow direction and price, accent for selection.

import { globalStyle, keyframes, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

const ellipsis = {
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
} as const;

const mono = {
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
} as const;

export const center = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    padding: vars.space.md,
});

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    minWidth: 0,
});

export const spacer = style({ flex: 1 });

// ---- toolbar ----

export const toolbar = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
    padding: `5px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    minWidth: 0,
});

export const segmentGroup = style({
    display: 'inline-flex',
    gap: '2px',
    padding: '1px',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
});

const segmentBase = style({
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    lineHeight: 1.4,
    padding: '1px 7px',
    border: 'none',
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    selectors: { '&:focus-visible': { outline: `1.5px solid ${vars.color.accent}`, outlineOffset: '-1.5px' } },
});

// the selected segment is a visible thumb (panel on inset was 1.04:1 in dark), not only brighter text
export const segment = styleVariants({
    on: [segmentBase, { background: vars.color.borderBright, color: vars.color.foreground, fontWeight: 600 }],
    off: [
        segmentBase,
        {
            background: 'transparent',
            color: vars.color.mutedForeground,
            ':hover': { color: vars.color.foreground },
        },
    ],
});
// as tall as a text segment (0.6rem × 1.4 + 2px), whatever the icon size
export const segmentIcon = style({ display: 'inline-flex', alignItems: 'center', height: 'calc(0.84rem + 2px)', padding: '0 6px' });

// the view switcher reads as the panel's tabs (as the bottom dock's), a level above the segmented filters
export const viewTabs = style({ display: 'inline-flex', gap: '2px', marginRight: '4px' });
const viewTabBase = style({
    fontFamily: vars.font.display,
    fontSize: '0.72rem',
    fontWeight: 500,
    padding: '2px 8px 3px',
    cursor: 'pointer',
    background: 'transparent',
    border: 'none',
    borderBottom: '2px solid transparent',
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    transition: 'color 0.12s, border-color 0.12s',
    ':hover': { color: vars.color.foreground },
    selectors: { '&:focus-visible': { outline: `1.5px solid ${vars.color.accent}`, outlineOffset: '-1.5px' } },
});
export const viewTab = styleVariants({
    off: [viewTabBase],
    on: [viewTabBase, { color: vars.color.foreground, fontWeight: 600, borderBottomColor: vars.color.accent }],
});

/** Time-window pop-up: as quiet as the segments around it. */
export const select = style({
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    lineHeight: 1.4,
    // the segmented groups' height (segment + 1px padding + 1px border, each side)
    height: 'calc(0.84rem + 6px)',
    padding: '0 4px',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    selectors: { '&:focus-visible': { outline: `1.5px solid ${vars.color.accent}`, outlineOffset: '-1.5px' } },
});
/** The right side of the toolbar (display settings and feed status): wraps as one group. */
export const toolSide = style({ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '8px', marginLeft: 'auto' });

export const live = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    ...mono,
    fontSize: '0.58rem',
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
});

export const liveOn = style({ color: vars.color.mutedForeground });

export const stale = style({
    fontSize: '0.56rem',
    color: vars.color.warning,
    whiteSpace: 'nowrap',
});

export const nameText = style({
    fontSize: '0.66rem',
    fontWeight: 600,
    color: vars.color.foreground,
    ...ellipsis,
});

const markBase = style({
    flexShrink: 0,
    width: '6px',
    height: '6px',
});

// 產業鏈＝實心方塊、題材＝空心圓：結構語意，用圖表系列色 chart1／muted 不用 up/down
export const kindMark = styleVariants({
    chain: [markBase, { background: vars.color.chart1, borderRadius: '1px' }],
    theme: [markBase, { border: `1px solid ${vars.color.mutedForeground}`, borderRadius: '50%' }],
    industry: [markBase, { border: `1px dashed ${vars.color.mutedForeground}`, borderRadius: '1px' }],
});

export const dim = style({ color: vars.color.mutedForeground, fontWeight: 500 });

// ---- chain detail ----

export const detail = style({
    flexShrink: 0,
    height: '44%',
    minHeight: 210,
    maxHeight: 300,
    display: 'flex',
    flexDirection: 'column',
    borderTop: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
});

export const detailHead = style({
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    padding: `6px ${vars.space.sm} 2px`,
    minWidth: 0,
});

export const detailTitle = style({
    fontSize: '0.72rem',
    fontWeight: 700,
    color: vars.color.foreground,
    ...ellipsis,
});

export const detailMeta = style({
    fontSize: '0.58rem',
    color: vars.color.mutedForeground,
    ...ellipsis,
});

export const detailBody = style({
    flex: 1,
    minHeight: 0,
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: '8px',
    padding: `4px ${vars.space.sm} 6px`,
});

export const detailBodyFocus = style({
    gridTemplateColumns: 'minmax(0, 1fr) minmax(220px, 30%)',
});

export const tiers = style({
    display: 'grid',
    gap: '8px',
    minHeight: 0,
    minWidth: 0,
});

export const tierCard = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    minWidth: 0,
    minHeight: 0,
    padding: '6px 8px',
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
});

export const tierHead = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    minWidth: 0,
});

const tierBase = style({
    flexShrink: 0,
    fontSize: '0.58rem',
    fontWeight: 700,
    letterSpacing: '0.04em',
});

// 上中下游用 chart1／前景／muted 區分 — 非價格語意，不用 up/down
export const tierTag = styleVariants({
    upstream: [tierBase, { color: vars.color.chart1 }],
    midstream: [tierBase, { color: vars.color.foreground }],
    downstream: [tierBase, { color: vars.color.mutedForeground }],
});

export const tierCount = style({
    ...mono,
    fontSize: '0.54rem',
    color: vars.color.mutedForeground,
});

export const tierArrow = style({
    color: vars.color.mutedForeground,
    opacity: 0.6,
    flexShrink: 0,
});

export const shift = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '1px',
    ...mono,
    fontSize: '0.56rem',
    fontWeight: 700,
});

export const tierFigures = style({
    display: 'flex',
    gap: '12px',
    minWidth: 0,
    overflow: 'hidden',
});

export const figure = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '0',
    minWidth: 0,
});

export const figureLabel = style({
    fontSize: '0.5rem',
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
});

export const figureValue = style({
    ...mono,
    fontSize: '0.7rem',
    fontWeight: 700,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
});

export const tierCanvas = style({
    display: 'block',
    width: '100%',
    flex: 1,
    minHeight: 34,
});

export const leaders = style({
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
});

const leaderBase = style({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, auto) minmax(0, 1fr) auto auto',
    alignItems: 'baseline',
    columnGap: '6px',
    padding: '1px 2px',
    border: 'none',
    borderRadius: '2px',
    background: 'transparent',
    textAlign: 'left',
    cursor: 'pointer',
    fontFamily: vars.font.body,
    ':hover': { background: vars.color.panelRaised },
});

export const leader = styleVariants({
    on: [leaderBase, { boxShadow: `inset 2px 0 0 ${vars.color.accent}`, background: vars.color.panelRaised }],
    off: [leaderBase],
});

export const leaderName = style({
    fontSize: '0.6rem',
    fontWeight: 600,
    color: vars.color.foreground,
    ...ellipsis,
});

export const leaderStage = style({
    fontSize: '0.52rem',
    color: vars.color.mutedForeground,
    ...ellipsis,
});

export const leaderNum = style({
    ...mono,
    fontSize: '0.58rem',
    fontWeight: 700,
    textAlign: 'right',
    whiteSpace: 'nowrap',
});

export const empty = style({
    fontSize: '0.58rem',
    color: vars.color.mutedForeground,
});

// ---- focused stock ----

export const focus = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '5px',
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    padding: '6px 8px',
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
});

export const focusHead = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    minWidth: 0,
});

export const focusIcon = style({ color: vars.color.accent, flexShrink: 0 });

export const focusName = style({
    fontFamily: vars.font.body,
    fontSize: '0.72rem',
    fontWeight: 700,
    color: vars.color.foreground,
    background: 'transparent',
    border: 'none',
    padding: 0,
    cursor: 'pointer',
    ...ellipsis,
    ':hover': { color: vars.color.accent },
});

export const focusCode = style({
    ...mono,
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    fontWeight: 400,
});

export const closeBtn = style({
    display: 'inline-flex',
    padding: '2px',
    border: 'none',
    background: 'transparent',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    borderRadius: vars.radius.sm,
    ':hover': { color: vars.color.foreground, background: vars.color.panelRaised },
});

export const focusFigures = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(4, auto)',
    justifyContent: 'start',
    gap: '2px 12px',
});

export const focusRole = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '1px',
    fontSize: '0.56rem',
    color: vars.color.mutedForeground,
    lineHeight: 1.4,
});

export const focusGroups = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
});

export const focusGroup = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '0',
    minWidth: 0,
});

export const groupLabel = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontSize: '0.54rem',
    fontWeight: 600,
    color: vars.color.mutedForeground,
    padding: '2px 0',
});

export const groupCount = style({
    ...mono,
    fontWeight: 400,
});

export const rel = style({
    display: 'grid',
    gridTemplateColumns: '6px minmax(0, 1fr) auto auto',
    alignItems: 'center',
    columnGap: '6px',
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    color: vars.color.foreground,
    background: 'transparent',
    border: 'none',
    borderRadius: '2px',
    padding: '1px 2px',
    textAlign: 'left',
    cursor: 'pointer',
    ':hover': { background: vars.color.panelRaised },
});

export const relStatic = style({
    cursor: 'default',
    color: vars.color.mutedForeground,
    ':hover': { background: 'transparent' },
});

export const relName = style({ ...ellipsis });

export const relPct = style({
    ...mono,
    fontSize: '0.56rem',
    fontWeight: 700,
    textAlign: 'right',
});

export const inChainDot = style({
    width: '5px',
    height: '5px',
    borderRadius: '50%',
    background: vars.color.accent,
});

export const outChainDot = style({
    width: '5px',
    height: '5px',
    borderRadius: '50%',
    border: `1px solid ${vars.color.border}`,
});

export const evidenceTag = style({
    fontSize: '0.5rem',
    color: vars.color.warning,
});

export const footer = style({
    display: 'flex',
    alignItems: 'center',
    padding: `2px ${vars.space.sm}`,
    fontSize: '0.52rem',
    color: vars.color.mutedForeground,
    borderTop: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

// ---- v3 motion: shared ----

const reduce = { '@media': { '(prefers-reduced-motion: reduce)': { transition: 'none', animation: 'none' } } } as const;

/** Applied when the viewer asked for reduced motion (also covered by the media query). */
export const still = style({ transition: 'none !important', animation: 'none !important' });

export const nextBar = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    ...mono,
    fontSize: '0.56rem',
    color: vars.color.mutedForeground,
    minWidth: '34px',
});
export const nextBarTrack = style({ fill: 'none', stroke: vars.color.border, strokeWidth: 2 });
export const nextBarArc = style({
    fill: 'none',
    stroke: vars.color.foreground,
    strokeWidth: 2,
    strokeLinecap: 'round',
    transition: 'stroke-dashoffset 1s linear',
    ...reduce,
});

export const views = style({ flex: 1, minHeight: 160, display: 'flex', flexDirection: 'column', minWidth: 0 });

// ---- 金流 (rank) ----

export const rank = style({ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' });

export const kpi = style({ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 });
export const kpiLabel = style({ fontSize: '0.58rem', color: vars.color.mutedForeground, whiteSpace: 'nowrap' });

const RANK_COLUMNS = 'minmax(110px, 180px) minmax(0, 1fr) 92px';
// muted direction colours: the values and lanes sit back, the data reads
export const rankTone = styleVariants({
    up: { color: vars.color.upMuted },
    down: { color: vars.color.downMuted },
    flat: { color: vars.color.mutedForeground },
});
export const rankKpis = style({
    display: 'flex',
    alignItems: 'flex-end',
    gap: vars.space.md,
    padding: `10px ${vars.space.md} 8px`,
});
export const rankKpiValue = style({ ...mono, fontSize: '1.7rem', fontWeight: 650, lineHeight: 1.15, letterSpacing: '-0.01em' });
export const rankKpiSide = style({ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-end', paddingBottom: '3px' });
export const rankKpiLine = style({ display: 'flex', alignItems: 'baseline', gap: '6px', whiteSpace: 'nowrap' });
export const rankKpiName = style({ fontSize: '0.7rem', fontWeight: 600, color: vars.color.foreground, ...ellipsis, maxWidth: '150px' });
export const rankKpiSub = style({ ...mono, fontSize: '0.68rem', minWidth: '72px', textAlign: 'right' });
export const rankHeader = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: vars.space.sm,
    padding: `4px ${vars.space.md} 0`,
});
export const rankHeaderTitle = style({ fontSize: '0.78rem', fontWeight: 650, color: vars.color.foreground, whiteSpace: 'nowrap' });
export const rankHeaderNote = style({ marginLeft: 'auto', fontSize: '0.6rem', color: vars.color.mutedForeground, ...ellipsis });
export const rankAxis = style({
    display: 'grid',
    gridTemplateColumns: RANK_COLUMNS,
    columnGap: '12px',
    padding: `6px ${vars.space.md} 2px`,
    fontSize: '0.62rem',
});
export const rankAxisTrack = style({ position: 'relative', height: '14px' });
export const rankAxisSide = style({ position: 'absolute', top: 0, padding: '0 7px', whiteSpace: 'nowrap', fontWeight: 500, letterSpacing: '0.08em' });
export const rankMove = style({
    ...mono,
    display: 'inline-flex',
    alignItems: 'center',
    gap: '2px',
    fontSize: '0.58rem',
    lineHeight: 1,
    flexShrink: 0,
});
export const rankMoveDown = style({ transform: 'rotate(180deg)' });
export const rankStage = style({ position: 'relative', flex: 1, minHeight: 0, display: 'flex' });
export const rankArea = style({ position: 'relative', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' });
export const rankCanvas = style({ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 1 });
export const rankRows = style({ position: 'relative', margin: `2px ${vars.space.sm}` });
const rankRowBase = style({
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: '34px',
    display: 'grid',
    gridTemplateColumns: RANK_COLUMNS,
    alignItems: 'center',
    columnGap: '12px',
    padding: `0 ${vars.space.sm}`,
    border: 0,
    margin: 0,
    font: 'inherit',
    color: 'inherit',
    textAlign: 'left',
    background: 'transparent',
    cursor: 'pointer',
    borderRadius: '8px',
    // translateY is eased by the river engine each frame, in step with the canvas
    transition: 'opacity 300ms ease, background 300ms ease',
    willChange: 'transform',
    selectors: {
        '&:hover': { opacity: 1 },
        '&:focus-visible': { outline: `1px solid ${vars.color.accent}`, outlineOffset: '-1px', opacity: 1 },
    },
    ...reduce,
});
// the selected lane stays at full strength with a faint outline; the others step back
export const rankRow = styleVariants({
    on: [rankRowBase, { background: tint('foreground', 0.04), boxShadow: `inset 0 0 0 1px ${tint('foreground', 0.1)}` }],
    off: [rankRowBase, { opacity: 0.65 }],
});
export const rankName = style({ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, fontSize: '0.78rem', fontWeight: 500, color: vars.color.foreground });
export const rankNameText = style({ ...ellipsis });
export const rankDot = styleVariants({
    chain: { width: '7px', height: '7px', borderRadius: '50%', flexShrink: 0, background: vars.color.accent },
    theme: { width: '7px', height: '7px', borderRadius: '50%', flexShrink: 0, background: vars.color.warning },
    // 細產業: a square, apart from the chains' and themes' dots
    industry: { width: '7px', height: '7px', borderRadius: '1px', flexShrink: 0, background: vars.color.mutedForeground },
});
export const rankTrack = style({ position: 'relative', height: '22px', minWidth: 0 });

export const rankValue = style({
    ...mono,
    display: 'inline-flex',
    alignItems: 'baseline',
    justifyContent: 'flex-end',
    fontSize: '0.76rem',
    textAlign: 'right',
    whiteSpace: 'nowrap',
    letterSpacing: '0.02em',
});
// the unit sits back so the digits read first
export const rankUnit = style({ marginLeft: '0.35em', opacity: 0.55, fontSize: '0.92em' });

// ---- 輪動泡泡 ----

export const rot = style({ position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden' });
export const rotSvg = style({ position: 'absolute', inset: 0, display: 'block' });
export const rotStates = style({
    position: 'absolute',
    top: '6px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 2,
    display: 'flex',
    gap: '4px',
});
export const rotState = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '2px 8px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: '999px',
    background: tint('panel', 0.88),
    backdropFilter: 'blur(4px)',
    cursor: 'default',
    fontFamily: vars.font.body,
    color: vars.color.foreground,
});
export const rotStateOn = style({ borderColor: vars.color.borderBright });
export const rotStateLabel = style({ fontSize: '0.58rem', color: vars.color.mutedForeground, whiteSpace: 'nowrap' });
export const rotStateCount = style({ ...mono, fontSize: '0.72rem', fontWeight: 700 });

// two hues, diverging: inflow warm (up), outflow cool (down); the weaker
// quadrant of each side is the same hue pulled towards grey (wickUp / wickDown)
const stateStrong = {
    leading: vars.color.up,
    weakening: vars.color.wickUp,
    improving: vars.color.wickDown,
    lagging: vars.color.down,
} as const;
// muted state colours: the hue reads, it does not shout
const stateColor = {
    leading: vars.color.upMuted,
    weakening: vars.color.wickUp,
    improving: vars.color.wickDown,
    lagging: vars.color.downMuted,
} as const;
// the side each state belongs to, for transparent washes (tint() only takes the base tokens)
const stateTone = { leading: 'up', weakening: 'up', improving: 'down', lagging: 'down' } as const;
type StateKey = keyof typeof stateColor;
const perState = <T>(fn: (color: string, key: StateKey) => T) =>
    Object.fromEntries((Object.keys(stateColor) as StateKey[]).map((k) => [k, fn(stateColor[k], k)])) as Record<StateKey, T>;

export const rotDot = styleVariants(perState((c) => ({ width: '7px', height: '7px', borderRadius: '50%', background: c })));
export const rotCorner = style({
    fill: vars.color.mutedForeground,
    fontSize: '10px',
    fontWeight: 600,
    fontFamily: vars.font.body,
    letterSpacing: '0.04em',
    paintOrder: 'stroke',
    stroke: vars.color.panel,
    strokeWidth: 3,
    strokeLinejoin: 'round',
    pointerEvents: 'none',
});
export const rotCornerDot = styleVariants(perState((c) => ({ fill: c, opacity: 0.9 })));
export const rotGrid = style({ stroke: tint('border', 0.38) });
export const rotAxis = style({ stroke: tint('mutedForeground', 0.38) });
export const rotTick = style({ fill: vars.color.mutedForeground, fontSize: '10.5px', fontFamily: vars.font.mono });
export const rotCaption = style({ fill: vars.color.mutedForeground, fontSize: '11px', fontFamily: vars.font.body });
export const rotTrail = styleVariants(perState((c) => ({ stroke: c, fill: 'none', strokeWidth: 1.2, strokeLinecap: 'round' })));
export const rotTrailDot = styleVariants(perState((c) => ({ fill: c })));
export const rotBubble = style({ cursor: 'pointer', outline: 'none' });
export const rotLabel = style({ pointerEvents: 'none' });
export const rotFill = styleVariants(
    perState((c) => ({
        fill: c,
        fillOpacity: 0.66,
        stroke: c,
        strokeOpacity: 0.9,
        strokeWidth: 1,
        transition: 'r 900ms cubic-bezier(0.22, 1, 0.36, 1), fill 600ms ease, stroke 600ms ease',
        selectors: { [`${rotBubble}:hover &, ${rotBubble}:focus-visible &`]: { fillOpacity: 0.62 } },
        ...reduce,
    })),
);
// warm-up: no quadrant yet, so no hue — the grey says "not classified"
export const rotFillWarm = style({
    fill: tint('mutedForeground', 0.22),
    stroke: tint('mutedForeground', 0.55),
    strokeWidth: 1,
    transition: 'r 900ms cubic-bezier(0.22, 1, 0.36, 1), fill 600ms ease, stroke 600ms ease',
    selectors: { [`${rotBubble}:hover &, ${rotBubble}:focus-visible &`]: { fill: tint('mutedForeground', 0.32) } },
    ...reduce,
});
const ring = keyframes({ from: { transform: 'scale(1)', opacity: 0.55 }, to: { transform: 'scale(1.8)', opacity: 0 } });
export const rotPulse = styleVariants(
    perState((c) => ({
        fill: 'none',
        stroke: c,
        strokeWidth: 1,
        transformBox: 'fill-box',
        transformOrigin: 'center',
        animation: `${ring} 1.2s ease-out forwards`,
        ...reduce,
    })),
);
export const rotSelected = style({ fill: 'none', stroke: tint('foreground', 0.7), strokeWidth: 1.2 });
const labelBase = {
    fontFamily: vars.font.body,
    pointerEvents: 'none',
    paintOrder: 'stroke',
    stroke: vars.color.panel,
    strokeWidth: 3,
    strokeLinejoin: 'round',
} as const;
export const rotName = style({ ...labelBase, fill: vars.color.foreground, fontSize: '9.5px', fontWeight: 600 });
export const rotValue = styleVariants(
    perState((c) => ({ ...labelBase, fill: c, color: c, fontSize: '9px', fontWeight: 600, fontFamily: vars.font.mono })),
);
export const rotValueWarm = style({ ...labelBase, fill: vars.color.mutedForeground, fontSize: '9px', fontWeight: 600, fontFamily: vars.font.mono });
export const rotWarm = style({
    position: 'absolute',
    top: '34px',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 2,
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    padding: '2px 9px',
    whiteSpace: 'nowrap',
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    border: `1px dashed ${vars.color.border}`,
    borderRadius: '999px',
    background: tint('panel', 0.88),
    backdropFilter: 'blur(4px)',
    pointerEvents: 'auto',
    cursor: 'help',
});
// inside a bubble: no halo stroke, the fill is the backdrop
export const rotNameIn = style({ fill: vars.color.foreground, fontSize: '9.5px', fontWeight: 650, fontFamily: vars.font.body, pointerEvents: 'none' });
export const rotValueIn = style({
    fill: vars.color.foreground,
    opacity: 0.78,
    fontSize: '8.5px',
    fontFamily: vars.font.mono,
    pointerEvents: 'none',
});
export const rotEmpty = style({
    position: 'absolute',
    left: '50%',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    maxWidth: '320px',
    textAlign: 'center',
    fontSize: '0.62rem',
    lineHeight: 1.6,
    color: vars.color.mutedForeground,
    padding: '8px 12px',
    background: tint('panel', 0.85),
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
});
export const rotFoot = style({
    position: 'absolute',
    left: '50%',
    bottom: '3px',
    transform: 'translateX(-50%)',
    whiteSpace: 'nowrap',
    display: 'flex',
    gap: '14px',
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    pointerEvents: 'none',
});
export const rotFootName = style({ color: vars.color.foreground, fontWeight: 650 });
export const rotFootValue = styleVariants(perState((c) => ({ ...mono, color: c })));

// ---- 熱力 ----

export const heat = style({
    position: 'relative',
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    padding: `6px ${vars.space.sm} 8px`,
});
export const heatLegend = style({
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '0.56rem',
    color: vars.color.mutedForeground,
    marginBottom: '6px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
});
export const heatScale = style({
    width: '120px',
    height: '6px',
    borderRadius: '3px',
    background: `linear-gradient(90deg, ${tint('down', 0.54)}, ${tint('down', 0)} 50%, ${tint('up', 0)} 50%, ${tint('up', 0.54)}), ${vars.color.panelRaised}`,
});
export const heatScaleEnd = style({ ...mono, fontSize: '0.54rem' });
export const heatLegendNote = style({ minWidth: 0, ...ellipsis });
// treemap panes: groups over members (3 : 2), each measured for its layout
export const heatPaneOnly = style({ flex: '1 1 0', minHeight: '120px', display: 'flex' });
export const heatPaneMain = style({ flex: '3 1 0', minHeight: '120px', display: 'flex' });
export const heatPaneMembers = style({ flex: '2 1 0', minHeight: '96px', display: 'flex' });
export const heatMap = style({ position: 'relative', flex: 1, minWidth: 0, minHeight: 0 });
export const heatSection = style({
    flexShrink: 0,
    margin: '8px 0 5px',
    fontSize: '0.62rem',
    fontWeight: 650,
    color: vars.color.foreground,
});

// 清單 form: groups beside the selected group's members, each table scrolling on its own
// always side by side (each table drops columns as it narrows); 5 : 6 follows what each table's figures take
export const list = style({ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 5fr) minmax(0, 6fr)', gap: vars.space.sm });
export const listPane = style({
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: 'auto',
    // the panel surface also inside the 金流 detail card, so the sticky header matches
    background: vars.color.panel,
    // a row focused by the arrow keys never hides under the sticky header
    scrollPaddingTop: '1.6rem',
    border: `1px solid ${tint('border', 0.7)}`,
    borderRadius: '3px',
});
export const listTable = style({ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', ...mono, fontSize: '0.66rem', lineHeight: 1.35 });
export const listTh = style({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    padding: 0,
    textAlign: 'right',
    fontFamily: vars.font.body,
    fontSize: '0.58rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
});
export const listThText = style([listTh, { padding: '4px 6px' }]);
export const listThName = style([listThText, { textAlign: 'left', color: vars.color.foreground, fontWeight: 650, ...ellipsis }]);
export const listSort = style({
    width: '100%',
    padding: '4px 6px',
    border: 0,
    background: 'none',
    font: 'inherit',
    color: 'inherit',
    textAlign: 'right',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    selectors: {
        '&:hover': { color: vars.color.foreground },
        '&:focus-visible': { outline: `1.5px solid ${vars.color.accent}`, outlineOffset: '-1.5px' },
    },
});
export const listRow = style({
    cursor: 'pointer',
    borderBottom: `1px solid ${tint('border', 0.5)}`,
    selectors: { '&:hover': { background: vars.color.muted } },
});
// a light tint, hovered or not, keeps the up / down figures readable (red ≥ 4.5:1 on both themes; the light
// theme's green is 4.34:1 even on plain white); the ▶ and the bar carry the selection
export const listRowOn = style({ background: tint('accent', 0.08), selectors: { '&:hover': { background: tint('accent', 0.08) } } });
globalStyle(`${listRowOn} > td:first-child`, { boxShadow: `inset 3px 0 0 ${vars.color.accent}` });
export const listTd = style({ padding: '3px 6px', textAlign: 'right', ...ellipsis });
export const listTdName = style([listTd, { textAlign: 'left' }]);
export const listName = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: '5px',
    width: '100%',
    padding: 0,
    border: 0,
    background: 'none',
    textAlign: 'left',
    cursor: 'pointer',
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    fontWeight: 600,
    color: vars.color.foreground,
    selectors: { '&:focus-visible': { outline: `1.5px solid ${vars.color.accent}`, outlineOffset: '1px' } },
});
export const listNameText = style({ minWidth: 0, ...ellipsis });
/** ▶ before the selected name (as a quote board marks it). */
export const listMark = style({ flexShrink: 0, color: vars.color.accent, fontSize: '0.55rem' });
export const listCode = style({ ...mono, flexShrink: 0, fontSize: '0.56rem', fontWeight: 400, color: vars.color.mutedForeground });

// position/size ease over 0.6 s when a minute bar re-weights the map (cut to
// 0 s while the panel is being resized); colour keeps its slower ease
const heatTileBase = style({
    position: 'absolute',
    overflow: 'hidden',
    padding: 0,
    border: `1px solid ${tint('border', 0.7)}`,
    borderRadius: '3px',
    textAlign: 'left',
    cursor: 'pointer',
    fontFamily: vars.font.body,
    color: vars.color.foreground,
    transitionProperty: 'left, top, width, height, background-color, border-color',
    transitionDuration: 'var(--heat-move, 0.6s), var(--heat-move, 0.6s), var(--heat-move, 0.6s), var(--heat-move, 0.6s), 900ms, 300ms',
    transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1), cubic-bezier(0.22, 1, 0.36, 1), cubic-bezier(0.22, 1, 0.36, 1), cubic-bezier(0.22, 1, 0.36, 1), ease, ease',
    selectors: {
        '&:hover': { borderColor: vars.color.borderBright },
        '&:focus-visible': { outline: `1.5px solid ${vars.color.accent}`, outlineOffset: '-1.5px', zIndex: 1 },
    },
    ...reduce,
});
// the up / down wash sits on a layer above the neutral surface (--heat is its alpha), so the colour still
// fades over 900 ms; the label, bars and sheen come later in the tile and paint above it
const heatWash = (wash: string) => ({
    background: vars.color.panelRaised,
    selectors: {
        '&::before': {
            content: '""',
            position: 'absolute',
            inset: 0,
            borderRadius: 'inherit',
            pointerEvents: 'none',
            background: wash,
            transition: 'background-color 900ms ease',
        },
        [`${still}&::before`]: { transition: 'none' },
    },
    '@media': { '(prefers-reduced-motion: reduce)': { selectors: { '&::before': { transition: 'none' } } } },
} as const);
export const heatTile = styleVariants({
    in: [heatTileBase, heatWash(tint('up', 'var(--heat)'))],
    out: [heatTileBase, heatWash(tint('down', 'var(--heat)'))],
    flat: [heatTileBase, heatWash('transparent')],
});
export const heatTileOn = style({ boxShadow: `inset 0 0 0 1.5px ${vars.color.accent}`, borderColor: 'transparent' });

const sheen = keyframes({
    from: { transform: 'translateX(-110%)', opacity: 0.9 },
    to: { transform: 'translateX(110%)', opacity: 0 },
});
export const heatSheen = style({
    position: 'absolute',
    inset: 0,
    pointerEvents: 'none',
    background: `linear-gradient(100deg, transparent 20%, ${tint('foreground', 0.22)} 50%, transparent 80%)`,
    animation: `${sheen} 1.1s ease-out forwards`,
    ...reduce,
});
// label: font size comes from the tile (heat-label font steps), lines scale with it
export const heatLabel = style({
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '0.08em',
    padding: '0 4px',
    lineHeight: 1.1,
    pointerEvents: 'none',
});
export const heatName = style({ maxWidth: '100%', fontWeight: 650, ...ellipsis });
export const heatPct = style({ ...mono, fontSize: '0.86em', fontWeight: 600, whiteSpace: 'nowrap', opacity: 0.8 });
export const heatValue = style({ ...mono, fontSize: '0.72em', fontWeight: 700, whiteSpace: 'nowrap', opacity: 0.9 });
export const heatBars = style({
    position: 'absolute',
    left: '5px',
    right: '5px',
    bottom: '4px',
    display: 'flex',
    alignItems: 'flex-end',
    gap: '2px',
    height: '10px',
    pointerEvents: 'none',
});
const heatBarBase = style({ flex: 1, minHeight: '2px', borderRadius: '1px', transition: 'height 600ms ease', ...reduce });
export const heatBar = styleVariants({
    in: [heatBarBase, { background: vars.color.up }],
    out: [heatBarBase, { background: vars.color.down }],
    flat: [heatBarBase, { background: tint('foreground', 0.45) }],
    none: [heatBarBase, { height: '2px', background: tint('foreground', 0.2) }],
});

// ---- 金流明細卡 ----

export const rankLayout = style({ position: 'relative', flex: 1, minHeight: 0, display: 'flex', gap: vars.space.sm });
export const rankFold = style({
    position: 'absolute',
    left: 0,
    width: 'max-content',
    height: '26px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingLeft: '18px',
    border: 'none',
    background: 'transparent',
    color: vars.color.mutedForeground,
    fontSize: '0.6rem',
    fontFamily: vars.font.body,
    cursor: 'pointer',
    opacity: 0.8,
    zIndex: 1,
    selectors: { '&:hover': { color: vars.color.foreground, opacity: 1 } },
});
export const rankDrawerToggle = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    marginLeft: '8px',
    padding: '1px 7px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: '999px',
    background: 'transparent',
    color: vars.color.mutedForeground,
    fontSize: '0.6rem',
    fontFamily: vars.font.body,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    selectors: {
        '&:hover': { color: vars.color.foreground, borderColor: vars.color.borderBright },
        '&[aria-expanded="true"]': { color: vars.color.foreground, borderColor: vars.color.borderBright },
    },
});
export const rankMain = style({ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' });
export const card = style({
    width: '264px',
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    padding: '10px 12px',
    margin: `6px ${vars.space.sm} 6px 0`,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    background: vars.color.panelRaised,
    overflowY: 'auto',
    minHeight: 0,
});
// narrow panel: the card floats over the lanes instead of squeezing them
export const cardDrawer = style({
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: 3,
    boxShadow: vars.shadow.dialog,
});
export const cardClose = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    flexShrink: 0,
    border: 'none',
    borderRadius: vars.radius.sm,
    background: 'transparent',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    selectors: { '&:hover': { color: vars.color.foreground, background: tint('foreground', 0.08) } },
});
export const cardHead = style({ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 });
export const cardTitle = style({ fontSize: '0.86rem', fontWeight: 700, color: vars.color.foreground, ...ellipsis, flex: 1, minWidth: 0 });
export const cardBadge = styleVariants(
    perState((_, k) => ({
        flexShrink: 0,
        fontSize: '0.6rem',
        fontWeight: 700,
        padding: '2px 7px',
        borderRadius: '999px',
        color: stateStrong[k],
        background: tint(stateTone[k], 0.14),
        boxShadow: `inset 0 0 0 1px ${tint(stateTone[k], 0.4)}`,
    })),
);
export const cardStats = style({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px' });
export const cardStat = style({ display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 });
export const cardStatValue = style({ ...mono, fontSize: '0.74rem', fontWeight: 650, color: vars.color.foreground, whiteSpace: 'nowrap' });
export const cardFlow = style({ display: 'flex', flexDirection: 'column', gap: '1px' });
export const cardFlowValue = style({ ...mono, fontSize: '1.3rem', fontWeight: 700, lineHeight: 1.2 });
// fixed: the member list below keeps its own minimum, so a short card scrolls instead of flattening the chart
export const cardChart = style({ position: 'relative', height: '72px', flexShrink: 0 });
export const cardSvg = style({ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible' });
export const cardShade = style({ fill: tint('mutedForeground', 0.08) });
export const cardZero = style({ stroke: tint('mutedForeground', 0.45), strokeWidth: 1, strokeDasharray: '2 3' });
export const cardArea = styleVariants({
    up: { fill: tint('up', 0.14) },
    down: { fill: tint('down', 0.14) },
});
export const cardLine = styleVariants({
    up: { fill: 'none', stroke: vars.color.up, strokeWidth: 1.6 },
    down: { fill: 'none', stroke: vars.color.down, strokeWidth: 1.6 },
});
const endPulse = keyframes({
    '0%': { boxShadow: '0 0 0 0 var(--end-glow)' },
    '70%': { boxShadow: '0 0 0 7px transparent' },
    '100%': { boxShadow: '0 0 0 0 transparent' },
});
const endBase = style({
    position: 'absolute',
    width: '7px',
    height: '7px',
    margin: '-3.5px 0 0 -3.5px',
    borderRadius: '50%',
    animation: `${endPulse} 1.8s ease-out infinite`,
    ...reduce,
});
export const cardEnd = styleVariants({
    up: [endBase, { background: vars.color.up, vars: { '--end-glow': tint('up', 0.6) }, filter: `drop-shadow(0 0 4px ${vars.color.up})` }],
    down: [endBase, { background: vars.color.down, vars: { '--end-glow': tint('down', 0.6) }, filter: `drop-shadow(0 0 4px ${vars.color.down})` }],
});
export const cardCaption = style({ fontSize: '0.56rem', color: vars.color.mutedForeground, marginTop: '-4px' });
export const cardEmpty = style({ fontSize: '0.62rem', color: vars.color.mutedForeground, padding: '4px 0' });
// every member: fills what the card has left and scrolls on its own (the
// whole card scrolls instead once it is shorter than this)
export const cardMembers = style({ flex: '1 0 180px', minHeight: '180px', display: 'flex', flexDirection: 'column' });
