import { RefreshButton } from './refresh-button';
import { useQuery } from '../hooks/use-query';
// src/components/scanner-panel.tsx — market movers leaderboard

import { useEffect, useMemo, useState } from 'react';
import { focusSector } from '../lib/sector-sync';
import { confirmEmpty, noRows, quotaMessage, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { fetchScanner } from '../lib/shioaji';
import {
    categoryOf,
    loadStockDetails,
    sectorLabel,
    type StockMeta,
} from '../lib/stock-index';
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
        fetchScanner('ChangePercentRank', 100, !short),
        fetchScanner('VolumeRank', 100, true),
        fetchScanner('AmountRank', 100, true),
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
const REFRESH_MS = 15000;

// 額 in 億 for readability
function fmtAmount(amount: number): string {
    if (!Number.isFinite(amount) || amount <= 0) return '';
    return `${(amount / 1e8).toFixed(1)}億`;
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
    const [index, setIndex] = useState<StockMeta[] | null>(null);
    const mode = MODES.find((m) => m.key === modeKey) ?? MODES[0]!;
    const query = useQuery(() => confirmEmpty(mode.key === 'multi' ? fetchMulti(0, 0, 0, multiShort) : fetchScanner(mode.type, 20, mode.ascending), noRows),
        `scanner:${mode.key}:${mode.key === 'multi' ? multiShort : mode.ascending}`, true);
    const error = query.error;
    useReloadAfterQuotaReset(error, () => void query.refresh());
    const items = useMemo(() => mode.key === 'multi' ? filterMulti(query.data ?? [], minPct, minVolK, minAmtB, multiShort) : query.data ?? [],
        [query.data, mode.key, minPct, minVolK, minAmtB, multiShort]);


    // Contract V2: fetch typed StockInfo only for the visible scanner rows.
    useEffect(() => {
        let alive = true;
        loadStockDetails(items.map((item) => item.code))
            .then((details) => {
                if (alive) setIndex(details);
            })
            .catch(() => undefined);
        return () => {
            alive = false;
        };
    }, [items]);
    const catByCode = useMemo(() => {
        const m = new Map<string, string>();
        for (const it of items) {
            const c = index ? categoryOf(index, it.code) : null;
            if (c) m.set(it.code, c);
        }
        return m;
    }, [items, index]);

    return (
        <>
            <div className={`${styles.switcher} ${styles.modeSwitcher}`}>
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
            <div className={`${panel.panelBody} ${styles.body}`}>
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
                        <AsyncStatus phase='error' text={quotaMessage(error) ?? '排行資料無法取得'} className={styles.errorText} />
                        <button
                            className={styles.retryBtn}
                            disabled={query.loading} onClick={() => void query.refresh()}
                        >
                            重試
                        </button>
                    </div>
                )}
                {items.map((it, i) => {
                    const dir =
                        it.change_price > 0
                            ? 'up'
                            : it.change_price < 0
                              ? 'down'
                              : 'flat';
                    // reference = close - change; guard zero/flat prices
                    const ref = it.close - it.change_price;
                    const pct =
                        it.change_price && ref > 0
                            ? (it.change_price / ref) * 100
                            : 0;
                    const sub =
                        mode.key === 'amt'
                            ? fmtAmount(it.total_amount)
                            : it.total_volume > 0
                              ? fmtInt(it.total_volume)
                              : '';
                    const cat = catByCode.get(it.code);
                    // 窄面板隱藏產業類別，名稱與產業改由 title 提供
                    const tip = cat ? `${it.name}・${sectorLabel(cat)}` : it.name;
                    return (
                        <div
                            key={it.code}
                            className={`${styles.row} ${
                                picked === it.code ? styles.rowPicked : ''
                            }`}
                            data-mode={mode.key}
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
                            <span className={styles.valueBlock}>
                                <span
                                    className={`${styles.scValue} ${panel.dirText[dir]}`}
                                >
                                    <span className={styles.scPrice}>
                                        {fmtPrice(it.close)}
                                    </span>{' '}
                                    <span className={styles.scPct}>
                                        {fmtPct(pct)}
                                    </span>
                                </span>
                                <span className={styles.scSub}>{sub}</span>
                            </span>
                        </div>
                    );
                })}
            </div>
        </>
    );
}
