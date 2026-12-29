// src/components/intraday-chart.css.ts

import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
});

// 固定單行 — legend 高度絕不能隨 hover chip 出現/數值變寬而換行，
// 否則下方圖表高度會一直跳（stats 內層把放不下的讀值整項收起）
export const legend = style({
    display: 'flex',
    alignItems: 'center',
    columnGap: '8px',
    padding: `3px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
    lineHeight: 1.5,
    whiteSpace: 'nowrap',
    // NOTE: 不能 overflow hidden — 齒輪的設定 popover 從這層冒出來
});

// 讀值列一行的高度：大字價（price）的字級 × legend 的行高，跟著字級設定縮放
const STATS_LINE = 'calc(0.85rem * 1.5)';
const STATS_GAP = '10px';

// 放不下的讀值整項換到下一行，高度固定一行所以看不到 — 數字不會被切到一半。
// 收起的先後是由右到左：量、高低、均、漲跌幅、漲跌。沒有寬度門檻，放不放得下
// 看實際的文字寬度，字級放大就提早收起；收起的項目滑過時在 title 看得到
// （src/lib/collapsed-readout.ts）
export const stats = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    alignContent: 'flex-start',
    columnGap: STATS_GAP,
    // 第一行比容器矮時（只剩試撮讀值），下一行也不會露出一截
    rowGap: STATS_LINE,
    flex: 1,
    minWidth: 0,
    height: STATS_LINE,
    overflow: 'hidden',
    whiteSpace: 'nowrap',
});

// 連第一項（成交價或試撮讀值）都放不下時不能再收：用省略號收尾，不留看似完整的數字
globalStyle(`${stats} > :first-child`, {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

export const sessionChip = style({
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: vars.radius.sm,
    background: vars.color.muted,
    color: vars.color.mutedForeground,
    alignSelf: 'center',
});

// 期/選的時段標籤可點 — 手動鎖定時用強調色，一眼看出不是自動
export const sessionChipBtn = styleVariants({
    auto: [
        sessionChip,
        {
            border: 'none',
            cursor: 'pointer',
            ':hover': { color: vars.color.foreground },
        },
    ],
    manual: [
        sessionChip,
        {
            border: 'none',
            cursor: 'pointer',
            color: vars.color.accent,
            background: vars.color.accentDim,
        },
    ],
});

// 時段選單 — 標籤在 legend 左側，選單往右展開
export const sessionPop = style({
    position: 'absolute',
    top: 'calc(100% + 4px)',
    left: 0,
    zIndex: 30,
    display: 'flex',
    padding: '6px 8px',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
    whiteSpace: 'nowrap',
});

// 試搓揭示讀值 — 琥珀色與正式成交明確區隔（開盤即消失）
export const simChip = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: vars.radius.sm,
    color: vars.color.warningForeground,
    border: `1px solid ${tint('warning', 0.45)}`,
    background: vars.color.warningBg,
    alignSelf: 'center',
    whiteSpace: 'nowrap',
});

// hover 讀值浮在圖表左下角（時間軸上方）— 不佔 legend 空間，
// 出現/消失也不影響任何版面
export const hoverFloat = style({
    position: 'absolute',
    left: '8px',
    bottom: '34px',
    zIndex: 5,
    pointerEvents: 'none',
    fontFamily: vars.font.mono,
    fontSize: '0.64rem',
    padding: '2px 7px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.borderBright}`,
    background: vars.color.panelRaised,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
});

export const price = style({
    fontSize: '0.85rem',
    fontWeight: 700,
});

// 鎖漲停/跌停亮燈 — 現價貼上停板色底
const lockBase = style({
    fontSize: '0.85rem',
    fontWeight: 700,
    padding: '0 6px',
    borderRadius: vars.radius.sm,
});

export const lockPrice = styleVariants({
    up: [lockBase, { background: vars.color.upSolid, color: vars.color.upForeground }],
    down: [lockBase, { background: vars.color.downSolid, color: vars.color.downForeground }],
});

