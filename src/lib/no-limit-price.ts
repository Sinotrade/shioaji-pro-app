// src/lib/no-limit-price.ts — the one price every market-style order of a
// stock that takes none goes at (no-limit.ts): stops, closes, market
// buttons, 收盤前平倉. With daily limits (periodic call auction): the limit. The background engine uses the same rule.

import { inStockClosingAuction } from './conditional/flatten-text';
import { taipeiParts } from './conditional/session';
import { hasNoDailyLimits, isPlaceholderPrice, matchIntervalMin, NO_LIMIT_TEXT } from './no-limit';
import { isWarrantContract } from './contract-market';
import { fetchSnapshots } from './shioaji';
import { getLiveQuote } from './stream';
import type { ContractBase, ContractInfo } from './types/contract';
import { tickSizeFor } from './utils/ticksize';
import { warrantMarketOrderBlock } from './warrant-rules';

export type PricedContract = ContractBase & Partial<Pick<ContractInfo, 'reference' | 'limit_up' | 'limit_down'>>;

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

export interface NoLimitPrice { price: number; from: 'opposite' | 'trigger' | 'last' | 'reference' | 'limit' }

/** Best opposite price ±3%, else the price that fired the stop ±10%, else the
 * last ±10%, else the reference ±10%. A stop never asks more than its trigger
 * price ±3%: how old a best bid or ask is cannot always be told, and one left
 * from before the move would not fill. */
export function noLimitPrice(contract: ContractBase, action: 'Buy' | 'Sell',
    q: { bid?: number | null; ask?: number | null; trigger?: number | null; last?: number | null; reference?: number | null },
    throughOpposite = THROUGH_OPPOSITE): NoLimitPrice | null {
    const known = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && !isPlaceholderPrice(v);
    const through = (base: number, by: number) => marketableTick(contract, base * (action === 'Sell' ? 1 - by : 1 + by), action);
    const opposite = action === 'Sell' ? q.bid : q.ask;
    let price: number;
    let from: NoLimitPrice['from'];
    if (known(opposite)) {
        [price, from] = [through(opposite, throughOpposite), 'opposite'];
        if (known(q.trigger)) price = Math[action === 'Sell' ? 'min' : 'max'](price, through(q.trigger, throughOpposite));
    } else if (known(q.trigger)) [price, from] = [through(q.trigger, THROUGH_LAST), 'trigger'];
    else if (known(q.last)) [price, from] = [through(q.last, THROUGH_LAST), 'last'];
    else if (known(q.reference)) [price, from] = [through(q.reference, THROUGH_LAST), 'reference'];
    else return null;
    return price > 0 ? { price, from } : null;
}

const num = (v: unknown) => Number(v) || null;
const seconds = () => {
    const p = taipeiParts(Date.now());
    return (p.h * 60 + p.mi) * 60 + Math.floor(Date.now() / 1000) % 60;
};
const today = () => {
    const p = taipeiParts(Date.now());
    return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
};

/** What the live stream says of the continuous session (09:00 on): a halt
 * (trial matching), or the best prices. Of the last trade and the last best
 * prices the newer one decides: after the opening a thin ETF keeps its trial
 * trade until somebody trades. Only while subscribed on a live stream: what is
 * left from before says nothing of now. */
function liveQuote(code: string): { halted: boolean; bid?: number | null; ask?: number | null } {
    type Frame = { date?: string; time?: string; simtrade?: boolean };
    const made = (f: Frame | undefined) => {
        const day = f?.date?.replaceAll('/', '-');
        return f?.time && day === today() && f.time >= '09:00' ? f.time : '';
    };
    try {
        const q = getLiveQuote(code);
        const [tick, book] = [made(q?.tick), made(q?.bidask)];
        const newest = book && book >= tick ? q?.bidask : tick ? q?.tick : undefined;
        if (newest?.simtrade) return { halted: true };
        if (!book || q?.bidask?.simtrade) return { halted: false };
        return { halted: false, bid: num(q?.bidask?.bid_price?.[0]), ask: num(q?.bidask?.ask_price?.[0]) };
    } catch {
        return { halted: false };
    }
}

/** Matched by call auction now: before 09:00, from 13:25, and a halt in
 * between, which only the live quote tells. Its quotes are not firm orders,
 * and it takes no IOC. */
