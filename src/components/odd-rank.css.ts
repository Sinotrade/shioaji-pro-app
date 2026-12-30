// src/components/odd-rank.css.ts — 零股撿便宜排行榜
//
// 按鈕、輸入框、下拉選單、分頁、表格用 controls.css.ts；這裡只放版面與文字顏色，
// 值一律用設計變數（docs/design/ui-design-system.md，UI-KIT-1）。
//
// 主次只有三級：折價（字最大、加粗）→ 名稱與現價 → 其他（次要文字色）。

import { style, styleVariants } from '@vanilla-extract/css';
import { TOUCH } from '../lib/breakpoints';
import { ROOT_PX, vars } from '../theme.css';
import { numCell } from './controls.css';

const rem = (px: number) => `${px / ROOT_PX}rem`;
// 左右內距和面板標題列（panelTitle）同一個值：標題、分頁、表格、風險提醒的左右邊都在同一條線上
const edge = vars.space.md;
// 列左右各縮這麼多：左邊是內距，右邊是一直留著的捲軸（theme.css.ts 的 8px），捲軸出現時字不會移位
const gutter = '8px';
const cellEdge = `calc(${edge} - ${gutter})`;

export const shell = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    fontSize: vars.fontSize[2],
    color: vars.color.foreground,
    containerType: 'inline-size',
});

// 上面一列：左邊兩個排行，右邊時間與設定。放不下時（窄面板又放大字級）右邊整組換到下一行
export const tabsHeader = style({ gap: vars.space[3], padding: `${vars.space[4]} ${edge}` });
// 選中的分頁：強調色外框＋淡底，不滑動（和底部面板一樣）。用 aria-selected 提高優先序，蓋過 tab({ on: true }) 的透明外框
export const tabOn = style({
    selectors: { '&[aria-selected="true"]': { borderColor: vars.color.accent, background: vars.color.accentDim } },
});
export const status = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[3],
    marginLeft: 'auto',
    color: vars.color.mutedForeground,
    // 時間是數字，用等寬字型；「已收盤」是中文，接內文字型
    fontFamily: `${vars.font.mono}, ${vars.font.body}`,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
});
// 圖示（不是按鈕的外框）對齊右邊那條線
export const settingsButton = style({ marginRight: `calc((${vars.iconSize.sm} - ${vars.controlHeight.sm}) / 2)` });

// 分頁的外層與內容：表格只在這裡面捲動，不撐出面板（字級 150% 也一樣）
export const tabs = style({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 });
export const tabPanel = style({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 });
// 列高：名稱在上、代碼在下，和自選清單的標準條列一樣（預設字級 40px），跟著字級縮放。觸控時是 44px 的按鈕加 1px 底線
const rowHeight = rem(40);
const touchRowHeight = `max(45px, ${rowHeight})`;
// 高度取整：表頭加剛好幾列，最下面不會露出半列（下面還有的話看捲軸）
const headHeight = vars.controlHeight.sm;
const wholeRows = (height: string) => `calc(${headHeight} + round(down, 100% - ${headHeight}, ${height}))`;
export const tableWrap = style({
    flex: 1,
    minHeight: 0,
    maxHeight: wholeRows(rowHeight),
    overflowX: 'auto',
    overflowY: 'scroll',
    paddingLeft: gutter,
    '@media': { [TOUCH]: { maxHeight: wholeRows(touchRowHeight) } },
});

