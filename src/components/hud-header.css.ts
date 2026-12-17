// src/components/hud-header.css.ts

import { keyframes, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

export const header = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.md,
    padding: `8px ${vars.space.md}`,
    background: vars.color.panel,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    // A row that does not fit (long bank balance, index digits) wraps instead of clipping buttons.
    flexWrap: 'wrap',
    '@media': {
        // Tighter gaps keep one row while the index quote, basis and clock are still shown.
        '(max-width: 1600px)': { gap: vars.space.sm },
    },
});

export const logoBlock = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    // 窄視窗時 flex 壓縮會讓副標逐字折行、header 長成兩列
    whiteSpace: 'nowrap',
    '@media': {
        '(max-width: 1050px)': { flexWrap: 'wrap', maxWidth: '100%', minWidth: 0 },
    },
});

export const logoMark = style({
    display: 'inline-block',
    width: '20px',
    height: '20px',
    flexShrink: 0,
    backgroundColor: vars.color.foreground,
    mask: 'url(/shioaji-mark-small.svg) center / contain no-repeat',
});

export const logoMain = style({
    fontFamily: vars.font.display,
    fontSize: '0.95rem',
    fontWeight: 700,
    letterSpacing: '0.02em',
    color: vars.color.foreground,
});

export const logoSub = style({
    fontFamily: vars.font.display,
    fontSize: '0.68rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    '@media': {
        '(max-width: 1050px)': { minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' },
    },
});

// server 版本與 app 期望不一致的警示（hover 有完整說明）
export const versionWarn = style({
    color: vars.color.warning,
    fontWeight: 600,
    cursor: 'help',
});

export const spacer = style({ flex: 1 });

// 頂欄所有 chip/按鈕的統一高度 — 字級與 padding 各異會造成 23/25px
// 混排，邊框線上下參差（使用者回報的「水平不齊」）
const HEADER_ITEM_H = '25px';

export const chip = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontVariantNumeric: 'tabular-nums',
    padding: '0 10px',
    height: HEADER_ITEM_H,
    boxSizing: 'border-box',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: vars.color.inset,
    whiteSpace: 'nowrap',
});

export const chipLabel = style({
    fontFamily: vars.font.display,
    color: vars.color.mutedForeground,
    fontSize: '0.64rem',
    fontWeight: 500,
});

const blink = keyframes({
    '0%, 100%': { opacity: 1 },
    '50%': { opacity: 0.35 },
});

const ledBase = style({
    width: '7px',
    height: '7px',
    borderRadius: '50%',
    flexShrink: 0,
});

// 網頁版（沒有伺服器按鈕）的串流指示點：和按鈕同高，只放點
export const webStreamDot = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: vars.space[3],
    height: HEADER_ITEM_H,
    padding: `0 ${vars.space[2]}`,
    fontSize: vars.fontSize[2],
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
});

export const led = styleVariants({
    // 連線正常用 ok 綠（只用於連線／運作正常狀態，不用於行情漲跌與損益）：
    // 頂欄只剩「伺服器」按鈕上的這一個點，正常時也要一眼看得出來（使用者 2026-12-10 決定）
    live: [ledBase, { background: vars.color.ok }],
    connecting: [
        ledBase,
        {
            background: vars.color.warning,
            animation: `${blink} 1s infinite`,
        },
    ],
    down: [
        ledBase,
        {
            background: vars.color.danger,
            animation: `${blink} 0.6s infinite`,
        },
    ],
    // open connection but no heartbeat: reconnecting, reports may be missed
    stale: [
        ledBase,
        {
            background: vars.color.warning,
            animation: `${blink} 0.6s infinite`,
        },
    ],
});


// indeterminate progress shimmer for the manager popover while starting
const slide = keyframes({
    '0%': { transform: 'translateX(-100%)' },
    '100%': { transform: 'translateX(250%)' },
});

export const progressTrack = style({
    height: '3px',
    borderRadius: '2px',
    background: vars.color.muted,
    overflow: 'hidden',
    position: 'relative',
});

export const progressGlider = style({
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: '40%',
    borderRadius: '2px',
    background: `linear-gradient(90deg, transparent, ${vars.color.warning}, transparent)`,
    animation: `${slide} 1.3s ease-in-out infinite`,
});

