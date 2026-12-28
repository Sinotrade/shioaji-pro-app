// src/components/flash-order.css.ts

import { createContainer, globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { tint } from '../ui/tint';

const COLS = '3rem 1fr 4.8rem 1fr 3rem';
// #216 外側觸買／觸賣欄：觸價 | 委託 | 量 | 價格 | 量 | 委託 | 觸價
// 寬面板時固定欄先長到上限（與原本相同）；變窄時固定欄先縮，量欄至少 3.5rem（102,529 放得下）
const COLS7 = 'minmax(1.4rem, 1.9rem) minmax(1.5rem, 2rem) minmax(3.5rem, 1fr) minmax(3.4rem, 3.9rem) minmax(3.5rem, 1fr) minmax(1.5rem, 2rem) minmax(1.4rem, 1.9rem)';
// 收起觸價欄（triggersCollapsed）時五欄的欄寬：委託欄、價格欄收窄，量欄保留寬度
const COLS5_NARROW = 'minmax(1.2rem, 1.7rem) minmax(2.5rem, 1fr) minmax(2.9rem, 3.4rem) minmax(2.5rem, 1fr) minmax(1.2rem, 1.7rem)';
// 最長的價格超過六個字的商品（電子期 2,684.50）加 longPrice，中間三欄（量｜價格｜量）改用這組：價格欄至少放得下它
// （0.72rem 等寬字，一個字 0.432rem，加左右框線），比原本下限多出的寬度從兩個量欄的下限各扣一半。
// 最小欄寬合計不變，所以收起觸價欄的門檻（點法）也不變
const longMiddle = (vol: string, price: string, priceMax: string) => {
    const fit = `max(${price}, calc(var(--flash-price-chars) * 0.432rem + 2px))`;
    const volCol = `minmax(calc(${vol} - (${fit} - ${price}) / 2), 1fr)`;
    return `${volCol} minmax(${fit}, ${priceMax}) ${volCol}`;
};
const COLS7_LONG = `minmax(1.4rem, 1.9rem) minmax(1.5rem, 2rem) ${longMiddle('3.5rem', '3.4rem', '3.9rem')} minmax(1.5rem, 2rem) minmax(1.4rem, 1.9rem)`;
const COLS5_NARROW_LONG = `minmax(1.2rem, 1.7rem) ${longMiddle('2.5rem', '2.9rem', '3.4rem')} minmax(1.2rem, 1.7rem)`;

/** 七欄的最小欄寬（16.2rem，跟著字級變寬）放不下的面板寬：收起觸買／觸賣欄，梯子、表頭、合計改五欄
 * （觸價改 Alt＋點）。點法跟著變，所以由 flash-order.tsx 量面板寬度、依字級換算門檻
 * （flash-cells 的 triggerCollapseWidth）後在面板加上這個 class；五欄的窄欄寬也只看這個 class，
 * 版面與點法一定一致（#543：原本是固定 262px，字級大於 1 時七欄放不下仍不收起，右側被裁掉） */
export const triggersCollapsed = style({});
/** 最長的價格超過六個字：flash-order.tsx 在面板加這個 class 與 --flash-price-chars（字數） */
export const longPrice = style({});

const flashContainer = createContainer();

// #376 版面只看面板寬度，不看內容長度：同寬的面板不論商品、價格、信用條件
// 或有沒有持倉都長得一樣（例外只有 longPrice：價格與量兩種欄的寬度分配）。寬度門檻（寬→窄的退讓順序）：
//   > 460px  動作列一列排完
//   ≤ 460px  帳戶縮窄讓出位置，數量與齒輪不換行；市價買／賣獨佔一列，
//            平倉／全刪／停損停利固定在下一列
//   ≤ 339px  表頭改一個字（觸 單 量 價 量 單 觸，全名在 tooltip）；價格欄不顯示最後一筆的量
//   ≤ 300px  個股期對照列收掉百分比（1口=N張固定靠右，不換行）
//   七欄放不下（16.2rem＋2px，字級 1.0／1.15／1.3 為 ≤ 262／301／339px）
//            收起觸買／觸賣欄改五欄（觸價改 Alt＋點），量欄保留寬度（最小寬的面板內寬約 204px）
// 量欄的數字由 FitVol 依欄寬挑放得下的寫法（完整 → 萬 → …），不切位數；價格一律完整。
// 其他仍放不下時才截斷，全文在 tooltip。
const NARROW = `${flashContainer} (max-width: 460px)`;
const SHORT = `${flashContainer} (max-width: 339px)`;
const TIGHT = `${flashContainer} (max-width: 300px)`;
const COLLAPSE = `${triggersCollapsed} &`;
const COLLAPSE_LONG = `${triggersCollapsed}${longPrice} &`;

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    height: '100%',
    containerName: flashContainer,
    containerType: 'inline-size',
});

