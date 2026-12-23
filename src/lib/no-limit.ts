// src/lib/no-limit.ts — stocks without daily price limits (foreign-asset and
// foreign-bond ETFs, common stock in its first days of listing).
//
// The exchanges take no market order of them at any time (TWSE 營業細則
// 58-8; TPEx 業務規則 35-12, docs/qa/warrant-rules.md) and the listing states
// 99999.95 or 99995 / 0.01: placeholders, not prices to send. What goes out
// instead is in no-limit-price.ts. Warrants have rules of their own
// (warrant-rules.ts) and are not covered here.

import { contractMarket, isWarrantContract } from './contract-market';
import type { ContractBase } from './types/contract';

type Listed = { limit_up?: number; limit_down?: number; security_type?: string | null; code?: string } | null | undefined;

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

export const noLimitMarketBlock = (contract: Listed): string | null => hasNoDailyLimits(contract) ? NO_LIMIT_TEXT.market : null;

/** Why the exchange would refuse this order of such a stock; null: fine. */
export function noLimitOrderProblem(contract: Listed, o: { price_type?: string; price?: number }): string | null {
    if (!hasNoDailyLimits(contract)) return null;
    if (o.price_type !== undefined && o.price_type !== 'LMT') return NO_LIMIT_TEXT.market;
    return o.price !== undefined && o.price > 0 && isPlaceholderPrice(o.price) ? NO_LIMIT_TEXT.placeholder : null;
}
