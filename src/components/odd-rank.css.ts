// src/components/odd-rank.css.ts — 零股撿便宜排行榜（版面照設計稿：說明列、兩顆排行切換、五欄表格、合規防呆）

import { createContainer, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// ---- 外框：左邊排行、右邊零股下單（窄的時候下單區在下面，按「下單」才出來） ----
export const shell = styleVariants({
    wide: { display: 'flex', height: '100%', minHeight: 0 },
    narrow: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 },
});
export const sideWide = style({
    width: '14.5rem',
    flexShrink: 0,
    overflowY: 'auto',
    borderLeft: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
});
export const sideNarrow = style({
    flexShrink: 0,
    maxHeight: '62%',
    overflowY: 'auto',
    borderTop: `2px solid ${vars.color.accent}`,
    background: vars.color.panel,
});

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minWidth: 0,
    height: '100%',
    minHeight: 0,
    fontFamily: vars.font.body,
    color: vars.color.foreground,
});

// ---- 第一列：切換說明、依幾檔、前幾名、重選名單（窄面板自動換行） ----
export const topRow = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px 8px',
    padding: `5px ${vars.space.sm}`,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    flexShrink: 0,
});

export const hint = style({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});

export const spacer = style({ flex: 1 });

export const coverage = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    whiteSpace: 'nowrap',
    cursor: 'help',
});

export const strong = style({
    color: vars.color.foreground,
    fontWeight: 600,
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
});

// 「前 N 名」：每個排行列幾檔（也決定最多訂閱幾檔）
export const topPick = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    whiteSpace: 'nowrap',
});

export const topSelect = style({
    fontFamily: vars.font.mono,
    fontSize: '0.64rem',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '0 2px',
    outline: 'none',
    cursor: 'pointer',
    ':focus': { borderColor: vars.color.accent },
});

export const help = style({
    display: 'inline-flex',
    color: vars.color.mutedForeground,
    cursor: 'help',
    ':hover': { color: vars.color.foreground },
});

// ---- 兩顆排行切換：選中的深色實心、另一顆淡色 ----
export const tabs = style({
    display: 'flex',
    gap: vars.space.xs,
    padding: `0 ${vars.space.sm} 6px`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

const tabBase = style({
    flex: 1,
    minWidth: 0,
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    fontWeight: 600,
    padding: '5px 6px',
    borderRadius: vars.radius.sm,
    border: '1px solid transparent',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    ':focus': { outline: 'none' },
    ':focus-visible': { outline: `1px solid ${vars.color.accent}`, outlineOffset: 1 },
});

export const tab = styleVariants({
    on: [tabBase, { color: vars.color.panel, background: vars.color.foreground }],
    off: [tabBase, { color: vars.color.mutedForeground, background: 'transparent', ':hover': { color: vars.color.foreground, background: vars.color.muted } }],
});

// 一行提示（收盤集合競價、收盤後…）
export const notice = styleVariants({
    info: {
        padding: `3px ${vars.space.sm}`,
        fontSize: '0.62rem',
        lineHeight: 1.45,
        color: vars.color.mutedForeground,
        background: vars.color.inset,
        borderBottom: `1px solid ${vars.color.border}`,
        flexShrink: 0,
    },
    warn: {
        padding: `3px ${vars.space.sm}`,
        fontSize: '0.62rem',
        lineHeight: 1.45,
        color: vars.color.warning,
        background: vars.color.inset,
        borderBottom: `1px solid ${vars.color.border}`,
        flexShrink: 0,
    },
});

// ---- 表格：標的｜整股現價（股期現價）｜零股委賣｜折價幅度（正價差幅度）｜委賣量(股) ----
const list = createContainer();
const NARROW = `${list} (max-width: 22rem)`;

export const listWrap = style({
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    containerName: list,
    containerType: 'inline-size',
});

const grid = style({
    display: 'grid',
    gridTemplateColumns: 'minmax(6rem, 1.6fr) repeat(4, minmax(3.6rem, 1fr)) 2.9rem',
    alignItems: 'center',
    columnGap: vars.space.xs,
    padding: `5px ${vars.space.sm}`,
    whiteSpace: 'nowrap',
    borderBottom: `1px solid ${vars.color.border}`,
    '@container': {
        [NARROW]: { gridTemplateColumns: 'minmax(4.6rem, 1.4fr) repeat(4, minmax(3rem, 1fr)) 2.6rem' },
    },
});

export const head = style([
    grid,
    {
        fontSize: '0.6rem',
        color: vars.color.mutedForeground,
        padding: `4px ${vars.space.sm}`,
        flexShrink: 0,
        userSelect: 'none',
    },
]);

export const row = style([
    grid,
    {
        fontSize: '0.72rem',
        cursor: 'pointer',
        ':hover': { background: vars.color.muted },
    },
]);

export const rowPicked = style({ background: vars.color.accentDim });

// 標的：代號＋名稱（窄面板名稱放到下一行）
export const sym = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: '5px',
    minWidth: 0,
    overflow: 'hidden',
    '@container': { [NARROW]: { flexDirection: 'column', gap: 0 } },
});

