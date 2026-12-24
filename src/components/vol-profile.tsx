import { retainQuote } from '../lib/quote-ownership';
// src/components/vol-profile.tsx — 分價量表 + 內外盤比.
// Aggregates today's history ticks (kept in memory, see day-profile.ts), then
// accumulates live ticks.

import { useEffect, useMemo, useRef, useState } from 'react';
import { addToProfile, loadDayProfile, tickStamp, type Profile } from '../lib/day-profile';
import { checkQuoteQuota, EmptyAnswerError, quotaMessage, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { onAnyTick, streamConnectionEpoch, subscribeStatusStore } from '../lib/stream';
import type { ContractBase } from '../lib/types/contract';
import type { SseTick } from '../lib/types/market';
import { fmtInt, fmtPrice } from '../lib/utils/format';
import { dateStrOffset } from '../lib/utils/kbars';
import * as dock from './bottom-dock.css';
import * as panel from './panel.css';
import * as styles from './vol-profile.css';
import { AsyncStatus } from './async-status';

/** 成交屬於哪一天：期貨、選擇權 15:00 起算下一天，過午夜不變 */
function tickDay(tick: SseTick, isFop: boolean): string {
    const t = Date.parse(`${tick.date}T${tick.time.slice(0, 8)}Z`) + (isFop ? 9 * 3600_000 : 0);
    return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '';
}
// 換日後等歷史有新的一天再載入
const NEW_DAY_WAIT_MS = 30_000;

export function VolProfile({ contract }: { contract: ContractBase }) {
    const [version, setVersion] = useState(0);
    const [profile, setProfile] = useState<Profile>(new Map());
    const [loading, setLoading] = useState(true);
    const [historyError, setHistoryError] = useState(false);
    const [retrySeq, setRetrySeq] = useState(0);
    const [historyQuota, setHistoryQuota] = useState<string | null>(null); // 流量用完的說明（#650）
    useReloadAfterQuotaReset(historyQuota, () => setRetrySeq(n => n + 1));

    // 斷線期間的成交不會補送：重新連上就再載入一次（只補少的那段）
    const [connection, setConnection] = useState(streamConnectionEpoch);
    useEffect(() => subscribeStatusStore(() => {
        const epoch = streamConnectionEpoch();
        if (epoch > 0) setConnection(epoch);
    }), []);
    const shownRef = useRef<{ contract: ContractBase; profile: Profile } | null>(null);
    const [daySeq, setDaySeq] = useState(0);

    useEffect(() => {
        let cancelled = false;
        // 同一個商品重新載入時，畫面先留著原本的
        let prof: Profile = shownRef.current?.contract === contract ? shownRef.current.profile : new Map();
        const show = (next: Profile) => {
            prof = next;
            shownRef.current = { contract, profile: next };
            setProfile(next);
        };
        show(prof);
        // 載入期間的成交先放著，歷史回來再補上歷史沒有的
        let waiting: SseTick[] | null = [];
        const add = (tick: SseTick) => addToProfile(prof, Number(tick.close), tick.volume, tick.tick_type);
        setLoading(true);
        setHistoryError(false);
        setHistoryQuota(null);

        const isFop =
            contract.security_type === 'FUT' ||
            contract.security_type === 'OPT';
        const load = async () => {
            let successfulDates = 0;
            let foundTicks = false;
            const dates = isFop
                ? [dateStrOffset(-1), dateStrOffset(0)]
                : [dateStrOffset(0)];
            for (const d of dates) {
                try {
                    const day = await loadDayProfile(contract, d);
                    successfulDates += 1;
                    if (cancelled) return;
                    if (day) {
                        foundTicks = true;
                        show(day.profile);
                        if (contract.region !== 'US') {
                            waiting = waiting!.filter((t) => tickStamp(`${t.date} ${t.time}`) > day.last);
                        }
                        break;
                    }
                } catch {
                    // try next date
                }
            }
            if (cancelled) return;
            waiting!.forEach(add);
            waiting = null;
            setVersion((v) => v + 1);
            const quota = !foundTicks && successfulDates > 0 ? await checkQuoteQuota() : 'left';
            if (!cancelled) {
                setHistoryError(!foundTicks && (successfulDates !== dates.length || quota !== 'left'));
                setHistoryQuota(quota === 'left' ? null : quotaMessage(new EmptyAnswerError(quota)));
                setLoading(false);
            }
        };
        void load();

        let day = '';
        let newDay: ReturnType<typeof setTimeout> | undefined;
        const releaseQuote = retainQuote(contract, 'Tick');
        const off = onAnyTick((tick) => {
            if (tick.code !== contract.code) return;
            const d = contract.region === 'US' ? '' : tickDay(tick, isFop);
            if (day && d > day && newDay === undefined) {
                newDay = setTimeout(() => {
                    shownRef.current = null;
                    setDaySeq((n) => n + 1);
                }, NEW_DAY_WAIT_MS);
            }
            day = d;
            if (waiting) {
                waiting.push(tick);
                return;
            }
            add(tick);
            setVersion((v) => v + 1);
        });
        return () => {
            cancelled = true;
            clearTimeout(newDay);
            off();
            releaseQuote();
        };
    }, [contract, retrySeq, connection, daySeq]);

    const { rows, maxTotal, buySum, sellSum } = useMemo(() => {
        const entries = [...profile.entries()]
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
    }, [profile, version]);

    const total = buySum + sellSum;
    const buyPct = total > 0 ? (buySum / total) * 100 : 50;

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
