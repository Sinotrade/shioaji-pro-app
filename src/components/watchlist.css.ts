// src/components/watchlist.css.ts

import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';
import {
    resultActive, resultCodeWeight, resultDetailSize, resultTextSize, searchResults, searchSurface,
} from './search-surface.css';

export const list = style({
    display: 'flex',
    flexDirection: 'column',
});

const rowBase = style({
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    gridTemplateRows: 'auto auto',
    columnGap: vars.space.sm,
    padding: `6px ${vars.space.md}`,
    cursor: 'pointer',
    borderBottom: `1px solid ${vars.color.border}`,
    borderLeft: '2px solid transparent',
    transition: 'background 0.12s, border-color 0.12s',
    ':hover': {
        background: vars.color.muted,
    },
    // 往內縮：清單的捲動容器會裁掉畫在列外的外框
    ':focus-visible': {
        outline: `2px solid ${vars.color.accent}`,
        outlineOffset: '-2px',
    },
});

export const row = styleVariants({
    normal: [rowBase],
    selected: [
        rowBase,
        {
            background: vars.color.accentDim,
            borderLeftColor: vars.color.accent,
        },
    ],
});

export const code = style({
    fontFamily: vars.font.mono,
    fontSize: '0.8rem',
    fontWeight: 600,
    color: vars.color.foreground,
});

export const name = style({
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});
// 選中的列底是 accentDim：次要文字在上面不到 4.5:1（深 4.19、淺 4.39），名稱改用主要文字色
globalStyle(`${row.selected} ${name}`, { color: vars.color.foreground });

// 試搓揭示標記 — 價格是試撮值時掛在價格前，開盤自動消失
export const simBadge = style({
    fontFamily: vars.font.body,
    fontSize: '0.56rem',
    fontWeight: 600,
    padding: '0 3px',
    marginRight: 3,
    borderRadius: vars.radius.sm,
    color: vars.color.warning,
    border: `1px solid ${tint('warning', 0.45)}`,
    whiteSpace: 'nowrap',
});

// 停牌標記：代碼後的小字（美股市場徽章已移除，規格 1.6.2）
const codeTag = style({
    fontFamily: vars.font.body,
    fontSize: '0.56rem',
    fontWeight: 600,
    padding: '0 3px',
    marginLeft: 4,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    border: `1px solid ${vars.color.border}`,
    whiteSpace: 'nowrap',
    verticalAlign: 'middle',
});

// 美股尚無即時價：顯示前一日參考價（較淡，與即時價區分）
export const usReference = style({
    color: vars.color.mutedForeground,
    fontWeight: 500,
    fontSize: '0.74rem',
});

// 美股盤前／盤後副行：第三列跨全寬、靠右。美股列一律保留這一列（沒有延長時段
// 價時是空白），盤前盤後出現、清掉時列高不變；台股列沒有這一列
export const usExt = style({
    gridColumn: '1 / -1',
    gridRow: 3,
    display: 'flex',
    justifyContent: 'flex-end',
    alignItems: 'baseline',
    gap: 5,
    height: 14,
    lineHeight: '14px',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontVariantNumeric: 'tabular-nums',
    opacity: 0.85,
});

// 主行是前一日收盤、當天漲跌沒有意義：漲跌格改標「昨收」
export const usPrevClose = style({ color: vars.color.mutedForeground });

// 盤後已結束（20:00–04:00 ET、週末）：保留最後的盤後價、整行轉灰
export const usExtClosed = style({
    color: vars.color.mutedForeground,
    opacity: 0.7,
});

// 時段圖示（日出／日落／月亮）：淡色，不跟漲跌顏色
export const usExtIcon = style({ color: vars.color.mutedForeground, alignSelf: 'center' });

export const usExtPrice = style({ fontWeight: 600 });

// 右側數字區（價格＋漲跌兩行）— 最後一欄、跨兩列；代碼／名稱固定第一欄
export const numCell = style({
    gridColumn: '-2 / -1',
    gridRow: '1 / span 2',
    alignSelf: 'center',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    justifyContent: 'center',
    minWidth: 0,
});

export const firstCol = style({ gridColumn: 1 });

// 小線圖模式的停板色塊列：數字區跨小線圖欄＋數字欄，靠右
export const numCellWide = style({
    gridColumn: '2 / -1',
    justifySelf: 'end',
});

export const price = style({
    whiteSpace: 'nowrap',
    fontFamily: vars.font.mono,
    fontSize: '0.82rem',
    fontWeight: 600,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
});

// 漲跌停亮燈（設定可選四種，見 lib/limit-style-prefs）。顏色一律取
// 主題的漲跌 token，國際配色（綠漲紅跌）自動反轉
export const limitTone = {
    up: vars.color.up,
    down: vars.color.down,
} as const;

// 只給輔助科技讀的「漲停／跌停」（畫面上只用底色表示）
export const srOnly = style({
    position: 'absolute',
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
    border: 0,
});

export const change = style({
    whiteSpace: 'nowrap',
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
});

