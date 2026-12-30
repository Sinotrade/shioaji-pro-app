import { retainQuote } from '../lib/quote-ownership';
// src/components/vol-profile.tsx — 分價量表 + 內外盤比.
// Aggregates today's history ticks once, then accumulates live ticks (vol-profile-book.ts：重疊的只算一次).

import { useEffect, useMemo, useState } from 'react';
import { checkQuoteQuota, EmptyAnswerError, quotaMessage, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { fetchHistoryTicks } from '../lib/shioaji';
import { onAnyTick } from '../lib/stream';
import type { ContractBase } from '../lib/types/contract';
import type { HistoryTicks } from '../lib/types/tick';
import { fmtInt, fmtPrice } from '../lib/utils/format';
import { addLive, historyDates, mergeHistory, newVolBook, shortOf, type VolBook } from '../lib/vol-profile-book';
import * as dock from './bottom-dock.css';
import { button } from './controls.css';
import * as panel from './panel.css';
import * as styles from './vol-profile.css';
import { AsyncStatus } from './async-status';

/** 逐筆只更新記憶體裡的統計，畫面最多這麼久重畫一次（UX-PERF-1） */
const REPAINT_MS = 250;

export function VolProfile({ contract }: { contract: ContractBase }) {
    const [version, setVersion] = useState(0);
    const [book, setBook] = useState<VolBook>(() => newVolBook(contract.security_type === 'STK'));
    const [loading, setLoading] = useState(true);
    const [historyError, setHistoryError] = useState(false);
    const [retrySeq, setRetrySeq] = useState(0);
    const [historyQuota, setHistoryQuota] = useState<string | null>(null); // 流量用完的說明（#650）
    useReloadAfterQuotaReset(historyQuota, () => setRetrySeq(n => n + 1));

    useEffect(() => {
        let cancelled = false;
        const isFop =
            contract.security_type === 'FUT' ||
            contract.security_type === 'OPT';
        // 股票用累計量去重、期貨選擇權用成交時間（vol-profile-book.ts）
        const prof = newVolBook(contract.security_type === 'STK');
        setBook(prof);
        setLoading(true);
        setHistoryError(false);
        setHistoryQuota(null);

        // 視窗藏起來時不重畫，統計照算；回來時馬上畫一次
        let timer: ReturnType<typeof setTimeout> | null = null;
        const paint = () => {
            timer = null;
            if (!cancelled && document.visibilityState !== 'hidden') setVersion((v) => v + 1);
        };
        const repaint = () => {
            if (timer === null) timer = setTimeout(paint, REPAINT_MS);
        };
        const onVisible = () => {
            if (document.visibilityState === 'visible') repaint();
        };
        document.addEventListener('visibilitychange', onVisible);

        const load = async () => {
            let successfulDates = 0;
            let found: HistoryTicks | null = null;
            const dates = historyDates(isFop);
            for (const d of dates) {
                try {
                    const h = await fetchHistoryTicks(contract, d);
                    successfulDates += 1;
                    if (h.datetime.length > 0) {
                        found = h;
                        break;
                    }
                } catch {
                    // try next date
                }
            }
            const quota = !found && successfulDates > 0 ? await checkQuoteQuota() : 'left';
            if (!cancelled) {
                // 歷史回來之前收到的即時逐筆在這裡補進來，重疊的只算一次
                mergeHistory(prof, found);
                setHistoryError(!found && (successfulDates !== dates.length || quota !== 'left'));
                setHistoryQuota(quota === 'left' ? null : quotaMessage(new EmptyAnswerError(quota)));
                setVersion((v) => v + 1);
                setLoading(false);
            }
        };
        void load();

        const releaseQuote = retainQuote(contract, 'Tick');
        const off = onAnyTick((tick) => {
            if (tick.code !== contract.code) return;
            if (addLive(prof, tick)) repaint();
        });
        return () => {
            cancelled = true;
            if (timer !== null) clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisible);
            off();
            releaseQuote();
        };
    }, [contract, retrySeq]);

    const { rows, maxTotal, buySum, sellSum } = useMemo(() => {
        const entries = [...book.levels.entries()]
            .filter(([p]) => p > 0)
            .sort((a, b) => b[0] - a[0]);
        let buySum = 0;
        let sellSum = 0;
        let maxTotal = 1;
        for (const [, lv] of entries) {
            buySum += lv.buy;
            sellSum += lv.sell;
            maxTotal = Math.max(maxTotal, lv.buy + lv.sell);
        }
        // cap rows for readability — keep the highest-volume levels
        let rows = entries;
        if (rows.length > 40) {
            const keep = new Set(
                [...entries]
                    .sort(
                        (a, b) =>
                            b[1].buy + b[1].sell - (a[1].buy + a[1].sell),
                    )
                    .slice(0, 40)
                    .map(([p]) => p),
            );
            rows = entries.filter(([p]) => keep.has(p));
        }
        return { rows, maxTotal, buySum, sellSum };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [book, version]);

    const total = buySum + sellSum;
    const buyPct = total > 0 ? (buySum / total) * 100 : 50;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const short = useMemo(() => shortOf(book), [book, version]);

    if (loading && rows.length === 0) {
        return <div className={dock.emptyState}><AsyncStatus phase='loading' text='統計分價量中…' /></div>;
    }
    if (rows.length === 0) {
        if (historyError) return <div className={dock.emptyState}>
            <AsyncStatus phase='error' text={historyQuota ?? '分價量歷史無法取得'}
                action={<button type='button' onClick={() => setRetrySeq(n => n + 1)}>重試</button>} />
        </div>;
        return <div className={dock.emptyState}><AsyncStatus phase='empty' text='今日尚無成交資料' /></div>;
    }

    return (
        <div className={styles.wrap}>
            <div className={styles.ratioRow}>
                <span className={panel.dirText.up}>
                    外盤 {buyPct.toFixed(1)}%
                </span>
                <div className={styles.ratioTrack}>
                    <div
                        className={styles.ratioBuy}
                        style={{ width: `${buyPct}%` }}
                    />
                </div>
                <span className={panel.dirText.down}>
                    內盤 {(100 - buyPct).toFixed(1)}%
                </span>
            </div>
            {short > 0 && (
                <div className={styles.note}>
                    <span>有 {fmtInt(Math.round(short))} 張成交沒收到</span>
                    <button type='button' className={button({ tone: 'ghost', size: 'sm' })} onClick={() => setRetrySeq(n => n + 1)}>重新統計</button>
                </div>
            )}
            <div className={styles.list}>
                {rows.map(([price, lv]) => {
                    const t = lv.buy + lv.sell;
                    return (
                        <div key={price} className={styles.row}>
                            <span className={styles.price}>
                                {fmtPrice(price)}
                            </span>
                            <div className={styles.barTrack}>
                                <div
                                    className={styles.barBuy}
                                    style={{
                                        width: `${(lv.buy / maxTotal) * 100}%`,
                                    }}
                                />
                                <div
                                    className={styles.barSell}
                                    style={{
                                        width: `${(lv.sell / maxTotal) * 100}%`,
                                    }}
                                />
                            </div>
                            <span className={styles.vol}>{fmtInt(Math.round(t))}</span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
