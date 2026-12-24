// src/ui/ui.css.ts — src/ui 元件自己的樣式（shadcn/ui new-york 的外觀、交易終端的密度；
// 分段按鈕用 components/controls.css.ts 的 segment，下拉選單的按鈕用 controls.css.ts 的 selectButton）

import { createVar, fallbackVar, globalStyle, keyframes, style } from '@vanilla-extract/css';
import * as controls from '../components/controls.css';
import { REDUCED_MOTION, TOUCH } from '../lib/breakpoints';
import { concentric } from '../lib/radius';
import { ease, vars } from '../theme.css';
import { tint } from './tint';

// 進出場用 Base UI 加的 data-starting-style（剛掛上那一刻）與 data-ending-style（關閉中）；
// 減少動態效果時不位移、不縮放，只留短的淡入，退場直接關
const fadeIn = keyframes({ from: { opacity: 0 } });

// 展開鈕右側的箭頭：展開時轉向上
export const chevron = style({
    flexShrink: 0,
    color: vars.color.mutedForeground,
    transition: `transform 0.3s ${ease.out}`,
    '@media': { [REDUCED_MOTION]: { transition: 'none' } },
});

globalStyle(`[data-panel-open] > ${chevron}, [data-popup-open] > ${chevron}`, { transform: 'rotate(180deg)' });

// 開關：軌道 28×16px（字級 115% 時），外觀照 App 既有的開關（hud-header.css.ts 的 switchTrack）：
// 關閉是 inset 底＋border 外框＋次要文字色圓點，開啟是 accentDim 底＋強調色外框＋強調色圓點；圓點 12px。
// 開關狀態由 Base UI 的 data-checked／data-unchecked 決定。減少動態效果時圓點不滑動，只換顏色
const SWITCH_W = `calc(${vars.space[6]} + ${vars.space[5]})`;
export const switchRoot = style({
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    boxSizing: 'border-box',
    width: SWITCH_W,
    height: vars.space[6],
    padding: 0,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.pill,
    cursor: 'pointer',
    transition: 'background-color 0.15s, box-shadow 0.12s',
    selectors: {
        '&[data-checked]': { background: vars.color.accentDim, borderColor: vars.color.accent },
        '&[data-unchecked]:hover:not(:disabled)': { borderColor: vars.color.borderBright },
        '&:disabled': { opacity: 0.5, cursor: 'default' },
    },
    ':focus-visible': { outline: '2px solid transparent', outlineOffset: '2px', boxShadow: `0 0 0 3px ${vars.color.ring}` },
});

export const switchThumb = style({
    display: 'block',
    width: vars.space[5],
    height: vars.space[5],
    // 圓點和軌道內緣上下左右都隔 1px
    translate: '1px 0',
    borderRadius: vars.radius.pill,
    background: vars.color.mutedForeground,
    transition: `translate 0.15s ${ease.out}, background-color 0.15s`,
    selectors: {
        // 軌道寬扣掉兩側 1px 外框、圓點寬與右側 1px 間隔
        '&[data-checked]': { translate: `calc(${SWITCH_W} - ${vars.space[5]} - 3px) 0`, background: vars.color.accent },
    },
    '@media': { [REDUCED_MOTION]: { transition: 'background-color 0.15s' } },
});

// 滑桿：外觀照 shadcn/ui 的 Slider（細軌道、強調色的已選範圍、有外框的圓形把手、焦點時 3px ring）。
// 整條的高度是 controlHeight.md（和同一列的輸入框、下拉選單同高），軌道在中間；觸控時至少 44px 高。
// 把手只換顏色與外框光暈，不做位移動畫（位置跟著值直接變），減少動態效果時不用另外關
const RING = `0 0 0 3px ${vars.color.ring}`;
export const sliderRoot = style({
    position: 'relative',
    width: '100%',
    minWidth: 0,
    touchAction: 'none',
    selectors: { '&[data-disabled]': { opacity: 0.5 } },
});

