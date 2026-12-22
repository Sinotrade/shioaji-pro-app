// src/lib/execution/background-orders.ts — what the window needs to know about
// the orders the background engine sent (#201), pure.

import type { OrderProgram } from './model';

/** The order code a background program sent `tradeId` for (the window's
 * report pipeline cannot learn it from a native New report alone). Only a
 * program of the report's account counts, and only one answer: several
 * programs claiming the id with different codes give none. */
export function orderCodeOf(list: readonly OrderProgram[], tradeId: string,
    account?: { broker_id?: string; account_id?: string } | null): string | null {
    if (!tradeId) return null;
    const codes = new Set<string>();
    for (const p of list) {
        const a = p.binding.account;
        if (account && (a.brokerId !== account.broker_id || a.accountId !== account.account_id)) continue;
        if (p.levels.some(lv => lv.orders.some(o => o.orderId === tradeId)) && p.binding.contract.orderCode) codes.add(p.binding.contract.orderCode);
    }
    return codes.size === 1 ? [...codes][0]! : null;
}

/** Fills per background order (program + slot key). */
export function backgroundFills(list: readonly OrderProgram[]): Map<string, number> {
    const out = new Map<string, number>();
    for (const p of list) for (const lv of p.levels) for (const o of lv.orders) out.set(`${p.id}/${o.key}`, o.filled);
    return out;
}

/** Some background order filled more than before (a removed program does
 * not hide another one's fill). */
export function backgroundFillsIncreased(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): boolean {
    for (const [key, filled] of after) if (filled > (before.get(key) ?? 0)) return true;
    return false;
}

/** The stock credit conditions a background program sent `tradeId` with
 * (the slot's entry or exit order spec). Unknown (null) when the spec has
 * no stock condition, the program is another account's, or several
 * programs claiming the id disagree. */
export function orderConditionsOf(list: readonly OrderProgram[], tradeId: string,
    account?: { broker_id?: string; account_id?: string } | null): { cond: string; daytradeShort: boolean } | null {
    if (!tradeId) return null;
    const found = new Map<string, { cond: string; daytradeShort: boolean }>();
    for (const p of list) {
        const a = p.binding.account;
        if (account && (a.brokerId !== account.broker_id || a.accountId !== account.account_id)) continue;
        for (const lv of p.levels) for (const o of lv.orders) {
            if (o.orderId !== tradeId) continue;
            const spec = o.role === 'exit' ? lv.exit?.order
                : lv.entry && 'order' in lv.entry ? lv.entry.order : undefined;
            if (!spec?.stockCond) return null;
            const c = { cond: spec.stockCond, daytradeShort: spec.daytradeShort === true };
            found.set(`${c.cond}:${c.daytradeShort}`, c);
        }
    }
    return found.size === 1 ? [...found.values()][0]! : null;
}

/** 期貨／選擇權的市價出場（市價或範圍市價 IOC）在 `after` 已結束但沒有全部成交，而 `before`（同一張單已在清單）還沒有：
 * 部位還在，視窗要馬上說還有幾口。沒送出的由引擎自己的 `notSent` 通知，盤別結束的由 `session.lapsed`。 */
export function exitsLeftOpen(before: readonly OrderProgram[], after: readonly OrderProgram[]): { code: string; filled: number; left: number; range: boolean }[] {
    const known = new Set(before.map(p => p.id));
    const told = new Set<string>();
    for (const p of before) for (const lv of p.levels) for (const o of lv.orders) {
        if (o.status === 'ended') told.add(`${p.id}/${o.key}`);
    }
    const out: ReturnType<typeof exitsLeftOpen> = [];
    for (const p of after) {
        if (p.kind === 'flatten' || !known.has(p.id) || p.binding.contract.market !== 'futures') continue; // 收盤前平倉有自己的結果
        for (const lv of p.levels) for (const o of lv.orders) {
            if (o.status !== 'ended' || o.filled >= o.qty || o.detail === 'sessionEnded' || told.has(`${p.id}/${o.key}`)) continue;
            const closing = o.role === 'exit' || (p.kind === 'trigger' && !p.opens);
            const spec = o.role === 'exit' ? lv.exit?.order : 'order' in lv.entry ? lv.entry.order : undefined;
            if (!closing || (spec?.priceType !== 'MKT' && spec?.priceType !== 'MKP')) continue;
            out.push({ code: p.binding.contract.orderCode, filled: o.filled, left: o.qty - o.filled, range: spec.priceType === 'MKP' });
        }
    }
    return out;
}