export const kv = style({
    color: vars.color.mutedForeground,
});

export const kvVal = style({
    color: vars.color.foreground,
});

export const avgVal = style({
    color: vars.color.warning,
});

// 漲跌幅自成一項：放不下時先收它、留住漲跌。和漲跌之間只隔文字開頭的那個空白
// （和原本同一段文字時一樣寬），所以抵銷 stats 的 columnGap
export const chgPct = style({
    marginLeft: `-${STATS_GAP}`,
    whiteSpace: 'pre',
});

export const toggles = style({
    display: 'inline-flex',
    gap: '2px',
    marginLeft: 'auto',
    alignSelf: 'center',
    alignItems: 'center',
});

export const toggleDivider = style({
    width: '1px',
    height: '10px',
    margin: '0 3px',
    background: vars.color.border,
});

const scaleBase = style({
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    fontWeight: 500,
    padding: '1px 7px',
    cursor: 'pointer',
    background: 'transparent',
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    transition: 'all 0.12s',
    ':hover': { color: vars.color.foreground },
});

export const scaleBtn = styleVariants({
    normal: [scaleBase],
    active: [
        scaleBase,
        {
            color: vars.color.foreground,
            background: vars.color.muted,
        },
    ],
});

export const settingsWrap = style({
    position: 'relative',
    display: 'inline-flex',
});

export const settingsBackdrop = style({
    position: 'fixed',
    inset: 0,
    zIndex: 29,
});

export const settingsPop = style({
    position: 'absolute',
    top: 'calc(100% + 4px)',
    right: 0,
    zIndex: 30,
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '8px 10px',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
    whiteSpace: 'nowrap',
});

export const settingsRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
});

export const settingsLabel = style({
    minWidth: '2.2em',
});

// 設定列的說明（例如回顧時段停板模式暫以自動縮放）
export const settingsHint = style({
    color: vars.color.warning,
    fontSize: '0.6rem',
});

// 自訂 range 滑桿：4px 軌道以 --sj-fill 漸層填到滑塊位置，
// 滑塊是帶光暈的圓點，hover/拖曳時放大
export const slider = style({
    WebkitAppearance: 'none',
    appearance: 'none',
    width: '110px',
    height: '4px',
    borderRadius: '2px',
    background: `linear-gradient(to right, ${vars.color.accent} var(--sj-fill, 50%), ${vars.color.border} var(--sj-fill, 50%))`,
    outline: 'none',
    cursor: 'pointer',
    alignSelf: 'center',
    selectors: {
        '&::-webkit-slider-thumb': {
            WebkitAppearance: 'none',
            appearance: 'none',
            width: '10px',
            height: '10px',
            borderRadius: '50%',
            background: vars.color.accent,
            border: 'none',
            transition: 'transform 0.12s ease',
        },
        '&:hover::-webkit-slider-thumb': {
            transform: 'scale(1.15)',
        },
        '&:active::-webkit-slider-thumb': {
            transform: 'scale(1.15)',
        },
        '&::-moz-range-thumb': {
            width: '10px',
            height: '10px',
            borderRadius: '50%',
            background: vars.color.accent,
            border: 'none',
        },
    },
});

export const sliderVal = style({
    fontFamily: vars.font.mono,
    color: vars.color.foreground,
    minWidth: '2em',
    textAlign: 'right',
});

// 即時粗細預覽 — 高度直接等於選擇的線寬 px
export const widthPreview = style({
    display: 'inline-block',
    width: '18px',
    borderRadius: '2px',
    background: vars.color.accent,
    alignSelf: 'center',
    flexShrink: 0,
});

export const chartHost = style({
    flex: 1,
    minHeight: 0,
    position: 'relative',
});

export const emptyMsg = style({
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: vars.color.mutedForeground,
    fontSize: '0.7rem',
    pointerEvents: 'none',
    zIndex: 2,
});
