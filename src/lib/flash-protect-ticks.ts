// src/lib/flash-protect-ticks.ts — 閃電下單自動停損停利：送出進場單那一刻把百分比換成檔數。
// 要用跳動點級距（tick-bands），所以不放在 flash-trigger：flash-trigger 沒有 I/O，桌面殼層
// （tauri.ts 經 flash-account）也會載入它，QA 模式載入時不能碰到 API 位址。

import type { TrailRules } from './conditional/trailing';
import { protectLegUsesPct, protectTrailPartUsesPct, protectTrailUsesPct, protectUsesPct, type FlashProtect, type ProtectTicks } from './flash-trigger';
import { PCT_MAX_TICKS, pctToTicks } from './pct-ticks';
import { bandTickFor } from './tick-bands';
import type { Action } from './types/order';
import { stepPrice } from './utils/ticksize';

/** 算跳動點要的商品資料（同 stepPrice） */
type TickContract = Parameters<typeof stepPrice>[0];

/**
 * 送進場單那一刻：把百分比換成檔數（refPrice＝這筆進場的參考價：點價的價、市價用現價、觸價用觸發價）。
 * 用到百分比、但商品資料或參考價不對、跳動點級距還沒載入、換不出來的，回原因（這筆不送）
 */
export function resolveProtectTicks(p: FlashProtect, at: { contract: TickContract | null | undefined; refPrice: number | null | undefined; action: Action }): ProtectTicks | string {
    if (!protectUsesPct(p)) return { stopTicks: p.stopTicks, takeTicks: p.takeTicks };
    const c = at.contract;
    const ref = at.refPrice;
    if (!c) return '商品資料還沒載入，停損停利的百分比沒辦法換算，這筆沒有送出';
    if (!(typeof ref === 'number' && ref > 0)) return '還沒有參考價，停損停利的百分比沒辦法換算，這筆沒有送出';
    // 有交易所級距表的商品（個股期貨等）：級距表還沒載入就不換（不用猜的跳動點算）
    const rule = (c as { tick_rule?: string }).tick_rule;
    if (rule && (c.security_type === 'FUT' || c.security_type === 'OPT') && bandTickFor(rule, ref) === undefined) {
        stepPrice(c, ref, 1); // 順便開始載入級距表
        return '跳動點級距載入中，停損停利的百分比還沒辦法換算，這筆沒有送出（請再按一次）';
    }
    const dir: 1 | -1 = at.action === 'Buy' ? 1 : -1;
    // 換不出來的原因：往下 100% 以上會到 0 以下（等於沒有設）；其他是走太遠或下面已經沒有價
    const noPrice = (what: string, pct: number | undefined, d: 1 | -1) => (d === -1 && pct !== undefined && pct >= 100
        ? `${what} ${pct}% 會到 0 以下，等於沒有設（${at.action === 'Buy' ? '買進' : '賣出'}時要小於 100%），這筆沒有送出`
        : `${what} ${pct ?? '?'}% 換不出合法的價（要走超過 ${PCT_MAX_TICKS.toLocaleString('en-US')} 檔，或下面已經沒有價），這筆沒有送出`);
    let stopTicks = p.stopTicks;
    if (protectLegUsesPct(p, 'stop')) {
        const n = p.stopPct === undefined ? null : pctToTicks(c, ref, p.stopPct, dir === 1 ? -1 : 1);
        if (n === null) return noPrice('停損', p.stopPct, dir === 1 ? -1 : 1);
        stopTicks = n;
    }
    let takeTicks = p.takeTicks;
    if (protectLegUsesPct(p, 'take')) {
        if (p.takePct === null || p.takePct === undefined) takeTicks = null;
        else {
            const n = pctToTicks(c, ref, p.takePct, dir);
            if (n === null) return noPrice('停利', p.takePct, dir);
            takeTicks = n;
        }
    }
    if (!protectTrailUsesPct(p) || !p.trail) return { stopTicks, takeTicks };
    // 移動出場：啟動、回吐各看各的單位。啟動（獲利幾 %）往獲利的方向換成檔數；回吐的 % 交給引擎每次創新高
    // （新低）用那個價重算，這裡照參考價換的 distanceTicks 是備用（背景執行、算不出來時用）
    const trail: TrailRules = { activateTicks: p.trail.activateTicks, distanceTicks: p.trail.distanceTicks, stepTicks: 1 };
    if (protectTrailPartUsesPct(p, 'activate')) {
        const a = p.activatePct;
        const n = a === undefined ? null : a > 0 ? pctToTicks(c, ref, a, dir) : 0;
        if (n === null) return noPrice('移動出場的啟動', a, dir);
        trail.activateTicks = n;
    }
    if (protectTrailPartUsesPct(p, 'distance')) {
        const n = p.distancePct === undefined ? null : pctToTicks(c, ref, p.distancePct, dir === 1 ? -1 : 1);
        if (n === null) return noPrice('移動出場的回吐', p.distancePct, dir === 1 ? -1 : 1);
        trail.distanceTicks = n;
        trail.distancePct = p.distancePct;
    }
    return { stopTicks, takeTicks, trail };
}
