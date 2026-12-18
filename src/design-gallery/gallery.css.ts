// src/design-gallery/gallery.css.ts — 元件展示頁（design.html）自己的版面；元件外觀一律來自 controls.css.ts 與 src/ui

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const page = style({
    minHeight: '100vh',
    padding: vars.space[7],
    boxSizing: 'border-box',
    background: vars.color.background,
    color: vars.color.foreground,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
});

export const header = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: vars.space[5],
    marginBottom: vars.space[6],
});

export const h1 = style({ margin: 0, fontSize: vars.fontSize[8], fontWeight: 600, fontFamily: vars.font.display });

export const sub = style({ color: vars.color.mutedForeground, fontSize: vars.fontSize[3] });

export const grid = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: vars.space[6],
    alignItems: 'start',
});

export const wide = style({ gridColumn: 'span 2' });
export const full = style({ gridColumn: '1 / -1' });

// 展示卡：和面板同一套底色、外框與圓角
export const card = style({
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    padding: vars.space[6],
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[5],
    minWidth: 0,
});

export const cardTitle = style({
    margin: 0,
    fontSize: vars.fontSize[4],
    fontWeight: 600,
    fontFamily: vars.font.display,
});

export const cardNote = style({ margin: 0, color: vars.color.mutedForeground, fontSize: vars.fontSize[2] });

export const row = style({ display: 'flex', alignItems: 'center', gap: vars.space[4], flexWrap: 'wrap' });

export const col = style({ display: 'flex', flexDirection: 'column', gap: vars.space[4] });

export const rowLabel = style({
    width: '4.6rem',
    flexShrink: 0,
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[2],
});

export const typeRow = style({ display: 'flex', alignItems: 'baseline', gap: vars.space[5] });

export const typeMeta = style({
    width: '7rem',
    flexShrink: 0,
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
});

export const swatches = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(7.5rem, 1fr))',
    gap: vars.space[4],
});

export const swatch = style({ display: 'flex', flexDirection: 'column', gap: vars.space[2], minWidth: 0 });

export const chip = style({
    height: vars.controlHeight.lg,
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
});

export const swatchName = style({ fontFamily: vars.font.mono, fontSize: vars.fontSize[1], color: vars.color.mutedForeground });

export const mono = style({ fontFamily: vars.font.mono, fontVariantNumeric: 'tabular-nums' });

export const up = style({ color: vars.color.up });
export const down = style({ color: vars.color.down });
export const muted = style({ color: vars.color.mutedForeground });

export const field = style({ display: 'flex', flexDirection: 'column', gap: vars.space[2], minWidth: 0 });

// 靜態預覽：把對話框、浮出選單畫在卡片裡（實際元件是固定在畫面中央的浮層）
export const staticLayer = style({ position: 'static', transform: 'none', width: '100%', maxHeight: 'none' });

export const tabPanel = style({ paddingTop: vars.space[4], color: vars.color.mutedForeground, fontSize: vars.fontSize[2] });

export const tabsRoot = style({ display: 'flex', flexDirection: 'column' });

export const collapsibleTrigger = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    padding: `0 ${vars.space[4]}`,
    height: vars.controlHeight.md,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
});

export const collapsiblePanel = style({ padding: vars.space[4], color: vars.color.mutedForeground, fontSize: vars.fontSize[2] });

// ---- 下單面板對照 ----

export const compare = style({
    display: 'grid',
    gridTemplateColumns: 'repeat(2, 19rem)',
    gap: vars.space[8],
    justifyContent: 'start',
});

export const compareCol = style({ display: 'flex', flexDirection: 'column', gap: vars.space[4] });

export const compareHead = style({ margin: 0, fontSize: vars.fontSize[4], fontWeight: 600 });

export const panelFrame = style({ height: '29rem' });

// 新面板的內容
export const ticket = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[4],
    padding: vars.space[5],
});

export const ticketRow = style({
    display: 'grid',
    gridTemplateColumns: '3rem minmax(0, 1fr)',
    alignItems: 'center',
    columnGap: vars.space[4],
});

export const stepper = style({
    display: 'grid',
    gridTemplateColumns: 'auto minmax(0, 1fr) auto',
    gap: vars.space[2],
});

export const sides = style({ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: vars.space[3] });

export const acctRow = style({ display: 'flex', alignItems: 'center', gap: vars.space[3] });

export const switchRow = style({ display: 'flex', alignItems: 'center', gap: vars.space[4] });

export const cost = style({
    display: 'flex',
    justifyContent: 'space-between',
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[2],
    color: vars.color.mutedForeground,
    fontVariantNumeric: 'tabular-nums',
    paddingTop: vars.space[3],
    borderTop: `1px solid ${vars.color.border}`,
});

export const execFull = style({ width: '100%' });

// 滑桿那一列：滑桿佔剩下的寬度（Slider 本身寬 100%）
export const sliderCell = style({ flex: 1, minWidth: 0 });

// EditorTabs／Menu 的展示：模擬一個面板（外框、固定高度），窄的那個看分頁太多時的橫向捲動
export const editorFrame = style({
    display: 'flex',
    flexDirection: 'column',
    height: '14rem',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    overflow: 'hidden',
    background: vars.color.panel,
});

// 分頁群組分割的展示：RetainedPaneHost 疊在格子上，外框要 position: relative
export const splitDemoFrame = style({
    position: 'relative',
    display: 'flex',
    height: '22rem',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    overflow: 'hidden',
    background: vars.color.panel,
});

export const splitDemoBody = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    flex: 1,
    padding: vars.space[5],
    color: vars.color.foreground,
    fontSize: vars.fontSize[2],
    background: vars.color.panel,
});

export const editorNarrow = style({ width: '18rem', maxWidth: '100%' });

export const editorRoot = style({ flex: 1 });

export const editorPanel = style({
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    gap: vars.space[4],
    padding: vars.space[5],
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[2],
});

export const composerRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[3],
    padding: vars.space[2],
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    background: vars.color.inset,
});

// 分頁狀態的圓點：等你回應（warning）、未讀（accent）
export const dotWarning = style({ width: vars.space[3], height: vars.space[3], borderRadius: '50%', background: vars.color.warning });
export const dotAccent = style({ width: vars.space[3], height: vars.space[3], borderRadius: '50%', background: vars.color.accent });

export const provClaude = style({ color: vars.color.chart2 });
export const provCodex = style({ color: vars.color.chart1 });
export const provAgy = style({ color: vars.color.chart4 });

export const menuStatic = style({ position: 'static', width: '22rem', maxWidth: '100%' });
