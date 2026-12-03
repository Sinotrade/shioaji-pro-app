// src/lib/conditional/trailing.ts — 移動停損 (#226): a stop that follows
// the best price after the position is in profit, and only ever moves in the
// position's favour. Pure: the trigger engine feeds it prices and stores the
// state on the stop trigger.
//
// Long (short mirrored): from the first watched price on, the extreme H =
// max(H, P) is tracked. Once P ≥ base + A ticks it is active: stop =
// max(stop, H − D ticks) and the anchor is H. After that the stop moves only
// when H has gone at least S ticks past the anchor — straight to the latest
// H − D (one jump, never step by step). Ticks follow the legal price ladder.
//
// The panels always send S = 1: every new tick of H moves the stop to H − D
// (an order saved with another S keeps it). distancePct: D as a percentage of
// H, recomputed at every new extreme (the legal price nearest H × (1 ∓ %), at
// least one tick); when it cannot be computed, distanceTicks is used.

/** 一張括號單的移動停損規則（檔數）。distancePct：拉回最高（空單：最低）的幾 %，有給就每次用最高（最低）價重算 */
export type TrailRules = { activateTicks: number; distanceTicks: number; stepTicks: number; distancePct?: number };

export interface TrailState {
    /** cost basis the activation is measured from */
    base: number;
    /** 獲利 N 檔後啟動 */
    activateTicks: number;
    /** 最高（低）點拉回 N 檔（distancePct 有給時是備用） */
    distanceTicks: number;
    /** 每 N 檔移動（介面送的都是 1＝每一跳動點都調整；舊單可能存著別的數字） */
    stepTicks: number;
    /** 拉回最高（低）點的幾 %，每次創新高（低）重算 */
    distancePct?: number;
    active: boolean;
    extreme: number | null;
    anchor: number | null;
}

export type Steps = (price: number, ticks: number) => number;
/** 從 price 往 dir（+1 往上、−1 往下）走 pct %，最接近的合法跳動點是第幾檔（至少 1）；算不出來 null */
export type PctTicks = (price: number, pct: number, dir: 1 | -1) => number | null;

export function newTrail(base: number, activateTicks: number, distanceTicks: number, stepTicks: number, distancePct?: number): TrailState {
    return { base, activateTicks, distanceTicks, stepTicks, ...(distancePct !== undefined && distancePct > 0 ? { distancePct } : {}),
        active: false, extreme: null, anchor: null };
}

/** One price. `long`: the stop sells below; otherwise it buys back above.
 * `pctTicks`: how a 拉回 % becomes ticks at a price (none → distanceTicks). */
export function trailStep(long: boolean, stop: number, s: TrailState, price: number, step: Steps, pctTicks?: PctTicks): { stop: number; state: TrailState } {
    const dir = long ? 1 : -1;
    const better = (a: number, b: number) => (long ? Math.max(a, b) : Math.min(a, b));
    const extreme = s.extreme === null ? price : better(s.extreme, price);
    let state: TrailState = { ...s, extreme };
    let next = stop;
    const reached = (p: number, level: number) => (long ? p >= level : p <= level);
    // 最高（低）點拉回多少檔：用 % 的每次照這個價重算，算不出來就用檔數
    const pulled = (h: number) => {
        const n = s.distancePct !== undefined && s.distancePct > 0 && pctTicks ? pctTicks(h, s.distancePct, long ? -1 : 1) : null;
        return step(h, -dir * (n !== null && n >= 1 ? n : s.distanceTicks));
    };
    if (!s.active) {
        if (reached(price, step(s.base, dir * s.activateTicks))) {
            next = better(stop, pulled(extreme));
            state = { ...state, active: true, anchor: extreme };
        }
    } else if (s.anchor !== null && reached(extreme, step(s.anchor, dir * Math.max(1, s.stepTicks)))) {
        next = better(stop, pulled(extreme));
        state = { ...state, anchor: extreme };
    }
    return { stop: next, state };
}