export const simBadge = style({
    fontFamily: vars.font.display,
    fontSize: '0.64rem',
    fontWeight: 600,
    letterSpacing: '0.06em',
    color: vars.color.warningForeground,
    border: `1px solid ${tint('warning', 0.45)}`,
    background: vars.color.warningBg,
    borderRadius: vars.radius.sm,
    padding: '0 10px',
    height: '25px',
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    whiteSpace: 'nowrap',
});

export const prodBadge = style({
    fontFamily: vars.font.display,
    fontSize: '0.64rem',
    fontWeight: 700,
    letterSpacing: '0.06em',
    // 正式環境固定用 danger 系（白字實心底用 dangerSolid）：不能用 up（國際配色下 up 會變綠）
    color: vars.color.dangerSolidForeground,
    background: vars.color.dangerSolid,
    border: `1px solid ${vars.color.dangerSolid}`,
    borderRadius: vars.radius.sm,
    padding: '0 10px',
    height: '25px',
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    whiteSpace: 'nowrap',
});

export const settingsWrap = style({
    position: 'relative',
    // block 容器包 inline-flex 按鈕會產生 line box — wrapper 高度吃到
    // 字型 descender，WKWebView 的度量與 Chromium 不同會多出幾 px，
    // 讓有 popover wrapper 的按鈕整群偏移（水平不齊）。flex 容器沒有
    // line box，兩個引擎都是精確的內容高度
    display: 'flex',
    alignItems: 'center',
});

export const popover = style({
    position: 'absolute',
    top: 'calc(100% + 8px)',
    right: 0,
    zIndex: 200,
    width: '15rem',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
    padding: vars.space.md,
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
});

export const popoverBackdrop = style({
    position: 'fixed',
    inset: 0,
    zIndex: 199,
});

export const settingLabel = style({
    fontFamily: vars.font.display,
    fontSize: '0.62rem',
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: vars.color.mutedForeground,
});

export const settingGroup = style({
    display: 'flex',
    gap: '2px',
});

const optBase = style({
    flex: 1,
    fontFamily: vars.font.body,
    fontSize: '0.7rem',
    fontWeight: 500,
    padding: '5px 0',
    cursor: 'pointer',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    transition: 'all 0.12s',
});

export const opt = styleVariants({
    off: [optBase, { ':hover': { color: vars.color.foreground } }],
    on: [
        optBase,
        {
            color: vars.color.accent,
            borderColor: vars.color.accent,
            background: vars.color.accentDim,
            fontWeight: 600,
        },
    ],
});

const killBase = style({
    fontFamily: vars.font.display,
    fontSize: '0.72rem',
    fontWeight: 700,
    padding: '8px 0',
    cursor: 'pointer',
    borderRadius: vars.radius.sm,
    border: '1px solid',
    transition: 'all 0.12s',
});

export const killBtnOff = style([
    killBase,
    {
        color: vars.color.danger,
        borderColor: vars.color.border,
        background: vars.color.inset,
        ':hover': { borderColor: vars.color.danger },
    },
]);

export const killBtnOn = style([
    killBase,
    {
        color: vars.color.dangerSolidForeground,
        borderColor: vars.color.dangerSolid,
        background: vars.color.dangerSolid,
        animation: 'pulse-glow 1.2s infinite',
    },
]);

// header 版 Kill Switch：resetBtn 的尺寸、killBtnOn 的警示色 — 鎖定中
// 必須一眼看見且一鍵可解
export const killHeaderOn = style({
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    fontWeight: 700,
    color: vars.color.dangerSolidForeground,
    background: vars.color.dangerSolid,
    border: `1px solid ${vars.color.dangerSolid}`,
    borderRadius: vars.radius.sm,
    padding: '0 10px',
    height: '25px',
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    animation: 'pulse-glow 1.2s infinite',
});

export const riskLabel = style({
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    width: '4.2rem',
    flexShrink: 0,
    alignSelf: 'center',
});

export const menuItem = style({
    fontFamily: vars.font.body,
    fontSize: '0.72rem',
    fontWeight: 500,
    textAlign: 'left',
    padding: '5px 8px',
    cursor: 'pointer',
    background: 'transparent',
    border: `1px solid transparent`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    transition: 'background 0.12s',
    ':hover': { background: vars.color.muted },
    ':disabled': {
        color: vars.color.mutedForeground,
        cursor: 'not-allowed',
        background: 'transparent',
    },
});

// ⚡全開 layout picker thumbnails
export const flashLayoutItem = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    width: '100%',
    padding: '5px 8px',
    cursor: 'pointer',
    background: 'transparent',
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    textAlign: 'left',
    ':hover': { background: vars.color.muted },
});

