import { isTrialFrame } from './trial-frame';
import type { Snapshot, SseBidAsk } from './types/market';

export interface BookLevel { price: number; vol: number }
export interface DisplayBook {
    bids: BookLevel[];
    asks: BookLevel[];
    /**
     * 市價委託量：交易所五檔裡價格 0、量大於 0 的那一檔（漲停時的市價買、跌停時的市價賣；sidecar 照樣送，例
     * bid_price ["0","134.5",…]、bid_volume [1172,1369,…]）。bids／asks 照舊只放有價格的檔位（委買一、委賣一不受影響）。
     * 只有呼叫端開了 marketLevels（hasMarketLevel 的商品）才算
     */
    bidMarket?: number;
    askMarket?: number;
    source: 'snapshot' | 'stream';
    time?: string;
    /** 試撮的五檔（交易所模擬撮合的揭示）：只有即時五檔會帶，快照沒有 */
    simtrade?: boolean;
}

/** Exchange timestamps without offsets are Taiwan local time. */
export function marketTime(date: string | undefined, time?: string): number {
    if (!date) return NaN;
    const value = (time ? `${date}T${time}` : date).replaceAll('/', '-').replace(' ', 'T');
    const normalized = value.replace(/(\.\d{3})\d+/, '$1');
    return Date.parse(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}+08:00`);
}

function nanosWithinMillisecond(value: string): number {
    const digits = value.match(/\.\d{3}(\d{1,6})/)?.[1];
    return digits ? Number(digits.padEnd(6, '0')) : 0;
}

/**
 * candidate：新資料的時間（date 可以是完整 datetime；date＋time 分開時一起傳）。
 * An undated baseline can be replaced. On a tie, keep the candidate's data.
 */
export function canReplaceSnapshotTime(candidate: { date: string; time?: string }, baseline: string): boolean {
    const baselineMs = marketTime(baseline);
    if (!Number.isFinite(baselineMs)) return true;
    const candidateMs = marketTime(candidate.date, candidate.time);
    if (candidateMs !== baselineMs) return candidateMs > baselineMs;
    return nanosWithinMillisecond(candidate.time || candidate.date) >= nanosWithinMillisecond(baseline);
}

export function matchesSnapshot(snapshot: Snapshot | undefined, code: string, targetCode?: string | null): snapshot is Snapshot {
    return !!snapshot && (snapshot.code === code || (!!targetCode && snapshot.code === targetCode));
}
function levels(prices: unknown[], volumes: unknown[], allowSigned: boolean): BookLevel[] {
    return prices.flatMap((raw, i) => {
        const volume = volumes[i];
        if (raw === null || raw === undefined || raw === '' || volume === null || volume === undefined || volume === '') return [];
        const price = Number(raw), vol = Number(volume);
        return Number.isFinite(price) && Number.isFinite(vol) && vol > 0 && (allowSigned || price > 0) ? [{ price, vol }] : [];
    });
}
/** 價格 0、量大於 0 的檔位加起來＝市價委託量（0 元是真價格的價差單不用這個） */
function marketVolume(prices: unknown[], volumes: unknown[]): number {
    let total = 0;
    prices.forEach((raw, i) => {
        if (raw === null || raw === undefined || raw === '') return;
        const vol = Number(volumes[i]);
        if (Number(raw) === 0 && Number.isFinite(vol) && vol > 0) total += vol;
    });
    return total;
}
/**
 * Display only. Never write this fallback into the streaming/strategy store.
 * marketLevels：價格 0 的檔位算成市價委託量，只給 hasMarketLevel 的商品；預設不算（零股五檔也不算）
 */
export function displayBook(code: string, snapshot?: Snapshot, stream?: SseBidAsk, targetCode?: string | null, allowSigned = false, marketLevels = false): DisplayBook | undefined {
    const snap = matchesSnapshot(snapshot, code, targetCode) ? snapshot : undefined;
    const book = stream && (stream.code === code || stream.code === targetCode) ? stream : undefined;
    if (book && (!snap || canReplaceSnapshotTime(book, snap.datetime))) {
        // A reported empty side is authoritative: never revive it from a snapshot.
        const out: DisplayBook = { bids: levels(book.bid_price, book.bid_volume, allowSigned), asks: levels(book.ask_price, book.ask_volume, allowSigned), source: 'stream', time: `${book.date} ${book.time}` };
        if (isTrialFrame(book)) out.simtrade = true;
        if (marketLevels && !allowSigned) {
            const bm = marketVolume(book.bid_price, book.bid_volume);
            const am = marketVolume(book.ask_price, book.ask_volume);
            if (bm > 0) out.bidMarket = bm;
            if (am > 0) out.askMarket = am;
        }
        return out;
    }
    if (!snap) return undefined;
    return { bids: levels([snap.buy_price], [snap.buy_volume], allowSigned), asks: levels([snap.sell_price], [snap.sell_volume], allowSigned), source: 'snapshot', time: snap.datetime };
}
