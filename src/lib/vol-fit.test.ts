// src/lib/vol-fit.test.ts：窄欄量的候選寫法（完整 → 萬一位小數 → 整數萬 → …），由長到短、絕不切數字

import { describe, expect, it } from 'vitest';
import { VOL_FIT_MAX_CH, volFit } from './vol-fit';

const texts = (v: number) => volFit(v).map(c => c.text);

describe('volFit', () => {
    it('一萬以下只有完整數字與「…」', () => {
        expect(texts(2511)).toEqual(['2,511', '…']);
        expect(texts(9999)).toEqual(['9,999', '…']);
        expect(texts(7)).toEqual(['7', '…']);
        expect(texts(0)).toEqual(['0', '…']);
    });

    it('一萬以上：萬一位小數（四捨五入、去掉 .0），再整數萬', () => {
        expect(texts(102_529)).toEqual(['102,529', '10.3萬', '10萬', '…']);
        expect(texts(40_538)).toEqual(['40,538', '4.1萬', '4萬', '…']);
        expect(texts(10_000)).toEqual(['10,000', '1萬', '…']);
        expect(texts(100_000)).toEqual(['100,000', '10萬', '…']);
        // 剛好 0.05 萬進位（half up）；不到就捨去，4.0萬 寫成 4萬
        expect(texts(40_500)).toEqual(['40,500', '4.1萬', '4萬', '…']);
        expect(texts(40_499)).toEqual(['40,499', '4萬', '…']);
    });

    it('100 萬以上用整數萬；跟前一個一樣長的寫法略過', () => {
        expect(texts(1_234_567)).toEqual(['1,234,567', '123萬', '…']);
        // 一位小數進位到 100.0 萬：直接寫整數萬
        expect(texts(999_960)).toEqual(['999,960', '100萬', '…']);
        expect(texts(995_000)).toEqual(['995,000', '99.5萬', '100萬', '…']);
        expect(texts(12_345_678)).toEqual(['12,345,678', '1235萬', '…']);
    });

    it('寬度：數字、逗號、小數點、… 各 1ch，萬 2ch；一個比一個窄，「…」一定在最後', () => {
        expect(volFit(102_529).map(c => c.ch)).toEqual([7, 6, 4, 1]);
        expect(volFit(1_234_567).map(c => c.ch)).toEqual([9, 5, 1]);
        for (const v of [0, 5, 2511, 10_000, 40_538, 102_529, 999_960, 1_234_567, 98_765_432, 1e13]) {
            const c = volFit(v);
            expect(c.at(-1)).toEqual({ text: '…', ch: 1 });
            const numbers = c.slice(0, -1);
            expect(numbers.length).toBeGreaterThan(0);
            numbers.forEach((x, i) => {
                expect(x.ch).toBeLessThanOrEqual(VOL_FIT_MAX_CH);
                if (i > 0) expect(x.ch).toBeLessThan(numbers[i - 1]!.ch);
            });
        }
    });

    it('超過樣式級距（16ch）的寫法不列入', () => {
        // 10,000,000,000,000 是 18ch：從萬開始
        expect(texts(1e13)).toEqual(['1000000000萬', '…']);
    });

    it('零股（compact）照原本的寫法：一萬以上一律寫萬（同 fmtCompactInt，保留 .0），不放完整數字', () => {
        const odd = (v: number) => volFit(v, true).map(c => c.text);
        expect(odd(9_999)).toEqual(['9,999', '…']);
        expect(odd(12_345)).toEqual(['1.2萬', '1萬', '…']);
        expect(odd(100_000)).toEqual(['10.0萬', '10萬', '…']);
        expect(odd(1_234_567)).toEqual(['123萬', '…']);
        expect(volFit(12_345, true).map(c => c.ch)).toEqual([5, 3, 1]);
    });
});