export const flashThumb = style({
    position: 'relative',
    width: '56px',
    height: '34px',
    flexShrink: 0,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: '3px',
});

export const flashThumbRegion = style({
    position: 'absolute',
    display: 'grid',
    gap: '1px',
});

export const flashThumbCell = style({
    background: vars.color.accent,
    opacity: 0.55,
    borderRadius: '1px',
});

export const flashLayoutLabel = style({
    fontFamily: vars.font.body,
    fontSize: '0.72rem',
    fontWeight: 500,
    color: vars.color.foreground,
    display: 'flex',
    flexDirection: 'column',
});

export const presetDesc = style({
    display: 'block',
    fontSize: '0.6rem',
    fontWeight: 400,
    color: vars.color.mutedForeground,
    marginTop: '1px',
});

export const saveRow = style({
    display: 'flex',
    gap: vars.space.xs,
});

export const saveInput = style({
    flex: 1,
    minWidth: 0,
    fontFamily: vars.font.body,
    fontSize: '0.72rem',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '3px 8px',
    outline: 'none',
    ':focus': { borderColor: vars.color.accent },
    '::placeholder': { color: vars.color.mutedForeground },
});

export const profileRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
});

export const profileDelete = style({
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    width: '20px',
    height: '20px',
    cursor: 'pointer',
    background: 'transparent',
    border: 'none',
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    flexShrink: 0,
    ':hover': { color: vars.color.danger, background: vars.color.muted },
});

export const updateBtn = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '7px',
    fontFamily: vars.font.display,
    fontSize: '0.72rem',
    fontWeight: 600,
    padding: '7px 0',
    cursor: 'pointer',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
    color: vars.color.accent,
    transition: 'all 0.12s',
    ':hover': {
        borderColor: vars.color.accent,
        background: vars.color.accentDim,
    },
    ':disabled': {
        cursor: 'wait',
        color: vars.color.mutedForeground,
        borderColor: vars.color.border,
        background: vars.color.inset,
    },
});

export const emptyHint = style({
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
    padding: '2px 8px',
});

export const convPreview = style({
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    display: 'flex',
    gap: vars.space.md,
    fontVariantNumeric: 'tabular-nums',
});

export const resetBtn = style({
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '0 10px',
    height: '25px',
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    transition: 'all 0.12s',
    ':hover': {
        color: vars.color.foreground,
        borderColor: vars.color.borderBright,
    },
});

export const clock = style({
    fontFamily: vars.font.mono,
    fontSize: '0.82rem',
    fontWeight: 500,
    color: vars.color.foreground,
    fontVariantNumeric: 'tabular-nums',
    // 與 chip/按鈕同一個 25px 盒模型垂直置中 — 純文字 span 的
    // baseline 定位在 WKWebView 與 Chromium 不同，會上下漂
    height: '25px',
    display: 'inline-flex',
    alignItems: 'center',
    whiteSpace: 'nowrap',
});

// 窄視窗先依優先序收起純資訊，頂欄仍放不下時換行，保留全部
// 互動按鈕與伺服器狀態點，避免控制項被裁切。被收起
// 的資訊各有替代入口：加權/基差可加自選或開行情面板、銀行水位在帳務
// dock、時鐘看系統列；這幾項本來就能在 設定 → 頂欄顯示 手動關閉。
// 報價位數會變（加權省略尾數 0、基差正負與位數），頂欄可換行時寬度一變
// 整個工作區就會上下跳；以等寬字元數固定最小寬度，文字不變
export const liveNumber = styleVariants({
    index: { minWidth: '16ch', textAlign: 'right' },
    basis: { minWidth: '4ch', textAlign: 'right' },
});

export const infoAutoHide = styleVariants({
    // 先收：基差、時鐘
    first: {
        '@media': { '(max-width: 1400px)': { display: 'none' } },
    },
    // 再收：銀行水位
    second: {
        '@media': { '(max-width: 1150px)': { display: 'none' } },
    },
    // 最後收：加權
    last: {
        '@media': { '(max-width: 1050px)': { display: 'none' } },
    },
});

// ---- server manager：狀態卡 chips、switch 列與設定 dialog ----

export const srvChipRow = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '4px',
});

export const srvChip = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    fontVariantNumeric: 'tabular-nums',
    padding: '2px 7px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: vars.color.inset,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
});

export const srvPhaseRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: '7px',
    fontFamily: vars.font.display,
    fontSize: '0.76rem',
    fontWeight: 600,
    color: vars.color.foreground,
});

