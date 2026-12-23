// src/lib/conditional/flatten-text.ts — 全平並取消 quantity wording (#226), pure.

import { hasNoDailyLimits, marketStyleText, refusesMarket } from '../no-limit';
import { taipeiParts } from './session';

/** The stock closing call auction (13:25–13:30, matched once at 13:30): the
 * exchanges take no market / IOC / FOK order in it (TWSE 作業手冊 O-001-A10,
 * 訊息代號 49; TPEx the same). Starts `leadS` early: an order sent moments
 * before 13:25 could arrive after it, and a limit at the price limit fills
 * like a market order until then. */
export function inStockClosingAuction(now = Date.now(), leadS = 10): boolean {
    const p = taipeiParts(now);
    const s = (p.h * 60 + p.mi) * 60 + Math.floor(now / 1000) % 60;
    return p.dow !== 0 && p.dow !== 6 && s >= (13 * 60 + 25) * 60 - leadS && s < (13 * 60 + 30) * 60;
}

/** 「8 張＋6 股」 / 「2 口」: whole lots and the odd remainder of a stock. */
export function quantityText(market: 'stock' | 'futures', quantity: number): string {
    if (market === 'futures') return `${quantity} 口`;
    const lots = Math.floor(quantity / 1000);
    const odd = quantity % 1000;
    return [lots > 0 ? `${lots} 張` : '', odd > 0 ? `${odd} 股` : ''].filter(Boolean).join('＋') || '0 股';
}

/** How a close goes out: futures 範圍市價; stocks 整股市價、零股限價 (`auction`:
 * in the closing call auction whole lots go as a limit too; `contract`: some
 * stocks take no market order at any time). */
export function closeHowText(market: 'stock' | 'futures', quantity: number, auction = false, contract?: Parameters<typeof marketStyleText>[0]): string {
    if (market === 'futures') return '範圍市價';
    if (hasNoDailyLimits(contract) || (quantity >= 1000 && refusesMarket(contract))) return marketStyleText(contract)!;
    if (auction && quantity >= 1000) return '限價（漲跌停價），13:30 收盤撮合';
    const lots = Math.floor(quantity / 1000);
    const odd = quantity % 1000;
    return lots > 0 && odd > 0 ? '整股市價、零股限價' : odd > 0 ? '零股限價' : '整股市價';
}

type ScopeAccount = { account_type: 'S' | 'F'; broker_id: string; account_id: string };

/** 再平倉: one scope per account (full key), each with only its remaining products. */
export function remainingScopes(remaining: readonly { account: ScopeAccount; code: string }[]): { type: 'code'; codes: string[]; account: ScopeAccount }[] {
    const byAccount = new Map<string, { account: ScopeAccount; codes: Set<string> }>();
    for (const o of remaining) {
        const key = `${o.account.account_type}:${o.account.broker_id}:${o.account.account_id}`;
        const g = byAccount.get(key) ?? { account: o.account, codes: new Set<string>() };
        g.codes.add(o.code);
        byAccount.set(key, g);
    }
    return [...byAccount.values()].map(g => ({ type: 'code' as const, codes: [...g.codes], account: g.account }));
}