// 只有標的寫寬度，數字欄平均分剩下的。欄少，最窄的面板也是這一張表，不另外排；比 minWidth 還窄才左右捲，數字不會疊在一起
export const table = style({ tableLayout: 'fixed', minWidth: rem(200) });
// 表頭固定在上方（〈表格〉）
export const stickyHead = style({ position: 'sticky', top: 0, zIndex: 1, background: vars.color.panel });
export const right = style({ textAlign: 'right' });
export const symCell = style({ width: '36%', paddingLeft: cellEdge });
export const pctCell = style({ paddingRight: cellEdge });
// 等寬字型的數字在行框裡偏高約 1px，上面多留 2px 才在列的正中間
export const num = style([numCell, { paddingTop: vars.space[1] }]);
export const row = style({ height: rowHeight, cursor: 'pointer', '@media': { [TOUCH]: { height: touchRowHeight } } });
// 選中的列底色比較亮：次要文字換成主要文字色，對比才有 4.5:1
const onSelected = { [`${row}[aria-selected="true"] &`]: { color: vars.color.foreground } };
// 按鈕有 1px 的透明外框，往左讓 1px，名稱才和欄名、風險提醒對齊
export const symButton = style({ height: 'auto', marginLeft: '-1px', padding: 0, maxWidth: '100%', '@media': { [TOUCH]: { minWidth: '44px', justifyContent: 'flex-start' } } });
export const sym = style({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, lineHeight: 1.25 });
export const name = style({ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: vars.fontSize[3], fontWeight: 600 });
export const code = style({ color: vars.color.mutedForeground, fontFamily: vars.font.mono, fontVariantNumeric: 'tabular-nums', fontWeight: 400, selectors: onSelected });
// 主數字：排行照它排，字最大、加粗，欄名有排序箭頭。行高 0：字比較大也不撐高那一行，和現價的字底線才會對齊
export const pct = style({ fontSize: vars.fontSize[4], fontWeight: 600, lineHeight: 0 });
// 箭頭排在欄名左邊：欄名才和下面的數字靠右對齊
export const sorted = style({ display: 'flex', flexDirection: 'row-reverse', alignItems: 'center', gap: vars.space[1] });
// 買零賣整：不是漲跌，不用漲跌色；賺的用主要文字色，賠的用次要文字色。面板太窄、四欄放不下時不顯示，折價才不會被擠到看不見
const netCol = style({ '@container': { '(max-width: 17rem)': { display: 'none' } } });
export const net = styleVariants({
    head: [netCol],
    gain: [netCol, { color: vars.color.foreground }],
    loss: [netCol, { color: vars.color.mutedForeground, selectors: onSelected }],
});
// 數字欄是等寬字型，中文字改回內文字型。行高 0 的理由同 pct
export const word = style({ fontFamily: vars.font.body, lineHeight: 0 });
// 空的時候寫原因；窄面板放不下一行時，換行只斷在標點或空格（下面的提示也是）
export const empty = style({ display: 'flex', justifyContent: 'center', padding: vars.space[6], textAlign: 'center', lineHeight: 1.5, wordBreak: 'keep-all', overflowWrap: 'anywhere' });

// 收盤集合競價的提示
export const notice = style({ padding: `${vars.space[2]} ${edge}`, lineHeight: 1.5, wordBreak: 'keep-all', overflowWrap: 'anywhere', color: vars.color.warningForeground, background: vars.color.warningBg });
// 讀不到的提示：字在左、「重試」接在後面，放不下時「重試」換到下一行
export const retryNotice = style({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: vars.space[3], rowGap: vars.space[2] });

// 表格下面固定顯示的範圍與風險提醒，後面接「說明」。換行只斷在標點，每行差不多長，「說明」不會自己一行。
// 上面不畫線：和最後一列之間有空白，已經分得開
export const footnote = style({
    margin: 0,
    textWrap: 'balance',
    wordBreak: 'keep-all',
    overflowWrap: 'anywhere',
    padding: `${vars.space[4]} ${edge}`,
    color: vars.color.mutedForeground,
    lineHeight: 1.5,
});

// 說明（HoverPopover 裡）：多行說明的行高 1.5
export const help = style({ display: 'flex', flexDirection: 'column', gap: vars.space[3], fontSize: vars.fontSize[2], lineHeight: 1.5 });
export const helpText = style({ margin: 0 });
export const helpTitle = style({ fontWeight: 600 });

// 設定（對話框裡）：一項一列，左邊名稱、右邊控制項
export const setting = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: vars.space[4],
    minHeight: vars.controlHeight.lg,
    '@media': { [TOUCH]: { minHeight: '44px' } },
});
export const control = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[2], color: vars.color.mutedForeground });
// 原生下拉選單預設跟著容器撐滿；這裡只要選項的寬度
export const fitSelect = style({ width: 'auto' });
export const capInput = style({ width: '5em' });
export const hot = style({ display: 'flex', flexDirection: 'column', gap: vars.space[3], marginTop: vars.space[4] });
export const hotText = style({
    boxSizing: 'border-box',
    width: '100%',
    padding: `${vars.space[3]} ${vars.space[4]}`,
    // 不給拉大：深色主題的拉大把手是一個白色小方塊
    resize: 'none',
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.input}`,
    borderRadius: vars.radius.sm,
    boxShadow: vars.shadow.xs,
    selectors: {
        '&:hover:not(:focus)': { borderColor: vars.color.borderBright },
        '&::placeholder': { color: vars.color.mutedForeground },
    },
    // 和 controls.css.ts 的輸入框同一種焦點外框：外框換強調色＋3px ring，outline 換成透明（不是拿掉）
    ':focus-visible': {
        outline: '2px solid transparent',
        outlineOffset: '2px',
        borderColor: vars.color.accent,
        boxShadow: `0 0 0 3px ${vars.color.ring}`,
    },
});
export const hint = style({ margin: 0, fontSize: vars.fontSize[2], color: vars.color.mutedForeground });
export const hotActions = style({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: vars.space[3], fontSize: vars.fontSize[2] });
export const spacer = style({ flex: 1 });