// 浮層裡兩層狀態（伺服器、行情串流）的名稱欄：固定寬度讓兩列的狀態文字對齊
export const srvLayerName = style({
    flexShrink: 0,
    minWidth: '4.5em',
    color: vars.color.mutedForeground,
    fontWeight: 500,
});

export const srvLayerCode = style({
    marginLeft: 'auto',
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[1],
    fontWeight: 500,
    color: vars.color.mutedForeground,
});

export const switchRow = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space.sm,
    padding: '1px 0',
});

export const switchLabel = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontFamily: vars.font.body,
    fontSize: '0.72rem',
    color: vars.color.foreground,
    minWidth: 0,
});

const switchTrackBase = style({
    position: 'relative',
    width: '30px',
    height: '16px',
    borderRadius: '999px',
    border: '1px solid',
    cursor: 'pointer',
    flexShrink: 0,
    padding: 0,
    transition: 'all 0.15s',
    '::after': {
        content: '',
        position: 'absolute',
        top: '2px',
        width: '10px',
        height: '10px',
        borderRadius: '50%',
        transition: 'all 0.15s',
    },
    ':disabled': { opacity: 0.5, cursor: 'wait' },
});

export const switchTrack = styleVariants({
    off: [
        switchTrackBase,
        {
            background: vars.color.inset,
            borderColor: vars.color.border,
            '::after': { left: '2px', background: vars.color.mutedForeground },
            ':hover': { borderColor: vars.color.borderBright },
            // 高對比（forced-colors）會把圓點洗成和軌道同色，開關看不出開或關
            '@media': { '(forced-colors: active)': {
                forcedColorAdjust: 'none', background: 'Canvas', borderColor: 'ButtonText',
                '::after': { background: 'ButtonText' },
                ':hover': { borderColor: 'ButtonText' }, // 上面的 :hover 規則特異性較高，不補的話滑過去會變回主題色
            } },
        },
    ],
    on: [
        switchTrackBase,
        {
            background: vars.color.accentDim,
            borderColor: vars.color.accent,
            '::after': { left: '16px', background: vars.color.accent },
            '@media': { '(forced-colors: active)': {
                forcedColorAdjust: 'none', background: 'Highlight', borderColor: 'Highlight',
                '::after': { background: 'HighlightText' },
            } },
        },
    ],
});

export const srvDialogBackdrop = style({
    position: 'fixed',
    inset: 0,
    zIndex: 209,
    background: vars.color.overlay,
});

export const srvDialog = style({
    position: 'fixed',
    top: '7vh',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 210,
    width: 'min(26rem, calc(100vw - 32px))',
    maxHeight: '84vh',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.md,
    background: vars.color.panelRaised,
    boxShadow: vars.shadow.dialog,
    padding: vars.space.md,
});

export const srvDialogTitle = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontFamily: vars.font.display,
    fontSize: '0.8rem',
    fontWeight: 700,
    color: vars.color.foreground,
});

export const srvSection = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    paddingTop: vars.space.sm,
    borderTop: `1px solid ${vars.color.border}`,
});

export const srvDanger = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    paddingTop: vars.space.sm,
    borderTop: `1px dashed ${vars.color.danger}`,
});

// #285 — another program's server: refused (amber, with the offer) or adopted
export const foreignChip = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    fontWeight: 600,
    color: vars.color.warningForeground,
    border: `1px solid ${tint('warning', 0.45)}`,
    background: vars.color.warningBg,
    borderRadius: vars.radius.sm,
    padding: '0 4px 0 8px',
    height: '25px',
    boxSizing: 'border-box',
    whiteSpace: 'nowrap',
    '@media': {
        '(max-width: 1050px)': {
            flexWrap: 'wrap',
            whiteSpace: 'normal',
            maxWidth: '100%',
            height: 'auto',
            minHeight: '25px',
        },
    },
});

export const serverEnvNotice = style([foreignChip, {
    marginRight: '6px',
    padding: '0 8px',
    cursor: 'pointer',
}]);

export const webServerHint = style([foreignChip, { padding: '0 8px' }]);

export const foreignChipAction = style({
    fontFamily: vars.font.display,
    fontSize: '0.64rem',
    fontWeight: 600,
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '0 8px',
    height: '19px',
    cursor: 'pointer',
    ':disabled': { opacity: 0.6, cursor: 'default' },
});

export const externalTag = style({
    marginLeft: '6px',
    fontWeight: 600,
    opacity: 0.9,
});
