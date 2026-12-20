import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { ROOT_PX, vars } from '../theme.css';
import { REDUCED_MOTION, TOUCH } from '../lib/breakpoints';
import { checkbox } from './controls.css';
import {
    resultActive, resultCodeWeight, resultDetailSize, resultTextSize, searchResults, searchSurface,
} from './search-surface.css';

const rem = (value: number) => `${value / ROOT_PX}rem`;
const { color, space, fontSize } = vars;
const border = `1px solid ${color.border}`;
const mono = { fontFamily: vars.font.mono, fontVariantNumeric: 'tabular-nums' };
const flex = { display: 'flex', alignItems: 'center' };
export const frame = style({ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 });
export const toolbar = style({
    ...flex, minWidth: 0, flex: 1, flexWrap: 'wrap', gap: space[2], textTransform: 'none', letterSpacing: 0,
});
export const picker = style({
    selectors: { '&&': { minWidth: 0, flex: '0 1 auto', marginRight: 'auto', maxWidth: `max(3rem, calc(100% - ${rem(84)}))`, justifyContent: 'flex-start', padding: 0, gap: space[2], fontSize: fontSize[3], fontWeight: 600 } },
});
// 特大字下不要讓檔數吃掉清單名稱。最窄時整個選擇器獨佔一行。
globalStyle(`${toolbar} ${picker}`, {
    '@container': { '(max-width: 10.5rem)': { flexBasis: '100%', maxWidth: '100%' } },
});
export const name = style({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
export const count = style({ ...mono, fontSize: fontSize[2], flex: 1, textAlign: 'left', whiteSpace: 'nowrap', color: color.mutedForeground });
export const setting = style({ ...flex, justifyContent: 'space-between', flexWrap: 'wrap', gap: space[3], minHeight: vars.controlHeight.lg,
    '@media': { [TOUCH]: { minHeight: '44px' } } });
export const checkLabel = style({ ...flex, gap: space[3], cursor: 'pointer',
    '@media': { [TOUCH]: { minWidth: '44px', minHeight: '44px' } } });
export const thumbnail = style({
    display: 'flex', flexDirection: 'column', justifyContent: 'space-evenly', width: rem(48), height: rem(32),
    padding: space[2], gap: space[1], borderRadius: vars.radius.sm, background: color.muted,
    boxShadow: `inset 0 0 0 1px ${color.borderBright}`, fontSize: fontSize[1],
});
globalStyle(`${thumbnail} > span`, { ...flex, flex: 1, minHeight: 0, gap: space[1] });
globalStyle(`${thumbnail} i`, { width: '24%', height: '60%', background: color.mutedForeground });
globalStyle(`${thumbnail} i:first-child`, { flex: 1, background: color.foreground });
globalStyle(`${thumbnail} i:last-child`, { background: color.up });
globalStyle(`${thumbnail} span:nth-child(even) i:last-child`, { background: color.down });
globalStyle(`${thumbnail}[data-mode="expanded"] > span`, { borderBottom: `1px solid ${color.mutedForeground}` });

export const list = style({ height: '100%', overflow: 'auto', fontFamily: vars.font.body, fontSize: fontSize[3] });
export const track = style({ minWidth: '100%' });
const rowInset = { paddingLeft: space[4], paddingRight: `calc(${space[4]} + ${space[1]})` };
// 窄面板的排法（data-fit，watchlist-layout.ts 選）：dense 縮字級，tight 再縮左右內距，stack／small 把漲跌幅疊到成交下面
const tightInset = { '[data-fit="tight"] > &, &[data-fit="tight"]': { paddingLeft: space[2], paddingRight: space[2] } };
export const grid = style({ ...rowInset, display: 'grid', alignItems: 'center', minWidth: 0, selectors: tightInset });
export const header = style([grid, {
    position: 'sticky', top: 0, zIndex: 2, background: color.panelRaised, borderBottom: border,
    borderLeft: `${space[1]} solid transparent`,
}]);
export const symbolHead = style({ ...flex });
export const stackHead = style({ ...flex, justifyContent: 'flex-end', gap: space[3] });
export const heading = style({
    selectors: {
        '&&': { ...flex, justifyContent: 'flex-end', padding: 0, gap: 0, color: color.mutedForeground },
        '&&[aria-pressed="true"]': { fontWeight: 600, color: color.foreground },
    },
    '@media': { [TOUCH]: { minWidth: '44px', minHeight: '44px' } },
});
export const section = style({ ...flex, ...rowInset, minHeight: vars.rowHeight.base, fontSize: fontSize[2],
    background: color.panelRaised, fontWeight: 600 });
const base = style({
    position: 'relative', cursor: 'pointer', display: 'flex', flexDirection: 'column', justifyContent: 'center',
    borderLeft: `${space[1]} solid transparent`, borderBottom: border, minHeight: rem(40),
    boxSizing: 'border-box', userSelect: 'none', whiteSpace: 'nowrap', lineHeight: 1.25,
    ':hover': { background: color.muted },
    ':focus-visible': { outline: `2px solid ${color.accent}`, outlineOffset: -2 },
    selectors: {
        // 有沒有盤前盤後價都一樣高：時段切換時列不能在指標底下移動
        '&[data-mode="list"][data-region="US"]': { minHeight: rem(46) },
        '&[data-mode="compact"]': { minHeight: vars.controlHeight.md },
        '&[data-mode="expanded"]': { minHeight: rem(50) },
        '&[data-mode="big"]': { minHeight: rem(62) },
    },
    '@media': { [TOUCH]: { selectors: { '&&[data-mode]': { minHeight: '44px' } } } },
});
// 空位仍在目標列的命中區內，往上拖時指標不會被新空位擠到列外。
globalStyle(`${base}[data-drop="before"]::before, ${base}[data-drop="after"]::after`, {
    content: '""', height: rem(40), background: color.panel, borderBlock: `1px solid ${color.info}`,
});
export const row = styleVariants({
    normal: [base, {}],
    selected: [base, { background: color.accentDim, borderLeftColor: color.accent }],
});
export const handle = style({ ...flex, justifyContent: 'flex-end', cursor: 'grab', color: 'inherit' });
export const logo = style({ ...flex, color: color.mutedForeground, fontSize: fontSize[2] });
globalStyle(`${logo} > span`, { ...flex, justifyContent: 'center', width: rem(20), height: rem(20), borderRadius: '50%',
    background: color.muted, color: color.foreground });
globalStyle(`${base}[data-mode="compact"] ${logo} > span`, { width: rem(16), height: rem(16) });
globalStyle(`${logo} svg, ${base}[draggable="true"]:hover ${logo} > span`, { display: 'none' });
globalStyle(`${base}[draggable="true"]:hover ${logo} svg`, { display: 'block', cursor: 'grab' });
export const symbol = style({
    display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden',
    selectors: { [`${base}[data-mode="compact"] &`]: { flexDirection: 'row', alignItems: 'baseline', gap: space[3] } },
});
export const code = style({ ...flex, flexShrink: 0, maxWidth: '100%', gap: space[2] });
const narrowText = { [`${base}:is([data-fit="dense"], [data-fit="tight"]) &`]: { fontSize: fontSize[2] } };
const bigSmall = `${base}[data-mode="big"][data-fit="small"] &`;
export const primary = style({ fontSize: fontSize[3], fontWeight: 600,
    selectors: { ...narrowText, [`${base}[data-mode="big"] &`]: { fontSize: fontSize[7] }, [bigSmall]: { fontSize: fontSize[5] } } });
export const secondary = style({ color: color.mutedForeground, fontSize: fontSize[2],
    selectors: { [`${base}[data-mode="big"] &`]: { fontSize: fontSize[3] }, [bigSmall]: { fontSize: fontSize[2] } } });
// 間距放左邊：長名稱不會貼著走勢線，走勢線照樣貼著成交欄
export const sparkCell = style({ textAlign: 'center', color: color.mutedForeground, paddingLeft: space[2] });
export const numCell = style({ display: 'grid', alignItems: 'center', minHeight: vars.rowHeight.base });
// 多一行盤前盤後價的列：買賣、量等單行欄位和成交對齊第一行的基線，不置中
export const quoteCell = style({ selectors: { [`${base}[data-ext] &`]: { alignSelf: 'baseline' } } });
const number = style({ ...mono, position: 'relative', display: 'flex', flexDirection: 'column', textAlign: 'right',
    justifyContent: 'center', minWidth: 0, fontSize: fontSize[3] });
export const price = style([number, { fontWeight: 700, selectors: {
    ...narrowText, [`${base}[data-mode="big"] &`]: { fontSize: fontSize[7] }, [bigSmall]: { fontSize: fontSize[5] },
} }]);
export const change = style([number, { selectors: {
    ...narrowText, [`${base}[data-fit="stack"] &`]: { fontSize: fontSize[2] },
    [`${base}[data-mode="big"] &`]: { fontSize: fontSize[6], fontWeight: 600 },
    // 大字的第二行：漲跌在左、漲跌幅靠右，各列的漲跌幅對齊
    [`${base}[data-mode="big"][data-fit] &`]: { flexDirection: 'row-reverse', justifyContent: 'flex-start', gap: space[3], fontSize: fontSize[3] },
    [bigSmall]: { fontSize: fontSize[2] },
} }]);
export const small = style({ ...flex, ...mono, justifyContent: 'flex-end', fontSize: fontSize[2], gap: space[1], fontWeight: 400 });
globalStyle(`${base}[data-mode="big"][data-fit] ${change} ${small}`, { fontSize: 'inherit' });
export const closed = style({ color: color.mutedForeground });
export const details = style({
    ...rowInset, ...flex, marginTop: space[1], flexWrap: 'wrap', gap: space[5], fontSize: fontSize[2],
    color: color.mutedForeground, height: rem(18), lineHeight: 1.45, overflow: 'hidden',
    selectors: tightInset,
});
globalStyle(`${details} > span`, { flexShrink: 0, maxWidth: '100%' });
globalStyle(`${details} b`, { ...mono, fontWeight: 400 });
globalStyle(`${details} b:not([class])`, { color: color.foreground });

export const limitTone = { up: color.up, down: color.down };
const block = style({ borderRadius: vars.radius.sm, paddingRight: space[2], marginRight: `calc(-1 * ${space[2]})` });
export const limitBlock = styleVariants({
    up: [block, { background: color.upSolid, color: color.upForeground }],
    down: [block, { background: color.downSolid, color: color.downForeground }],
});
export const limitTint = styleVariants({
    up: { background: color.upBg, boxShadow: `inset calc(-1 * ${space[2]}) 0 ${color.up}` },
    down: { background: color.downBg, boxShadow: `inset calc(-1 * ${space[2]}) 0 ${color.down}` },
});
export const limitSolid = styleVariants({
    up: { background: color.upSolid, color: color.upForeground, selectors: { '&&:hover': { background: color.upSolidHover } } },
    down: { background: color.downSolid, color: color.downForeground, selectors: { '&&:hover': { background: color.downSolidHover } } },
});
for (const solid of Object.values(limitSolid)) {
    globalStyle(`${solid} ${secondary}, ${solid} ${details}, ${solid} ${details} b, ${solid} ${logo}, ${solid} ${sparkCell}`, { color: 'inherit' });
    // 實心列上的標誌圓與未勾選的核取方塊：一般的深色底在紅綠底上是一塊黑，改成跟著列的白字（淡底、外框）
    globalStyle(`${solid} ${logo} > span`, { position: 'relative', background: 'transparent', color: 'inherit' });
    globalStyle(`${solid} ${logo} > span::before`, {
        content: '""', position: 'absolute', inset: 0, borderRadius: 'inherit', background: 'currentColor', opacity: 0.22,
    });
    globalStyle(`${solid} ${checkbox}:not(:checked)`, { color: 'inherit', background: 'transparent', borderColor: 'currentColor', boxShadow: 'none' });
}
export const srOnly = style({ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' });
const overlay = style({ position: 'absolute', inset: 0, pointerEvents: 'none' });
export const flashOverlay = styleVariants({
    up: [overlay, { animation: 'flash-up 0.5s ease-out', '@media': { [REDUCED_MOTION]: { animation: 'none' } } }],
    down: [overlay, { animation: 'flash-down 0.5s ease-out', '@media': { [REDUCED_MOTION]: { animation: 'none' } } }],
});
export const loadingHint = style({ padding: space[4], textAlign: 'center', fontSize: fontSize[2], color: color.mutedForeground });
export const addRow = style({ ...flex, gap: space[2], padding: space[3], borderBottom: border });
export const confirmBar = style([addRow, { flexWrap: 'wrap', justifyContent: 'flex-end', fontSize: fontSize[2] }]);
export const addInput = style({ flex: 1, minWidth: 0 });
export const suggestBox = style({
    ...searchSurface, ...searchResults, position: 'fixed', boxSizing: 'border-box', marginLeft: space[3], marginRight: space[3],
    zIndex: vars.z.popover, border: `1px solid ${color.borderBright}`, borderRadius: vars.radius.sm,
    boxShadow: vars.shadow.popover, maxHeight: 'min(24rem, 50vh)', overflowX: 'hidden', overflowY: 'auto', overscrollBehavior: 'contain',
});
export const suggestRow = style({
    padding: `${space[2]} ${space[3]}`, fontSize: fontSize[3],
    vars: { [resultTextSize]: fontSize[3], [resultCodeWeight]: '600', [resultDetailSize]: fontSize[2] },
    selectors: { [`&:hover:not(${resultActive})`]: { background: color.muted } },
});

// 同一個捲動容器固定表頭和左欄。分離邊框，避免捲動時 WebKit 把框線留在原位。
export const table = style({
    selectors: { '&&': { borderCollapse: 'separate', borderSpacing: 0, tableLayout: 'fixed', width: '100%' } },
});
export const tableRow = style({
    cursor: 'pointer', userSelect: 'none',
    ':focus-visible': { outline: `2px solid ${color.accent}`, outlineOffset: -2 },
    selectors: {
        '&[data-drop="before"]': { boxShadow: `inset 0 2px ${color.info}` },
        '&[data-drop="after"]': { boxShadow: `inset 0 -2px ${color.info}` },
    },
});
export const pinned = style({ position: 'sticky', left: 0, zIndex: 1, background: color.panel, borderRight: border });
export const identity = style({ ...flex, gap: space[2], minWidth: 0 });
globalStyle(`${table} thead th`, { position: 'sticky', top: 0, zIndex: 2, background: color.panelRaised });
globalStyle(`${table} thead ${pinned}`, { zIndex: 3 });
globalStyle(`${table} th:not(:first-child)`, { textAlign: 'right' });
globalStyle(`${table} th:not(:first-child) ${heading}`, { marginLeft: 'auto' });
globalStyle(`${table} ${section}`, { position: 'sticky', left: 0, width: 'max-content' });
globalStyle(`${tableRow} td`, {
    height: vars.controlHeight.md, fontSize: fontSize[3],
    '@media': { [TOUCH]: { height: '44px' } },
});
globalStyle(`${tableRow} td[data-col]`, { position: 'relative' });
globalStyle(`${tableRow} td[data-col="price"]`, { fontWeight: 700 });
globalStyle(`${tableRow}:hover ${pinned}`, { background: color.muted });
globalStyle(`${tableRow}[aria-selected=true] ${pinned}`, { background: color.panel, boxShadow: `inset 0 0 0 100vmax ${color.accentDim}` });
globalStyle(`${tableRow}:focus-visible ${pinned}`, { outline: `2px solid ${color.accent}`, outlineOffset: -2 });
globalStyle(`${tableRow} td[data-edge~="start"]`, { borderTopLeftRadius: vars.radius.sm, borderBottomLeftRadius: vars.radius.sm });
globalStyle(`${tableRow} td[data-edge~="end"]`, { borderTopRightRadius: vars.radius.sm, borderBottomRightRadius: vars.radius.sm });
export const tableBlock = styleVariants({
    up: { background: color.upSolid, color: color.upForeground },
    down: { background: color.downSolid, color: color.downForeground },
});

export const cards = style({ display: 'grid', padding: space[3], gap: space[4], alignContent: 'start' });
globalStyle(`${cards} > ${section}`, { gridColumn: '1 / -1' });
export const card = style({
    position: 'relative', display: 'grid', minWidth: 0, minHeight: rem(96), alignItems: 'center',
    background: color.panelRaised, border, borderRadius: vars.radius.md, cursor: 'pointer',
    padding: space[3], userSelect: 'none', gap: space[2], lineHeight: 1.2,
    ':hover': { background: color.muted, borderColor: color.borderBright },
    ':focus-visible': { outline: `2px solid ${color.accent}`, outlineOffset: 1 },
    selectors: {
        '&[data-mode="chart"]': { gridTemplateColumns: `minmax(0, min(${rem(150)}, 61%)) minmax(0, 1fr)` },
        '&[aria-current], &[data-checked]': { borderColor: color.accent, background: color.accentDim },
        '&[data-drop="before"]': { boxShadow: `inset ${space[2]} 0 ${color.info}` },
        '&[data-drop="after"]': { boxShadow: `inset calc(-1 * ${space[2]}) 0 ${color.info}` },
    },
});
export const cardQuote = style({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space[1], minWidth: 0 });
globalStyle(`${identity} ${symbol}, ${card} ${symbol}`, { flexDirection: 'row', gap: space[2], alignItems: 'baseline' });
globalStyle(`${card}[data-mode="grid"] ${symbol}`, { justifyContent: 'space-between' });
export const editCard = style({ ...flex, justifyContent: 'space-between' });
export const cardPrice = style({ ...mono, fontWeight: 700, position: 'relative', fontSize: fontSize[7],
    overflowWrap: 'anywhere', selectors: {
        [`${card}[data-mode="chart"] &`]: { fontSize: fontSize[8] },
        '&&[data-long]': { fontSize: fontSize[6] },
        '&&[data-extra]': { fontSize: fontSize[5] },
    } });
export const cardChange = style({ ...flex, ...mono, gap: space[2], fontSize: fontSize[3], flexWrap: 'wrap',
    selectors: { [`${card}[data-mode="grid"] &`]: { justifyContent: 'space-between', fontSize: fontSize[2] } } });
globalStyle(`${cardChange}[data-lit]`, { fontSize: fontSize[2], gap: space[1] });
export const cardVolume = style({ ...flex, ...mono, gap: space[2], flexWrap: 'wrap', fontSize: fontSize[2], color: color.mutedForeground });
globalStyle(`${cardVolume} span`, { whiteSpace: 'normal' });
export const limitWord = style({ selectors: { '&&': { color: 'inherit', borderColor: 'currentColor', fontFamily: vars.font.body } } });
export const chart = style({
    display: 'flex', flexDirection: 'column', justifyContent: 'center', minWidth: 0, height: rem(80),
    color: color.mutedForeground, fontSize: fontSize[2], containerType: 'inline-size',
});
export const plot = style({ display: 'block', width: '100%', height: 0, flex: 1 });
export const axis = style({ ...mono, position: 'relative', height: '1.3em', fontSize: fontSize[2] });
globalStyle(`${axis} span`, { position: 'absolute', whiteSpace: 'nowrap' });
globalStyle(`${axis} span:not(:first-child):not(:last-child)`, { '@container': { '(max-width: 10rem)': { display: 'none' } } });
globalStyle(`${axis}[data-full] span:not(:first-child):not(:last-child)`, { '@container': { '(max-width: 12.75rem)': { display: 'none' } } });
globalStyle(`${axis}[data-daily] span`, { '@container': { '(max-width: 11rem)': { display: 'none' } } });
globalStyle(`${axis} span`, { '@container': { '(max-width: 4rem)': { display: 'none' } } });
for (const dir of ['up', 'down'] as const) {
    const solid = limitSolid[dir];
    const bg = dir === 'up' ? color.upSolid : color.downSolid;
    const hover = dir === 'up' ? color.upSolidHover : color.downSolidHover;
    const tint = dir === 'up' ? color.upBg : color.downBg;
    globalStyle(`${card}${solid}, ${tableRow}${solid}, ${tableRow}${solid} ${pinned}`, { background: bg });
    globalStyle(`${card}${solid}:hover, ${tableRow}${solid}:hover, ${tableRow}${solid}:hover ${pinned}`, { background: hover });
    globalStyle(`${solid} ${chart}, ${solid} ${cardVolume}`, { color: 'inherit' });
    globalStyle(`${card}${limitTint[dir]}`, { background: tint });
    globalStyle(`${card}${limitTint[dir]}:not([data-drop])`, { boxShadow: 'none' });
    globalStyle(`${tableRow}${limitTint[dir]}`, { background: tint });
    globalStyle(`${tableRow}${limitTint[dir]} ${pinned}`, { background: color.panel, boxShadow: `inset 0 0 0 100vmax ${tint}` });
}

globalStyle(`${tableRow}[aria-selected=true] ${pinned}::before`, {
    content: '""', position: 'absolute', insetBlock: 0, left: 0, width: space[1], background: color.accent,
});
export const settingsBox = style({ background: color.panel, border, borderRadius: vars.radius.md, padding: space[3] });
export const group = style({ display: 'grid', gap: space[2], paddingBlock: space[3], overflowWrap: 'anywhere' });
export const chips = style({ ...flex, flexWrap: 'wrap', gap: space[2] });
export const help = style({ color: color.mutedForeground, fontSize: fontSize[2], marginBottom: space[3] });
export const footer = style({ ...flex, flexWrap: 'wrap', gap: space[3], width: '100%' });
globalStyle(`${footer} > button`, { marginLeft: 'auto' });
globalStyle(`${thumbnail}[data-mode="chart"] span i:not(:first-child)`, { display: 'none' });
globalStyle(`${thumbnail}[data-mode="chart"] svg`, { flex: 2 });
globalStyle(`${thumbnail}[data-mode="grid"] span i:last-child, ${thumbnail}[data-mode="grid"] i`, { flex: 1, height: '100%', border: `1px solid ${color.mutedForeground}`, background: 'transparent' });
