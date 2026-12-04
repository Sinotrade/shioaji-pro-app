// src/lib/radius.ts — 同心圓角：
// 容器圓角 = 內層元件的圓角 ＋ 兩者間距，內外圓角才會平行。容器的圓角用這裡算，不另外寫死數字。
// .css.ts 不能匯出函式，所以放在這裡。

import { vars } from '../theme.css';

/** 內層元件用 radius.sm、和容器邊緣相距 padding 時，容器該用的圓角。 */
export const concentric = (padding: string) =>
    `calc(${vars.radius.sm} + ${padding})`;
