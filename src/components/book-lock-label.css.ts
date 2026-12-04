// src/components/book-lock-label.css.ts：鎖漲停／鎖跌停標示（UI/UX 2026-12-04 規格）。
// 不加新顏色：漲停用買側紅、跌停用賣側綠；只是行情狀態，不做成按鈕的樣子（無框、無底色、預設游標）

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

const base = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    flexShrink: 0,
    whiteSpace: 'nowrap',
    fontFamily: vars.font.body,
    fontWeight: 700,
    cursor: 'default',
});

export const label = styleVariants({
    up: [base, { color: vars.color.up }],
    down: [base, { color: vars.color.down }],
});

/** 試撮：前面是報價板同款「試撮」徽章，後面的字一般字重 */
export const trial = style({ fontWeight: 400 });

/** 五檔：買賣力道細條下方一行置中；沒有標示時整行不出現 */
export const depthRow = style({
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    height: 16,
    marginTop: 2,
    fontSize: '0.66rem',
});
