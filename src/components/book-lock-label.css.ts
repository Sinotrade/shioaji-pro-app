// src/components/book-lock-label.css.ts：鎖漲停／鎖跌停標示（UI/UX 2026-12-04 規格）。
// 標籤用共用的 tag（controls.css.ts，UI-KIT-1）：鎖漲停／鎖跌停用價格方向 up／down，試撮用 warning。
// 只是行情狀態，不可點（預設游標）；放在一行高的提示列／五檔底下，上下內距收成 0 才放得下。

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

/** 試撮徽章＋鎖漲停標籤排成一列 */
export const group = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[1],
    flexShrink: 0,
    whiteSpace: 'nowrap',
    cursor: 'default',
});

/** tag 的上下內距收掉：提示列只有一行高 */
export const inline = style({
    paddingTop: 0,
    paddingBottom: 0,
});

/** 五檔：買賣力道細條下方一行置中；沒有標示時整行不出現 */
export const depthRow = style({
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: vars.space[1],
});
