// src/lib/no-limit-price.ts — the one price every market-style order of a
// stock without daily limits goes at (no-limit.ts): stops, closes, market
// buttons, 收盤前平倉. The background engine uses the same rule.

import { inStockClosingAuction } from './conditional/flatten-text';
import { taipeiParts } from './conditional/session';
import { isPlaceholderPrice, NO_LIMIT_TEXT } from './no-limit';
import { fetchSnapshots } from './shioaji';
import { getQuote } from './stream';
import type { ContractBase, ContractInfo } from './types/contract';
import { tickSizeFor } from './utils/ticksize';

export type PricedContract = ContractBase & Partial<Pick<ContractInfo, 'reference'>>;

/** Through the best opposite price. The part of an IOC that would trade
 * beyond 3.5% is cancelled (營業細則 58-3): stay inside. */
export const THROUGH_OPPOSITE = 0.03;
/** Through the last (or reference) price, when nobody quotes the other side. */
export const THROUGH_LAST = 0.1;

/** `price` on the tick grid, rounded the way that fills: a sell down, a buy up. */
export function marketableTick(contract: ContractBase, price: number, action: 'Buy' | 'Sell'): number {
    const fx = (v: number) => Math.round(v * 10_000);
    const tick = fx(tickSizeFor(contract, price));
    const steps = fx(price) / tick;
    return (action === 'Buy' ? Math.ceil(steps) : Math.floor(steps)) * tick / 10_000;
}

export interface NoLimitPrice { price: number; from: 'opposite' | 'last' | 'reference' }

/** Best opposite price ±3%, else the last ±10%, else the reference ±10%. */
export function noLimitPrice(contract: ContractBase, action: 'Buy' | 'Sell',
    q: { bid?: number | null; ask?: number | null; last?: number | null; reference?: number | null }): NoLimitPrice | null {
    const known = (v: number | null | undefined) => typeof v === 'number' && Number.isFinite(v) && v > 0 && !isPlaceholderPrice(v);
    const opposite = action === 'Sell' ? q.bid : q.ask;
    const from = known(opposite) ? 'opposite' : known(q.last) ? 'last' : known(q.reference) ? 'reference' : null;
    if (from === null) return null;
    const by = from === 'opposite' ? THROUGH_OPPOSITE : THROUGH_LAST;
    const base = (from === 'opposite' ? opposite : from === 'last' ? q.last : q.reference) as number;
    const price = marketableTick(contract, base * (action === 'Sell' ? 1 - by : 1 + by), action);
    return price > 0 ? { price, from } : null;
}

/** Matched by call auction now: before 09:00, from 13:25, and a halt in
 * between, which only the live quote tells. Its quotes are not firm orders,
 * and it takes no IOC. */
function inCallAuction(code: string): boolean {
    const p = taipeiParts(Date.now());
    const minute = p.h * 60 + p.mi;
    if (minute < 9 * 60 || minute >= 13 * 60 + 25) return true;
    try {
        const q = getQuote(code);
        return !!(q?.bidask?.simtrade || q?.tick?.simtrade);
    } catch {
        return false;
    }
}

/** The snapshot's `datetime` is the time of the last trade; its best bid and
 * ask are the current ones, whatever that time (checked on thin ETFs whose
 * last trade was weeks old). So the date only says whether `close` is today's. */
function tradedToday(datetime: unknown): boolean {
    const m = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(String(datetime ?? ''));
    const p = taipeiParts(Date.now());
    return !!m && Number(m[1]) === p.y && Number(m[2]) === p.mo && Number(m[3]) === p.d;
}

/** A stop does not wait longer for the quote. */
export const SNAPSHOT_WAIT_MS = 1000;
const num = (v: unknown) => Number(v) || null;

/** The price now, from a snapshot read for this order (never a quote left in
 * the App). `last`: the last price the caller knows, when that read fails.
 * Throws (nothing was sent) without any price. */
export async function readNoLimitPrice(contract: PricedContract, action: 'Buy' | 'Sell', last?: number | null): Promise<NoLimitPrice> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const snap = await Promise.race([
        Promise.resolve().then(() => fetchSnapshots([contract])).then(rows => rows.find(r => r.code === contract.code) ?? null),
        new Promise<null>(done => { timer = setTimeout(() => done(null), SNAPSHOT_WAIT_MS); }),
    ]).catch(() => null).finally(() => clearTimeout(timer));
    const firm = snap && !inCallAuction(contract.code) ? snap : null;
    const reference = num(contract.reference);
    const close = num(snap?.close);
    const price = noLimitPrice(contract, action, {
        bid: num(firm?.buy_price), ask: num(firm?.sell_price),
        // a trade of another day is older than today's reference
        last: (tradedToday(snap?.datetime) ? close : null) ?? num(last), reference: reference ?? close,
    });
    if (!price) throw Object.assign(new Error(NO_LIMIT_TEXT.noPrice), { mutationNotStarted: true as const });
    return price;
}

/** Like a market order it does not rest, except into a call auction (which
 * takes no IOC): before the opening, into the close, in a halt. */
export const noLimitOrderType = (code: string): 'ROD' | 'IOC' => inStockClosingAuction() || inCallAuction(code) ? 'ROD' : 'IOC';

/** A manual order priced without a quote on the other side: why it is asked. */
export const noQuoteText = (p: NoLimitPrice): string | undefined => p.from === 'opposite' ? undefined
    : `沒有買賣報價，限價依${p.from === 'last' ? '最近成交價' : '參考價'} ±10% 計算，請確認價格`;