// 商品名稱列（#176）：鎖定或窄面板時標題列放不下名稱，這一列一律顯示
export const symbolRow = style({
    display: 'flex',
    alignItems: 'baseline',
    gap: vars.space.sm,
    padding: `3px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    background: vars.color.panelRaised,
    flexShrink: 0,
    minWidth: 0,
});

export const symbolName = style({
    fontFamily: vars.font.body,
    fontSize: '0.74rem',
    fontWeight: 600,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    minWidth: 0,
});

export const symbolMeta = style({
    marginLeft: 'auto',
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    flexShrink: 0,
});

// 帳戶：顯示精簡標籤，透明的原生 select 疊在上面負責開選單
export const accountPick = style({
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    maxWidth: '100%',
    minWidth: 0,
    padding: '1px 5px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    cursor: 'pointer',
    selectors: {
        '&:focus-within': { outline: `2px solid ${vars.color.accent}`, outlineOffset: 1 },
    },
    // 帳戶標籤長短（跟隨 ****02）不把齒輪擠到下一列：寬度由這格吸收
    '@container': {
        [NARROW]: { flex: '1 1 0' },
    },
});

export const accountText = style({
    minWidth: 0,
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

export const accountSelect = style({
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    opacity: 0,
    cursor: 'pointer',
    // 選單項目沿用系統字級，戶名不被截
    fontSize: '0.8rem',
});

// 窄面板時「啟用閃電下單／跟隨／置中」換到第二列，帳戶與數量同一列
export const rowBreak = style({
    display: 'none',
    '@container': {
        [NARROW]: { display: 'block', flexBasis: '100%', height: 0 },
    },
});

// wraps so an 8-strip tile (~240px wide) still shows every control
export const controls = style({
    // the settings popover spans this row (see OrderSettingsButton align='panel')
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space.xs,
    padding: `4px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const qtyInput = style({
    width: '2.8rem',
    fontFamily: vars.font.mono,
    fontSize: '0.78rem',
    fontWeight: 600,
    textAlign: 'center',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '2px 4px',
    outline: 'none',
    ':focus': { borderColor: vars.color.accent },
});

export const stepBtn = style({
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    width: '1.3rem',
    height: '1.3rem',
    lineHeight: 1,
    cursor: 'pointer',
    color: vars.color.mutedForeground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: 0,
    ':hover': { color: vars.color.foreground },
});

const armBase = style({
    flex: 1,
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    fontWeight: 700,
    padding: '3px 0',
    cursor: 'pointer',
    borderRadius: vars.radius.sm,
    border: '1px solid',
    transition: 'all 0.12s',
    whiteSpace: 'nowrap',
});

export const armBtn = styleVariants({
    off: [
        armBase,
        {
            color: vars.color.mutedForeground,
            borderColor: vars.color.border,
            background: vars.color.inset,
        },
    ],
    on: [
        armBase,
        {
            color: vars.color.warningSolidForeground,
            borderColor: vars.color.warning,
            background: vars.color.warning,
            animation: 'pulse-glow 1.4s infinite',
        },
    ],
});

const smallToggle = style({
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    borderRadius: vars.radius.sm,
    padding: '2px 8px',
    cursor: 'pointer',
    border: '1px solid',
    whiteSpace: 'nowrap',
});

export const followBtn = styleVariants({
    on: [
        smallToggle,
        {
            color: vars.color.accent,
            borderColor: vars.color.accent,
            background: vars.color.accentDim,
            fontWeight: 600,
        },
    ],
    off: [
        smallToggle,
        {
            color: vars.color.mutedForeground,
            borderColor: vars.color.border,
            background: 'transparent',
            ':hover': { color: vars.color.foreground },
        },
    ],
});

export const qtyUnit = style({
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
});

export const oddBanner = style({
    padding: `2px ${vars.space.sm}`,
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    color: vars.color.warningForeground,
    background: vars.color.warningBg,
    borderBottom: `1px solid ${vars.color.border}`,
    lineHeight: 1.35,
    flexShrink: 0,
});

export const oddMatchTime = style({
    fontFamily: vars.font.mono,
    whiteSpace: 'nowrap',
});

export const recenterBtn = style({
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '2px 8px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { color: vars.color.foreground },
});

// ---- action bar (market orders / flatten / cancel-all) ----

export const actionBar = style({
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) auto',
    alignItems: 'center',
    gap: vars.space.xs,
    padding: `3px ${vars.space.sm}`,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    '@container': {
        [NARROW]: { gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' },
    },
});

// 平倉／全刪／停損停利：不換行，空間不夠時只有停損停利文字截斷
export const actionSecondary = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    minWidth: 0,
    '@container': {
        [NARROW]: { gridColumn: '1 / -1' },
    },
});

const mktBase = style({
    flex: 1,
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    fontWeight: 700,
    padding: '3px 0',
    cursor: 'pointer',
    borderRadius: vars.radius.sm,
    border: '1px solid',
    transition: 'all 0.12s',
    // 按鈕內不換行：長標籤（範圍市價融資買）在按鈕內截斷，全文在 title
    minWidth: 0,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

export const mktBtn = styleVariants({
    buy: [
        mktBase,
        {
            color: vars.color.up,
            borderColor: vars.color.up,
            background: vars.color.upDim,
        },
    ],
    sell: [
        mktBase,
        {
            color: vars.color.down,
            borderColor: vars.color.down,
            background: vars.color.downDim,
        },
    ],
});

export const flatBtn = style([
    mktBase,
    {
        flex: '0 0 auto',
        padding: '3px 10px',
        color: vars.color.warning,
        borderColor: vars.color.warning,
        background: tint('warning', 0.08),
        // 跟全刪一樣：停用時看起來不能按
        ':disabled': {
            opacity: 0.4,
            cursor: 'not-allowed',
            borderColor: vars.color.border,
            background: vars.color.inset,
        },
    },
]);

export const cancelAllBtn = style([
    mktBase,
    {
        flex: '0 0 auto',
        padding: '3px 10px',
        color: vars.color.danger,
        borderColor: vars.color.border,
        background: vars.color.inset,
        ':hover': { borderColor: vars.color.danger },
        ':disabled': {
            opacity: 0.4,
            cursor: 'not-allowed',
            borderColor: vars.color.border,
        },
    },
]);

// ---- position bar ----

export const posBar = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    padding: `2px ${vars.space.sm}`,
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.mutedForeground,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const posLong = style({ color: vars.color.up, fontWeight: 600 });
export const posShort = style({ color: vars.color.down, fontWeight: 600 });
export const posMixed = style({
    padding: '0 4px',
    border: `1px solid ${vars.color.border}`,
    borderRadius: 3,
    cursor: 'help',
});

// ---- ladder ----

export const headRow = style({
    display: 'grid',
    gridTemplateColumns: COLS,
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 600,
    color: vars.color.mutedForeground,
    textAlign: 'center',
    padding: '3px 0',
    borderBottom: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
    flexShrink: 0,
});

// 表頭不換行；放不下的字截掉（全文在 title），不擠到隔壁欄（#402）
globalStyle(`${headRow} > *`, { whiteSpace: 'nowrap', overflow: 'hidden', minWidth: 0 });

// fixed window — no native scrolling; the wheel shifts the anchor in ticks
export const ladderBody = style({
    flex: 1,
    minHeight: 0,
    position: 'relative',
    overflow: 'hidden',
    fontFamily: vars.font.mono,
    fontSize: '0.72rem',
    fontVariantNumeric: 'tabular-nums',
});

export const waiting = style({
    padding: vars.space.md,
    fontSize: '0.68rem',
    color: vars.color.mutedForeground,
    textAlign: 'center',
});

const rowBase = style({
    display: 'grid',
    gridTemplateColumns: COLS,
    height: '22px',
    alignItems: 'stretch',
    borderBottom: `1px solid ${vars.color.border}`,
});

export const row = styleVariants({
    normal: [rowBase],
    last: [
        rowBase,
        {
            background: vars.color.accentDim,
        },
    ],
});

const cellBase = style({
    display: 'flex',
    alignItems: 'center',
    position: 'relative',
    overflow: 'hidden',
    // 梯子格子一律不換行（#402：零股「1.3萬」在窄面板折成兩行）
    whiteSpace: 'nowrap',
});

export const chipCell = style([
    cellBase,
    {
        justifyContent: 'center',
        gap: '2px',
    },
]);

const chipBase = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontWeight: 700,
    lineHeight: 1,
    minWidth: '1.7rem',
    padding: '2px 3px',
    cursor: 'pointer',
    borderRadius: vars.radius.sm,
    border: '1px solid',
    transition: 'all 0.1s',
});

