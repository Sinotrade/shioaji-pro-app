// src/lib/book-lock.ts：鎖漲停／鎖跌停判定（五檔、閃電下單共用一份；只有判定，字樣與提示在 market-order-text）
//
// 規則：即時五檔（快照不算）、行情與交易狀態連線中、漲跌停是今天的、商品有漲跌停，而且
// - 鎖漲停：買一價＝漲停價、賣方五檔沒有掛單也沒有市價賣、市價買 >= MARKET_LOCK_MIN 張
// - 鎖跌停：賣一價＝跌停價、買方五檔沒有掛單也沒有市價買、市價賣 >= MARKET_LOCK_MIN 張
// 任何一條不成立就是 null：下一筆五檔不符合就消失，不延遲。
// 試撮的五檔不揭示市價量（2026-12-07 收盤試撮 3163、6593 實測），所以試撮不看市價量門檻，另標 trial

import type { DisplayBook } from './display-book';
import { hasPriceLimits, limitStateOf, type LimitContract } from './limit-state';

/** 市價買（賣）單至少幾張才算鎖住 */
export const MARKET_LOCK_MIN = 2;

export interface BookLock {
    side: 'up' | 'down';
    /** 試撮的五檔（交易所模擬撮合的揭示，不是成交） */
    trial: boolean;
}

export function bookLockState(
    book: DisplayBook | undefined,
    contract: LimitContract,
    { live, sameDay }: { live: boolean; sameDay: boolean },
): BookLock | null {
    if (!book || book.source !== 'stream' || !live || !sameDay || !hasPriceLimits(contract)) return null;
    const trial = !!book.simtrade;
    const noBid = !book.bidMarket && !book.bids.some((b) => b.vol > 0);
    const noAsk = !book.askMarket && !book.asks.some((a) => a.vol > 0);
    if (noAsk && (trial || (book.bidMarket ?? 0) >= MARKET_LOCK_MIN) && limitStateOf(contract, book.bids[0]?.price) === 'up') {
        return { side: 'up', trial };
    }
    if (noBid && (trial || (book.askMarket ?? 0) >= MARKET_LOCK_MIN) && limitStateOf(contract, book.asks[0]?.price) === 'down') {
        return { side: 'down', trial };
    }
    return null;
}
