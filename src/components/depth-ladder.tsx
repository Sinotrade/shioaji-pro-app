// src/components/depth-ladder.tsx — 5-level bid/ask "energy bars".
// Clicking a price loads it into the order ticket; with onPickPrice the App
// also opens that symbol's 閃電下單 popout at the price when the 「點價開閃電下單」
// setting is on (default off: ticket only, same as before).
//
// 美股（region US）走同一個元件：行情只有最佳一檔（bidask_stk_us），只畫一列；
// 即時一檔到達前用美股快照的買賣價墊底（標「快照一檔」）。美股下單面板
// 不接點價帶入，美股價格不可點。

import { useMemo } from 'react';
import { useBookLock } from '../hooks/use-book-lock';
import { useDisplayBook, useOddLotBook } from '../hooks/use-display-book';
import { contractLinkKey } from '../lib/contract-key';
import { contractMarket } from '../lib/contract-market';
import type { ContractBase, ContractInfo } from '../lib/types/contract';
import type { Snapshot } from '../lib/types/market';
import { depthTotalTitle, marketRowTitle } from '../lib/market-order-text';
import { setPickedPrice } from '../lib/price-sync';
import { useTickBandsVersion } from '../lib/tick-bands';
import { fmtUsChange, fmtUsPrice, usPriceDecimals } from '../lib/us/decimal';
import { fmtPrice } from '../lib/utils/format';
import { priceDecimals } from '../lib/utils/price-decimals';
import { BookLockLabel, TrialBadge } from './book-lock-label';
import * as lockStyles from './book-lock-label.css';
import { FitVol } from './fit-vol';
import * as panel from './panel.css';
import * as styles from './depth-ladder.css';

const TW_LEVELS = [0, 1, 2, 3, 4];
const US_LEVELS = [0];

/** 五檔的一列；market＝市價委託（交易所五檔裡價格 0 的那一檔） */
type Row = { price: number; vol: number; market?: boolean };