export const orderChip = styleVariants({
    buy: [
        chipBase,
        {
            color: vars.color.up,
            borderColor: vars.color.up,
            background: vars.color.upDim,
            ':hover': { color: vars.color.upForeground, background: vars.color.upSolid, borderColor: vars.color.upSolid },
        },
    ],
    sell: [
        chipBase,
        {
            color: vars.color.down,
            borderColor: vars.color.down,
            background: vars.color.downDim,
            ':hover': { color: vars.color.downForeground, background: vars.color.downSolid, borderColor: vars.color.downSolid },
        },
    ],
});

// solid badge = today's filled quantity at this price (not clickable),
// in contrast to the outlined working-order chip
const fillBase = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontWeight: 700,
    lineHeight: 1,
    minWidth: '1.4rem',
    padding: '3px 3px',
    textAlign: 'center',
    borderRadius: vars.radius.sm,
    cursor: 'default',
});

export const fillBadge = styleVariants({
    buy: [fillBase, { background: vars.color.upSolid, color: vars.color.upForeground, opacity: 0.85 }],
    sell: [fillBase, { background: vars.color.downSolid, color: vars.color.downForeground, opacity: 0.85 }],
});

export const buyCell = style([
    cellBase,
    {
        justifyContent: 'flex-end',
        paddingRight: '8px',
        cursor: 'pointer',
        color: vars.color.up,
        selectors: {
            '&:hover': { background: vars.color.upDim },
        },
    },
]);

export const sellCell = style([
    cellBase,
    {
        justifyContent: 'flex-start',
        paddingLeft: '8px',
        cursor: 'pointer',
        color: vars.color.down,
        selectors: {
            '&:hover': { background: vars.color.downDim },
        },
    },
]);

export const disabledCell = style({
    cursor: 'not-allowed',
    opacity: 0.55,
});

// 交易所規則不收（外國標的權證市價）：跟「尚未啟用」的淡色區分開 — 虛線框、刪除線、鎖頭
export const ruleLocked = style({
    cursor: 'not-allowed',
    opacity: 0.5,
    borderStyle: 'dashed',
    textDecoration: 'line-through',
});

export const ruleLockIcon = style({
    verticalAlign: '-1px',
    marginRight: 3,
});

export const priceCell = style([
    cellBase,
    {
        justifyContent: 'center',
        // 放不下時靠左（safe），價格不從兩邊被切。放在 @supports 裡：同一條規則寫兩個值時壓縮會
        // 只留後面那個，不認得 safe 的舊 WebView 就連置中都沒有
        '@supports': { '(justify-content: safe center)': { justifyContent: 'safe center' } },
        gap: '4px',
        fontWeight: 600,
        borderLeft: `1px solid ${vars.color.border}`,
        borderRight: `1px solid ${vars.color.border}`,
    },
]);

// limit-up/down rows: price cell filled solid in the limit color
export const bandUp = style({
    background: vars.color.upSolid,
    color: vars.color.upForeground,
    fontWeight: 700,
});
export const bandDown = style({
    background: vars.color.downSolid,
    color: vars.color.downForeground,
    fontWeight: 700,
});

// average-cost marker on the price cell
export const avgMark = style({
    boxShadow: `inset 3px 0 0 ${vars.color.warning}`,
});

// 價格一律完整：不縮
export const priceText = style({ flexShrink: 0 });

// inherits the cell color so it stays readable on filled limit rows
// 放不下時先縮這個並省略（×1,2…），價格不會被擠掉；台股梯子 ≤339px 整個不顯示（見 cols5 下方）
export const lastVol = style({
    fontSize: '0.58rem',
    fontWeight: 400,
    color: 'inherit',
    opacity: 0.75,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});

const volBarBase = style({
    position: 'absolute',
    top: '3px',
    bottom: '3px',
    zIndex: 0,
    borderRadius: '2px',
    background: 'currentcolor',
    opacity: 0.18,
});

export const volBarBid = style([volBarBase, { right: 0 }]);
export const volBarAsk = style([volBarBase, { left: 0 }]);

export const cellText = style({
    position: 'relative',
    zIndex: 1,
});

// 漲停價上面／跌停價下面的「市價」列：量只顯示、不能點（沒有游標手指與底色變化）
export const mktVol = styleVariants({
    buy: [cellBase, { justifyContent: 'flex-end', paddingRight: vars.space[4], color: vars.color.up, cursor: 'default' }],
    sell: [cellBase, { justifyContent: 'flex-start', paddingLeft: vars.space[4], color: vars.color.down, cursor: 'default' }],
});
// 「市價」兩字用同側顏色（買紅賣綠，同五檔的市價列），不用灰字
const mktPriceBase = style({ fontSize: vars.fontSize[2], cursor: 'default' });
export const mktPrice = styleVariants({
    buy: [mktPriceBase, { color: vars.color.up }],
    sell: [mktPriceBase, { color: vars.color.down }],
});
// 市價列不在畫面上時，提示列寫「市價買／市價賣 N」
// 和鎖漲停標示擠在同一行時讓的是量：數字照量欄的寫法縮（萬、…），不切位數
const mktNoteBase = style({ display: 'inline-flex', alignItems: 'baseline', minWidth: 0 });
export const mktNote = styleVariants({
    buy: [mktNoteBase, { color: vars.color.up }],
    sell: [mktNoteBase, { color: vars.color.down }],
});

// floating "back to last price" pill when price leaves the window
const jumpBase = style({
    position: 'absolute',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 5,
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    fontWeight: 600,
    padding: '3px 12px',
    cursor: 'pointer',
    borderRadius: '999px',
    color: vars.color.accent,
    border: `1px solid ${vars.color.accent}`,
    background: vars.color.panelRaised,
    boxShadow: vars.shadow.popover,
    whiteSpace: 'nowrap',
});

