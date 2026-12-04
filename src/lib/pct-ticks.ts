// src/lib/pct-ticks.ts — 百分比換成合法跳動點的檔數。
// 閃電下單的停損停利（送單那一刻換）和移動停損的「拉回 %」（trigger-engine 每次創新高、新低重算）共用。

import { fixedTickOf, stepPrice } from './utils/ticksize';

/** 算跳動點要的商品資料（同 stepPrice） */
type TickContract = Parameters<typeof stepPrice>[0];

/** 百分比換成檔數最多走幾檔（那斯達克期貨 0.25 點一檔的 100% 約 8 萬多檔，也在範圍內） */
export const PCT_MAX_TICKS = 200_000;

/**
 * 百分比換成檔數：從 base 往 dir（+1 往上、−1 往下）走，最接近 base ×（1 ＋ dir × pct%）的合法跳動點是第幾檔。
 * 一格一格照交易所的跳動點走（跨級距也對）；一樣近取靠近 base 的那一檔；至少 1 檔。
 * 往下 100% 以上（目標價到 0 以下）回 null：停損停利放在 0 以下等於沒有設，不拿最低價充數。
 * 目標價大於 0、但比最低的合法價還低：最接近的就是最低的合法價。
 * base 已經是最低價（下面沒有價）、往上走超過 maxTicks 也回 null
 */
export function pctToTicks(contract: TickContract, base: number, pct: number, dir: 1 | -1, maxTicks = PCT_MAX_TICKS): number | null {
    if (!(base > 0) || !(pct > 0) || !Number.isFinite(pct)) return null;
    const target = base * (1 + (dir * pct) / 100);
    if (!(target > 0)) return null;
    // 跳動點固定（指數期等）：直接算，結果同下面一格一格走
    const fixed = fixedTickOf(contract);
    if (fixed !== null) {
        const q = Math.abs(target - base) / fixed;
        if (Math.ceil(q - 1e-9) > maxTicks) return null; // 要走超過 maxTicks 才到
        let n = Math.floor(q + 1e-9);
        if (q - n > 0.5 + 1e-9) n += 1; // 一樣近取靠近 base 的
        n = Math.max(1, n);
        if (dir > 0) return n;
        const lowest = Math.ceil(base / fixed - 1e-9) - 1; // 往下最多走幾檔還大於 0
        return lowest >= 1 ? Math.min(n, lowest) : null;
    }
    let n = 0;
    let px = base;
    while (n < maxTicks) {
        const next = stepPrice(contract, px, dir);
        // 再走一檔就到 0 以下：目標比最低價還低，px（最低的合法價）就是最接近的
        if (!(next > 0)) return n > 0 ? n : null;
        if (Math.abs(next - px) < 1e-12) return null;
        if (dir > 0 ? next >= target - 1e-9 : next <= target + 1e-9) {
            const before = Math.abs(target - px);
            const after = Math.abs(next - target);
            return Math.max(1, after < before - 1e-9 ? n + 1 : n);
        }
        px = next;
        n += 1;
    }
    return null;
}
