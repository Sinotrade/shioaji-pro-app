// src/components/depth-ladder.css.ts

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// 價格欄放得下最長的價格：六個字以內（「369.50」「23,456」）是 base，再長（電子期「1,205.35」）每多一個字加
// char（字級的 0.6），多幾個字由元件給 --depth-price-extra。寬度不夠時先縮量欄（最寬 3.2rem，FitVol 會改寫成萬），價格不切。
// 約 180 px 的面板改用窄版字級與間距。
const columns = (base: string, char: string) => {
    const price = `minmax(calc(${base} + var(--depth-price-extra, 0) * ${char}), 1fr)`;
    return `minmax(0.5rem, 3.2rem) ${price} ${price} minmax(0.5rem, 3.2rem)`;
};
const LADDER_COLUMNS = columns('3.1rem', '0.444rem');
const COMPACT = '(max-width: 12rem)';
const COMPACT_FONT = '0.56rem';
const COMPACT_ROW = {
    gridTemplateColumns: columns('2.15rem', '0.336rem'),
    columnGap: '1px',
};

export const grid = style({
    display: 'flex',
    flexDirection: 'column',
    padding: vars.space.sm,
    gap: '2px',
    fontFamily: vars.font.mono,
    fontSize: '0.74rem',
    fontVariantNumeric: 'tabular-nums',
    containerType: 'inline-size',
});

export const ladderRow = style({
    display: 'grid',
    gridTemplateColumns: LADDER_COLUMNS,
    alignItems: 'center',
    columnGap: vars.space.xs,
    height: '22px',
    cursor: 'pointer',
    borderRadius: vars.radius.sm,
    transition: 'background 0.1s',
    ':hover': { background: vars.color.muted },
    '@container': { [COMPACT]: COMPACT_ROW },
});

// 量欄本身就是 FitVol 的盒子：放不下時改寫成萬或「…」，不切位數
export const volText = style({
    color: vars.color.mutedForeground,
    fontSize: '0.68rem',
    '@container': { [COMPACT]: { fontSize: COMPACT_FONT } },
});

export const volTextRight = style([volText, { textAlign: 'right' }]);

export const barTrack = style({
    position: 'relative',
    height: '16px',
    display: 'flex',
    alignItems: 'center',
    overflow: 'hidden',
    borderRadius: '2px',
});

export const bidBar = style({
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    background: vars.color.upDim,
    borderRight: `2px solid ${vars.color.up}`,
    transition: 'width 0.2s ease-out',
});

export const askBar = style({
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    background: vars.color.downDim,
    borderLeft: `2px solid ${vars.color.down}`,
    transition: 'width 0.2s ease-out',
});

export const priceBid = style({
    position: 'relative',
    zIndex: 1,
    width: '100%',
    textAlign: 'right',
    paddingRight: '6px',
    '@container': { [COMPACT]: { paddingRight: '2px', fontSize: COMPACT_FONT } },
    color: vars.color.up,
    fontWeight: 600,
});

export const priceAsk = style({
    position: 'relative',
    zIndex: 1,
    width: '100%',
    textAlign: 'left',
    paddingLeft: '6px',
    '@container': { [COMPACT]: { paddingLeft: '2px', fontSize: COMPACT_FONT } },
    color: vars.color.down,
    fontWeight: 600,
});

export const headerRow = style({
    display: 'grid',
    gridTemplateColumns: LADDER_COLUMNS,
    columnGap: vars.space.xs,
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 500,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    whiteSpace: 'nowrap', // 量欄縮到比「買量」窄時不折成兩行
    color: vars.color.mutedForeground,
    padding: '2px 0',
    '@container': { [COMPACT]: COMPACT_ROW },
});

// 窄版欄距只有 1px：BID／ASK 各內縮 2px（同下方價格），兩字不會黏在一起
export const headerBid = style({
    textAlign: 'right',
    '@container': { [COMPACT]: { paddingRight: '2px' } },
});

export const headerAsk = style({
    '@container': { [COMPACT]: { paddingLeft: '2px' } },
});

// Σ買｜價差｜Σ賣 兩端對齊（同 main）；合計的寬度跟著數字（FitVol hug），擠不下才縮寫；沒有價差時中間空著
export const totals = style({
    display: 'flex',
    justifyContent: 'space-between',
    columnGap: vars.space.xs,
    padding: `4px 2px 0`,
    fontSize: '0.66rem',
    color: vars.color.mutedForeground,
    borderTop: `1px solid ${vars.color.border}`,
    marginTop: '2px',
});

// 「Σ買 」貼著數字，買方靠左、賣方靠右（同原本的兩端）；格子可以窄到比數字小，數字才會縮寫
// 兩邊照內容寬（寬面板與原本一樣），放不下時縮的是數字（FitVol hug），「Σ買 」與價差不縮
const totSideBase = style({ display: 'flex', alignItems: 'center', minWidth: 0, whiteSpace: 'nowrap' });
export const totSide = styleVariants({
    bid: [totSideBase],
    ask: [totSideBase, { justifyContent: 'flex-end' }],
});
export const totLabel = style({ flexShrink: 0 });

export const spread = style({
    flexShrink: 0,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
});

// 5-level bid/ask force gauge
export const forceTrack = style({
    height: '4px',
    borderRadius: '2px',
    background: vars.color.down,
    overflow: 'hidden',
    marginTop: '3px',
});

export const forceBid = style({
    height: '100%',
    background: vars.color.up,
    transition: 'width 0.25s ease',
});
