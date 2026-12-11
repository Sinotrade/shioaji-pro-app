// src/lib/conditional/trailing.test.ts — 移動停損 only moves favourably (#226).
import { describe, expect, it } from 'vitest';
import { newTrail, trailStep, type PctTicks, type TrailState } from './trailing';

const step = (p: number, n: number) => p + n; // TXF: 1 point per tick

function run(long: boolean, stop0: number, s0: TrailState, prices: number[]) {
    let stop = stop0;
    let s = s0;
    const out: number[] = [];
    for (const p of prices) {
        ({ stop, state: s } = trailStep(long, stop, s, p, step));
        out.push(stop);
    }
    return { stops: out, state: s };
}

describe('trailStep', () => {
    it('research example (long): E 20,000, A 20, D 15, S 5', () => {
        const { stops } = run(true, 19960, newTrail(20000, 20, 15, 5), [20010, 20020, 20024, 20025, 20050, 20034]);
        // inactive, activates at +20 → 20,005; 20,024 < anchor+5 keeps it; 20,025 → 20,010; jump to 20,050 → 20,035 at once
        expect(stops).toEqual([19960, 20005, 20005, 20010, 20035, 20035]);
    });

    it('never moves against the position, even when the price falls back or a smaller extreme comes', () => {
        const { stops } = run(true, 19960, newTrail(20000, 20, 15, 5), [20030, 20000, 19990, 20031, 20040]);
        expect(stops[0]).toBe(20015);
        for (let i = 1; i < stops.length; i++) expect(stops[i]!).toBeGreaterThanOrEqual(stops[i - 1]!);
        expect(stops).toEqual([20015, 20015, 20015, 20015, 20025]);
    });

    it('a stop already tighter than the trail is kept (e.g. after 保本)', () => {
        const { stops } = run(true, 20018, newTrail(20000, 20, 15, 5), [20020, 20026]);
        expect(stops).toEqual([20018, 20018]);
    });

    it('short is the mirror image', () => {
        const { stops } = run(false, 20040, newTrail(20000, 20, 15, 5), [19990, 19980, 19976, 19975, 19950]);
        expect(stops).toEqual([20040, 19995, 19995, 19990, 19965]);
    });

    it('the extreme is tracked before activation (no back-fill of unseen prices)', () => {
        const { state } = run(true, 19960, newTrail(20000, 20, 15, 5), [20005, 20012, 20008]);
        expect(state).toMatchObject({ active: false, extreme: 20012 });
    });
});

// 介面送的都是每 1 檔＝每一跳動點都調整；拉回可以用 %（每次創新高、新低用那個價重算）
describe('每一跳動點都調整、拉回用百分比', () => {
    // 期貨每檔 1 點：最接近 price ×（1 ∓ pct%）的那一檔，至少 1 檔（同 pctToTicks 的取法）
    const pctTicks: PctTicks = (p, pct) => Math.max(1, Math.round((p * pct) / 100));
    /** pt：null＝不給換算方法 */
    function runPct(long: boolean, stop0: number, s0: TrailState, prices: number[], pt: PctTicks | null = pctTicks) {
        let stop = stop0;
        let s = s0;
        const out: number[] = [];
        for (const p of prices) {
            ({ stop, state: s } = trailStep(long, stop, s, p, step, pt ?? undefined));
            out.push(stop);
        }
        return { stops: out, state: s };
    }

    it('每 1 檔：最高價每多一個跳動點，停損就跟到「最高 − 拉回」，回檔不動', () => {
        const { stops } = run(true, 19990, newTrail(20000, 20, 10, 1), [20020, 20021, 20019, 20022, 20023, 20027, 20028, 20025]);
        expect(stops).toEqual([20010, 20011, 20011, 20012, 20013, 20017, 20018, 20018]);
    });

    it('拉回 %：每次創新高用那個最高價重算檔數（不是送單那一刻的固定檔數）', () => {
        // 0.1%：20,000 → 20 點、20,500 → 20.5 點取 21、21,000 → 21 點；備用的 distanceTicks 99 不會用到
        const { stops, state } = runPct(true, 19900, newTrail(20000, 0, 99, 1, 0.1), [20000, 20100, 20500, 20400, 21000]);
        expect(stops).toEqual([19980, 20080, 20479, 20479, 20979]);
        expect(state).toMatchObject({ active: true, extreme: 21000, distancePct: 0.1 });
    });

    it('拉回 % 的空單是最低價往上反彈幾 %', () => {
        const { stops } = runPct(false, 20100, newTrail(20000, 0, 99, 1, 0.1), [20000, 19900, 19500, 19600]);
        // 19,500 × 0.1% ＝ 19.5 → 取 20（同 Math.round）
        expect(stops).toEqual([20020, 19920, 19520, 19520]);
    });

    it('拉回 % 換檔數的方向：多單從最高往下算、空單從最低往上算（股票跨級距時上下的檔數不同）', () => {
        const byDir: PctTicks = (_p, _pct, d) => (d === -1 ? 10 : 20);
        expect(runPct(true, 19900, newTrail(20000, 0, 99, 1, 1), [20000], byDir).stops).toEqual([19990]);
        expect(runPct(false, 20100, newTrail(20000, 0, 99, 1, 1), [20000], byDir).stops).toEqual([20020]);
    });

    it('拉回 % 算不出來、或沒給換算方法：用備用的檔數', () => {
        expect(runPct(true, 19900, newTrail(20000, 0, 15, 1, 0.1), [20000, 20010], () => null).stops).toEqual([19985, 19995]);
        expect(runPct(true, 19900, newTrail(20000, 0, 15, 1, 0.1), [20000, 20010], null).stops).toEqual([19985, 19995]);
    });

    it('沒給拉回 % 的（檔數設定、舊單）照檔數走，換算方法給了也不用', () => {
        const s = newTrail(20000, 20, 10, 1);
        expect(s.distancePct).toBeUndefined();
        expect(runPct(true, 19990, s, [20020, 20030]).stops).toEqual([20010, 20020]);
        expect(newTrail(20000, 0, 10, 1, 0).distancePct).toBeUndefined();
    });

    it('拉回 % 一樣只往有利的方向移、一樣先到啟動才開始', () => {
        const { stops } = runPct(true, 19900, newTrail(20000, 20, 99, 1, 0.1), [20010, 20019, 20020, 20000, 20030]);
        // 20,020 才啟動：20,020 × 0.1% ＝ 20.02 → 20 檔 → 20,000；回到 20,000 不動；20,030 → 20,010
        expect(stops).toEqual([19900, 19900, 20000, 20000, 20010]);
    });
});
