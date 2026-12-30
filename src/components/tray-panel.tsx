import { RefreshButton } from './refresh-button';
// src/components/tray-panel.tsx — compact menu-bar dropdown panel.
// Sections are user-configurable (gear): 持倉損益 / 自選清單 / 排行榜.
// Clicking any symbol focuses the main window and links it everywhere.

import { Maximize2, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isRankingStale } from '../hooks/use-auto-refresh';
import { useQuery } from '../hooks/use-query';
import { useQuote } from '../hooks/use-stream';
import { useUsMarketClock } from '../hooks/use-us-market-clock';
import { usSessionViewFor } from '../hooks/use-us-snapshot';
import type { WatchItem } from '../hooks/use-watchlist';
import { useWatchlist } from '../hooks/use-watchlist';
import { failedLookups, isExpiredMember } from '../lib/watchlist-expired';
import { useWatchPrefs } from '../lib/watchlist-prefs';
import { contractLinkKey } from '../lib/contract-key';
import { quoteReference, sessionReference } from '../lib/limit-state';
import { maskMoney, usePrivacyMoney } from '../lib/privacy';
import { confirmEmpty, isQuotaUsedText, noRows, quotaMessage, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { isTauri } from '../lib/runtime';
import {
    fetchScanner
} from '../lib/shioaji';
import { getAliasFor } from '../lib/stream';
import { useTradingState } from '../lib/trading-state';
import { positionKey } from '../lib/position-key';
import { queryDisplayState } from '../lib/query-display-state';
import type { ScannerItem } from '../lib/types/market';
import { fmtUsPrice } from '../lib/us/decimal';
import { usLineReference } from '../lib/us/us-session-view';
import {
    fmtInt,
    fmtPct,
    fmtPrice,
    fmtSigned,
    fmtStockLots,
} from '../lib/utils/format';
import { AsyncStatus } from './async-status';
import { useLastingQuery } from '../hooks/use-lasting-query';
import * as panel from './panel.css';
import { Sparkline } from './sparkline';
import { SymbolLogo } from './symbol-logo';
import * as styles from './tray-panel.css';

type SectionKey = 'positions' | 'watchlist' | 'movers';

const SECTIONS: { key: SectionKey; label: string }[] = [
    { key: 'positions', label: '持倉損益' },
    { key: 'watchlist', label: '自選清單' },
    { key: 'movers', label: '排行榜' },
];

const STORE_KEY = 'sj-pro-tray-sections';
const SPARK_KEY = 'sj-pro-tray-spark';

function loadSections(): Set<SectionKey> {
    try {
        const raw = localStorage.getItem(STORE_KEY);
        if (raw) return new Set(JSON.parse(raw));
    } catch {
        // defaults
    }
    return new Set(['positions', 'watchlist']);
}

// focus the main window and link this symbol everywhere
async function pickCode(code: string) {
    if (!isTauri) return;
    try {
        const { emit } = await import('@tauri-apps/api/event');
        await emit('tray-pick-code', code);
        const { WebviewWindow } = await import(
            '@tauri-apps/api/webviewWindow'
        );
        const main = await WebviewWindow.getByLabel('main');
        await main?.show();
        await main?.unminimize();
        await main?.setFocus();
    } catch {
        // main window unavailable
    }
}

function WatchMini({ item, spark, logo }: { item: WatchItem; spark: boolean; logo: boolean }) {
    const c = item.contract;
    // link key: bare code for TW, `US:CODE` for US (quotes and the main window both use it)
    const linkKey = contractLinkKey(item.contract);
    const us = item.contract.region === 'US';
    // 查無商品的代碼不訂閱、不抓走勢：每次掛載都會再送一次必失敗的查詢
    const expired = isExpiredMember(item.contract);
    const quote = useQuote(expired ? null : linkKey);
    const tick = quote?.tick;
    const index = quote?.index;
    const usClock = useUsMarketClock();
    // US rows: same regular-session line as the main watchlist; null = no price yet
    const usMain = us
        ? usSessionViewFor(item.contract, tick, item.usSnapshot ?? null, usClock).main
        : null;
    const close = us
        ? usMain?.price
        : tick
          ? Number(tick.close)
          : index
            ? Number(index.close)
            : item.snapshot?.close || undefined;
    // 跟著報價推（同報價板）：夜盤的參考價和商品資料的可能不是同一個時段
    const ref = index ? Number(index.reference) : quoteReference(tick, item.snapshot) ?? sessionReference(item.contract) ?? undefined;
    const pct = us
        ? usMain?.pct
        : close !== undefined && ref
          ? ((close - ref) / ref) * 100
          : close === undefined ? undefined : item.snapshot?.change_rate;
    const dir = !pct ? 'flat' : pct > 0 ? 'up' : 'down';
    return (
        <button
            className={logo ? (spark ? styles.rowLogoSpark : styles.rowLogo) : spark ? styles.rowSpark : styles.row}
            // 已到期或下市的替代列不能連動成主視窗的目前商品
            disabled={expired}
            onClick={() => void pickCode(linkKey)}
        >
            {logo && <SymbolLogo code={c.code} name={expired ? c.code : c.name} region={c.region} exchange={c.exchange}
                type={c.security_type} root={c.root} size="small" />}
            <span className={styles.code}>{item.contract.code}</span>
            <span className={styles.name}>{item.contract.name}</span>
            {/* no line for an expired row: keep the grid cell so the price stays in its column */}
            {spark && expired && <span />}
            {spark && !expired && (
                <Sparkline
                    contract={item.contract}
                    // 試撮價不進走勢圖（可能是漲跌停價，會撐爆刻度），列上照常顯示
                    last={tick?.simtrade ? undefined : close}
                    reference={us ? usLineReference(usMain) : ref || undefined}
                    height={18}
                    stretch
                />
            )}
            <span className={`${styles.num} ${panel.dirText[dir]}`}>
                {us ? fmtUsPrice(close) : fmtPrice(close)}
            </span>
            <span className={`${styles.numSm} ${panel.dirText[dir]}`}>
                {fmtPct(pct)}
            </span>
        </button>
    );
}

/** 每次打開小視窗時執行；傳回取消 */
function onTrayShown(run: () => void) {
    const onShow = () => {
        if (document.visibilityState === 'visible') run();
    };
    window.addEventListener('focus', onShow);
    document.addEventListener('visibilitychange', onShow);
    return () => {
        window.removeEventListener('focus', onShow);
        document.removeEventListener('visibilitychange', onShow);
    };
}

export function TrayPanel() {
    const [sections, setSections] = useState<Set<SectionKey>>(loadSections);
    const [spark, setSpark] = useState(
        () => localStorage.getItem(SPARK_KEY) !== '0',
    );
    const [gearOpen, setGearOpen] = useState(false);
    const privMoney = usePrivacyMoney();
    const { items, activeListId, loading: watchlistLoading, loadError: watchlistError, retryLoad } = useWatchlist();
    // same switch as the watchlist panel showing this list
    const { logo } = useWatchPrefs(activeListId);
    // Only the main window creates the default list, and nothing polls: while
    // the tray has no rows, or rows whose lookup failed, read again each time it is shown.
    const watchlistIdle = !watchlistLoading && (items.length === 0 || items.some((item) => failedLookups.has(item.contract)));
    useEffect(() => {
        if (!watchlistIdle) return;
        return onTrayShown(() => retryLoad({ auto: true }));
    }, [watchlistIdle, retryLoad]);

    const portfolio = useTradingState();
    const positionsQuery = useLastingQuery(portfolio.queries.positions);
    const moversPoll = useQuery<ScannerItem[]>(
        useCallback(
            () =>
                sections.has('movers')
                    ? confirmEmpty(fetchScanner('ChangePercentRank', 6, true), noRows)
                    : Promise.resolve([]),
            [sections],
        ),
        'tray-movers', sections.has('movers'),
    );
    useReloadAfterQuotaReset(moversPoll.error, () => void moversPoll.refresh());
    // 打開時名次舊了才重查；開著或藏著都不輪詢。流量用完由上一行在恢復後補查
    const { updatedAt: moversAt, refresh: refreshMovers } = moversPoll;
    const moversPaused = !sections.has('movers') || isQuotaUsedText(moversPoll.error);
    useEffect(() => {
        if (moversPaused) return;
        return onTrayShown(() => {
            if (moversAt === null || isRankingStale(moversAt)) void refreshMovers();
        });
    }, [moversPaused, moversAt, refreshMovers]);

    const positions = portfolio.positions;
    const positionsState = queryDisplayState(positionsQuery);
    const positionsFailed = positionsState === 'failed';
    const positionsPending = positionsState === 'loading';
    const totalPnl = positions.reduce((s, p) => s + (p.pnl || 0), 0);
    const topPositions = useMemo(
        () =>
            [...positions]
                .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
                .slice(0, 6),
        [positions],
    );

    const toggleSection = (key: SectionKey) => {
        setSections((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            localStorage.setItem(STORE_KEY, JSON.stringify([...next]));
            return next;
        });
    };

    // Esc hides the panel
    useEffect(() => {
        const onKey = async (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || !isTauri) return;
            const { getCurrentWebviewWindow } = await import(
                '@tauri-apps/api/webviewWindow'
            );
            void getCurrentWebviewWindow().hide();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const pnlDir = totalPnl > 0 ? 'up' : totalPnl < 0 ? 'down' : 'flat';

    return (
        <div className={styles.wrap}>
            <div className={styles.header}>
                <span className={styles.title}>Shioaji Pro</span>
                <span className={`${styles.headPnl} ${panel.dirText[pnlDir]}`}>
                    {positions.length > 0
                        ? `未實現 ${maskMoney(fmtSigned(Math.round(totalPnl), 0), privMoney)}`
                        : ''}
                </span>
                <RefreshButton label="更新排行" loading={moversPoll.loading} onClick={() => void moversPoll.refresh()} />
                <button
                    className={styles.gearBtn}
                    title='自訂顯示內容'
                    onClick={() => setGearOpen((o) => !o)}
                >
                    <Settings2 size={13} />
                </button>
                <button
                    className={styles.gearBtn}
                    title='開啟主視窗'
                    onClick={() => void pickCode('')}
                >
                    <Maximize2 size={13} />
                </button>
            </div>

            {gearOpen && (
                <div className={styles.gearRow}>
                    {SECTIONS.map((s) => (
                        <button
                            key={s.key}
                            className={
                                styles.gearOpt[
                                    sections.has(s.key) ? 'on' : 'off'
                                ]
                            }
                            onClick={() => toggleSection(s.key)}
                        >
                            {sections.has(s.key) ? '✓ ' : ''}
                            {s.label}
                        </button>
                    ))}
                    <button
                        className={styles.gearOpt[spark ? 'on' : 'off']}
                        onClick={() =>
                            setSpark((v) => {
                                localStorage.setItem(SPARK_KEY, v ? '0' : '1');
                                return !v;
                            })
                        }
                    >
                        {spark ? '✓ ' : ''}小線圖
                    </button>
                </div>
            )}

            <div className={styles.scroller}>
                {sections.has('positions') && (
                    <>
                        <span className={styles.sectionTitle}>
                            持倉 [{positionsQuery.updatedAt !== null && !positionsFailed ? positions.length : positions.length > 0 ? `${positions.length}+` : '…'}]
                        </span>
                        {topPositions.length === 0 && (
                            <span className={styles.empty}>
                                <AsyncStatus
                                    phase={positionsPending ? 'loading' : positionsFailed ? 'error' : 'empty'}
                                    text={positionsPending ? '載入持倉…' : positionsFailed ? '持倉尚未確認' : '無持倉'}
                                />
                            </span>
                        )}
                        {topPositions.map((p) => {
                            const dir =
                                p.pnl > 0 ? 'up' : p.pnl < 0 ? 'down' : 'flat';
                            return (
                                <button
                                    key={positionKey(p)}
                                    className={styles.row}
                                    onClick={() =>
                                        void pickCode(
                                            getAliasFor(p.code) ?? p.code,
                                        )
                                    }
                                >
                                    <span className={styles.code}>
                                        {p.code}
                                    </span>
                                    <span className={styles.name}>
                                        {p.direction === 'Buy' ? '多' : '空'}{' '}
                                        {maskMoney(
                                            'yd_quantity' in p
                                                ? fmtStockLots(p.quantity)
                                                : fmtInt(p.quantity),
                                            privMoney,
                                        )}{' '}
                                        @{maskMoney(fmtPrice(p.price), privMoney)}
                                    </span>
                                    <span
                                        className={`${styles.num} ${panel.dirText[dir]}`}
                                    >
                                        {maskMoney(
                                            fmtSigned(Math.round(p.pnl), 0),
                                            privMoney,
                                        )}
                                    </span>
                                </button>
                            );
                        })}
                    </>
                )}

                {sections.has('watchlist') && (
                    <>
                        <span className={styles.sectionTitle}>自選清單</span>
                        {items.slice(0, 10).map((item) => (
                            <WatchMini
                                key={contractLinkKey(item.contract)}
                                item={item}
                                spark={spark}
                                logo={logo}
                            />
                        ))}
                        {items.length === 0 && (
                            <span className={styles.empty}>
                                <AsyncStatus
                                    phase={watchlistLoading ? 'loading' : watchlistError ? 'error' : 'empty'}
                                    text={watchlistLoading ? '載入清單…' : watchlistError ? '自選清單尚未取得' : '自選清單是空的'}
                                />
                            </span>
                        )}
                        {watchlistLoading && items.length > 0 && (
                            <span className={styles.empty}><AsyncStatus phase='loading' text='載入其餘商品…' /></span>
                        )}
                    </>
                )}

                {sections.has('movers') && (
                    <>
                        <span className={styles.sectionTitle}>漲幅排行</span>
                        {(moversPoll.data ?? []).map((it) => {
                            const ref = it.close - it.change_price;
                            const pct =
                                it.change_price && ref > 0
                                    ? (it.change_price / ref) * 100
                                    : 0;
                            const dir =
                                it.change_price > 0
                                    ? 'up'
                                    : it.change_price < 0
                                      ? 'down'
                                      : 'flat';
                            return (
                                <button
                                    key={it.code}
                                    className={styles.row}
                                    onClick={() => void pickCode(it.code)}
                                >
                                    <span className={styles.code}>
                                        {it.code}
                                    </span>
                                    <span className={styles.name}>
                                        {it.name}
                                    </span>
                                    <span
                                        className={`${styles.num} ${panel.dirText[dir]}`}
                                    >
                                        {fmtPrice(it.close)}
                                    </span>
                                    <span
                                        className={`${styles.numSm} ${panel.dirText[dir]}`}
                                    >
                                        {fmtPct(pct)}
                                    </span>
                                </button>
                            );
                        })}
                        {(moversPoll.data?.length ?? 0) === 0 && (
                            <span className={styles.empty}>
                                <AsyncStatus
                                    phase={moversPoll.error ? 'error' : moversPoll.updatedAt === null ? 'loading' : 'empty'}
                                    text={moversPoll.error ? quotaMessage(moversPoll.error) ?? '排行尚未取得' : moversPoll.updatedAt === null ? '載入排行…' : '目前沒有排行資料'}
                                />
                            </span>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
