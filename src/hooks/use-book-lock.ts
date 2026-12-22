// src/hooks/use-book-lock.ts：五檔、閃電下單共用的鎖漲停／鎖跌停（補上連線狀態與漲跌停是不是今天的）

import { bookLockState, type BookLock } from '../lib/book-lock';
import type { DisplayBook } from '../lib/display-book';
import { limitsSameDay, quoteReference, sessionValuesKnown, type LimitContract } from '../lib/limit-state';
import type { ContractInfo } from '../lib/types/contract';
import type { Snapshot, SseTick } from '../lib/types/market';
import { useStreamStatus } from './use-stream';

/**
 * book、quote、snapshot 傳 useDisplayBook 回傳的那一組；contract 要帶漲跌停與參考價。
 * 這個視窗的報價串流沒連線、漲跌停不是今天的（開盤前合約可能還是昨天的）、沒有漲跌停的商品 → null。
 * 只看報價串流，不看 useTradingLive：彈出視窗的帳務靠主視窗每 2.5 秒更新，主視窗在背景時會過期，
 * 那只影響能不能下單；行情狀態若跟著帳務走，會變成主視窗的五檔有標示、彈出的閃電下單沒有
 */
export function useBookLock(
    book: DisplayBook | undefined,
    contract: (LimitContract & Pick<ContractInfo, 'reference'>) | undefined,
    quote: { tick?: SseTick } | undefined,
    snapshot: Snapshot | undefined,
): BookLock | null {
    const live = useStreamStatus() === 'live';
    if (!contract) return null;
    const sameDay = sessionValuesKnown(contract) && limitsSameDay(contract, quoteReference(quote?.tick, snapshot));
    return bookLockState(book, contract, { live, sameDay });
}
