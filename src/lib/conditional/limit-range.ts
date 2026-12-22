// src/lib/conditional/limit-range.ts — 觸價後限價 (trigger ± N ticks) against
// today's limit-up / limit-down, told while the form is filled in: at the
// trigger a stock order outside them is not sent (trigger-engine orderPlanFor).

import { beyondWidenedLimits, hasPriceLimits, limitsCurrent } from '../limit-state';
import { bandTickFor } from '../tick-bands';
import type { ContractBase, ContractInfo } from '../types/contract';
import { stepPrice } from '../utils/ticksize';
import { fmtNum, taipeiParts } from './session';

/** The most ticks a trigger's limit may be away (the engine refuses more). */
const MAX_TICKS = 50;

export interface OutsideLimit {
    price: number;
    side: 'up' | 'down';
    limit: number;
    /** The ticks that put the order exactly at the limit; null: none within ±50 */
    ticks: number | null;
    text: string;
}

/** Null: inside, or not known (no limits, or not today's; the tick table is not loaded). */
export function outsideLimit(contract: ContractBase, trigger: number, ticks: number, now = Date.now()): OutsideLimit | null {
    const c = contract as ContractBase & Partial<ContractInfo>;
    if (!hasPriceLimits(c as ContractInfo) || !limitsCurrent(c, now)) return null;
    // options keep the day session's limits all night: not the night's own (#659)
    const t = taipeiParts(now);
    if (c.security_type === 'OPT' && (t.h >= 15 || t.h * 60 + t.mi < 7 * 60 + 45)) return null;
    if (c.tick_rule && bandTickFor(c.tick_rule, trigger) === undefined) return null;
    const price = ticks === 0 ? trigger : stepPrice(c, trigger, ticks);
    const up = Number(c.limit_up);
    const down = Number(c.limit_down);
    if (!Number.isFinite(price) || (price <= up && price >= down)) return null;
    const side = price > up ? 'up' : 'down';
    const limit = side === 'up' ? up : down;
    let at: number | null = trigger === limit ? 0 : null;
    const dir = limit > trigger ? 1 : -1;
    for (let n = 1, p = trigger; at === null && n <= MAX_TICKS; n++) {
        p = stepPrice(c, p, dir);
        if (p === limit) at = dir * n;
        else if ((limit - p) * dir < 0) break;
    }
    const name = side === 'up' ? '漲停' : '跌停';
    return { price, side, limit, ticks: at, text: `限價 ${fmtNum(price)} ${side === 'up' ? '高於' : '低於'}今天${name} ${fmtNum(limit)}，`
        // futures limits widen in steps during the session; the contract has the first step only
        + ((c.security_type === 'FUT' || c.security_type === 'OPT') && !beyondWidenedLimits(c, price, now) ? '期交所沒有放寬漲跌幅時會被退單' : '今天觸發時不會送出') };
}
