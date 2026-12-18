// src/ui/tab-group/tab-group.css.ts — 分頁群組分割（TabGroupSplitLayout、TabGroupPanel、RetainedPaneHost）與分頁拖曳的樣式。
// 數值照 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）
// src/renderer/src/assets/main.css 的 .tab-group-split-resize-handle、.panel-drag-handle-band、.tab-drop-overlay，對到 Pro 的設計變數：
// 線 1px border 色；滑過、拖拉、鍵盤焦點時 10px 淡色帶＋線變 2px 次要文字色；滑過要停 200ms 才亮，拖拉中立即亮。
// 和 Orca 的差異：淡色用 tint()（D1，不用 color-mix）；鍵盤焦點畫 3px ring＋2px 透明 outline（D2）；
// 減少動態效果時線寬不做過場（D3）；層級寫 1–9 與 vars.z（D4）

import { createVar, style, styleVariants } from '@vanilla-extract/css';
import { REDUCED_MOTION } from '../../lib/breakpoints';
import { vars } from '../../theme.css';
import { tint } from '../tint';

// 分隔線看不見的抓取區往一側伸多遠（照 Orca 的 --divider-grab-reach：線 1px＋7px＝8px，使用者 2026-12-18 決定觸控也一樣，
// 例外記在 docs/design/known-exceptions.md）
export const grabReach = createVar();
// design-exception: UI-KIT-1 觸控時分隔線的抓取區照 Orca 維持約 8px（線 1px＋7px），不放大到 44px：放大會蓋到兩邊格子的內容與分頁列（使用者 2026-12-18 核准）
const GRAB_REACH = '7px';
// 滑過分隔線要停多久才亮（照 Orca 的 --divider-hover-delay）
const HOVER_DELAY = '200ms';

// ---------- 版面 ----------

export const layoutRoot = style({
    display: 'flex',
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
    background: vars.color.panel,
});