export function DepthLadder({ code, snapshot, contract, oddLot = false, onPickPrice }: {
    code: string;
    snapshot?: Snapshot;
    contract?: ContractBase;
    /** 盤中零股的五檔（股），不是整股的 */
    oddLot?: boolean;
    /** 點有價格的檔位（市價列、美股不算）：帶價之外另外通知，App 用來開閃電下單視窗 */
    onPickPrice?: (price: number) => void;
}) {
    const isUs = contract?.region === 'US';
    // 美股的行情／快照 key 是 US:CODE
    const key = contract && isUs ? contractLinkKey(contract) : code;
    const pickPrice = (price: number) => {
        if (isUs) return;
        setPickedPrice(code, price);
        onPickPrice?.(price);
    };
    const { book: lotBook, quote, snapshot: baseline } = useDisplayBook(key, snapshot, contract);
    const oddBook = useOddLotBook(oddLot ? code : null, contract?.target_code);
    const book = oddLot ? oddBook : lotBook;
    // 零股不判定鎖漲跌停（同閃電下單：沒有市價委託，試撮的五檔會被誤標）
    // 鎖漲停／鎖跌停（同閃電下單的判定）；呼叫端傳的是完整合約才有漲跌停與參考價
    const lock = useBookLock(oddLot ? undefined : book, contract && 'limit_up' in contract ? (contract as ContractInfo) : undefined, quote, baseline);
    useTickBandsVersion(); // 級距表到了，小數位跟著更新（盤後沒有新行情觸發重畫）
    const digits = (v: number) => (contract ? priceDecimals(contract, v) : undefined);
    const fmt = (v: number) => (isUs ? fmtUsPrice(v) : fmtPrice(v, digits(v)));

    const { bids, asks, maxVol, totalBid, totalAsk, spread, spreadRef } = useMemo(() => {
        const priced = { bids: book?.bids ?? [], asks: book?.asks ?? [] };
        // 市價委託（漲停的市價買、跌停的市價賣）排第一列（同交易所揭示的五檔、看盤軟體），
        // 算進 Σ 和買賣力道；沒有價格，點了不帶價
        const marketRow = (vol: number | undefined): Row[] => (vol && vol > 0 ? [{ price: NaN, vol, market: true }] : []);
        const bids: Row[] = [...marketRow(book?.bidMarket), ...priced.bids];
        const asks: Row[] = [...marketRow(book?.askMarket), ...priced.asks];
        const maxVol = Math.max(
            1,
            ...bids.map((b) => b.vol),
            ...asks.map((a) => a.vol),
        );
        const totalBid = bids.reduce((s, b) => s + b.vol, 0);
        const totalAsk = asks.reduce((s, a) => s + a.vol, 0);
        // 價差照有價格的買一、賣一
        const b1 = priced.bids[0] && priced.bids[0].vol > 0 ? priced.bids[0].price : undefined;
        const a1 = priced.asks[0] && priced.asks[0].vol > 0 ? priced.asks[0].price : undefined;
        // 台股只消浮點誤差，顯示幾位跟著價格
        const digits = isUs ? usPriceDecimals(b1 ?? a1) : 8;
        const spread =
            b1 !== undefined && a1 !== undefined && a1 > b1
                ? Number((a1 - b1).toFixed(digits))
                : null;
        return { bids, asks, maxVol, totalBid, totalAsk, spread, spreadRef: b1 ?? a1 };
    }, [book, isUs]);

    // bid share of the 5-level book — the "買賣力道" gauge
    const bidShare =
        totalBid + totalAsk > 0
            ? (totalBid / (totalBid + totalAsk)) * 100
            : 50;
    const levels = isUs ? US_LEVELS : TW_LEVELS;
    // 最長的價格比六個字多幾個字：價格欄照這個加寬（depth-ladder.css.ts），量欄讓出寬度
    const extraChars = Math.max(0, ...[...bids, ...asks].map((r) => fmt(r.price).length - 6));
    const bookLabel = book?.source === 'snapshot' ? '快照一檔' : isUs ? '最佳一檔' : '五檔';
    // 量欄放不下時改寫成萬或「…」（不切最高位），tooltip 寫完整數字與單位
    const unit = isUs || oddLot ? '股' : contractMarket(contract?.security_type) === 'F' ? '口' : '張';
    const bidTotalTitle = isUs ? undefined : depthTotalTitle('buy', totalBid, book?.bidMarket ?? 0, unit);
    const askTotalTitle = isUs ? undefined : depthTotalTitle('sell', totalAsk, book?.askMarket ?? 0, unit);

    return (
        <div className={styles.grid} data-levels={levels.length} style={{ ['--depth-price-extra' as string]: String(extraChars) }}>
                {book?.source === 'snapshot' && <span title={book.time}>快照一檔</span>}
                <div className={styles.headerRow}>
                    <span>買量</span>
                    <span className={styles.headerBid}>BID</span>
                    <span className={styles.headerAsk}>ASK</span>
                    <span style={{ textAlign: 'right' }}>賣量</span>
                </div>
                {levels.map((i) => {
                    const bid = bids[i];
                    const ask = asks[i];
                    const hasBid = !!bid && bid.vol > 0;
                    const hasAsk = !!ask && ask.vol > 0;
                    // 市價列的提示（量欄與價格欄同一句）；一般檔位沒有
                    const bidTip = hasBid && bid.market ? marketRowTitle('buy', bid.vol) : undefined;
                    const askTip = hasAsk && ask.market ? marketRowTitle('sell', ask.vol) : undefined;
                    return (
                        <div key={i} className={styles.ladderRow}>
                            <FitVol className={styles.volText} value={hasBid ? bid.vol : undefined} align='start' label='買量' unit={unit} tip={bidTip} />
                            <div
                                className={styles.barTrack}
                                title={bidTip}
                                onClick={() =>
                                    hasBid && !bid.market && pickPrice(bid.price)
                                }
                            >
                                <div
                                    className={styles.bidBar}
                                    style={{
                                        width: `${((bid?.vol ?? 0) / maxVol) * 100}%`,
                                    }}
                                />
                                <span className={styles.priceBid}>
                                    {hasBid ? (bid.market ? '市價' : fmt(bid.price)) : ''}
                                </span>
                            </div>
                            <div
                                className={styles.barTrack}
                                title={askTip}
                                onClick={() =>
                                    hasAsk && !ask.market && pickPrice(ask.price)
                                }
                            >
                                <div
                                    className={styles.askBar}
                                    style={{
                                        width: `${((ask?.vol ?? 0) / maxVol) * 100}%`,
                                    }}
                                />
                                <span className={styles.priceAsk}>
                                    {hasAsk ? (ask.market ? '市價' : fmt(ask.price)) : ''}
                                </span>
                            </div>
                            <FitVol className={styles.volTextRight} value={hasAsk ? ask.vol : undefined} align='end' label='賣量' unit={unit} tip={askTip} />
                        </div>
                    );
                })}
            {/* Σ買｜價差｜Σ賣 兩端對齊（同 main）：合計貼著數字寬（hug），放不下時數字縮寫，「Σ買 」不縮 */}
            <div className={styles.totals}>
                {/* 台股 Σ 的提示註明含多少市價委託（畫面只顯示數字） */}
                <span className={`${styles.totSide.bid} ${panel.dirText.up}`} title={bidTotalTitle}>
                    <span className={styles.totLabel}>{isUs ? '買' : 'Σ買'}&nbsp;</span>
                    <FitVol value={totalBid} align='start' label='買量合計' unit={unit} tip={bidTotalTitle} hug />
                </span>
                {spread !== null && spreadRef !== undefined && (
                    <span className={styles.spread} title='買一賣一價差'>
                        價差 {isUs ? fmtUsChange(spread, spreadRef) : fmtPrice(spread, digits(spreadRef))}
                    </span>
                )}
                <span className={`${styles.totSide.ask} ${panel.dirText.down}`} title={askTotalTitle}>
                    <span className={styles.totLabel}>{isUs ? '賣' : 'Σ賣'}&nbsp;</span>
                    <FitVol value={totalAsk} align='end' label='賣量合計' unit={unit} tip={askTotalTitle} hug />
                </span>
            </div>
            <div
                className={styles.forceTrack}
                title={`${bookLabel}買賣力道 買${bidShare.toFixed(0)}%`}
            >
                <div
                    className={styles.forceBid}
                    style={{ width: `${bidShare}%` }}
                />
            </div>
            {/* 放在最底：標示出現或消失時，上面五列與點價位置不動 */}
            {(lock || (oddLot && book?.simtrade)) && (
                <div className={lockStyles.depthRow}>
                    {lock ? <BookLockLabel lock={lock} /> : <TrialBadge />}
                </div>
            )}
        </div>
    );
}
