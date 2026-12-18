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

    it('[]（舊版五個都取消勾）：舊五個週期不顯示，新週期顯示；勾回日 K 不會打開其他舊週期', () => {
        for (const m of [1, 5, 15, 60, 1440]) expect(shown([], m)).toBe(false);
        for (const m of [7, 30, 45]) expect(shown([], m)).toBe(true);
        const d = toggleVisibleTf([], 1440);
        expect(shown(d, 1440)).toBe(true);
        for (const m of [1, 5, 15, 60]) expect(shown(d, m)).toBe(false);
        // 再取消勾 7 分、勾回 7 分：只有 7 分在變
        const off7 = toggleVisibleTf(d, 7);
        expect(shown(off7, 7)).toBe(false);
        for (const m of [1, 5, 15, 60]) expect(shown(off7, m)).toBe(false);
        const on7 = toggleVisibleTf(off7, 7);
        expect(shown(on7, 7)).toBe(true);
        expect(shown(on7, 1440)).toBe(true);
        for (const m of [1, 5, 15, 60]) expect(shown(on7, m)).toBe(false);
    });

    it('undefined＝全部顯示', () => {
        expect(normalizeVisibleTf(undefined)).toBeUndefined();
        for (const m of [1, 7, 240, 1440]) expect(shown(undefined, m)).toBe(true);
    });
});

// 模型：每個週期各自記「隱藏與否」；任意起點（未設定、每一種舊白名單）、任意勾選順序，只有被點的那個週期會變
it('任意起點與勾選順序：每次只改被點的週期，存檔／重讀（JSON）後結果相同', () => {
    const POOL = [1, 2, 5, 7, 15, 30, 45, 60, 90, 240, 1440];
    const LEGACY = [1, 5, 15, 60, 1440];
    const starts: (number[] | undefined)[] = [undefined];
    for (let mask = 0; mask < 32; mask++) starts.push(LEGACY.filter((_, i) => mask & (1 << i)));
    let seed = 42;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const start of starts) {
        let v = start;
        const hidden = new Set(start ? LEGACY.filter((m) => !start.includes(m)) : []);
        for (let step = 0; step < 40; step++) {
            const m = POOL[Math.floor(rand() * POOL.length)]!;
            v = toggleVisibleTf(v, m);
            v = v && (JSON.parse(JSON.stringify(v)) as number[]);
            if (hidden.has(m)) hidden.delete(m); else hidden.add(m);
            for (const p of POOL) expect(shown(v, p), `start=${JSON.stringify(start)} step=${step} m=${p}`).toBe(!hidden.has(p));
            expect(v === undefined).toBe(hidden.size === 0);
        }
    }
});
