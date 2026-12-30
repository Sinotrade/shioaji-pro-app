// src/components/fit-vol.css.ts：窄欄的量只留第一個放得下的寫法（純 CSS，版面只看欄寬，#376）。
// 盒子裡面那一層是尺寸容器；容器查詢的 em 以這一層的字級計算，各面板字級不同也不必另外換算（不用 ch 的原因見 chToEm）。

import { createContainer, globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { narrower, notNarrower, VOL_FIT_MAX_CH } from '../lib/vol-fit';

const fitBox = createContainer();

const box = style({
    display: 'block',
    flex: '1 1 0',
    minWidth: 0,
    // 字比列高還高時（字級 150%）不撐高所在的格線列，整列不會往下移
    minHeight: 0,
    // 疊在量條上面（同 flash-order 的 cellText）
    position: 'relative',
    zIndex: 1,
});

export const fitBoxAlign = styleVariants({
    start: [box, { textAlign: 'left' }],
    end: [box, { textAlign: 'right' }],
});

/**
 * 尺寸容器，也是裝各種寫法的那一層。門檻以每字 0.6em 計（JetBrains Mono），所以把這一層的字級設成
 * 「字寬 ÷ 0.6」：JetBrains Mono 時和外層一樣大；沒載入、改用備用字型時，0.6em 仍然等於那個字型的字寬。
 */
export const fit = style({
    display: 'block',
    containerName: fitBox,
    containerType: 'inline-size',
    fontSize: 'calc(1ch / 0.6)',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    // 不支援容器查詢的 WebView（Safari 15 以前）只顯示完整數字：放不下時從右邊省略，不切最高位
    textOverflow: 'ellipsis',
});

// 文字換回外層的字級：JetBrains Mono 完全相同；備用字型差不到 1%，只會略小、不會超出門檻
globalStyle(`${fit} > span`, { fontSize: 'calc(2em - 1ch / 0.6)' });

/** 盒子寬＝完整數字寬（寬度由元件給），放不下才縮：前面的字（Σ賣）貼著數字 */
export const hug = style({ flex: '0 1 auto' });

const CH = Array.from({ length: VOL_FIT_MAX_CH }, (_, i) => i + 1);

/** 寫法寬 n ch：盒子比 n ch 窄就收起來 */
export const fitMin = styleVariants(Object.fromEntries(CH.map(n => [n, {
    '@container': { [`${fitBox} ${narrower(n)}`]: { display: 'none' } },
}])));

/** 前一個（較長的）寫法寬 n ch：盒子放得下它就收起來 */
export const fitMax = styleVariants(Object.fromEntries(CH.map(n => [n, {
    '@container': { [`${fitBox} ${notNarrower(n)}`]: { display: 'none' } },
}])));

/** 縮寫與「…」：不支援容器查詢時收起來，只留完整數字 */
export const fitAlt = style({
    '@supports': { 'not (container-type: inline-size)': { display: 'none' } },
});