// flash plays on a keyed overlay so the row itself never remounts
// (remounting dropped hover state and thrashed the DOM on every deal)
const flashOverlayBase = style({
    position: 'absolute',
    inset: 0,
    pointerEvents: 'none',
});

export const flashOverlay = styleVariants({
    up: [flashOverlayBase, { animation: 'flash-up 0.5s ease-out' }],
    down: [flashOverlayBase, { animation: 'flash-down 0.5s ease-out' }],
});

export const dropTarget = style({
    boxShadow: `inset 0 2px 0 ${vars.color.accent}`,
});

// 排序模式：左 grip 把手、右 上移/下移 直欄 — 都以絕對定位掛在 row 上，
// 靠加大的左右 padding 讓出空間，spark 欄版面不動
export const rowArrange = style({
    paddingLeft: '24px',
    // 上移／下移鈕 20px 寬、距右 4px — 再留 6px 間距
    paddingRight: '30px',
    cursor: 'grab',
});

export const gripHandle = style({
    position: 'absolute',
    left: '4px',
    top: '50%',
    transform: 'translateY(-50%)',
    display: 'flex',
    alignItems: 'center',
    color: vars.color.mutedForeground,
    pointerEvents: 'none',
});

export const moveCol = style({
    position: 'absolute',
    right: '4px',
    top: '50%',
    transform: 'translateY(-50%)',
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
});

export const moveBtn = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '15px',
    padding: 0,
    cursor: 'pointer',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    ':hover': {
        color: vars.color.foreground,
        borderColor: vars.color.borderBright,
    },
    ':disabled': { opacity: 0.35, cursor: 'default' },
});

// sparkline mode: third middle column between code/name and price/change
export const rowSparkCols = style({
    gridTemplateColumns: 'minmax(0, 1fr) minmax(48px, 1.1fr) auto',
});



export const sparkCell = style({
    gridColumn: 2,
    gridRow: '1 / span 2',
    alignSelf: 'center',
    display: 'flex',
    alignItems: 'center',
    minWidth: 0,
    padding: '0 4px',
});

export const listPicker = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const listSelect = style({
    flex: 1,
    minWidth: 0,
    fontFamily: vars.font.body,
    fontSize: '0.72rem',
    fontWeight: 500,
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '3px 6px',
    outline: 'none',
    ':focus': { borderColor: vars.color.accent },
});

export const listBtn = style({
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    width: '24px',
    height: '24px',
    cursor: 'pointer',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    flexShrink: 0,
    ':hover': { color: vars.color.foreground, borderColor: vars.color.borderBright },
    ':disabled': { opacity: 0.45, cursor: 'not-allowed' },
    selectors: { '&[aria-disabled="true"]': { opacity: 0.45, cursor: 'not-allowed' } },
});

// 重新讀取 (#340) reuses RefreshButton; doubled selector so the compact
// toolbar look wins over the shared button's 28px ghost style.
export const reloadBtn = style({
    selectors: {
        '&&': {
            width: '24px',
            height: '24px',
            marginLeft: 0,
            background: vars.color.inset,
            border: `1px solid ${vars.color.border}`,
            borderRadius: vars.radius.sm,
            color: vars.color.mutedForeground,
        },
        '&&:hover:not(:disabled)': {
            color: vars.color.foreground,
            borderColor: vars.color.borderBright,
            background: vars.color.inset,
        },
    },
});

export const listBtnOn = style({
    color: vars.color.accent,
    borderColor: vars.color.accent,
    background: vars.color.accentDim,
});

export const listBtnDanger = style({
    color: vars.color.dangerSolidForeground,
    background: vars.color.dangerSolid,
    borderColor: vars.color.dangerSolid,
    fontSize: '0.6rem',
});

export const rowRemove = style({
    position: 'absolute',
    right: '4px',
    top: '50%',
    transform: 'translateY(-50%)',
    width: '18px',
    height: '18px',
    fontSize: '0.62rem',
    lineHeight: 1,
    cursor: 'pointer',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    opacity: 0,
    transition: 'opacity 0.12s',
    selectors: {
        // 鍵盤焦點在這顆鈕或它的列上時也要看得到（不用 :focus-within，滑鼠點過的列不留著）
        [`${rowBase}:hover &, ${rowBase}:focus-visible &, &:focus-visible`]: { opacity: 1 },
        '&:hover': { color: vars.color.danger, borderColor: vars.color.danger },
    },
});

export const loadingHint = style({
    padding: vars.space.md,
    textAlign: 'center',
    fontSize: '0.7rem',
    color: vars.color.mutedForeground,
});