export const sliderControl = style({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    width: '100%',
    minHeight: vars.controlHeight.md,
    cursor: 'pointer',
    selectors: { '[data-disabled] > &': { cursor: 'default' } },
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

export const sliderTrack = style({
    position: 'relative',
    width: '100%',
    height: vars.space[2],
    borderRadius: vars.radius.pill,
    background: vars.color.borderBright,
    overflow: 'hidden',
});

export const sliderIndicator = style({
    height: '100%',
    borderRadius: vars.radius.pill,
    background: vars.color.accent,
});

export const sliderThumb = style({
    boxSizing: 'border-box',
    width: vars.space[6],
    height: vars.space[6],
    borderRadius: '50%',
    background: vars.color.panel,
    border: `1px solid ${vars.color.accent}`,
    boxShadow: vars.shadow.xs,
    // 焦點在把手裡的隱藏 input 上（Base UI），用 :has 判斷；outline 換成透明（高對比模式會畫出來）
    outline: '2px solid transparent',
    outlineOffset: '2px',
    transition: 'box-shadow 0.12s, border-color 0.12s',
    selectors: {
        '[data-disabled] &': { cursor: 'default' },
        '&:hover:not([data-disabled]), &[data-dragging]': { boxShadow: RING },
        '&:has(:focus-visible)': { boxShadow: RING },
    },
});

// 展開收合：高度從 0 長到內容的高度（--collapsible-panel-height 由 Base UI 量，開完後設回 auto，內容變多不會被裁掉）。
// 頁面給的 panelClassName 放在裡面一層，內距才不會在高度 0 時露出來
export const collapsiblePanel = style({
    height: 'var(--collapsible-panel-height)',
    overflow: 'hidden',
    transition: `height 0.3s ${ease.out}, opacity 0.22s`,
    selectors: { '&[data-starting-style], &[data-ending-style]': { height: 0, opacity: 0 } },
    '@media': { [REDUCED_MOTION]: { transition: 'opacity 0.22s' } },
});
// inRow：外層不參與排版，展開鈕直接排進頁面那一列；內容排到最後、自己占一整列
export const collapsibleInRow = style({ display: 'contents' });
export const collapsiblePanelInRow = style({ order: 1, flex: '1 0 100%' });

// 分頁列：指示線以這裡為基準定位
export const tabList = style({ position: 'relative' });

// Tabs 有 actions 時：分頁列與 actions 同一列，寬度不夠時換行（〈寬度不夠時〉）
export const tabsHeader = style({ display: 'flex', alignItems: 'center', flexWrap: 'wrap' });

// 指示線的位置與長度（--active-tab-* 由 Base UI 量）；顏色、粗細、貼哪一邊由頁面的 indicatorClassName 給
export const tabIndicator = style({
    position: 'absolute',
    transition: `transform 0.3s ${ease.spring}, width 0.3s ${ease.spring}, height 0.3s ${ease.spring}`,
    selectors: {
        '&[data-orientation="horizontal"]': { left: 0, width: 'var(--active-tab-width)', transform: 'translateX(var(--active-tab-left))' },
        '&[data-orientation="vertical"]': { top: 0, height: 'var(--active-tab-height)', transform: 'translateY(var(--active-tab-top))' },
    },
    '@media': { [REDUCED_MOTION]: { transition: 'none' } },
});

// 換頁時內容從新分頁那一邊淡入 10px（data-activation-direction 由 Base UI 加；第一次畫出是 none，不播）
const tabFrom = createVar();
const tabIn = keyframes({ from: { opacity: 0, transform: tabFrom } });
const TAB_MOVED = '&:not([data-activation-direction="none"])';
export const tabPanel = style({
    selectors: {
        '&[data-activation-direction="right"]': { vars: { [tabFrom]: 'translateX(10px)' } },
        '&[data-activation-direction="left"]': { vars: { [tabFrom]: 'translateX(-10px)' } },
        '&[data-activation-direction="down"]': { vars: { [tabFrom]: 'translateY(10px)' } },
        '&[data-activation-direction="up"]': { vars: { [tabFrom]: 'translateY(-10px)' } },
        [TAB_MOVED]: { animation: `${tabIn} 0.24s ${ease.out}` },
    },
    '@media': { [REDUCED_MOTION]: { selectors: { [TAB_MOVED]: { animation: `${fadeIn} 0.12s ease-out` } } } },
});

// slide={false}：換頁時內容只淡入、不移動（下單相關的分頁用，內容不會在游標底下移動）
export const tabPanelFade = style({
    selectors: { [TAB_MOVED]: { animation: `${fadeIn} 0.12s ease-out` } },
    // 減少動態效果時一樣：本來就沒有位移
    '@media': { [REDUCED_MOTION]: { selectors: { [TAB_MOVED]: { animation: `${fadeIn} 0.12s ease-out` } } } },
});

// 下拉選單、浮出內容的進出場：從按鈕那一邊（--transform-origin）放大淡入，退場只淡出。
// 在按鈕下方時從上面 4px 來，在按鈕上方（data-side="top"）時從下面 4px 來
const popupFrom = createVar();
const popupMotion = style({
    vars: { [popupFrom]: '-4px' },
    transformOrigin: 'var(--transform-origin)',
    transition: `opacity 0.18s ${ease.out}, transform 0.18s ${ease.out}`,
    selectors: {
        '&[data-side="top"]': { vars: { [popupFrom]: '4px' } },
        '&[data-starting-style]': { opacity: 0, transform: `translateY(${popupFrom}) scale(0.96)` },
        '&[data-ending-style]': { opacity: 0, transition: 'opacity 0.1s ease-in' },
    },
    '@media': {
        [REDUCED_MOTION]: {
            transition: 'opacity 0.12s ease-out',
            selectors: { '&[data-starting-style]': { transform: 'none' }, '&[data-ending-style]': { transition: 'none' } },
        },
    },
});

// 「看圖解」這類文字鈕
export const linkTrigger = style({
    padding: 0,
    border: 'none',
    background: 'none',
    color: vars.color.accent,
    fontFamily: vars.font.body,
    fontSize: 'inherit',
    textDecoration: 'underline',
    textUnderlineOffset: '3px',
    cursor: 'pointer',
    // 滑過加粗底線、按下變淡
    ':hover': { textDecorationThickness: '2px' },
    ':active': { opacity: 0.7 },
});

// z-index 300：蓋在對話框（209–213）上面
export const positioner = style({ zIndex: vars.z.popover });

// 下拉選單：按鈕外觀是 components/controls.css.ts 的 selectButton，另外排好內容和箭頭
export const selectTrigger = style([
    controls.selectButton,
    { display: 'flex', alignItems: 'center', gap: vars.space[3], textAlign: 'left' },
]);

export const selectValue = style({ flex: 1, minWidth: 0 });

export const selectPopup = style([popupMotion, {
    minWidth: 'var(--anchor-width)',
    maxHeight: 'var(--available-height)',
    overflowY: 'auto',
    padding: vars.space[2],
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    // 同心圓角：選項用 radius.sm，離邊緣 space[2]
    borderRadius: concentric(vars.space[2]),
    boxShadow: vars.shadow.popover,
    outline: 'none',
}]);

export const selectGroupLabel = style({
    padding: `${vars.space[3]} ${vars.space[4]} ${vars.space[2]}`,
    fontSize: vars.fontSize[1],
    fontWeight: 500,
    color: vars.color.mutedForeground,
});

// 選項（shadcn 的 SelectItem）：高 24px，右欄放選中的勾號，沒選中時右欄留空
export const selectItem = style({
    display: 'grid',
    gridTemplateColumns: '1fr 14px',
    columnGap: vars.space[4],
    alignItems: 'center',
    minHeight: vars.controlHeight.sm,
    padding: `0 ${vars.space[3]} 0 ${vars.space[4]}`,
    borderRadius: vars.radius.sm,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
    cursor: 'pointer',
    outline: 'none',
    selectors: {
        '&[data-highlighted]': { background: vars.color.muted },
        // 選中：同 App 既有的選單（order-ticket.css.ts 的 acctMenuItem）強調色字＋淡底
        '&[data-selected]': { color: vars.color.accent, background: vars.color.accentDim, fontWeight: 600 },
    },
    // 觸控時每個選項至少 44px 高；選項上下相鄰，不能用 ::before 往外擴
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

export const selectCheck = style({ gridColumn: 2, gridRow: 1, display: 'flex' });

export const selectItemText = style({ gridColumn: 1, gridRow: 1, minWidth: 0 });

export const popup = style([popupMotion, {
    zIndex: 300,
    padding: vars.space[5],
    // 浮出內容放在 body 底下，不設字級會變成根字級，比面板的字大
    fontSize: vars.fontSize[3],
    lineHeight: 1.5,
    color: vars.color.foreground,
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
    width: `min(36rem, calc(100vw - ${vars.space[8]}))`,
    maxHeight: `calc(100vh - ${vars.space[8]})`,
    overflowY: 'auto',
    boxSizing: 'border-box',
    outline: 'none',
}]);

// 對話框的進出場：Dialog 一律合上這兩個，頁面自己排版的對話框也有。進場 0.28 秒從下方 6px、小 4% 開始；退場 0.14 秒淡出並縮到 0.98。
// 只用 translate、scale 屬性，不動 transform：對話框用 transform 的 -50% 置中。
// transformOrigin '0 0'：盒子被 -50% 移過，左上角就是畫面上的中心點。不是這樣置中的對話框，在自己的 className 用
// selectors: { '&&': { transformOrigin: … } } 改：權重要比這裡高，同權重時看 CSS 載入的先後，不一定蓋得過
export const dialogMotion = style({
    transformOrigin: '0 0',
    transition: `opacity 0.28s ${ease.out}, translate 0.28s ${ease.out}, scale 0.28s ${ease.out}`,
    selectors: {
        '&[data-starting-style]': { opacity: 0, translate: '0 6px', scale: '0.96' },
        '&[data-ending-style]': { opacity: 0, scale: '0.98', transition: 'opacity 0.14s ease-in, scale 0.14s ease-in' },
    },
    '@media': {
        [REDUCED_MOTION]: {
            transition: 'opacity 0.12s ease-out',
            selectors: {
                '&[data-starting-style], &[data-ending-style]': { translate: 'none', scale: 'none' },
                '&[data-ending-style]': { transition: 'none' },
            },
        },
    },
});

// 遮罩：退場不得比對話框長，Base UI 只等對話框的動畫結束就移除。退場期間遮罩仍擋住點擊（UX-TRADE-10）
export const backdropMotion = style({
    transition: 'opacity 0.22s ease-out',
    selectors: {
        '&[data-starting-style], &[data-ending-style]': { opacity: 0 },
        '&[data-ending-style]': { transition: 'opacity 0.14s ease-in' },
    },
    '@media': { [REDUCED_MOTION]: { transition: 'opacity 0.12s ease-out', selectors: { '&[data-ending-style]': { transition: 'none' } } } },
});

// 對話框的預設外觀：頁面沒給 className 時用。置中、最寬 28rem；層級 209–210，在浮出內容（300）下面
export const dialogBackdrop = style({ position: 'fixed', inset: 0, zIndex: 209, background: vars.color.overlay });

export const dialog = style({
    position: 'fixed',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    zIndex: 210,
    display: 'flex',
    flexDirection: 'column',
    width: `min(28rem, calc(100vw - ${vars.space[8]}))`,
    maxHeight: `calc(100vh - ${vars.space[8]})`,
    fontSize: vars.fontSize[3],
    lineHeight: 1.5,
    color: vars.color.foreground,
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.lg,
    boxShadow: vars.shadow.dialog,
    outline: 'none',
});

// 標題列（shadcn 的 DialogHeader）：左邊標題、右上 ✕
export const dialogHeader = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space[4],
    padding: `${vars.space[5]} ${vars.space[5]} ${vars.space[4]} ${vars.space[6]}`,
    flexShrink: 0,
});

export const dialogTitle = style({ margin: 0, fontFamily: vars.font.display, fontSize: vars.fontSize[5], fontWeight: 600, lineHeight: 1.25 });

// 內容：有內距，太長時自己捲
export const dialogBody = style({ padding: `0 ${vars.space[6]} ${vars.space[6]}`, minHeight: 0, overflowY: 'auto', color: vars.color.foreground });

// 底部的按鈕（shadcn 的 DialogFooter）：靠右排、依文字寬度，主要動作放最右邊；離下緣和兩側 space[6]
export const dialogActions = style({
    display: 'flex',
    justifyContent: 'flex-end',
    gap: vars.space[4],
    padding: `0 ${vars.space[6]} ${vars.space[6]}`,
    flexShrink: 0,
});
// 觸控時 44px 要寫在這裡：這條比 button 的觸控規則晚載入、權重一樣
globalStyle(`${dialogActions} > *`, { minWidth: `calc(${vars.space[8]} * 2)`, '@media': { [TOUCH]: { minHeight: '44px' } } });

// 只給螢幕閱讀器讀的文字（例：分頁的狀態）
export const srOnly = style({
    position: 'absolute',
    width: '1px',
    height: '1px',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
});

// ---------- 編輯器式的分頁（EditorTabs）----------
// 分頁列 controlHeight.lg（32px）高、inset 底；選中的分頁＝panel 底＋主要文字（600）＋下緣 2px 強調色，和下面的內容連在一起。
// 分頁太多時分頁列橫向捲動；「+」與右端的動作不跟著捲
export const editorTabsRoot = style({ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 });

export const editorTabStrip = style({
    display: 'flex',
    alignItems: 'stretch',
    flexShrink: 0,
    height: vars.controlHeight.lg,
    background: vars.color.inset,
    borderBottom: `1px solid ${vars.color.border}`,
    selectors: {
        // 分割版面裡不是焦點的那一格：分頁列疊一層 4% 的前景色變暗（照 Orca 的 data-unfocused-split-group）
        '[data-unfocused-split-group] &': {
            backgroundImage: `linear-gradient(${tint('foreground', 0.04)}, ${tint('foreground', 0.04)})`,
        },
    },
    '@media': { [TOUCH]: { height: 'auto', minHeight: '44px' } },
});

export const editorTabList = style({
    display: 'flex',
    alignItems: 'stretch',
    minWidth: 0,
    overflowX: 'auto',
    overflowY: 'hidden',
    // 捲軸平常不佔位置，滑過分頁列才出現（和編輯器一樣）；選中的分頁由元件捲進看得到的地方
    scrollbarWidth: 'none',
    overscrollBehaviorX: 'contain',
    selectors: { '&:hover': { scrollbarWidth: 'thin' } },
});

export const editorTab = style({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
    maxWidth: '13rem',
    // 下緣 2px：選中時是強調色，沒選中時透明（文字不會因為選中而上下跳）
    borderRight: `1px solid ${vars.color.border}`,
    borderBottom: '2px solid transparent',
    color: vars.color.mutedForeground,
    transition: 'background-color 0.12s, color 0.12s',
    selectors: {
        '&:hover': { color: vars.color.foreground, background: vars.color.muted },
        '&[data-selected]': { color: vars.color.foreground, background: vars.color.panel, borderBottomColor: vars.color.accent },
        // 不是焦點的那一格：選中分頁的底線改成次要色，一眼看得出鍵盤與指令會作用在哪一格
        '[data-unfocused-split-group] &[data-selected]': { borderBottomColor: vars.color.mutedForeground },
    },
});

// 分頁拖曳的插入線：2px info 色，畫在插入位置後面那個分頁的左緣（最後一個畫在右緣），分頁本身不位移（照 Orca 的 drop-indicator）
export const editorTabDropIndicator = style({
    position: 'absolute',
    top: 0,
    bottom: 0,
    zIndex: 1,
    width: '2px',
    borderRadius: vars.radius.sm,
    background: vars.color.info,
    pointerEvents: 'none',
    selectors: {
        '&[data-side="left"]': { left: '-1px' },
        '&[data-side="right"]': { right: '-1px' },
    },
});

export const editorTabButton = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[3],
    alignSelf: 'stretch',
    minWidth: 0,
    padding: `0 ${vars.space[2]} 0 ${vars.space[4]}`,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
    fontWeight: 500,
    color: 'inherit',
    whiteSpace: 'nowrap',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    // 焦點外框畫在分頁裡面：分頁列會捲動，畫在外面會被切掉
    outline: '2px solid transparent',
    outlineOffset: '-2px',
    selectors: {
        '&:focus-visible': { boxShadow: `inset 0 0 0 3px ${vars.color.ring}` },
        '&[data-active]': { fontWeight: 600 },
    },
    // 觸控時分頁本身至少 44×44（只有短名稱、沒有圖示時也一樣）
    '@media': { [TOUCH]: { minWidth: '44px', minHeight: '44px', justifyContent: 'center' } },
});