export const jumpBtn = styleVariants({
    top: [jumpBase, { top: '6px' }],
    bottom: [jumpBase, { bottom: '6px' }],
});

/** 梯子下方的提示列（快照一檔／等待零股行情／另有…委託）：沒有提示也保留，固定
 * 高度、單行，內容變化不影響梯子列數 */
export const totalsRow = style({
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: vars.space.sm,
    height: 16,
    boxSizing: 'border-box',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    padding: `0 ${vars.space.sm}`,
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontVariantNumeric: 'tabular-nums',
    borderTop: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});
globalStyle(`${totalsRow} > span`, { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 });

export const hint = style({
    padding: `2px ${vars.space.sm}`,
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    borderTop: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    textAlign: 'center',
});

// ---- 信用條件（整股：現股／融資／融券＋現股當沖先賣）----

const amberDim = tint('warning', 0.08);

// 數量旁的「張·融資」按鈕：單位＋信用條件的快速下拉
// static: the menu is placed against the controls row (position: relative),
// so it never hangs off a narrow panel
export const unitAnchor = style({
    position: 'static',
    display: 'inline-flex',
});

const unitBtnBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    color: vars.color.mutedForeground,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '1px 4px',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    ':hover': { color: vars.color.foreground },
});

export const unitBtn = styleVariants({
    closed: [unitBtnBase],
    open: [unitBtnBase, { color: vars.color.foreground, borderColor: vars.color.accent }],
});

export const unitCredit = style({
    color: vars.color.warning,
    fontWeight: 700,
});

export const menuBackdrop = style({
    position: 'fixed',
    inset: 0,
    zIndex: 40,
});

export const unitMenu = style({
    position: 'absolute',
    top: 'calc(100% + 4px)',
    right: '6px',
    zIndex: 41,
    width: '11.5rem',
    maxWidth: 'calc(100% - 12px)',
    display: 'flex',
    flexDirection: 'column',
    padding: '4px',
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    color: vars.color.foreground,
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
});

const menuItemBase = style({
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    padding: '4px 6px',
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    textAlign: 'left',
    color: vars.color.foreground,
    background: 'transparent',
    border: 'none',
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    ':hover': { background: vars.color.muted },
    ':disabled': { opacity: 0.45, cursor: 'not-allowed', background: 'transparent' },
});

export const menuItem = styleVariants({
    off: [menuItemBase],
    on: [menuItemBase, { color: vars.color.warning, fontWeight: 600 }],
});

export const menuDesc = style({
    marginLeft: 'auto',
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    fontWeight: 400,
});

export const menuSep = style({
    height: 1,
    margin: '3px 2px',
    background: vars.color.border,
});

export const menuNote = style({
    padding: '3px 6px',
    fontSize: '0.6rem',
    lineHeight: 1.35,
    color: vars.color.mutedForeground,
});

// 商品列的琥珀色小標籤（現股不顯示）；不能用時變紅並劃掉
const creditTagBase = style({
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    fontWeight: 700,
    padding: '0 5px',
    borderRadius: 3,
    border: '1px solid',
    whiteSpace: 'nowrap',
    flexShrink: 0,
});

export const creditTag = styleVariants({
    ok: [creditTagBase, { color: vars.color.warningForeground, borderColor: vars.color.warning, background: vars.color.warningBg }],
    bad: [creditTagBase, { color: vars.color.danger, borderColor: vars.color.danger, textDecoration: 'line-through' }],
});

const creditBannerBase = style({
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    padding: `2px ${vars.space.sm}`,
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    lineHeight: 1.35,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const creditBanner = styleVariants({
    ok: [creditBannerBase, { color: vars.color.warningForeground, background: vars.color.warningBg }],
    bad: [creditBannerBase, { color: vars.color.danger, background: tint('danger', 0.08) }],
});

// 這個信用條件不能送的那一邊：整欄變淡
export const blockedSide = style({
    opacity: 0.3,
});

// 快速下拉裡的分段列（效期／倉別／市價鈕）
export const menuSegRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: 3,
    padding: '3px 6px',
    flexWrap: 'wrap',
});

export const menuSegLabel = style({
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    minWidth: '2.6rem',
});

const menuSegBase = style({
    fontFamily: vars.font.body,
    fontSize: '0.64rem',
    padding: '1px 6px',
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: 'transparent',
    color: vars.color.foreground,
    cursor: 'pointer',
    ':disabled': { opacity: 0.4, cursor: 'not-allowed' },
});

export const menuSegBtn = styleVariants({
    off: [menuSegBase, { ':hover': { background: vars.color.muted } }],
    on: [menuSegBase, { color: vars.color.warning, borderColor: vars.color.warning, background: tint('warning', 0.08), fontWeight: 600 }],
});

// 自動停損停利的單位（檔／%）、試算方向（買進／賣出）：一個框裡兩格，選中的那格有底色。
// 不用琥珀色框：那是「套用」這種主要動作的顏色，單位不該比它搶眼
const protectUnitBase = style({
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    lineHeight: 1.5,
    padding: '0 5px',
    border: 'none',
    borderRadius: vars.radius.sm,
    background: 'transparent',
    cursor: 'pointer',
    ':disabled': { opacity: 0.5, cursor: 'default' },
});
export const protectUnit = styleVariants({
    off: [protectUnitBase, { color: vars.color.mutedForeground, selectors: { '&:hover:not(:disabled)': { color: vars.color.foreground } } }],
    on: [protectUnitBase, { color: vars.color.foreground, background: vars.color.borderBright, fontWeight: 700 }],
});

// 商品列最左邊的種類標籤：「整股｜張」「零股｜股」「股期｜口」
export const kindTag = style({
    display: 'inline-flex',
    alignSelf: 'center',
    flexShrink: 0,
    fontFamily: vars.font.body,
    fontSize: '0.58rem',
    lineHeight: 1.5,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: 3,
    overflow: 'hidden',
    whiteSpace: 'nowrap',
});
globalStyle(`${kindTag} > b`, { padding: '0 4px', fontWeight: 700, color: vars.color.foreground, background: vars.color.muted });
globalStyle(`${kindTag} > i`, { padding: '0 4px', fontStyle: 'normal', color: vars.color.mutedForeground });