export const code = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
    flexShrink: 0,
});

export const name = style({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    '@container': { [NARROW]: { fontSize: '0.62rem', color: vars.color.mutedForeground, maxWidth: '100%' } },
});

export const paused = style({ display: 'inline-flex', marginLeft: 4, color: vars.color.mutedForeground });

export const num = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

// 零股委賣：用「漲」的顏色強調（台股配色是紅色）
export const ask = style({ color: vars.color.up, fontWeight: 600 });

// 折價幅度、正價差幅度：淡底小框
export const pill = style({
    display: 'inline-block',
    padding: '0 5px',
    borderRadius: vars.radius.sm,
    color: vars.color.up,
    background: vars.color.upDim,
    fontWeight: 600,
});

// ---- 合規防呆（表格下面，左邊一條線） ----
export const compliance = style({
    flexShrink: 0,
    margin: `6px ${vars.space.sm} 8px`,
    padding: '4px 8px',
    borderLeft: `3px solid ${vars.color.foreground}`,
    fontSize: '0.6rem',
    lineHeight: 1.55,
    color: vars.color.mutedForeground,
});

export const emptyBox = style({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: vars.space.xs,
    padding: '1rem 0.75rem',
    fontSize: '0.66rem',
    lineHeight: 1.6,
    color: vars.color.mutedForeground,
    textAlign: 'center',
});

export const retryBtn = style({
    fontFamily: vars.font.body,
    fontSize: '0.66rem',
    color: vars.color.accent,
    background: 'transparent',
    border: `1px solid ${vars.color.accent}`,
    borderRadius: vars.radius.sm,
    padding: '2px 12px',
    cursor: 'pointer',
});

// ---- 第二列：市值篩選、更新頻率 ----
export const filterRow = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '3px 10px',
    padding: `3px ${vars.space.sm}`,
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});
export const capInput = style({
    width: '4.8em',
    padding: '1px 4px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
    color: vars.color.foreground,
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    textAlign: 'right',
    '::placeholder': { color: vars.color.mutedForeground },
});
export const capOn = style({ borderColor: vars.color.accent, color: vars.color.accent, fontWeight: 600 });
export const warnText = style({ color: vars.color.warning });

// ---- 每一列最右邊的「下單」 ----
export const orderCell = style({ display: 'flex', justifyContent: 'flex-end' });
export const orderBtn = style({
    padding: '1px 6px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.up}`,
    background: 'transparent',
    color: vars.color.up,
    fontSize: '0.62rem',
    fontWeight: 700,
    lineHeight: 1.5,
    cursor: 'pointer',
    ':hover': { background: vars.color.up, color: '#fff' },
});