// 改名中：分頁維持開始改名時的寬度（元件寫在 style），太短的標題至少 10rem 才打得下字；
// 分頁列比這還窄時不超過分頁列（editorTabRoom 由元件量），游標才不會跑到看不到的地方
export const editorTabRoom = createVar();
globalStyle(`${editorTab}[data-renaming]`, {
    minWidth: `min(10rem, ${fallbackVar(editorTabRoom, '10rem')})`,
    maxWidth: `min(13rem, ${fallbackVar(editorTabRoom, '13rem')})`,
});

export const editorTabRename = style({
    selectors: {
        // 疊在 controls.css.ts 的 input 上：字和分頁標題一樣，焦點外框畫在裡面（分頁列會捲動，畫在外面會被切掉）
        [`${editorTab} &`]: {
            flex: 1,
            minWidth: 0,
            marginRight: vars.space[3],
            padding: `0 ${vars.space[2]}`,
        },
        [`${editorTab} &:focus-visible`]: { boxShadow: `inset 0 0 0 1px ${vars.color.accent}` },
    },
});

export const editorTabIcon = style({ display: 'inline-flex', flexShrink: 0 });

export const editorTabLabel = style({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' });

// 關閉鈕與狀態疊在同一格：有狀態時平常顯示狀態，滑過或焦點在分頁上時換成關閉鈕；
// 沒有狀態時，選中的分頁一直顯示關閉鈕，其他分頁滑過才顯示。觸控時關閉鈕一直顯示，狀態排在它前面
export const editorTabEnd = style({
    display: 'grid',
    alignItems: 'center',
    justifyItems: 'center',
    flexShrink: 0,
    minWidth: vars.controlHeight.sm,
    marginRight: vars.space[2],
    '@media': { [TOUCH]: { gridAutoFlow: 'column', columnGap: vars.space[2] } },
});

export const editorTabStatus = style({
    gridArea: '1 / 1',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: vars.iconSize.sm,
    height: vars.iconSize.sm,
    selectors: {
        // 只有可以關閉的分頁才把狀態換成關閉鈕
        [`${editorTab}[data-closable]:hover &, ${editorTab}[data-closable]:focus-within &`]: { visibility: 'hidden' },
    },
    '@media': { [TOUCH]: { gridArea: 'auto', selectors: { [`${editorTab}[data-closable]:hover &, ${editorTab}[data-closable]:focus-within &`]: { visibility: 'visible' } } } },
});

export const editorTabClose = style({
    gridArea: '1 / 1',
    visibility: 'hidden',
    selectors: {
        [`${editorTab}:hover &, ${editorTab}:focus-within &, ${editorTab}[data-selected]:not([data-status]) &`]: { visibility: 'visible' },
    },
    '@media': { [TOUCH]: { gridArea: 'auto', visibility: 'visible' } },
});

export const editorTabAdd = style({ alignSelf: 'center', flexShrink: 0, margin: `0 ${vars.space[2]}` });

export const editorTabSpacer = style({ flex: 1, minWidth: vars.space[4] });

export const editorTabActions = style({
    display: 'flex',
    alignItems: 'center',
    flexShrink: 0,
    gap: vars.space[1],
    padding: `0 ${vars.space[3]}`,
});

export const editorTabPanel = style({
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    outline: '2px solid transparent',
    outlineOffset: '-2px',
    selectors: { '&:focus-visible': { boxShadow: `inset 0 0 0 3px ${vars.color.ring}` } },
});

// ---------- 選單（Menu，＝shadcn DropdownMenu）----------
// 項目高 rowHeight.base（24px）、左右 space[3]、圖示 icon.sm；分隔線 border 色；快捷鍵字 mutedForeground；
// 滑過或方向鍵移到（data-highlighted）是 muted 底；互斥選項選中的那一項強調色字＋accentDim 淡底＋右邊打勾（方向鍵移到它時加強調色內框）；圓角 concentric()
export const menuPopup = style([popupMotion, {
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    minWidth: 'max(var(--anchor-width), 12rem)',
    maxWidth: `min(24rem, calc(100vw - ${vars.space[8]}))`,
    maxHeight: 'var(--available-height)',
    overflowY: 'auto',
    padding: vars.space[2],
    fontFamily: vars.font.body,
    // 選單放在 body 底下，不設字級會變成根字級
    fontSize: vars.fontSize[3],
    lineHeight: 1.4,
    color: vars.color.foreground,
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.border}`,
    borderRadius: concentric(vars.space[2]),
    boxShadow: vars.shadow.popover,
    outline: '2px solid transparent',
}]);

export const menuGroupLabel = style({
    padding: `${vars.space[2]} ${vars.space[3]} ${vars.space[1]}`,
    fontSize: vars.fontSize[1],
    fontWeight: 500,
    color: vars.color.mutedForeground,
});

export const menuItem = style({
    display: 'flex',
    alignItems: 'flex-start',
    gap: vars.space[3],
    minHeight: vars.rowHeight.base,
    boxSizing: 'border-box',
    padding: `${vars.space[2]} ${vars.space[3]}`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    cursor: 'pointer',
    userSelect: 'none',
    outline: '2px solid transparent',
    selectors: {
        '&[data-highlighted]': { background: vars.color.muted },
        // 選中：照 App 的慣例強調色字＋accentDim 淡底（同 Select）。方向鍵移到選中的那一項時底色不變，
        // 另外畫一圈強調色內框，才看得出焦點在它上面
        '&[data-checked]': { color: vars.color.accent, background: vars.color.accentDim, fontWeight: 600 },
        '&[data-checked][data-highlighted]': { boxShadow: `inset 0 0 0 1px ${vars.color.accent}` },
        '&[data-tone="danger"]': { color: vars.color.danger },
        '&[data-disabled]': { opacity: 0.5, cursor: 'default' },
    },
    // 觸控時每個項目至少 44px 高；項目上下相鄰，不能用 ::before 往外擴
    '@media': { [TOUCH]: { minHeight: '44px', alignItems: 'center' } },
});

// 圖示和第一行字對齊（字的行高 1.4）
export const menuItemIcon = style({
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    minHeight: '1.4em',
});

export const menuItemText = style({ display: 'flex', flexDirection: 'column', gap: vars.space[1], flex: 1, minWidth: 0 });

// 選中那一項的說明改用 foreground：次要文字色在 accentDim 淡底上對比不到 4.5:1
export const menuItemDesc = style({
    fontSize: vars.fontSize[1],
    fontWeight: 400,
    color: vars.color.mutedForeground,
    selectors: { [`${menuItem}[data-checked] &`]: { color: vars.color.foreground } },
});

export const menuItemEnd = style({
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    height: '1.4em',
    marginLeft: 'auto',
});

// 選單與 HoverPopover（modal）的 portal：自己一層（popover），外面擋點擊的透明底層也在這層裡，蓋得過對話框
export const menuLayer = style({ position: 'relative', zIndex: vars.z.popover });

export const menuShortcut = style({ fontFamily: vars.font.mono, fontSize: vars.fontSize[1], fontWeight: 400, color: vars.color.mutedForeground });

export const menuSeparator = style({ height: '1px', margin: `${vars.space[2]} 0`, background: vars.color.border });

// 項目下面的說明：不能點，和項目之間有分隔線
export const menuFooter = style({
    marginTop: vars.space[2],
    padding: `${vars.space[3]} ${vars.space[3]} ${vars.space[2]}`,
    borderTop: `1px solid ${vars.color.border}`,
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
});

export const tooltip = style({
    background: vars.color.foreground,
    color: vars.color.background,
    fontSize: vars.fontSize[2],
    borderRadius: vars.radius.sm,
    padding: `${vars.space[2]} ${vars.space[3]}`,
    boxShadow: vars.shadow.popover,
    maxWidth: '24rem',
});
export const confirm = style({ maxWidth: '24rem' });