// 價差對照列（零股：整零差；個股期：期現差＋1口=N張）
export const refRow = style({
    display: 'flex',
    alignItems: 'baseline',
    columnGap: vars.space.sm,
    padding: `1px ${vars.space.sm}`,
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
});
export const refKey = style({ flexShrink: 0 });
globalStyle(`${refKey} > b`, { fontFamily: vars.font.mono, fontWeight: 600, color: vars.color.foreground });
// 差價是這一列唯一可以截斷的欄位，其他欄位的位置不受它的長度影響
export const refDiff = style({ flexShrink: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' });
export const refPct = style({
    '@container': { [TIGHT]: { display: 'none' } },
});
// 1口=N張固定靠右
export const refLots = style({ marginLeft: 'auto' });
export const refUp = style({});
export const refDown = style({});
globalStyle(`${refKey} > b${refUp}`, { color: vars.color.up });
globalStyle(`${refKey} > b${refDown}`, { color: vars.color.down });

// 個股期月份選擇（透明原生 select 疊在標籤上）
export const monthPick = style({
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 2,
    flexShrink: 0,
    padding: '0 5px',
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    fontWeight: 600,
    color: vars.color.accent,
    background: vars.color.accentDim,
    borderRadius: 3,
    cursor: 'pointer',
});
export const monthSelect = style({ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer', width: '100%' });
export const expiryTag = style({
    alignSelf: 'center',
    flexShrink: 0,
    fontFamily: vars.font.body,
    fontSize: '0.58rem',
    fontWeight: 700,
    padding: '0 4px',
    borderRadius: 3,
    color: vars.color.danger,
    border: `1px solid ${vars.color.danger}`,
});

// ---- #216 觸價模式與梯形上的觸價單／停損停利 ----

// 標在買量／賣量格的外側邊緣（買：左、賣：右），不新增欄位
const markSlot = style({
    position: 'absolute',
    top: 2,
    bottom: 2,
    zIndex: 2,
    display: 'flex',
    alignItems: 'stretch',
    gap: 2,
});
export const markSlotInline = style({
    display: 'flex',
    alignItems: 'stretch',
    justifyContent: 'center',
    gap: 2,
    height: '100%',
    padding: '2px 0',
    position: 'relative',
    zIndex: 2,
});
export const markSlotSide = styleVariants({
    buy: [markSlot, { left: 2 }],
    sell: [markSlot, { right: 2 }],
});

const markBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    fontFamily: vars.font.mono,
    fontSize: '0.6rem',
    fontWeight: 700,
    lineHeight: 1,
    padding: '0 3px',
    minWidth: '1.6rem',
    justifyContent: 'center',
    borderRadius: vars.radius.sm,
    border: '1px solid',
    whiteSpace: 'nowrap',
    userSelect: 'none',
    touchAction: 'none',
});

export const mark = styleVariants({
    triggerBuy: [markBase, { color: vars.color.up, borderColor: vars.color.up, borderStyle: 'dashed', background: vars.color.panel, cursor: 'grab' }],
    triggerSell: [markBase, { color: vars.color.down, borderColor: vars.color.down, borderStyle: 'dashed', background: vars.color.panel, cursor: 'grab' }],
    stop: [markBase, { color: vars.color.warning, borderColor: vars.color.warning, background: amberDim, cursor: 'help' }],
    take: [markBase, { color: vars.color.up, borderColor: vars.color.up, background: vars.color.upDim, cursor: 'help' }],
});

export const markLocked = style({ cursor: 'help' });
export const markPaused = style({ opacity: 0.45 });
export const markPending = style({ background: amberDim, borderColor: vars.color.warning, color: vars.color.warning });
export const markDragging = style({ opacity: 0.35 });

// 拖曳中的目標列
export const dropRow = styleVariants({
    ok: { outline: `1px dashed ${vars.color.warning}`, outlineOffset: -1, background: amberDim },
    bad: { outline: `1px dashed ${vars.color.danger}`, outlineOffset: -1 },
});

// ---- #216 自動停損停利 ----

export const protectAnchor = style({
    position: 'relative',
    flexShrink: 0,
    borderBottom: `1px solid ${vars.color.border}`,
});

const protectBase = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 5,
    rowGap: 0,
    width: '100%',
    padding: `2px ${vars.space.sm}`,
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    lineHeight: 1.35,
    textAlign: 'left',
    border: 'none',
    cursor: 'pointer',
    minWidth: 0,
});

export const protectStrip = styleVariants({
    off: [protectBase, { color: vars.color.mutedForeground, background: 'transparent', ':hover': { color: vars.color.foreground } }],
    on: [protectBase, { color: vars.color.accent, background: vars.color.accentDim }],
    bad: [protectBase, { color: vars.color.danger, background: tint('danger', 0.08) }],
});

export const protectLabel = style({ fontWeight: 700, whiteSpace: 'nowrap' });
export const protectValue = style({ fontFamily: vars.font.mono, whiteSpace: 'nowrap' });
export const protectMeta = style({ color: vars.color.mutedForeground, whiteSpace: 'nowrap' });
export const protectWarn = style({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 });
export const protectChevron = style({ marginLeft: 'auto', flexShrink: 0 });

export const protectMenu = style({
    position: 'absolute',
    top: 'calc(100% + 2px)',
    left: 6,
    right: 6,
    zIndex: 41,
    maxWidth: '20rem',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    padding: 6,
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    color: vars.color.foreground,
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
});

export const protectHead = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontWeight: 700,
    padding: '2px 4px 4px',
    borderBottom: `1px solid ${vars.color.border}`,
});

// 停損、停利、移動停損每格一行：｜勾選＋名稱｜輸入框｜檔｜%｜市價出場｜；移動停損標題一行、底下兩行，輸入框對齊、不折行
export const protectGrid = style({
    display: 'grid',
    gridTemplateColumns: 'max-content max-content max-content minmax(0, 1fr)',
    alignItems: 'center',
    gap: '4px 4px',
    padding: '2px 4px',
    whiteSpace: 'nowrap',
    // 窄面板：欄距少 1px，最右邊的「≈0.008%」才放得下
    '@container': { [`${flashContainer} (max-width: 285px)`]: { columnGap: 3 } },
});
// 移動停損底下兩行的說明字：靠右貼著輸入框
export const protectLead = style({ textAlign: 'right', color: vars.color.mutedForeground });
export const protectFullRow = style({ gridColumn: '1 / -1' });
// 窄面板放不下整句：「啟動時機：獲利達」收成「啟動：獲利」、「從最高獲利價回吐」收成「獲利回吐」（買賣都對）
export const protectLeadExtra = style({ '@container': { [`${flashContainer} (max-width: 285px)`]: { display: 'none' } } });
// 沒有勾選框的那一列（停損一定有）：留勾選框的寬度＋間距（同 protectCheck），三個名稱對齊
export const protectNoCheck = style({ paddingLeft: `calc(${vars.fontSize[4]} + ${vars.space[2]})` });

