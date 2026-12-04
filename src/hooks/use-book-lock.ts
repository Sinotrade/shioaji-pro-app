// src/hooks/use-book-lock.ts：五檔、閃電下單共用的鎖漲停／鎖跌停（補上連線狀態與漲跌停是不是今天的）

import { bookLockState, type BookLock } from '../lib/book-lock';
import type { DisplayBook } from '../lib/display-book';
import { limitsSameDay, quoteReference, type LimitContract } from '../lib/limit-state';
import type { ContractInfo } from '../lib/types/contract';
import type { Snapshot, SseTick } from '../lib/types/market';
import { useTradingLive } from './use-stream';

/**
 * book、quote、snapshot 傳 useDisplayBook 回傳的那一組；contract 要帶漲跌停與參考價。
 * 行情或交易狀態沒連線（同閃電下單能不能啟用的判斷，兩個面板一致）、漲跌停不是今天的
 * （開盤前合約可能還是昨天的）、沒有漲跌停的商品 → null
 */
export function useBookLock(
    book: DisplayBook | undefined,
    contract: (LimitContract & Pick<ContractInfo, 'reference'>) | undefined,
    quote: { tick?: SseTick } | undefined,
    snapshot: Snapshot | undefined,
): BookLock | null {
    const live = useTradingLive();
    if (!contract) return null;
    const sameDay = limitsSameDay(contract, quoteReference(quote?.tick, snapshot));
    return bookLockState(book, contract, { live, sameDay });
}
