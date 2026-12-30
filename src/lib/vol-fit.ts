// src/lib/vol-fit.ts：窄欄裡的量（閃電下單、五檔）由長到短的寫法。元件把全部寫法放進 DOM，
// 由 CSS 容器查詢依欄寬只留第一個放得下的（components/fit-vol.tsx）；版面只看欄寬，不量內容（#376）。
// 靠右對齊的量放不下時直接裁切會切掉最高位（102,529 看起來像 529），所以寧可縮寫，絕不切數字。

import { fmtCompactInt, fmtInt } from './utils/format';

export interface VolCandidate {
    text: string;
    /** 顯示寬度（ch）：數字、逗號、小數點、… 各 1ch；萬 2ch（全形字約 1em，等寬字型 2ch 約 1.2em，寧寬勿窄） */
    ch: number;
}

/** 樣式只產生 1..16ch 的級距（fit-vol.css.ts），寫法超過就不列入；量實際上不會到這麼長 */
export const VOL_FIT_MAX_CH = 16;

/**
 * n ch 寫成 em，每字 0.6em（JetBrains Mono 的數字寬；別的字型由 fit-vol.css.ts 的 fit 換算字級）。
 * 容器查詢裡不可用 ch：舊版 WebView2（實測 120）會拿已經釋放的字型去量 ch，整個頁面當掉；em 只用字級，不讀字型。
 */
export const chToEm = (ch: number) => `${(ch * 0.6).toFixed(1)}em`;

/** 容器查詢的條件：盒子比 n ch 窄 */
export const narrower = (ch: number) => `(width < ${chToEm(ch)})`;

/**
 * 容器查詢的條件：盒子不比 n ch 窄。用 not、不寫 width >= n：舊版 WebView2（實測 120）的 >= 容許 1/64px
 * 誤差、< 不容許，欄寬剛好差一點點時兩邊都成立，長短寫法一起收起來，量變成空白。
 */
export const notNarrower = (ch: number) => `not ${narrower(ch)}`;

const chOf = (text: string) => [...text].reduce((n, c) => n + (c === '萬' || c === '億' ? 2 : 1), 0);

/**
 * 量的候選寫法，由長到短，第一個是完整數字：
 * 1. 千分位：2,511、102,529、1,234,567
 * 2. 一萬以上才用萬：不到 100 萬帶一位小數（去掉 .0），100 萬以上整數萬；
 *    四捨五入用整數運算：40,538 → 4.1萬、102,529 → 10.3萬、100,000 → 10萬、1,234,567 → 123萬
 * 3. 整數萬：10.3萬 → 10萬
 * 4. 「…」：一定在最後，格子再小也有東西可顯示（不是數字，不會被誤讀）
 * 不比前一個短的寫法略過（123萬 之後不再有 123萬）。
 * compact（零股的股數）：照原本的寫法，一萬以上一律寫萬（fmtCompactInt，例如 1.2萬、10.0萬），
 * 不先放完整數字；零股不是市價量的適用商品，維持現況。
 */
export function volFit(v: number, compact = false): VolCandidate[] {
    const out: VolCandidate[] = [];
    const push = (text: string) => {
        const ch = chOf(text);
        const prev = out.at(-1);
        if (ch > VOL_FIT_MAX_CH || (prev && ch >= prev.ch)) return;
        out.push({ text, ch });
    };
    const wan = v >= 10_000;
    if (compact && wan) {
        push(fmtCompactInt(v));
    } else {
        push(fmtInt(v));
        const tenths = Math.round(v / 1000); // 單位 0.1 萬
        if (wan && tenths < 1000) push(`${Math.floor(tenths / 10)}${tenths % 10 ? `.${tenths % 10}` : ''}萬`);
    }
    if (wan) push(`${Math.round(v / 10_000)}萬`);
    out.push({ text: '…', ch: 1 });
    return out;
}