// 每一列最後的小字（用 % 時大約幾檔）、標題旁的「觸發後以市價出場」
export const protectHint = style({ display: 'inline-block', fontSize: '0.6rem', fontWeight: 400, color: vars.color.mutedForeground });
// 每一列最後的換算（≈230 檔、≈0.02%）：比標題旁的小字再小一號；放不下就換行，不要被切掉變成錯的數字
export const protectRowHint = style([protectHint, { fontSize: '0.54rem', whiteSpace: 'normal', lineHeight: 1.15 }]);
// 說明：左邊標籤（一般字色）、右邊一句（淡色），兩欄對齊
export const protectNoteGrid = style({ display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: '2px 8px', marginTop: 3 });
export const protectNoteLabel = style({ color: vars.color.foreground });
// 黃色的字在淺色主題對比不夠：提醒的字用一般顏色、只有圖示上色；到 0 以下（擋單）整行紅
export const protectNotice = styleVariants({
    warn: { padding: '1px 4px', fontSize: '0.6rem', lineHeight: 1.35, color: vars.color.foreground },
    bad: { padding: '1px 4px', fontSize: '0.6rem', lineHeight: 1.35, color: vars.color.danger },
});
export const protectNoticeIcon = styleVariants({ warn: { color: vars.color.warning }, bad: {} });
// 按鈕列左邊的提示（套用後解除點價即下單）
export const protectActionsNote = style({ marginRight: 'auto', alignSelf: 'center', fontSize: '0.6rem', lineHeight: 1.3, color: vars.color.mutedForeground });

// 「檔｜%」兩個按鈕黏在一起，不會一個在行尾、一個掉到下一行
export const protectUnitGroup = style({
    justifySelf: 'start',
    display: 'inline-flex',
    flexShrink: 0,
    whiteSpace: 'nowrap',
    padding: 1,
    gap: 1,
    borderRadius: vars.radius.sm,
    border: `1px solid ${vars.color.border}`,
    background: vars.color.inset,
});

// 勾選框用 controls.css.ts 的 checkbox（寬 fontSize[4]）：框＋間距＝停損那一列的縮排（protectNoCheck），三個名稱對齊
export const protectCheck = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    cursor: 'pointer',
});

export const protectInput = style({
    width: '2.6rem',
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    textAlign: 'center',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '1px 3px',
    outline: 'none',
    ':focus': { borderColor: vars.color.accent },
    ':disabled': { opacity: 0.4 },
});

// 照現價檢查有問題的那一格：黃＝超出漲跌停（不會觸發），紅＝到 0 以下（等於沒有設）。
// 放在 protectInput 後面才蓋得過它；正在輸入那一格也看得到顏色，另加一圈看出焦點在哪
export const protectInputFlag = styleVariants({
    warn: { borderColor: vars.color.warning, background: tint('warning', 0.12), ':focus': { borderColor: vars.color.warning, boxShadow: `0 0 0 1px ${vars.color.accent}` } },
    bad: { borderColor: vars.color.danger, background: tint('danger', 0.12), ':focus': { borderColor: vars.color.danger, boxShadow: `0 0 0 1px ${vars.color.accent}` } },
});

export const protectError = style({
    padding: '2px 4px',
    fontSize: '0.62rem',
    color: vars.color.danger,
});

export const protectActions = style({
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 4,
    padding: '4px 4px 0',
});

// #216 觸價欄：琥珀色虛線框、hover 顯示「觸≥／觸≤」預覽，跟限價的買量／賣量格分開
export const cols7 = style({ gridTemplateColumns: COLS7, selectors: { [`${longPrice} &`]: { gridTemplateColumns: COLS7_LONG } } });
// narrower cells in the 7-column ladder: volumes keep their digits
globalStyle(`${cols7} [data-side='buy']`, { paddingRight: 4 });
globalStyle(`${cols7} [data-side='sell']`, { paddingLeft: 4 });
globalStyle(`${cols7} [data-mkt='buy']`, { paddingRight: 4 });
globalStyle(`${cols7} [data-mkt='sell']`, { paddingLeft: 4 });
globalStyle(`${cols7} > span, ${cols7} > button`, { whiteSpace: 'nowrap', overflow: 'hidden' });
/** 五欄（Alt＋點，或面板太窄收起觸價欄＝triggersCollapsed）：梯子、市價列、表頭、合計共用 */
export const cols5 = style({
    gridTemplateColumns: COLS,
    selectors: { [COLLAPSE]: { gridTemplateColumns: COLS5_NARROW }, [COLLAPSE_LONG]: { gridTemplateColumns: COLS5_NARROW_LONG } },
});
// 窄欄時量欄內距同七欄的 4px，量多留一位數
globalStyle(`${triggersCollapsed} ${cols5} [data-side='buy'], ${triggersCollapsed} ${cols5} [data-mkt='buy']`, { paddingRight: 4 });
globalStyle(`${triggersCollapsed} ${cols5} [data-side='sell'], ${triggersCollapsed} ${cols5} [data-mkt='sell']`, { paddingLeft: 4 });
// ≤339px 價格欄不顯示最後一筆的量，價格一律完整（美股梯子的價格欄較寬，照舊）
globalStyle(`${cols7} ${lastVol}, ${cols5} ${lastVol}`, { '@container': { [SHORT]: { display: 'none' } } });

export const trigCell = style([
    cellBase,
    {
        justifyContent: 'center',
        cursor: 'pointer',
        background: amberDim,
        borderLeft: `1px dashed ${vars.color.border}`,
        borderRight: `1px dashed ${vars.color.border}`,
        selectors: {
            '&:hover': { outline: `1px dashed ${vars.color.warning}`, outlineOffset: -2 },
            '&:hover:empty::after': {
                content: 'attr(data-preview)',
                fontFamily: vars.font.body,
                fontSize: '0.58rem',
                fontWeight: 700,
                color: vars.color.warning,
            },
        },
    },
]);

export const headTrigger = style({
    color: vars.color.warning,
    fontWeight: 700,
});

const headPriceBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 600,
    padding: 0,
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
});
export const headPrice = styleVariants({
    on: [headPriceBase, { color: vars.color.accent }],
    off: [headPriceBase, { color: vars.color.mutedForeground, ':hover': { color: vars.color.foreground } }],
});

// ≤339px 表頭改一個字：觸 單 量 價 量 單 觸；買方紅、賣方綠，價格照原色（全名在 tooltip）
export const headWide = style({ '@container': { [SHORT]: { display: 'none' } } });
const headShortBase = style({ display: 'none', '@container': { [SHORT]: { display: 'inline' } } });
export const headShort = styleVariants({
    buy: [headShortBase, { color: vars.color.up }],
    sell: [headShortBase, { color: vars.color.down }],
    price: [headShortBase],
});

const gearBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '1.5rem',
    height: '1.3rem',
    padding: 0,
    color: vars.color.mutedForeground,
    background: 'transparent',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
});
export const gearBtn = styleVariants({
    closed: [gearBase],
    open: [gearBase, { color: vars.color.foreground, borderColor: vars.color.accent }],
});

// 動作列裡的停損停利狀態小標（開／關＋保護中 N）
const protectChipBase = style({
    flex: '0 1 auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    padding: '3px 6px',
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    fontWeight: 700,
    whiteSpace: 'nowrap',
    borderRadius: vars.radius.sm,
    border: '1px solid',
    cursor: 'pointer',
    minWidth: 0,
    maxWidth: '100%',
});
export const protectChipText = style({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' });
export const protectChip = styleVariants({
    off: [protectChipBase, { color: vars.color.mutedForeground, borderColor: vars.color.border, background: 'transparent' }],
    on: [protectChipBase, { color: vars.color.accent, borderColor: vars.color.accent, background: vars.color.accentDim }],
    bad: [protectChipBase, { color: vars.color.danger, borderColor: vars.color.danger, background: tint('danger', 0.08) }],
});
export const protectChipAnchor = style({ position: 'static', display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, marginLeft: 'auto' });

// several marks in one 觸價 cell: no minimum width, tight padding
export const markCrowded = style({ gap: 1 });
globalStyle(`${markCrowded} > *`, { minWidth: 0, padding: '0 2px' });

// ---- 梯子底部合計列（對齊梯子的欄）----
// 觸買｜買單＝我的買委託（成交）｜買量＝五檔買量合計｜價格＝現沖先賣回補狀態｜
// 賣量＝五檔賣量合計｜賣單＝我的賣委託（成交）｜觸賣。欄寬與梯子共用 cols7／cols5
// （含收起觸價欄時的窄欄寬），不另外估。不寫「買／賣」字樣，靠欄位與紅綠色。
// 五檔量合計由 FitVol 挑放得下的寫法（完整 → 萬 → …），完整數字在 tooltip。
// 我的委託兩行：委託量在上、(成交量) 小字在下；收起觸價欄時收掉成交量（在 tooltip）。
// 回補狀態：圖示＋短字（待補 N／補齊／待確認）；收起觸價欄時只留圖示＋待補數量。
export const totGrid = style({
    display: 'grid',
    alignItems: 'stretch',
    // 固定高度（不用 minHeight）：內容變化不改變梯子列數
    height: 20,
    boxSizing: 'border-box',
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontVariantNumeric: 'tabular-nums',
    borderTop: `1px solid ${vars.color.border}`,
    background: vars.color.panel,
    flexShrink: 0,
});
/** 有「我的委託合計」時兩行高 */
export const totGridTall = style({ height: 28 });
const totCell = style({ display: 'flex', alignItems: 'center', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' });
export const totEmpty = totCell;
export const totVol = styleVariants({
    // 對齊買量／賣量格的文字位置（同 buyCell／sellCell 的內距；七欄時同 cols7 的 4px）
    bid: [totCell, { justifyContent: 'flex-end', paddingRight: 8, paddingLeft: 2, color: vars.color.up }],
    ask: [totCell, { justifyContent: 'flex-start', paddingLeft: 8, paddingRight: 2, color: vars.color.down }],
});
globalStyle(`${cols7} > ${totVol.bid}`, { paddingRight: 4 });
globalStyle(`${cols7} > ${totVol.ask}`, { paddingLeft: 4 });
globalStyle(`${triggersCollapsed} ${cols5} > ${totVol.bid}`, { paddingRight: 4 });
globalStyle(`${triggersCollapsed} ${cols5} > ${totVol.ask}`, { paddingLeft: 4 });
const totMineBase = style([totCell, {
    flexDirection: 'column',
    justifyContent: 'center',
    lineHeight: 1.05,
    fontWeight: 700,
}]);
export const totMine = styleVariants({
    buy: [totMineBase, { color: vars.color.up }],
    sell: [totMineBase, { color: vars.color.down }],
    none: [totMineBase, { color: vars.color.mutedForeground, fontWeight: 400 }],
});
export const totMineFill = style({
    fontSize: '0.54rem',
    fontWeight: 500,
    color: vars.color.foreground,
    opacity: 0.8,
    selectors: { [COLLAPSE]: { display: 'none' } },
});
const totCoverBase = style([totCell, {
    justifyContent: 'center',
    gap: 2,
    fontWeight: 700,
    borderLeft: `1px solid ${vars.color.border}`,
    borderRight: `1px solid ${vars.color.border}`,
}]);
export const totCover = styleVariants({
    // 待回補是提醒不是錯誤：amber；錯誤才用 danger
    open: [totCoverBase, { color: vars.color.warning }],
    done: [totCoverBase, { color: vars.color.mutedForeground, fontWeight: 500 }],
    unknown: [totCoverBase, { color: vars.color.mutedForeground, fontWeight: 500, cursor: 'help' }],
    none: [totCoverBase],
});
export const totCoverLabel = style({
    fontFamily: vars.font.body,
    selectors: { [COLLAPSE]: { display: 'none' } },
});

// 買全刪／賣全刪：合計格本身是按鈕；不改對齊與高度，只加游標與 hover／focus
const totMineBtnBase = style({
    appearance: 'none',
    border: 'none',
    margin: 0,
    padding: 0,
    background: 'transparent',
    font: 'inherit',
    cursor: 'pointer',
    selectors: {
        '&[aria-disabled]': { cursor: 'not-allowed' },
        '&:focus-visible': { outline: `1px solid ${vars.color.accent}`, outlineOffset: -1 },
    },
});
export const totMineBtn = styleVariants({
    buy: [totMineBtnBase, { selectors: { '&:not([aria-disabled]):hover': { background: vars.color.upDim, boxShadow: `inset 0 0 0 1px ${vars.color.up}` } } }],
    sell: [totMineBtnBase, { selectors: { '&:not([aria-disabled]):hover': { background: vars.color.downDim, boxShadow: `inset 0 0 0 1px ${vars.color.down}` } } }],
});

// ---- #402 委託格：分段膠囊（設定「委託格」＝分段，且面板夠寬）----
// 每個價位的我的委託與底部合計列同一種寫法、只有一種排法（左右並排）：外側實心段＝
// 今日在這個價位的成交（不可點），內側外框段＝未成交（點＝刪這個價位這一邊）。
// 買在左欄成交段在左、賣在右欄成交段在右。放不下時不縮、不疊：面板寬度 < 330px
// 整個面板改用精簡顯示（flash-cells.ts 的 splitMinWidth：固定欄＋兩個量欄下限，依字級換算）。
// 分段時「我的委託」欄 3.5rem（字 0.58rem，兩段合計 8 個字：零股 9999｜9999），
// 從觸價欄（1.9→1.6rem）與兩個量欄借；量欄最少 VOL_MIN_REM（3.2rem，五位數量），
// 再窄就改精簡，不會擠到只剩幾 px。
// 合計列的我的委託格跨到外側的觸價欄（合計列那一格本來就空）：可放 12 個字（99.9萬｜99.9萬）。
const VOL_SPLIT = 'minmax(3.2rem, 1fr)'; // = flash-cells.ts VOL_MIN_REM
const COLS7_SPLIT = `1.6rem 3.5rem ${VOL_SPLIT} 3.9rem ${VOL_SPLIT} 3.5rem 1.6rem`;
// 五欄（Alt＋點）沒有觸價欄：我的委託欄直接 5.1rem，合計列不用跨欄
const COLS5_SPLIT = `5.1rem ${VOL_SPLIT} 4.8rem ${VOL_SPLIT} 5.1rem`;
export const colsSplit7 = style({ gridTemplateColumns: COLS7_SPLIT });
export const colsSplit5 = style({ gridTemplateColumns: COLS5_SPLIT });

export const split = style({
    display: 'inline-flex',
    alignItems: 'stretch',
    height: 15,
    margin: 0,
    padding: 0,
    border: 0,
    background: 'none',
    appearance: 'none',
    fontFamily: vars.font.mono,
    fontSize: '0.58rem',
    fontWeight: 700,
    lineHeight: 1,
    whiteSpace: 'nowrap',
    borderRadius: vars.radius.sm,
    position: 'relative',
});
const segBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '0 2px',
    margin: 0,
    border: '1px solid',
    font: 'inherit',
    appearance: 'none',
    whiteSpace: 'nowrap',
});
/** 已成交段：同 fillBadge 配色 */
export const segFill = styleVariants({
    buy: [segBase, { color: vars.color.upForeground, background: vars.color.upSolid, borderColor: vars.color.upSolid, cursor: 'default' }],
    sell: [segBase, { color: vars.color.downForeground, background: vars.color.downSolid, borderColor: vars.color.downSolid, cursor: 'default' }],
});
/** 未成交段：同 orderChip 配色與 hover */
export const segWork = styleVariants({
    buy: [segBase, { color: vars.color.up, background: vars.color.upDim, borderColor: vars.color.up, minWidth: '1rem' }],
    sell: [segBase, { color: vars.color.down, background: vars.color.downDim, borderColor: vars.color.down, minWidth: '1rem' }],
});
/** 未成交段可刪時是按鈕（只有這段能點；成交段點了不會刪單）：hover 與鍵盤焦點只在這段 */
export const segButton = style({
    cursor: 'pointer',
    selectors: { '&:focus-visible': { outline: `1px solid ${vars.color.accent}`, outlineOffset: 1, zIndex: 1 } },
});
/** 單獨一段（只有成交、或只有未成交）四角都圓 */
export const segAlone = style({ borderRadius: vars.radius.sm, minWidth: '1.2rem' });
export const segOuterL = style({ borderTopLeftRadius: vars.radius.sm, borderBottomLeftRadius: vars.radius.sm, borderRightWidth: 0 });
export const segOuterR = style({ borderTopRightRadius: vars.radius.sm, borderBottomRightRadius: vars.radius.sm, borderLeftWidth: 0 });
export const segInnerL = style({ borderTopLeftRadius: vars.radius.sm, borderBottomLeftRadius: vars.radius.sm });
export const segInnerR = style({ borderTopRightRadius: vars.radius.sm, borderBottomRightRadius: vars.radius.sm });
/** 同價位多筆委託：疊一層邊（兩種寫法共用） */
export const multiOrders = styleVariants({
    buy: { boxShadow: `2px -2px 0 -1px ${vars.color.panel}, 2px -2px 0 0 ${vars.color.up}` },
    sell: { boxShadow: `2px -2px 0 -1px ${vars.color.panel}, 2px -2px 0 0 ${vars.color.down}` },
});
/** 刪單送出中（兩種寫法共用）：狀態色固定，不隨漲跌配色 */
export const cancelPending = style({
    borderStyle: 'dashed',
    borderColor: vars.color.warning,
    color: vars.color.warning,
    background: amberDim,
    cursor: 'progress',
});
globalStyle(`${segButton}${segWork.buy}:not(${cancelPending}):hover`, { color: vars.color.upForeground, background: vars.color.upSolid, borderColor: vars.color.upSolid });
globalStyle(`${segButton}${segWork.sell}:not(${cancelPending}):hover`, { color: vars.color.downForeground, background: vars.color.downSolid, borderColor: vars.color.downSolid });
/** 精簡：收起觸價欄、五欄窄欄寬時字小一號、內距收窄，四位數放得進 */
export const chipFit = style({
    whiteSpace: 'nowrap',
    selectors: { [COLLAPSE]: { fontSize: '0.54rem', padding: '2px 1px', minWidth: '1.1rem' } },
});
/** 合計列：分段時一行高（同梯子列） */
export const totGridSplit = style({ height: 22 });
/** 合計列的我的委託格（七欄時跨到觸價欄）：分段膠囊置中 */
export const totSplitCell = style([totCell, { justifyContent: 'center' }]);
export const totSpan2 = style({ gridColumn: 'span 2' });
