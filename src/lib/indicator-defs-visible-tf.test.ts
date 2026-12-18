// 指標「在哪些時框顯示」（visibleTf）：設定清單只列部分週期時，清單外週期的設定不能被改掉（#444 review）
import { describe, expect, it } from 'vitest';
import { INDICATOR_TF_DOMAIN, indicatorShownOnTf, normalizeVisibleTf, toggleVisibleTf } from './indicator-defs';

const shown = (visibleTf: number[] | undefined, m: number) => indicatorShownOnTf({ visibleTf }, m);
// 設定清單：預設＋常用（不含 7 分）
const LIST = [1, 5, 15, 30, 60, 1440];

describe('toggleVisibleTf', () => {
    it('7 分取消勾選後，切到別的週期把清單裡的 15 分取消再勾回：7 分仍然隱藏', () => {
        const hide7 = toggleVisibleTf(undefined, 7);
        expect(shown(hide7, 7)).toBe(false);
        expect(LIST.every((m) => shown(hide7, m))).toBe(true);

        const off15 = toggleVisibleTf(hide7, 15);
        expect(shown(off15, 15)).toBe(false);
        const back = toggleVisibleTf(off15, 15);
        expect(LIST.every((m) => shown(back, m))).toBe(true); // 清單全勾
        expect(back).not.toBeUndefined(); // 不是「全部顯示」
        expect(shown(back, 7)).toBe(false);
    });

    it('隱藏 1 分後，之後才加的 45 分（以及其他沒列的週期）仍然顯示', () => {
        const hide1 = toggleVisibleTf(undefined, 1);
        expect(shown(hide1, 1)).toBe(false);
        for (const m of [2, 3, 7, 45, 90, 240, 5, 1440]) expect(shown(hide1, m)).toBe(true);
    });

    it('每個週期都勾回才存 undefined（全部顯示）', () => {
        expect(toggleVisibleTf(toggleVisibleTf(undefined, 7), 7)).toBeUndefined();
        const two = toggleVisibleTf(toggleVisibleTf(undefined, 7), 45);
        expect(toggleVisibleTf(two, 7)).not.toBeUndefined();
        expect(toggleVisibleTf(toggleVisibleTf(two, 7), 45)).toBeUndefined();
    });

    it('存的仍是「要顯示的分鐘數」白名單（舊版讀得懂）', () => {
        const v = toggleVisibleTf(undefined, 15)!;
        expect(v).toEqual(INDICATOR_TF_DOMAIN.filter((m) => m !== 15));
        // 舊版判斷式：visibleTf 有設定且不含目前分鐘數就隱藏
        for (const m of [1, 5, 60, 1440]) expect(v.includes(m)).toBe(true);
        expect(v.includes(15)).toBe(false);
    });
});

describe('舊版存的白名單（只有 1／5／15／60／日 K 五個週期）', () => {
    it('沒列的舊週期照樣隱藏，新的週期（30、7、45 分）顯示', () => {
        const legacy = [5, 15, 1440]; // 舊版取消勾 1 分、60 分
        for (const m of [1, 60]) expect(shown(legacy, m)).toBe(false);
        for (const m of [5, 15, 1440, 30, 7, 45, 240]) expect(shown(legacy, m)).toBe(true);
    });

    it('在舊資料上勾回 60 分：1 分仍隱藏，其他都顯示', () => {
        const next = toggleVisibleTf([5, 15, 1440], 60);
        expect(shown(next, 1)).toBe(false);
        for (const m of [5, 15, 60, 1440, 30, 7]) expect(shown(next, m)).toBe(true);
        expect(toggleVisibleTf(next, 1)).toBeUndefined();
    });

    it('[]（舊版每個都取消勾）維持都不顯示', () => {
        expect(normalizeVisibleTf([])).toEqual([]);
        for (const m of [1, 5, 7, 30, 1440]) expect(shown([], m)).toBe(false);
    });

    it('undefined＝全部顯示', () => {
        expect(normalizeVisibleTf(undefined)).toBeUndefined();
        for (const m of [1, 7, 240, 1440]) expect(shown(undefined, m)).toBe(true);
    });
});
