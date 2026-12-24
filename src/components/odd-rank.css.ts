// src/components/odd-rank.css.ts — 零股撿便宜排行榜
//
// 按鈕、輸入框、下拉選單、分頁、表格、標籤用 controls.css.ts；這裡只放版面與文字顏色，
// 值一律用設計變數（docs/design/ui-design-system.md，UI-KIT-1）。

import { style, styleVariants } from '@vanilla-extract/css';
import { TOUCH } from '../lib/breakpoints';
import { vars } from '../theme.css';

export const shell = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    height: '100%',
    minHeight: 0,
    padding: vars.space[3],
    boxSizing: 'border-box',
    fontSize: vars.fontSize[2],
    color: vars.color.foreground,
    containerType: 'inline-size',
});

// 面板窄於這個寬度：表格每檔排成兩行，範圍與時間換到分頁的下一列
const NARROW = '(max-width: 29.2rem)';
const narrow = (rule: Record<string, string | number>) => ({ '@container': { [NARROW]: rule } });

// 工具列：放不下時整個控制項換到下一列，不擠成兩行（〈寬度不夠時〉）
export const toolbar = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: `${vars.space[3]} ${vars.space[6]}`,
});

export const spacer = style({ flex: 1 });

// 「前 N 名」「更新」「市值 ≥ … 億」「買零賣整」：文字＋控制項。開關本身不放大，觸控時整個 label 至少 44px 高（〈觸控〉）
export const field = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

// 原生下拉選單預設跟著容器撐滿；工具列裡只要選項的寬度
export const fitSelect = style({ width: 'auto' });
export const capInput = style({ width: '5em' });

// 範圍與時間：和分頁同一列、靠右；窄的時候換到下一列、靠左
export const scope = style([
    {
        display: 'flex',
        flex: 1,
        justifyContent: 'flex-end',
        gap: vars.space[4],
        color: vars.color.mutedForeground,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
    },
    narrow({ order: 1, flex: '1 0 100%', flexWrap: 'wrap', justifyContent: 'flex-start' }),
]);
export const nowrap = style({ whiteSpace: 'nowrap' });
export const paused = style([{ visibility: 'hidden', selectors: { '&[data-on]': { visibility: 'visible' } } }, narrow({ order: 1 })]);
export const strong = style({
    color: vars.color.foreground,
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
});

// 說明（HoverPopover 裡）：多行說明的行高 1.5
export const help = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
});
export const helpText = style({ margin: 0 });
export const helpTitle = style({ fontWeight: 600 });

// 設定（前幾名、市值、更新、熱門名單）：展開鈕寫出改過的設定，連一整列都放不下才截斷（滑過看得到全文）
export const settingsTrigger = style({ minWidth: 0, maxWidth: '100%' });
export const settingsText = style({ overflow: 'hidden', textOverflow: 'ellipsis' });
// 展開後的內容留內距，焦點外框不會被切掉
export const settingsPanel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    padding: vars.space[3],
});
export const hotHead = style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: vars.space[3] });
export const hotText = style({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '4.5em',
    padding: `${vars.space[3]} ${vars.space[4]}`,
    resize: 'vertical',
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
export const hotActions = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space[3],
    color: vars.color.mutedForeground,
});

// 帶入下單匣、集合競價、收盤的提示
const noticeBase = {
    padding: `${vars.space[2]} ${vars.space[4]}`,
    borderRadius: vars.radius.sm,
    lineHeight: 1.5,
} as const;
export const notice = styleVariants({
    info: { ...noticeBase, color: vars.color.infoForeground, background: vars.color.infoBg },
    warn: { ...noticeBase, color: vars.color.warningForeground, background: vars.color.warningBg },
});

export const tabsHeader = style({ gap: `${vars.space[2]} ${vars.space[3]}` });
// 選中的分頁：強調色外框＋淡底，不滑動（和底部面板一樣）。用 aria-selected 提高優先序，蓋過 tab({ on: true }) 的透明外框
export const tabOn = style({
    selectors: { '&[aria-selected="true"]': { borderColor: vars.color.accent, background: vars.color.accentDim } },
});