export const addRow = style({
    position: 'relative',
    display: 'flex',
    gap: vars.space.xs,
    padding: vars.space.sm,
    borderTop: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

// Name-search suggestions float above the add input. The popup is portaled to the
// body and placed by useAnchoredPopup; the margins keep the add row's inset.
export const suggestBox = style({
    ...searchSurface,
    ...searchResults,
    position: 'fixed',
    boxSizing: 'border-box',
    marginLeft: vars.space.sm,
    marginRight: vars.space.sm,
    zIndex: 30,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.sm,
    boxShadow: vars.shadow.popover,
    maxHeight: 'min(24rem, 50vh)',
    overflowX: 'hidden',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
});

export const suggestRow = style({
    padding: `4px ${vars.space.sm}`,
    fontSize: '0.7rem',
    vars: { [resultTextSize]: '0.7rem', [resultCodeWeight]: '600', [resultDetailSize]: '0.6rem' },
    selectors: { [`&:hover:not(${resultActive})`]: { background: vars.color.muted } },
});

export const addInput = style({
    flex: 1,
    minWidth: 0,
    fontFamily: vars.font.mono,
    fontSize: '0.76rem',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '4px 8px',
    outline: 'none',
    ':focus': {
        borderColor: vars.color.accent,
    },
    '::placeholder': {
        color: vars.color.mutedForeground,
    },
});

// ---- 漲跌停亮燈樣式 ----
// 實心底用主題的 upSolid／downSolid（已加深到白字 ≥ 4.5:1），淡底用不透明的 upBg／downBg；
// 淡底滑過＝面板上疊兩成漲跌色（舊版 WKWebView 沒有 color-mix()，用 linear-gradient 疊色）
const tintHover = (tone: 'up' | 'down') => `linear-gradient(${tint(tone, 0.2)}, ${tint(tone, 0.2)}), ${vars.color.panel}`;

// 高對比（forced-colors）會把底色換成系統色，亮燈只剩外框看得出來
const limitForced = {
    '@media': {
        '(forced-colors: active)': { outline: '2px solid CanvasText', outlineOffset: '-2px' },
    },
};

// A｜整塊數字區實心底：價格＋漲跌兩行包成圓角色塊（主題的 upSolid／downSolid）、
// 白字；固定寬度讓每列等寬、右緣切齊，負 margin 往列邊界外推但留少許空間
const limitBlockBase = style({
    ...limitForced,
    boxSizing: 'border-box',
    // 約容得下 16 字元的漲跌行（-1,175.00 -9.97%）；更長時才撐寬
    minWidth: 'calc(7rem + 16px)',
    margin: '-3px -8px -3px 0',
    padding: '3px 8px',
    borderRadius: vars.radius.md,
});
export const limitBlock = styleVariants({
    up: [limitBlockBase, { background: vars.color.upSolid }],
    down: [limitBlockBase, { background: vars.color.downSolid }],
});
globalStyle(`${limitBlock.up} span`, { color: vars.color.upForeground });
globalStyle(`${limitBlock.down} span`, { color: vars.color.downForeground });
// 排序模式左右各讓出把手與上移／下移鈕的空間 — 色塊不外推、內距收窄，
// 改用較小但仍一致的固定寬度（約 16 字元漲跌行＋內距），每列仍等寬
globalStyle(`${rowArrange} ${limitBlockBase}`, {
    marginRight: 0,
    padding: '3px 6px',
    minWidth: 'calc(6.5rem + 12px)',
});

// B｜整列淡底＋右緣 4px 實色色條，字維持漲跌色
const limitTintBase = style({
    ...limitForced,
    '::after': {
        content: '""',
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        width: 4,
        pointerEvents: 'none',
    },
});
export const limitTint = styleVariants({
    up: [
        limitTintBase,
        {
            background: vars.color.upBg,
            ':hover': { background: tintHover('up') },
            selectors: { '&::after': { background: limitTone.up } },
        },
    ],
    down: [
        limitTintBase,
        {
            background: vars.color.downBg,
            ':hover': { background: tintHover('down') },
            selectors: { '&::after': { background: limitTone.down } },
        },
    ],
});

// D｜整列實心（主題的 upSolid／downSolid）、白字，名稱略淡
const limitSolidBase = style({
    ...limitForced,
    borderBottomColor: vars.color.border,
});
export const limitSolid = styleVariants({
    up: [
        limitSolidBase,
        {
            background: vars.color.upSolid,
            ':hover': { background: vars.color.upSolidHover },
        },
    ],
    down: [
        limitSolidBase,
        {
            background: vars.color.downSolid,
            ':hover': { background: vars.color.downSolidHover },
        },
    ],
});
globalStyle(`${limitSolid.up} span`, { color: vars.color.upForeground });
globalStyle(`${limitSolid.down} span`, { color: vars.color.downForeground });
// 名稱略淡：字色同上再加 opacity 0.85（原本是白字 85%）；選擇器要和選中列的名稱規則同權重、寫在後面才蓋得過
globalStyle(`${limitSolid.up} ${name}`, { color: vars.color.upForeground, opacity: 0.85 });
globalStyle(`${limitSolid.down} ${name}`, { color: vars.color.downForeground, opacity: 0.85 });

export const usHalt = style([codeTag, {
    color: vars.color.danger,
    borderColor: vars.color.danger,
}]);
