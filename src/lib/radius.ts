// src/lib/radius.ts — 同心圓角：
// 容器圓角 = 內層元件的圓角 ＋ 兩者間距，內外圓角才會平行。容器的圓角用這裡算，不另外寫死數字。
// .css.ts 不能匯出函式，所以放在這裡。

import { vars } from '../theme.css';

/** 內層元件用 radius.sm、和容器邊緣相距 padding 時，容器該用的圓角。方形（sm 是 0px）時也是 0 */
export const concentric = (padding: string) =>
    // sm 是 0 時 min() 取到 0，不會只剩 padding；sm 大於 0 時 sm × 1000 一定比 sm ＋ padding 大
    `min(calc(${vars.radius.sm} + ${padding}), calc(${vars.radius.sm} * 1000))`;
