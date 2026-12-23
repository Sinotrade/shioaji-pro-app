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
import { FOLLOW_END_MS, getFlattenLeftovers, leftoverWaits, settleFlattenLeftover, stopWaiting } from './flatten-leftovers';

/** What the orders of `close` filled so far, in shares / contracts, and
 * whether all of them ended; null: one is not found or its row is not clear. */
function progressOf(close: FlattenClose, trades: readonly AccountedTrade[]): { filled: number; ended: boolean } | null {
    let filled = 0;
    let ended = true;
    for (const { id, unit } of close.orders) {
        const rows = trades.filter(t => t.order.id === id);
        const t = rows[0];
        if (!t || rows.length !== 1 || t.order.action !== close.action || !accountMatches(t.account ?? t.order.account, close.account)
            || (t.contract.target_code || t.contract.code) !== close.code || isResultUnknown(t)) return null;
        const end = listingRowFinality(t);
        if (end === 'inconsistent' || !Number.isFinite(t.status.deal_quantity)) return null;
        if (end !== 'filled' && end !== 'ended') ended = false;
        filled += t.status.deal_quantity * unit;
    }
    return { filled, ended };
}

function settle(trades: readonly AccountedTrade[]): void {
    for (const l of getFlattenLeftovers()) {
        if (!l.close || l.env !== currentProtectionEnv()) continue;
        const now = progressOf(l.close, trades);
        if (now?.ended) settleFlattenLeftover(l.id, now.filled);
    }
}

/** Reads of the order list for a report that never came: after the 13:30 match
 * and, for a limit that rests at another time, after it was sent. */
export const FOLLOW_READS_MS = [10_000, 40_000, 120_000, 300_000];
/** By then the list shows what the match filled. */
const MATCH_SHOWN_MS = 30_000;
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
        if (!leftoverWaits(l) || !l.until || planned.has(l.close!)) continue;
        planned.add(l.close!);
        lookUp(l.id, l.close!, l.until - FOLLOW_END_MS, l.until);
    }
}

function lookUp(id: string, close: FlattenClose, match: number, until: number): void {
    const now = Date.now();
    let found = false; // seen in the order list at all
    let filled: number | null = null; // after the match
    const read = async () => {
        const l = getFlattenLeftovers().find(x => x.id === id);
        if (!l?.close || !l.env || l.env !== currentProtectionEnv()) return;
        const asked = Date.now();
        try {
            const rows = (await refreshProtectionTrades(l.env, close.account, 10_000)).map(t => ({ ...t, account: close.account }) as AccountedTrade);
            const seen = progressOf(close, rows);
            if (seen) {
                found = true;
                if (asked >= match + MATCH_SHOWN_MS) filled = seen.filled;
            }
            settle(rows);
        } catch { /* the next look */ }
    };
    for (const ms of FOLLOW_READS_MS) {
        if (match > now) setTimeout(() => void read(), match + ms - now);
        // never found by the last look: it is not waited for until the close
        if (!close.auction) setTimeout(() => void read().then(() => { if (!found && ms === FOLLOW_READS_MS.at(-1)) stopWaiting(id, null); }), ms);
    }
    setTimeout(() => stopWaiting(id, filled), until - now);
}