function inCallAuction(code: string): boolean {
    const s = seconds();
    return s < 9 * 3600 || s >= (13 * 60 + 25) * 60 || liveQuote(code).halted;
}

/** The snapshot's `datetime` is the time of the last trade, also for its best
 * bid and ask: those have no time of their own, are not cleared overnight or
 * in a halt, and are trial quotes from 08:30. Only a trade of today says that
 * they are of today's session. */
function tradedToday(datetime: unknown): boolean {
    return String(datetime ?? '').slice(0, 10).replaceAll('/', '-') === today();
}

/** A stop does not wait longer for the quote. */
export const SNAPSHOT_WAIT_MS = 1000;

/** The price now: the live best prices, else those of a snapshot read for
 * this order. `last`: the last price the caller knows, when that read fails;
 * `trigger`: the price that fired a stop.
 * Throws (nothing was sent) without any price. */
export async function readNoLimitPrice(contract: PricedContract, action: 'Buy' | 'Sell',
    last?: number | null, trigger?: number | null): Promise<NoLimitPrice> {
    const periodic = !hasNoDailyLimits(contract) && matchIntervalMin(contract) !== null;
    const notSent = (text: string) => Object.assign(new Error(text), { mutationNotStarted: true as const });
    const noLimits = '這檔採分盤集合競價、不收市價單，又查不到今天的漲跌停價，未送出；請自行以限價處理';
    if (periodic) {
        // a foreign-underlying warrant has no limits to send at (權證規則)
        const foreign = warrantMarketOrderBlock(contract);
        if (foreign) throw notSent(foreign);
        const limit = Number(contract.limit_up) >= 99_000 ? null : num(action === 'Sell' ? contract.limit_down : contract.limit_up);
        if (limit && limit > 0) return { price: limit, from: 'limit' };
        // a warrant looked up by its code states no limits, nor its underlying
        // (whose list has them), and one of foreign assets has placeholders:
        // priced by the quotes below, not left unsent
        if (!isWarrantContract(contract)) throw notSent(noLimits);
    }
    const known = inCallAuction(contract.code) ? null : liveQuote(contract.code);
    let snap: Awaited<ReturnType<typeof fetchSnapshots>>[number] | null = null;
    // a live price of the side it trades with: nothing to wait for
    if (!(action === 'Sell' ? known?.bid : known?.ask)) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        snap = await Promise.race([
            Promise.resolve().then(() => fetchSnapshots([contract])).then(rows => rows.find(r => r.code === contract.code) ?? null),
            new Promise<null>(done => { timer = setTimeout(() => done(null), SNAPSHOT_WAIT_MS); }),
        ]).catch(() => null).finally(() => clearTimeout(timer));
    }
    const auction = inCallAuction(contract.code);
    const live = auction ? null : liveQuote(contract.code);
    const traded = tradedToday(snap?.datetime);
    const firm = snap && traded && !auction && !inStockClosingAuction() ? snap : null;
    const reference = num(contract.reference);
    const close = num(snap?.close);
    const price = noLimitPrice(contract, action, {
        bid: live?.bid ?? num(firm?.buy_price), ask: live?.ask ?? num(firm?.sell_price), trigger: num(trigger),
        // a trade of another day is older than today's reference
        last: (traded ? close : null) ?? num(last), reference: reference ?? close,
        // a call auction trades at one price: a wider limit costs nothing, and
        // it must still be good at the next match, minutes away
    }, periodic ? THROUGH_LAST : THROUGH_OPPOSITE);
    if (!price) throw notSent(periodic ? noLimits : NO_LIMIT_TEXT.noPrice);
    return price;
}

/** Like a market order it does not rest, except where a call auction matches
 * it (which takes no IOC): before the opening, into the close, in a halt, and
 * all day for a stock matched periodically. */
export const noLimitOrderType = (contract: ContractBase): 'ROD' | 'IOC' =>
    inStockClosingAuction() || inCallAuction(contract.code) || matchIntervalMin(contract) !== null ? 'ROD' : 'IOC';

/** A manual order priced without a quote on the other side: why it is asked. */
export const noQuoteText = (p: NoLimitPrice): string | undefined => p.from === 'opposite' || p.from === 'limit' ? undefined
    : `沒有買賣報價，限價依${{ trigger: '觸發價', last: '最近成交價', reference: '參考價' }[p.from]} ±10% 計算，請確認價格`;