// 分頁的外層與內容：表格只在這裡面捲動，不撐出面板（字級 150% 也一樣）
export const tabs = style({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
});
export const tabPanel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    flex: 1,
    minHeight: 0,
    paddingTop: vars.space[3],
});
export const tableWrap = style({
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
});

// 七欄（買零賣整要在設定打開才有）排成一列要 28.1rem；不夠時每檔排成兩行，不用左右捲就看得到折價、買零賣整與「帶入」：
//   標的     零股委賣   折價       帶入
//   委賣量   整股現價   買零賣整
export const table = style(narrow({ display: 'block' }));
export const head = style(narrow({ display: 'block', position: 'sticky', top: 0, zIndex: 1, background: vars.color.panel }));
export const body = style(narrow({ display: 'block' }));
export const cells = style(
    narrow({
        display: 'grid',
        gridTemplateColumns: 'minmax(4.8rem, 1fr) 4.2rem 3.5rem 2.7rem',
        gridTemplateAreas: '"sym ask pct act" "vol ref net act"',
        alignItems: 'center',
        minHeight: vars.rowHeight.base,
        borderBottom: `1px solid ${vars.color.border}`,
    }),
);
// 買零賣整打開時：折價那一欄的第二行要放得下「轉賣 賠 0.11%」
export const withNet = style(narrow({ gridTemplateColumns: 'minmax(4.8rem, 1fr) 4.2rem 4.9rem 2.7rem' }));
// 表頭固定在上方（〈表格〉）
export const stickyHead = style({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    background: vars.color.panel,
});
export const right = style({ textAlign: 'right' });
// 窄版第二行沒有表頭：數字前後自己寫清楚是什麼（data-before、data-after）
const labelText = { fontFamily: vars.font.body, color: vars.color.mutedForeground };
const labelBefore = style({ '@container': { [NARROW]: { '::before': { ...labelText, content: 'attr(data-before)', marginRight: vars.space[2] } } } });
const labelAfter = style({ '@container': { [NARROW]: { '::after': { ...labelText, content: 'attr(data-after)', marginLeft: vars.space[2] } } } });
export const wideHead = style(narrow({ display: 'none' }));
const place = (gridArea: string, rule: Record<string, string | number> = {}) =>
    style(narrow({ gridArea, position: 'static', height: 'auto', borderBottom: 'none', ...rule }));
export const cell = {
    sym: place('sym', { overflow: 'hidden' }),
    ask: place('ask'),
    pct: place('pct'),
    act: place('act', { padding: 0, textAlign: 'center' }),
    // 參考用的數字：次要文字色
    vol: style([{ color: vars.color.mutedForeground }, labelBefore, labelAfter, place('vol', { textAlign: 'left', paddingRight: 0 })]),
    ref: style([labelBefore, place('ref', { color: vars.color.mutedForeground })]),
    // 顏色照 net（賺／賠）
    net: style([labelBefore, place('net')]),
};
// 兩行的列高（預設字級 44px），跟著字級縮放
export const row = style([{ cursor: 'pointer' }, narrow({ minHeight: '2.4rem', alignContent: 'center' })]);
// 代號和表頭「標的」對齊，窄的時候股名多一點空間：拿掉按鈕的左右內距
export const symButton = style({ padding: 0, maxWidth: '100%' });
export const sym = style({
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: vars.space[3],
    minWidth: 0,
});
export const code = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
});
export const name = style({
    color: vars.color.mutedForeground,
    maxWidth: '8em',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});
// 主數字：排行照它排，數字裡只有它加粗，欄名有排序箭頭
export const pct = style({ fontWeight: 600 });
export const sorted = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[1] });
// 買零賣整：不是漲跌，不用漲跌色；賺的用主要文字色，賠的用次要文字色
export const net = styleVariants({
    gain: { color: vars.color.foreground },
    loss: { color: vars.color.mutedForeground },
});
// 數字欄是等寬字型，中文字改回內文字型
export const word = style({ fontFamily: vars.font.body });
export const empty = style({
    display: 'flex',
    justifyContent: 'center',
    padding: vars.space[6],
});

// 風險提醒：表格下面固定顯示的一句
export const risk = style({ margin: 0, color: vars.color.mutedForeground, lineHeight: 1.5 });
