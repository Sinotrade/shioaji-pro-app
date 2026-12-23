// 鋪單預覽從哪個價開始：同一個交易日的最後一筆成交，沒有才用參考價。
//
// 期貨選擇權的交易日從前一個營業日的夜盤開始：早上開盤前、日盤還沒有成交時，昨晚夜盤的成交就是今天的。
// 快照只有「最後一筆成交」的時間（datetime），所以價格、成交量、時間三個一起看：
// - 這個交易日還沒有成交：close 0、total_volume 0（datetime 是清盤的時間，不是成交）
// - 股票開盤前：close 與 total_volume 還是前一天的，要看 datetime 才知道
import { taipeiInstant, taipeiParts } from './conditional/session';
import { marketTime, type DisplayBook } from './display-book';
import { isStockFuture } from './flash-link';
import { supportsSessionSplit } from './intraday-session';
import { lastOpen, sessionValuesKnown } from './limit-state';
import { realTrade } from './trial-frame';
import type { ContractInfo } from './types/contract';
import type { Snapshot, SseBidAsk, SseTick } from './types/market';

type DayContract = Pick<ContractInfo, 'security_type'>
    & Partial<Pick<ContractInfo, 'code' | 'reference' | 'update_date' | 'underlying_kind' | 'underlying_code' | 'spec_kind' | 'root' | 'category'>>;

const isDerivative = (c: DayContract) => c.security_type === 'FUT' || c.security_type === 'OPT';
/** 夜盤開始（台北，分鐘）：指數類 15:00，其他 17:25 */
const nightOpen = (c: DayContract) => (supportsSessionSplit(c) && !isStockFuture(c) ? 15 * 60 : 17 * 60 + 25);

/**
 * now 所在的交易日從什麼時候開始。期貨選擇權是前一個營業日（週末不算，國定假日見 tradedThisDay）的夜盤開盤；
 * 股票是商品資料的日期，晚上與週末仍是最近那一天。
 */
export function tradingDayStart(c: DayContract, now = Date.now()): number {
    const p = taipeiParts(now);
    if (!isDerivative(c)) {
        const today = taipeiInstant(p.y, p.mo, p.d, 0, 0);
        const updated = marketTime(c.update_date?.slice(0, 10), '00:00:00');
        return updated < today ? updated : today;
    }
    const open = nightOpen(c);
    let day = p.h * 60 + p.mi >= open ? 0 : -1;
    const at = () => taipeiInstant(p.y, p.mo, p.d + day, 0, open);
    while (taipeiParts(at()).dow % 6 === 0) day -= 1;
    return at();
}

/** 這份快照的 close 是不是這個交易日的成交 */
export function tradedThisDay(c: DayContract, s: Snapshot | undefined, now = Date.now()): s is Snapshot {
    if (!s || !(s.close > 0) || !(s.total_volume > 0)) return false;
    const traded = marketTime(s.datetime);
    if (traded >= tradingDayStart(c, now)) return true;
    // 國定假日：放假前一晚的夜盤也是今天的。假日不在程式裡，所以看那筆成交的漲跌是不是對今天的參考價算的
    if (!isDerivative(c) || !(traded > 0) || !sessionValuesKnown(c, now)) return false;
    const minuteOf = (ms: number) => { const p = taipeiParts(ms); return p.h * 60 + p.mi; };
    const night = minuteOf(traded) >= nightOpen(c) || minuteOf(traded) < 6 * 60;
    const reference = Number(c.reference);
    return night && minuteOf(now) < nightOpen(c) && reference > 0
        && Math.abs(s.close - s.change_price - reference) < reference * 1e-6;
}

type Quote = { tick?: SseTick; lastTrade?: SseTick; bidask?: SseBidAsk } | null | undefined;

/** 這個交易日最後一筆真正的成交價（即時優先，其次快照；試撮不算）；沒有是 null */
export function tradingDayTrade(c: DayContract, quote: Quote, snapshot: Snapshot | undefined, now = Date.now()): number | null {
    const trade = realTrade(quote);
    if (trade && Number(trade.close) > 0 && !(marketTime(trade.date, trade.time) < tradingDayStart(c, now))) return Number(trade.close);
    return tradedThisDay(c, snapshot, now) ? snapshot.close : null;
}

/** 早上 05:00 以後、今天還沒開盤（含週末） */
function beforeDayOpen(c: DayContract, now: number): boolean {
    const p = taipeiParts(now);
    const night = taipeiInstant(p.y, p.mo, p.d, 5, 0);
    return now >= night && lastOpen(c, now) < night;
}

/** 這個時段（最近一次開盤之後）的即時成交，不是昨晚夜盤留下來的 */
export const tradeOfSession = (c: DayContract, trade: SseTick | undefined, now = Date.now()): trade is SseTick =>
    !!trade && !beforeDayOpen(c, now) && !(marketTime(trade.date, trade.time) < lastOpen(c, now));

/**
 * 動態跟隨第一次鋪單前：起點可能是昨晚的成交，離現在的行情很遠。回傳要等的原因，可以鋪是 null。
 * closed：還沒開盤；cross：有價位可能馬上成交；book：沒有這個時段的成交，也沒有目前的買賣報價可以比對。
 */
export function followHold(c: DayContract, side: 'Buy' | 'Sell', prices: readonly number[], trade: SseTick | undefined, book: DisplayBook | undefined, now = Date.now()): 'closed' | 'cross' | 'book' | null {
    if (beforeDayOpen(c, now)) return 'closed';
    if (crossingPrices(side, prices, book)) return 'cross';
    const current = book?.source === 'stream' && !book.simtrade && !(marketTime(book.time) < lastOpen(c, now));
    return current || tradeOfSession(c, trade, now) ? null : 'book';
}

/** 預覽的價位中，對著目前委買一／委賣一送出後可能馬上成交的 */
export function crossingPrices(side: 'Buy' | 'Sell', prices: readonly number[], book: DisplayBook | undefined): { best: number; prices: number[] } | null {
    const best = side === 'Buy' ? book?.asks[0]?.price : book?.bids[0]?.price;
    if (!best) return null;
    const hit = prices.filter(p => (side === 'Buy' ? p >= best : p <= best));
    return hit.length ? { best, prices: hit } : null;
}