export const splitNode = style({ display: 'flex', flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' });

export const splitPane = style({ display: 'flex', minWidth: 0, minHeight: 0, overflow: 'hidden' });

// 一個 group：分頁列＋body
export const panel = style({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
});

export const strip = style({ display: 'flex', flexDirection: 'column', flexShrink: 0, minWidth: 0 });

// body 是 RetainedPaneHost 疊上來的位置（CSS anchor）與「放進這個 group」的放置目標
export const body = style({
    position: 'relative',
    isolation: 'isolate',
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
});

// 疊在 group body 上的重內容（例：對話）。層級 1，分隔線是 2，所以分隔線在它上面（D4；Orca 是 10 與 11）
export const retainedHost = style({
    isolation: 'isolate',
    zIndex: 1,
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
    outline: '2px solid transparent',
    outlineOffset: '-2px',
    selectors: { '&:focus-visible': { boxShadow: `inset 0 0 0 3px ${vars.color.ring}` } },
});

// ---------- 分隔線（ResizeHandle） ----------

export const handle = style({
    vars: { [grabReach]: GRAB_REACH },
    position: 'relative',
    flexShrink: 0,
    zIndex: 2,
    background: 'transparent',
    touchAction: 'none',
    outline: '2px solid transparent',
    selectors: {
        // D2：不拿掉焦點外框；1px 的線外圍 3px ring，加上兩側淡色帶，接近 Orca 的焦點帶
        '&:focus-visible': { boxShadow: `0 0 0 3px ${vars.color.ring}` },
    },
});

export const handleDirection = styleVariants({
    // 左右並排的分割：直的線
    vertical: { width: '1px', cursor: 'col-resize' },
    // 上下的分割：橫的線
    horizontal: { height: '1px', cursor: 'row-resize' },
});

// 抓取區往一側伸：直線往右（左邊那一格的捲軸在右緣），橫線往上（下面那一格的分頁列在下面）
export const grab = style({ position: 'absolute' });
export const grabDirection = styleVariants({
    vertical: { top: 0, bottom: 0, left: 0, right: `calc(-1 * ${grabReach})` },
    horizontal: { top: `calc(-1 * ${grabReach})`, left: 0, right: 0, bottom: 0 },
});

// 滑過、拖拉、鍵盤焦點時的 10px 淡色帶
export const band = style({
    position: 'absolute',
    pointerEvents: 'none',
    borderRadius: vars.radius.sm,
    background: 'transparent',
    transition: `background-color ${vars.duration.fast} ease`,
    selectors: {
        [`${handle}:hover > &`]: { background: tint('mutedForeground', 0.1), transitionDelay: HOVER_DELAY },
        [`${handle}:focus-visible > &, ${handle}[data-dragging] > &`]: { background: tint('mutedForeground', 0.1), transitionDelay: '0s' },
    },
});
export const bandDirection = styleVariants({
    vertical: { top: 0, bottom: 0, left: '50%', width: '10px', transform: 'translateX(-50%)' },
    horizontal: { left: 0, right: 0, top: '50%', height: '10px', transform: 'translateY(-50%)' },
});

// 看得到的線：平常 1px border 色，亮起時 2px 次要文字色（深淺色都和面板有 3:1 以上的對比）
export const line = style({
    position: 'absolute',
    background: vars.color.border,
    transition: `background-color ${vars.duration.fast} ease, width ${vars.duration.fast} ease, height ${vars.duration.fast} ease`,
    selectors: {
        [`${handle}:hover > ${band} > &`]: { background: vars.color.mutedForeground, transitionDelay: HOVER_DELAY },
        [`${handle}:focus-visible > ${band} > &, ${handle}[data-dragging] > ${band} > &`]: {
            background: vars.color.mutedForeground,
            transitionDelay: '0s',
        },
    },
    '@media': {
        // D3：減少動態效果時只留顏色的過場
        [REDUCED_MOTION]: { transition: `background-color ${vars.duration.fast} ease` },
        // 高對比模式會把線的底色換成和面板一樣，改用系統文字色畫出來（照 Orca）
        '(forced-colors: active)': { forcedColorAdjust: 'none', background: 'CanvasText' },
    },
});
export const lineDirection = styleVariants({
    vertical: {
        top: 0,
        bottom: 0,
        left: '50%',
        width: '1px',
        transform: 'translateX(-50%)',
        selectors: { [`${handle}:hover > ${band} > &, ${handle}:focus-visible > ${band} > &, ${handle}[data-dragging] > ${band} > &`]: { width: '2px' } },
    },
    horizontal: {
        left: 0,
        right: 0,
        top: '50%',
        height: '1px',
        transform: 'translateY(-50%)',
        selectors: { [`${handle}:hover > ${band} > &, ${handle}:focus-visible > ${band} > &, ${handle}[data-dragging] > ${band} > &`]: { height: '2px' } },
    },
});

// ---------- 分頁拖曳 ----------

// 跟著指標的小卡：圖示＋分頁名稱（大小和來源分頁一樣，DragOverlay 給）
export const dragPreview = style({
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[3],
    width: '100%',
    height: '100%',
    padding: `0 ${vars.space[4]}`,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    color: vars.color.foreground,
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
    pointerEvents: 'none',
    whiteSpace: 'nowrap',
});

export const dragPreviewIcon = style({ display: 'inline-flex', flexShrink: 0 });

export const dragPreviewLabel = style({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' });

// 分割落點：蓋目標 group 的一半，fixed 定位在 body 底下
export const dropOverlayLayer = style({ position: 'fixed', pointerEvents: 'none', zIndex: vars.z.panelOverlay });

export const dropOverlay = style({
    position: 'absolute',
    inset: 0,
    boxSizing: 'border-box',
    background: tint('info', 0.2),
    border: `2px solid ${tint('info', 0.5)}`,
    borderRadius: vars.radius.md,
    pointerEvents: 'none',
});

export const dropOverlayLabel = style({
    position: 'absolute',
    bottom: vars.space[4],
    left: vars.space[4],
    padding: `${vars.space[1]} ${vars.space[3]}`,
    borderRadius: vars.radius.sm,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    fontWeight: 500,
    color: vars.color.infoForeground,
    background: vars.color.infoBg,
    pointerEvents: 'none',
});
