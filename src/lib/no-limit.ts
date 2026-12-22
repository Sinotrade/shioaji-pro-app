// src/lib/no-limit.ts — stocks the exchanges take no market order of: those
// without daily price limits (foreign-asset and foreign-bond ETFs, common stock
// in its first days of listing) and those matched by periodic call auction.
//
// The exchanges take no market order of them at any time (TWSE 營業細則
// 58-8; TPEx 業務規則 35-12, docs/qa/warrant-rules.md) and the listing states
// 99999.95 or 99995 / 0.01: placeholders, not prices to send. What goes out
// instead is in no-limit-price.ts. Warrants have rules of their own
// (warrant-rules.ts) and are not covered here.
//
// Periodic call auction (分盤集合競價: 處置, 變更交易 with it, 管理股票): the
// same articles, and 電腦作業手冊 error 49 (集合競價時段不可輸入市價、IOC、FOK).
// Only a limit good for the day is taken, all day; it waits for the next match.

import { contractMarket, isWarrantContract } from './contract-market';
import { isOddLot } from './odd-lot';
import { punishIntervalMin } from './punish-list';
import type { StockOrderLot } from './types/order';
import type { ContractBase } from './types/contract';

type Listed = { disposition_match_interval_min?: number | null; limit_up?: number; limit_down?: number; security_type?: string | null; code?: string } | null | undefined;

export const NO_LIMIT_TEXT = {
    market: '這檔沒有漲跌幅限制，交易所不收市價單；請改用限價',
    placeholder: '這檔沒有漲跌幅限制，99999.95 與 0.01 不是漲跌停價；請輸入要送出的限價',
    noPrice: '這檔沒有漲跌幅限制、不收市價單，又查不到買賣報價、成交價或參考價，未送出；請自行以限價處理',
    ticket: '這檔沒有漲跌幅限制，不能下市價，請用限價',
    /** instead of 市價 in a label */
    style: '限價（無漲跌幅，不收市價）',
    rest: '沒成交的部分不會自動重送，請核對委託與持倉',
} as const;

export const isPlaceholderPrice = (p: number) => p >= 99_000 || p <= 0.01;

export function hasNoDailyLimits(contract: Listed): boolean {
    if (!contract || contractMarket(contract.security_type as ContractBase['security_type']) !== 'S' || isWarrantContract(contract as ContractBase)) return false;
    return Number(contract.limit_up) >= 99_000 && Number(contract.limit_down) <= 0.01;
}

/** Minutes between the matches of a stock matched only by call auction; null:
 * continuous trading. A warrant's contract does not state it: today's list of
 * 處置 does, by code (punish-list.ts); null too when that could not be read. */
export function matchIntervalMin(contract: Listed): number | null {
    if (!contract || contractMarket(contract.security_type as ContractBase['security_type']) !== 'S') return null;
    const min = Number(contract.disposition_match_interval_min);
    if (min > 0) return min;
    return isWarrantContract(contract as ContractBase) ? punishIntervalMin(contract.code) : null;
}

/** No market order, at any time of the day: a limit goes out instead. */
export const refusesMarket = (contract: Listed): boolean => hasNoDailyLimits(contract) || matchIntervalMin(contract) !== null;

export const nextMatchText = (min: number) => `等下一次撮合（約每 ${min} 分鐘）`;

/** What a market-style order of it is instead of 市價; null: 市價. */
export function marketStyleText(contract: Listed): string | null {
    const min = matchIntervalMin(contract);
    if (min !== null) return `限價（分盤集合競價，不收市價），${nextMatchText(min)}`;
    return hasNoDailyLimits(contract) ? NO_LIMIT_TEXT.style : null;
}

/** What becomes of the part not filled at once. */
export function restText(contract: Listed): string {
    const min = matchIntervalMin(contract);
    return min === null ? NO_LIMIT_TEXT.rest : `這檔採分盤集合競價，委託會${nextMatchText(min)}`;
}

export function noLimitMarketBlock(contract: Listed): string | null {
    const min = matchIntervalMin(contract);
    if (min !== null) return `這檔採分盤集合競價（約每 ${min} 分鐘撮合一次），交易所只收限價當日有效（ROD）委託`;
    return hasNoDailyLimits(contract) ? NO_LIMIT_TEXT.market : null;
}
/** The same in the ticket, in few words. */
export const ticketMarketNote = (contract: Listed): string => matchIntervalMin(contract) === null
    ? NO_LIMIT_TEXT.ticket : `這檔約每 ${matchIntervalMin(contract)} 分鐘撮合一次，只能下限價 ROD`;

/** Why a NEW 二擇一 leg cannot be 觸價後限價: a 'fill' OCO keeps the other
 * side on hold until the order is final, and a limit of a periodic auction
 * may rest all day (no IOC there). One already saved still goes out. */
export function restingOcoProblem(contract: Listed, t: { ocoMode?: 'trigger' | 'fill'; send?: { type: string }; orderLot?: StockOrderLot }): string | null {
    if (t.ocoMode !== 'fill' || t.send?.type !== 'LMT' || isOddLot(t.orderLot) || matchIntervalMin(contract) === null) return null;
    return '這檔採分盤集合競價，限價委託可能整天掛著不成交，這段時間另一邊不會盯價。請把送出方式改成「市價」（這檔會以漲跌停價限價送出），或把另一邊改成「任一觸發就刪除」';
}

/** Why the exchange would refuse this order of such a stock; null: fine. */
export function noLimitOrderProblem(contract: Listed, o: { price_type?: string; price?: number; order_type?: string; order_lot?: StockOrderLot }): string | null {
    if (matchIntervalMin(contract) !== null && !isOddLot(o.order_lot)
        && ((o.price_type !== undefined && o.price_type !== 'LMT') || (o.order_type !== undefined && o.order_type !== 'ROD'))) return noLimitMarketBlock(contract);
    if (!hasNoDailyLimits(contract)) return null;
    if (o.price_type !== undefined && o.price_type !== 'LMT') return NO_LIMIT_TEXT.market;
    return o.price !== undefined && o.price > 0 && isPlaceholderPrice(o.price) ? NO_LIMIT_TEXT.placeholder : null;
}
