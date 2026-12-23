// src/lib/conditional/flatten-follow.ts — the closing orders of the 全平並取消
// rows in 需要你處理, until each has ended: an order sent into the closing call
// auction is matched only at 13:30, long after the run read the positions back.

import { listingRowFinality } from '../bracket-core';
import { refreshProtectionTrades } from '../bracket-reports';
import { accountMatches } from '../flash-account';
import { isResultUnknown } from '../order-refusal';
import { currentProtectionEnv } from '../protection-env';
import type { AccountedTrade } from '../types/order';
import type { FlattenClose } from './flatten';
import { getFlattenLeftovers, leftoverWaits, settleFlattenLeftover } from './flatten-leftovers';
import { taipeiInstant, taipeiParts } from './session';

/** What the orders of `close` filled, in shares / contracts, once all of them
 * ended; null: not known yet. */
function filledBy(close: FlattenClose, trades: readonly AccountedTrade[]): number | null {
    let filled = 0;
    for (const { id, unit } of close.orders) {
        const rows = trades.filter(t => t.order.id === id);
        const t = rows[0];
        if (!t || rows.length !== 1 || t.order.action !== close.action || !accountMatches(t.account ?? t.order.account, close.account)
            || (t.contract.target_code || t.contract.code) !== close.code || isResultUnknown(t)) return null;
        const end = listingRowFinality(t);
        if (end !== 'filled' && end !== 'ended') return null;
        filled += t.status.deal_quantity * unit;
    }
    return filled;
}

function settle(trades: readonly AccountedTrade[]): void {
    for (const l of getFlattenLeftovers()) {
        if (!l.close || l.env !== currentProtectionEnv()) continue;
        const filled = filledBy(l.close, trades);
        if (filled !== null) settleFlattenLeftover(l.id, filled);
    }
}

/** Reads of the order list for a report that never came, after the match. */
export const FOLLOW_READS_MS = [10_000, 40_000, 120_000, 300_000];
const planned = new WeakSet<FlattenClose>();
let watching = false;

/** Call after a run was recorded. The reports settle a row through the shared
 * order list; an order that rests is also looked up a few times. */
export function followFlattenCloses(): void {
    const open = getFlattenLeftovers().filter(l => l.close);
    if (!open.length) return;
    void import('../trading-state').then(s => {
        if (!watching) {
            watching = true;
            s.subscribeTradingState(() => settle(s.getTradingState().trades));
        }
        settle(s.getTradingState().trades);
    }).catch(() => undefined);
    for (const l of open) {
        if (!leftoverWaits(l) || planned.has(l.close!)) continue;
        planned.add(l.close!);
        const now = Date.now();
        const p = taipeiParts(now);
        const from = l.close!.auction ? Math.max(now, taipeiInstant(p.y, p.mo, p.d, 13, 30)) : now;
        for (const ms of FOLLOW_READS_MS) setTimeout(() => {
            const still = getFlattenLeftovers().find(x => x.id === l.id);
            if (!still?.close || !still.env || still.env !== currentProtectionEnv()) return;
            refreshProtectionTrades(still.env, still.order.account, 10_000)
                .then(rows => settle(rows.map(t => ({ ...t, account: still.order.account }) as AccountedTrade))).catch(() => undefined);
        }, from + ms - now);
    }
}
