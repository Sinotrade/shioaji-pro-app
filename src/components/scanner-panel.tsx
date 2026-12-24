import { RefreshButton } from './refresh-button';
import { useQuery } from '../hooks/use-query';
import { RANKING_REFRESH_MS, useAutoRefresh } from '../hooks/use-auto-refresh';
import { useOnScreen } from '../hooks/use-visible-load';
// src/components/scanner-panel.tsx — market movers leaderboard

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { focusSector } from '../lib/sector-sync';
import { confirmEmpty, isQuotaUsedText, noRows, quotaMessage, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { fetchScanner } from '../lib/shioaji';
import {
    categoryOf,
    loadStockDetails,
    sectorLabel,
    type StockMeta,
} from '../lib/stock-index';
import { ensureContract } from '../lib/contracts-cache';
import { canReplaceSnapshotTime } from '../lib/display-book';
import { retainQuote } from '../lib/quote-ownership';
import { ensureStream, getQuote, subscribeQuoteStore } from '../lib/stream';
import { realTrade } from '../lib/trial-frame';
import type { ScannerItem, ScannerType } from '../lib/types/market';
import { fmtInt, fmtPct, fmtPrice } from '../lib/utils/format';
import * as panel from './panel.css';
import * as styles from './scanner-panel.css';
import { AsyncStatus } from './async-status';

// NOTE: the server's `ascending` flag is inverted (sinotrade/shioaji#207):
// true → largest first. Encode the working values per mode here.
const MODES: { key: string; type: ScannerType; label: string; ascending: boolean }[] = [
    { key: 'gain', type: 'ChangePercentRank', label: '漲幅', ascending: true },
    { key: 'loss', type: 'ChangePercentRank', label: '跌幅', ascending: false },
    { key: 'vol', type: 'VolumeRank', label: '量', ascending: true },
    { key: 'amt', type: 'AmountRank', label: '額', ascending: true },
    { key: 'multi', type: 'ChangePercentRank', label: '複選', ascending: true },
];

// 每張榜各自確認空的結果（#650）：複選合併後才看，缺一張榜看不出來
const fetchRank = (type: ScannerType, count: number, ascending: boolean) =>
    confirmEmpty(fetchScanner(type, count, ascending), noRows);

// 複選 (issue #2): union three deep ranks, then intersect by thresholds —
// the top names are often untradeable, crossing conditions finds the rest.
// `short` flips the 漲幅 condition to 跌幅 so you can screen short candidates
// (跌幅 + 量 + 額), which the long-only version couldn't surface.
async function fetchMulti(
    minPct: number,
    minVolK: number,
    minAmtB: number,
    short: boolean,
): Promise<ScannerItem[]> {
    const [pct, vol, amt] = await Promise.all([
        fetchRank('ChangePercentRank', 100, !short),
        fetchRank('VolumeRank', 100, true),
        fetchRank('AmountRank', 100, true),
    ]);
    const byCode = new Map<string, ScannerItem>();
    for (const r of [pct, vol, amt]) {
        for (const it of r) {
            if (!byCode.has(it.code)) byCode.set(it.code, it);
        }
    }
    return [...byCode.values()];
}
function filterMulti(rows: ScannerItem[], minPct: number, minVolK: number, minAmtB: number, short: boolean) {
    const out = rows.filter((it) => {
        const ref = it.close - it.change_price;
        const pctV = it.change_price && ref > 0 ? (it.change_price / ref) * 100 : 0;
        const pctOk = short ? pctV <= -minPct : pctV >= minPct;
        return (
            pctOk &&
            it.total_volume >= minVolK * 1000 &&
            it.total_amount >= minAmtB * 1e8
        );
    });
    out.sort((a, b) => {
        const refA = a.close - a.change_price;
        const refB = b.close - b.change_price;
        const pa = refA > 0 ? a.change_price / refA : 0;
        const pb = refB > 0 ? b.change_price / refB : 0;
        return short ? pa - pb : pb - pa; // 放空：跌最多在前
    });
    return out.slice(0, 30);
}

const MODE_KEY = 'sj-pro-scanner-mode';

// 額 in 億 for readability
function fmtAmount(amount: number): string {
    if (!Number.isFinite(amount) || amount <= 0) return '';
    return `${(amount / 1e8).toFixed(1)}億`;
}

// 只訂閱捲動區內看得到的列；只要 Tick（useQuote 會連 BidAsk 一起訂，額度多一倍）
function useVisibleTick(code: string) {
    const ref = useRef<HTMLSpanElement>(null);
    const visible = useOnScreen(ref);
    useEffect(() => {
        if (!visible) return;
        ensureStream();
        let active = true;
        let release: (() => void) | undefined;
        // 查不到合約就沒有即時價，該列維持排行查詢的價格
        void ensureContract(code)
            .then((contract) => { if (active) release = retainQuote(contract, 'Tick'); })
            .catch(() => undefined);
        return () => { active = false; release?.(); };
    }, [code, visible]);
    const tick = useSyncExternalStore(
        useCallback((listener: () => void) => subscribeQuoteStore(code, listener), [code]),
        () => realTrade(getQuote(code)),
    );
    return { ref, tick };
}

function RowValue({ item, showAmount }: { item: ScannerItem; showAmount: boolean }) {
    const { ref: priceRef, tick } = useVisibleTick(item.code);
    // 退訂後 store 仍留著舊 Tick，比排行查詢舊就不用
    const live = tick && canReplaceSnapshotTime(tick, item.datetime ?? '') ? tick : undefined;
    const close = live ? Number(live.close) : item.close;
    const change = live?.price_chg !== undefined ? Number(live.price_chg) : close - (item.close - item.change_price);
    const volume = live?.total_volume ?? item.total_volume;
    const amount = live?.total_amount !== undefined ? Number(live.total_amount) : item.total_amount;
    const dir = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
    // reference = close - change; guard zero/flat prices
    const ref = close - change;
    const pct = change && ref > 0 ? (change / ref) * 100 : 0;
    return (
        <span className={styles.valueBlock}>
            <span className={`${styles.scValue} ${panel.dirText[dir]}`}>
                {/* valueBlock 是 display: contents、沒有版面框，觀察價格格子 */}
                <span ref={priceRef} className={styles.scPrice}>{fmtPrice(close)}</span>{' '}
                <span className={styles.scPct}>{fmtPct(pct)}</span>
            </span>
            <span className={styles.scSub}>
                {showAmount ? fmtAmount(amount) : volume > 0 ? fmtInt(volume) : ''}
            </span>
        </span>
    );
}

export function ScannerPanel({
    onPick,
}: {
    onPick: (code: string) => void;
}) {
    const [modeKey, setModeKey] = useState(
        () => localStorage.getItem(MODE_KEY) ?? 'gain',
    );
    const [picked, setPicked] = useState<string | null>(null);
    // 複選 thresholds (persisted)
    const [minPct, setMinPct] = useState(
        () => Number(localStorage.getItem('sj-scan-minpct')) || 2,
    );
    const [minVolK, setMinVolK] = useState(
        () => Number(localStorage.getItem('sj-scan-minvol')) || 5,
    );
    const [minAmtB, setMinAmtB] = useState(
        () => Number(localStorage.getItem('sj-scan-minamt')) || 1,
    );
    const [multiShort, setMultiShort] = useState(
        () => localStorage.getItem('sj-scan-multishort') === '1',
    );
    const [index, setIndex] = useState<StockMeta[]>([]);
    const mode = MODES.find((m) => m.key === modeKey) ?? MODES[0]!;
    const queryKey = `scanner:${mode.key}:${mode.key === 'multi' ? multiShort : mode.ascending}`;
    const query = useQuery(() => mode.key === 'multi' ? fetchMulti(0, 0, 0, multiShort) : fetchRank(mode.type, 20, mode.ascending),
        queryKey, true);
    useReloadAfterQuotaReset(query.error, () => void query.refresh());
    // 重查時 useQuery 會先清掉錯誤；畫面留著上一次的，錯誤說明才不會每次重查都閃一下、把列推上推下
    const shownError = useRef({ key: queryKey, error: query.error });
    if (!query.loading || shownError.current.key !== queryKey) shownError.current = { key: queryKey, error: query.error };
    const error = shownError.current.error;
    const bodyRef = useRef<HTMLDivElement>(null);
    const onScreen = useOnScreen(bodyRef);
    // 流量用完就不定時重查（ADR 0002），恢復後由 useReloadAfterQuotaReset 補查
    useAutoRefresh(query.refresh, RANKING_REFRESH_MS, query.updatedAt, queryKey, onScreen && !isQuotaUsedText(query.error));
    const items = useMemo(() => mode.key === 'multi' ? filterMulti(query.data ?? [], minPct, minVolK, minAmtB, multiShort) : query.data ?? [],
        [query.data, mode.key, minPct, minVolK, minAmtB, multiShort]);


    // Contract V2: fetch typed StockInfo only for the visible scanner rows.
    // 產業不會跟著名次變：每次更新只查還沒查過的，不然一張榜每分鐘多 20 個請求
    useEffect(() => {
        const missing = items.map((item) => item.code).filter((code) => !index.some((meta) => meta.code === code));
        if (!missing.length) return;
        let alive = true;
        loadStockDetails(missing)
            .then((details) => {
                if (alive) setIndex((prev) => [...prev, ...details]);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [items]);
    const catByCode = useMemo(() => {
        const m = new Map<string, string>();
        for (const it of items) {
            const c = categoryOf(index, it.code);
            if (c) m.set(it.code, c);
        }
        return m;
    }, [items, index]);

    return (
        <>
            <div className={styles.switcher}>
                {MODES.map((m) => (
                    <button
                        key={m.key}
                        className={styles.sw[modeKey === m.key ? 'on' : 'off']}
                        onClick={() => {
                            setModeKey(m.key);
                            localStorage.setItem(MODE_KEY, m.key);
                        }}
                    >
                        {m.label}
                    </button>
                ))}
                <RefreshButton label="更新排行" loading={query.loading} onClick={() => void query.refresh()} />
            </div>
            {mode.key === 'multi' && (
                <div className={styles.filterRow}>
                    <div className={styles.switcher} style={{ padding: 0 }}>
                        {(
                            [
                                ['做多', false],
                                ['放空', true],
                            ] as [string, boolean][]
                        ).map(([label, sh]) => (
                            <button
                                key={label}
                                className={
                                    styles.sw[multiShort === sh ? 'on' : 'off']
                                }
                                onClick={() => {
                                    setMultiShort(sh);
                                    localStorage.setItem(
                                        'sj-scan-multishort',
                                        sh ? '1' : '0',
                                    );
                                }}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    {(
                        [
                            [
                                multiShort ? '跌幅≥%' : '漲幅≥%',
                                minPct,
                                setMinPct,
                                'sj-scan-minpct',
                            ],
                            ['量≥千張', minVolK, setMinVolK, 'sj-scan-minvol'],
                            ['額≥億', minAmtB, setMinAmtB, 'sj-scan-minamt'],
                        ] as [string, number, (v: number) => void, string][]
                    ).map(([label, value, set, key]) => (
                        <label key={key} className={styles.filterItem}>
                            {label}
                            <input
                                className={styles.filterInput}
                                value={value}
                                inputMode='decimal'
                                onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v) && v >= 0) {
                                        set(v);
                                        localStorage.setItem(key, String(v));
                                    }
                                }}
                            />
                        </label>
                    ))}
                </div>
            )}
            <div ref={bodyRef} className={`${panel.panelBody} ${styles.body}`}>
                {items.length === 0 && !error && (
                    <div className={styles.errorBox}>
                        <AsyncStatus
                            phase={query.updatedAt === null ? 'loading' : 'empty'}
                            text={query.updatedAt === null ? '載入排行資料…' : '目前沒有符合條件的排行資料'}
                        />
                    </div>
                )}
                {error && (
                    <div className={styles.errorBox}>
                        <AsyncStatus phase='error' text={quotaMessage(error) ?? '排行資料無法取得'} className={styles.scName} />
                        <button
                            className={styles.retryBtn}
                            disabled={query.loading} onClick={() => void query.refresh()}
                        >
                            重試
                        </button>
                    </div>
                )}
                {items.map((it, i) => {
                    const cat = catByCode.get(it.code);
                    // 窄面板隱藏產業類別，名稱與產業改由 title 提供
                    const tip = cat ? `${it.name}・${sectorLabel(cat)}` : it.name;
                    return (
                        <div
                            key={it.code}
                            className={`${styles.row} ${
                                picked === it.code ? styles.rowPicked : ''
                            }`}
                            title={tip}
                            onClick={() => {
                                setPicked(it.code);
                                onPick(it.code);
                            }}
                        >
                            <span className={styles.rank}>
                                {String(i + 1).padStart(2, '0')}
                            </span>
                            <span className={styles.idBlock}>
                                <span className={styles.scCode}>
                                    {it.code}
                                </span>
                                <span className={`${styles.scName} ${styles.rowName}`} title={tip}>
                                    {it.name}
                                </span>
                            </span>
                            {cat && (
                                <button
                                    className={styles.sectorTag}
                                    title='跳到此類股熱力圖'
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        focusSector(cat);
                                    }}
                                >
                                    {sectorLabel(cat)}
                                </button>
                            )}
                            <RowValue item={it} showAmount={mode.key === 'amt'} />
                        </div>
                    );
                })}
            </div>
        </>
    );
}
