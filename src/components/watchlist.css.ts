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
