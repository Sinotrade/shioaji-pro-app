// src/lib/market-order-text.ts：市價委託量、五檔合計、鎖漲停／鎖跌停的字樣與滑鼠提示（措辭只在這裡改）

import { MARKET_LOCK_MIN, type BookLock } from './book-lock';
import { fmtInt } from './utils/format';

type Side = 'buy' | 'sell';

const MARKET_ORDER: Record<Side, string> = { buy: '市價買進委託', sell: '市價賣出委託' };

/** 市價列（五檔、閃電梯子）與閃電提示列「市價買 N」「市價賣 N」的提示；vol＝市價委託量（張） */
export function marketRowTitle(side: Side, vol: number): string {
    return `${MARKET_ORDER[side]} ${fmtInt(vol)} 張（依交易所撮合規則，市價委託優先於同價位的限價委託）。本列僅供顯示，無法點選下單。`;
}

/** 合計裡有市價委託時接在提示後面；沒有市價量時是空字串 */
export function marketIncludedNote(side: Side, market: number): string {
    return market > 0 ? `（含${MARKET_ORDER[side]} ${fmtInt(market)} 張）` : '';
}

/** 五檔 Σ買／Σ賣的提示（畫面上只顯示數字） */
export function depthTotalTitle(side: Side, total: number, market: number): string {
    return `${side === 'buy' ? '買' : '賣'}量合計 ${fmtInt(total)} 張${marketIncludedNote(side, market)}`;
}

/** 閃電下單合計列五檔買量／賣量的提示；零股量以股計 */
export function flashTotalTitle(side: Side, total: number, odd: boolean, market: number): string {
    return `五檔${side === 'buy' ? '買' : '賣'}量合計 ${fmtInt(total)}${odd ? ' 股' : ''}${marketIncludedNote(side, market)}`;
}

/** 鎖漲停／鎖跌停的字樣 */
export const LOCK_LABEL = { up: '鎖漲停', down: '鎖跌停' } as const;
/** 試撮的徽章字樣（同報價板） */
export const TRIAL_WORD = '試撮';
/** 試撮五檔的完整字樣：徽章接鎖漲停／鎖跌停 */
export const TRIAL_LOCK_LABEL = { up: `${TRIAL_WORD}${LOCK_LABEL.up}`, down: `${TRIAL_WORD}${LOCK_LABEL.down}` } as const;

/** 鎖漲停／鎖跌停的提示；張數門檻與判定用同一個 MARKET_LOCK_MIN */
export const LOCK_TITLE = {
    up: `依交易所揭示五檔，由系統自動判定：買一價等於漲停價、賣方五檔無掛單、市價買單達 ${MARKET_LOCK_MIN} 張以上。本標示僅為行情狀態，不構成買賣建議。`,
    down: `依交易所揭示五檔，由系統自動判定：賣一價等於跌停價、買方五檔無掛單、市價賣單達 ${MARKET_LOCK_MIN} 張以上。本標示僅為行情狀態，不構成買賣建議。`,
} as const;
/** 試撮時另起一行接在提示後面 */
export const TRIAL_LOCK_NOTE = '試撮為交易所依當下委託模擬撮合的揭示結果，不代表實際成交價量，開盤或收盤時可能變動。';

export function lockLabel(lock: BookLock): string {
    return (lock.trial ? TRIAL_LOCK_LABEL : LOCK_LABEL)[lock.side];
}

export function lockTitle(lock: BookLock): string {
    return lock.trial ? `${LOCK_TITLE[lock.side]}\n${TRIAL_LOCK_NOTE}` : LOCK_TITLE[lock.side];
}
