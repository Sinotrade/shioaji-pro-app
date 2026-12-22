import type { WatchItem } from '../hooks/use-watchlist';
import { pickUsReference, usSessionViewFor } from '../hooks/use-us-snapshot';
import { contractLinkKey } from '../lib/contract-key';
import { marketTime } from '../lib/display-book';
import { limitStateOf, sessionReference } from '../lib/limit-state';
import { getQuote, type QuoteState } from '../lib/stream';
import type { ContractInfo } from '../lib/types/contract';
import type { Snapshot, SseBidAsk, SseIndexQuote, SseTick } from '../lib/types/market';
import { fmtUsPrice, usPriceDecimals } from '../lib/us/decimal';
import { usSnapshotToTw } from '../lib/us/us-adapter';
import type { UsSnapshot } from '../lib/us/us-history';
import { usLineReference, usTickTradeDate, type UsClock, type UsExtLine } from '../lib/us/us-session-view';
import { fmtVolumeRatio, ratioSnapshotStale, volumeRatioOf } from '../lib/volume-ratio';
import { fmtClock, fmtInt, fmtNum, fmtPct, fmtPrice, fmtSigned } from '../lib/utils/format';
import { tickDecimals, tickSizeFor } from '../lib/utils/ticksize';
import { isExpiredMember } from '../lib/watchlist-expired';

// 美股個股走一般盤／盤前盤後那一套；美股指數（US:IND）和台股指數一樣看 quote_idx，快照改用美股快照
const isUs = (contract: ContractInfo) => contract.region === 'US' && contract.security_type !== 'IND';
const isUsIndex = (contract: ContractInfo) => contract.region === 'US' && contract.security_type === 'IND';

/** 列的快照：台股用台股快照；美股指數用美股快照（轉成台股形狀，key US:IND:CODE） */
function rowSnapshot(item: WatchItem): Snapshot | undefined {
    if (item.snapshot) return item.snapshot;
    return isUsIndex(item.contract) && item.usSnapshot ? usSnapshotToTw(item.usSnapshot) : undefined;
}

// 參考價跟著報價推（同報價板）：權證的合約參考價是 0；App 跨夜開著時合約已換新交易日、報價還是前一天的
function twRef(contract: ContractInfo, tick?: SseTick, index?: SseIndexQuote, snap?: Snapshot): number | undefined {
    if (index) return Number(index.reference);
    const derived = tick
        ? tick.price_chg ? Number(tick.close) - Number(tick.price_chg) : NaN
        : snap ? snap.close - snap.change_price : NaN;
    return Number.isFinite(derived) && derived > 0 ? derived : sessionReference(contract) ?? undefined;
}

function numeric(value: unknown) {
    return value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined;
}

// 鎖漲跌停時五檔第一檔可能是市價委託（價格 0、有量，見 display-book.ts）：買進／賣出取第一個有價格的檔位
function firstPriced(prices: readonly unknown[], volumes: readonly unknown[]) {
    return numeric(prices.find((price, i) => Number(price) > 0 && Number(volumes[i]) > 0));
}

/** 快照之後又有成交：累計量不同，而且不是更早留下的 tick。試撮、零量不改累計量；換日換盤歸零也算 */
function tradedSince(tick: SseTick | undefined, snap: Snapshot | undefined, us: UsSnapshot | undefined) {
    if (!tick || !(tick.total_volume > 0) || tick.total_volume === (us?.totalVolume ?? snap?.total_volume)) return false;
    return !(us ? (tick.us?.ts ?? NaN) < (us.ts ?? NaN) : marketTime(tick.date, tick.time) < marketTime(snap?.datetime));
}

export function currentQuote(item: WatchItem) {
    return isExpiredMember(item.contract) ? undefined : getQuote(contractLinkKey(item.contract));
}

/** opened：這一列打開時就有的五檔，可能是上次訂閱留下的；收到新的一筆才算即時 */
export function watchQuote(item: WatchItem, quote: QuoteState | undefined, clock: UsClock, opened?: SseBidAsk) {
    const us = isUs(item.contract);
    const usIndex = isUsIndex(item.contract);
    const rowSnap = rowSnapshot(item);
    const isIndex = item.contract.security_type === 'IND';
    const tick = isIndex ? undefined : quote?.tick;
    const index = isIndex ? quote?.index : undefined;
    const bidask = isIndex || quote?.bidask === opened ? undefined : quote?.bidask;
    const session = us ? usSessionViewFor(item.contract, tick, item.usSnapshot ?? null, clock) : null;
    const main = session?.main;
    // 今天還沒成交的快照收盤是 0（同報價板）：當成沒有價格，不算成 -100%、不進走勢圖
    const close = tick
        ? Number(tick.close)
        : index
          ? Number(index.close)
          : rowSnap?.close || undefined;
    const ref = twRef(item.contract, tick, index, rowSnap);
    // 固定小數位（同報價板）：尾數 0 被省略時靠右的數字會左右跳；指數兩位，500 以上依跳動級距
    const priceDigits = item.contract.security_type === 'IND'
        ? 2
        : close !== undefined && Math.abs(close) >= 500
          ? tickDecimals(tickSizeFor(item.contract, close))
          : undefined;
    const chg = tick?.price_chg
        ? Number(tick.price_chg)
        : index
          ? Number(index.close) - Number(index.reference)
        : close !== undefined && ref
          ? close - ref
          : undefined;
    // NEVER use tick.pct_chg — its unit differs between stk (％×100) and
    // fop (％) streams; derive from the price change and reference instead
    const pct =
        chg !== undefined && ref
            ? (chg / ref) * 100
            : close === undefined ? undefined : rowSnap?.change_rate;

    // 漲跌停亮燈（與報價看板／走勢共用 limitStateOf：指數、興櫃不亮）
    // 無即時 tick 時退回快照收盤：快照隱含的參考價（close − change_price）
    // 須等於合約今天的參考價，才確定是同一交易日；昨日快照（例如開盤前）
    // 只顯示價格、不亮燈
    const snap = rowSnap;
    const limitPx =
        tick || index
            ? close
            : snap &&
                Number.isFinite(snap.change_price) &&
                Number(
                    (snap.close - snap.change_price).toFixed(4),
                ) === Number(Number(item.contract.reference).toFixed(4))
              ? snap.close
              : undefined;
    // 美股沒有漲跌停（limit_up／limit_down 為 0），不亮燈
    const atLimit = us || usIndex ? null : limitStateOf(item.contract, limitPx);

    const snapshot = item.usSnapshot;
    const outdated = tradedSince(tick, rowSnap, us ? snapshot : undefined);
    // 美股同 usSessionViewFor：取成交與快照中較新那個交易日的參考價；沒有就留空，不從成交價倒推
    const usDate = us ? [usTickTradeDate(tick), snapshot?.tradeDate ?? ''].sort().pop() : '';
    const prev = us ? numeric(pickUsReference(usDate ? { date: usDate } : undefined, snapshot ?? null, item.contract).price) : ref;
    const high = numeric(tick?.high ?? index?.high ?? rowSnap?.high ?? snapshot?.high);
    const low = numeric(tick?.low ?? index?.low ?? rowSnap?.low ?? snapshot?.low);
    const vol = tick?.total_volume ?? index?.vol_sum ?? rowSnap?.total_volume ?? snapshot?.totalVolume;
    const yesterday = ratioSnapshotStale(tick?.us?.tradeDate ?? tick?.date ?? index?.date, rowSnap?.datetime ?? snapshot?.tradeDate)
        ? undefined : rowSnap?.yesterday_volume ?? snapshot?.yesterdayVolume;
    const underlying = numeric(tick?.underlying_price);
    const values = {
        price: us ? main?.price : close,
        chg: us ? main?.chg : chg,
        pct: us ? main?.pct : pct,
        bid: bidask ? firstPriced(bidask.bid_price, bidask.bid_volume) : outdated ? undefined : numeric((rowSnap?.buy_price ?? snapshot?.buyPrice) || undefined),
        ask: bidask ? firstPriced(bidask.ask_price, bidask.ask_volume) : outdated ? undefined : numeric((rowSnap?.sell_price ?? snapshot?.sellPrice) || undefined),
        vol,
        qty: tick?.volume ?? index?.volume ?? rowSnap?.volume,
        time: fmtClock(tick?.time ?? index?.time ?? rowSnap?.datetime) || undefined,
        high, low, prev, open: numeric(tick?.open ?? index?.open ?? rowSnap?.open ?? snapshot?.open),
        amp: high && low && prev && high >= low ? (high - low) * 100 / prev : undefined,
        yesterday, ratio: volumeRatioOf(vol, yesterday),
        amount: numeric(tick?.total_amount || index?.amount_sum || item.snapshot?.total_amount),
        avg: numeric(tick?.avg_price || item.snapshot?.average_price),
        basis: item.contract.security_type === 'FUT' && underlying && close ? close - underlying : undefined,
        expiry: item.contract.last_trading_date || item.contract.delivery_date || item.contract.expiry_date || undefined,
        pre: session?.ext?.session === 'PreMarket' ? session.ext.price : undefined,
        post: session?.ext?.session === 'AfterHours' ? session.ext.price : undefined,
        extChg: session?.ext?.chg,
    };
    return { values, us, ref: prev ?? 0, lineRef: us ? usLineReference(main) : ref, atLimit, priceDigits, prev: main?.prevClose, ext: session?.ext };
}

export function extValues(ext: UsExtLine) {
    return { price: fmtUsPrice(ext.price), chg: fmtSigned(ext.chg, usPriceDecimals(ext.price)), pct: fmtPct(ext.pct) };
}

export function formatted(item: WatchItem, q: ReturnType<typeof watchQuote>, detailed = false) {
    const { us, values: v, prev, priceDigits } = q;
    const price = (value?: number) => !value ? '—' : us ? fmtUsPrice(value) : fmtPrice(value, priceDigits);
    const reference = item.contract.us_reference;
    return {
        price: us && !v.price ? `參考 ${reference ? fmtUsPrice(reference) : '—'}` : price(v.price),
        chg: prev ? '—' : fmtSigned(v.chg, us && v.price ? usPriceDecimals(v.price) : 2),
        pct: prev ? '昨收' : us && !v.price ? 'USD' : fmtPct(v.pct),
        bid: price(v.bid), ask: price(v.ask), high: price(v.high), low: price(v.low),
        open: detailed ? price(v.open) : '—', prev: detailed ? price(v.prev) : '—',
        amp: v.amp == null ? '—' : fmtNum(v.amp, { min: 2, max: 2 }) + '%',
        yesterday: detailed ? fmtInt(v.yesterday) : '—', ratio: detailed ? fmtVolumeRatio(v.ratio) : '—',
        amount: detailed ? fmtInt(v.amount) : '—', avg: detailed ? price(v.avg) : '—',
        basis: detailed ? fmtSigned(v.basis) : '—', expiry: v.expiry ?? '—',
        pre: detailed ? price(v.pre) : '—', post: detailed ? price(v.post) : '—',
        extChg: detailed ? fmtSigned(v.extChg) : '—',
        vol: fmtInt(v.vol), qty: fmtInt(v.qty), time: v.time ?? '—',
    };
}
