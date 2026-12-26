// src/components/etf-premium.tsx — ETF 折溢價排行：證交所 MIS 的預估折溢價（15 秒一次，所有面板共用一份），
// 加上股票目錄的名稱、快照的成交值與漲跌（盤中每分鐘一次、收盤後停，所有面板共用一份）；可搜尋、依類型與成交值篩選，
// 點一列換連動商品。只讀行情，沒有送單。桌面版暫不提供：證交所資料的來源確認前不讀。

import { Info, ListFilter } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useStockCatalog } from '../hooks/use-stock-catalog';
import {
    buildViews,
    dataAsOf,
    ETF_KINDS,
    ETF_PREM_DESKTOP_TEXT,
    ETF_PREM_REFRESH_MS,
    ETF_SORTS,
    filterSort,
    fmtMonthDay,
    loadEtfPremium,
    MIN_AMOUNTS,
    premLevel,
    type EtfKind,
    type EtfPremData,
    type EtfQuote,
    type EtfSort,
} from '../lib/etf-premium';
import { ETF_QUOTE_REFRESH_MS, loadEtfQuotes, type EtfQuoteData } from '../lib/etf-premium-quotes';
import { isQuotaUsedText, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { isTauri } from '../lib/runtime';
import type { ContractBase, TwExchange } from '../lib/types/contract';
import { dirOf, fmtCompactInt, fmtPct, fmtPrice } from '../lib/utils/format';
import { Menu, Segmented, Tooltip } from '../ui';
import { AsyncStatus } from './async-status';
import * as c from './controls.css';
import * as panel from './panel.css';
import * as s from './etf-premium.css';

const PREFS_KEY = 'sj-pro-etfprem-v1';
/** 股票目錄讀不到時，隔這麼久自己再試一次（伺服器切換、視窗取得焦點時 useStockCatalog 也會重讀） */
const CATALOG_RETRY_MS = 30_000;
const NO_QUOTES: ReadonlyMap<string, EtfQuote> = new Map();

interface Prefs {
    kind: EtfKind | 'all';
    sort: EtfSort;
    minAmount: number;
    /** simple：每檔兩行，只列市價、預估淨值、折溢價；full：一行一檔，列出全部欄位 */
    view: 'simple' | 'full';
}

function loadPrefs(): Prefs {
    const def: Prefs = { kind: 'all', sort: 'prem', minAmount: 0, view: 'simple' };
    try {
        const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
        return {
            kind: ETF_KINDS.some((k) => k.value === p.kind) ? (p.kind as Prefs['kind']) : def.kind,
            sort: ETF_SORTS.some((k) => k.value === p.sort) ? (p.sort as EtfSort) : def.sort,
            minAmount: MIN_AMOUNTS.some((m) => m.value === p.minAmount) ? (p.minAmount as number) : def.minAmount,
            view: p.view === 'full' ? 'full' : def.view,
        };
    } catch {
        return def;
    }
}

const isVisible = () => document.visibilityState === 'visible';
const twIso = (ms: number) => new Date(ms + 8 * 3600_000).toISOString();
/** 讀取時間（台北）；不是今天時前面加日期 */
const fetchTime = (ms: number) => `${twIso(ms).slice(0, 10) === twIso(Date.now()).slice(0, 10) ? '' : `${fmtMonthDay(twIso(ms))} `}${twIso(ms).slice(11, 19)}`;
const DIR = { 1: 'up', [-1]: 'down', 0: 'flat' } as const;

export function EtfPremiumPanel({ onPick }: { onPick: (code: string) => void }) {
    // 桌面版：證交所資料改由公司伺服器轉供的做法確認前不讀，寫明暫不提供（不是讀取失敗）
    if (isTauri) {
        return (
            <div className={s.wrap}>
                <div className={s.status}>
                    <AsyncStatus phase='idle' text={ETF_PREM_DESKTOP_TEXT} />
                </div>
            </div>
        );
    }
    return <EtfPremiumBoard onPick={onPick} />;
}

function EtfPremiumBoard({ onPick }: { onPick: (code: string) => void }) {
    const [data, setData] = useState<EtfPremData | null>(null);
    const [error, setError] = useState('');
    const [quotes, setQuotes] = useState<EtfQuoteData | null>(null);
    const stocks = useStockCatalog();
    const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
    const [query, setQuery] = useState('');
    // 視窗隱藏時不輪詢（UX-PERF-1，寫法照 server-monitor.tsx）
    const [visible, setVisible] = useState(isVisible);
    useEffect(() => {
        const changed = () => setVisible(isVisible());
        document.addEventListener('visibilitychange', changed);
        return () => document.removeEventListener('visibilitychange', changed);
    }, []);

    const update = (patch: Partial<Prefs>) =>
        setPrefs((p) => {
            const next = { ...p, ...patch };
            try {
                localStorage.setItem(PREFS_KEY, JSON.stringify(next));
            } catch {
                /* 存不進去：這次開著有效 */
            }
            return next;
        });

    // 證交所 MIS：看得到時馬上讀一次，之後 15 秒一次
    useEffect(() => {
        if (!visible) return;
        let alive = true;
        const tick = () =>
            loadEtfPremium().then(
                (d) => {
                    if (!alive) return;
                    setData(d);
                    setError('');
                },
                (e: unknown) => {
                    if (alive) setError(e instanceof Error ? e.message : String(e));
                },
            );
        void tick();
        const t = setInterval(() => void tick(), ETF_PREM_REFRESH_MS);
        return () => {
            alive = false;
            clearInterval(t);
        };
    }, [visible]);

    // 名稱與交易所：股票目錄（MIS 有幾家投信的名稱是亂碼；快照要知道上市還是上櫃）
    const { names, exchanges } = useMemo(() => {
        const tw = stocks.catalog.filter((m) => m.exchange === 'TSE' || m.exchange === 'OTC');
        return {
            names: new Map(tw.map((m) => [m.code, m.name])),
            exchanges: new Map(tw.map((m) => [m.code, m.exchange as TwExchange])),
        };
    }, [stocks.catalog]);
    const catalogFailed = stocks.error && stocks.catalog.length === 0;
    const retryCatalog = stocks.retry;
    useEffect(() => {
        if (!visible || !catalogFailed) return;
        const t = setTimeout(retryCatalog, CATALOG_RETRY_MS);
        return () => clearTimeout(t);
    }, [visible, catalogFailed, retryCatalog]);

    // 快照（成交值、漲跌）：每分鐘問一次共用的那份，盤中才真的讀、收盤後讀最後一次就停；視窗隱藏時暫停
    const codesKey = data ? data.rows.map((r) => r.code).join(',') : '';
    const contracts = useMemo<ContractBase[]>(
        () =>
            codesKey
                .split(',')
                .filter((code) => exchanges.has(code))
                .map((code) => ({ code, exchange: exchanges.get(code)!, security_type: 'STK', target_code: null })),
        [codesKey, exchanges],
    );
    useEffect(() => {
        if (!visible || contracts.length === 0) return;
        let alive = true;
        const tick = () =>
            void loadEtfQuotes(contracts).then((d) => {
                if (alive) setQuotes(d);
            });
        tick();
        const t = setInterval(tick, ETF_QUOTE_REFRESH_MS);
        return () => {
            alive = false;
            clearInterval(t);
        };
    }, [visible, contracts]);
    const reloadQuotes = () => {
        if (contracts.length > 0) void loadEtfQuotes(contracts, undefined, true).then(setQuotes);
    };
    useReloadAfterQuotaReset(quotes?.error, reloadQuotes);

    const views = useMemo(
        () => (data ? buildViews(data.rows, names, quotes?.quotes ?? NO_QUOTES, data.fetchedAt) : []),
        [data, names, quotes],
    );
    const asOf = useMemo(() => (data ? dataAsOf(data.rows, data.fetchedAt) : null), [data]);
    const shown = useMemo(
        () => filterSort(views, { kind: prefs.kind, minAmount: prefs.minAmount, query }, prefs.sort),
        [views, prefs, query],
    );
    const picked = [
        prefs.kind !== 'all' && ETF_KINDS.find((k) => k.value === prefs.kind)?.label,
        prefs.minAmount > 0 && MIN_AMOUNTS.find((m) => m.value === prefs.minAmount)?.label,
    ].filter((x): x is string => Boolean(x));
    const full = prefs.view === 'full';
    const byAmount = prefs.minAmount > 0;

    // 成交值、漲跌還沒到或讀不到：寫出在等什麼、為什麼（async-loading-states.md），不拿空清單代替
    const quoteStatus: { phase: 'loading' | 'error'; text: string; retry?: () => void } | null = !data
        ? null
        : catalogFailed
          ? { phase: 'error', text: '股票目錄讀不到，成交值與漲跌暫缺', retry: retryCatalog }
          : contracts.length === 0
            ? stocks.catalog.length === 0
                ? { phase: 'loading', text: '讀取股票目錄…' }
                : null
            : !quotes
              ? { phase: 'loading', text: '讀取成交值…' }
              : quotes.error
                ? { phase: 'error', text: quotes.error, retry: isQuotaUsedText(quotes.error) ? undefined : reloadQuotes }
                : null;
    // 依成交值篩選卻一筆成交值都還沒有：整個清單換成狀態；其他時候清單照列，狀態放在清單上方
    const quotesBlockList = byAmount && quoteStatus !== null && !quotes?.quotes.size;
    const statusView = (st: NonNullable<typeof quoteStatus>) => (
        <AsyncStatus
            phase={st.phase}
            text={st.text}
            action={
                st.retry && (
                    <button type='button' className={c.button({ tone: 'outline', size: 'sm' })} onClick={st.retry}>
                        重試
                    </button>
                )
            }
        />
    );

    const alertN = views.filter((v) => premLevel(v.prem) === 'alert').length;
    const overN = alertN + views.filter((v) => premLevel(v.prem) === 'watch').length;
    const note = `溢價是市價比淨值貴，折價是比淨值便宜；證交所資料共 ${views.length} 檔，折溢價高於 3% 有 ${alertN} 檔、高於 1% 有 ${overN} 檔${full ? '；時間變灰是那家投信的預估淨值停更超過 3 分鐘（收盤後以 13:30 計）；昨日溢價在除權息、分割日，或沒記到前一個交易日收盤價時不顯示' : ''}`;

    return (
        <div className={s.wrap}>
            <div className={s.bar}>
                <Segmented size='sm' label='排序' value={prefs.sort} options={ETF_SORTS} onChange={(v) => update({ sort: v })} />
                <span className={s.searchBox}>
                    <input
                        className={c.input({ size: 'sm' })}
                        value={query}
                        placeholder='代號或名稱'
                        aria-label='搜尋 ETF 代號或名稱'
                        onChange={(e) => setQuery(e.target.value)}
                    />
                </span>
                <Menu
                    label='篩選'
                    align='end'
                    triggerLabel={picked.length > 0 ? `篩選：${picked.join('、')}` : '篩選'}
                    triggerClassName={c.button({ tone: 'ghost', size: 'sm' })}
                    trigger={
                        <>
                            <ListFilter className={c.icon.sm} aria-hidden />
                            {picked.length > 0 ? `篩選 ${picked.length}` : '篩選'}
                        </>
                    }
                    groups={[
                        {
                            label: '顯示',
                            value: prefs.view,
                            onChange: (view) => update({ view: view as Prefs['view'] }),
                            radios: [
                                { value: 'simple', label: '精簡', description: '市價、預估淨值、折溢價' },
                                { value: 'full', label: '完整', description: '再加昨日溢價、漲跌、成交值、時間；面板窄時會收掉幾欄' },
                            ],
                        },
                        {
                            label: '類型',
                            value: prefs.kind,
                            onChange: (kind) => update({ kind: kind as Prefs['kind'] }),
                            radios: ETF_KINDS,
                        },
                        {
                            label: '成交值',
                            value: String(prefs.minAmount),
                            onChange: (v) => update({ minAmount: Number(v) }),
                            radios: MIN_AMOUNTS.map((m) => ({ value: String(m.value), label: m.label })),
                        },
                    ]}
                />
            </div>
            {data?.stale && <div className={s.stale}>{`${data.error ?? ''}，顯示 ${fetchTime(data.fetchedAt)} 的資料`}</div>}
            {asOf?.allLate && <div className={s.stale}>{`各投信的預估淨值 ${asOf.newest} 後都沒有更新`}</div>}
            {quoteStatus && !quotesBlockList && (full || byAmount) && <div className={s.aux}>{statusView(quoteStatus)}</div>}
            <div className={s.body}>
                {!data ? (
                    <div className={s.status}>
                        <AsyncStatus phase={error ? 'error' : 'loading'} text={error || '讀取證交所資料中'} />
                    </div>
                ) : quotesBlockList ? (
                    <div className={s.status}>{statusView(quoteStatus)}</div>
                ) : shown.length === 0 ? (
                    <div className={s.status}>
                        <AsyncStatus phase='empty' text='沒有符合條件的 ETF' />
                    </div>
                ) : (
                    <table className={`${c.table} ${full ? s.full : s.simple}`}>
                        <thead>
                            <tr>
                                <th className={`${c.th} ${s.headCell}`}>ETF</th>
                                {full ? (
                                    <>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell}`}>折溢價</th>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell}`}>市價</th>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell} ${s.wide}`}>預估淨值</th>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell} ${s.wide}`}>昨日溢價</th>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell}`}>漲跌</th>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell}`}>成交值</th>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell} ${s.wide}`}>時間</th>
                                    </>
                                ) : (
                                    <>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell}`}>市價</th>
                                        <th className={`${c.th} ${c.numCell} ${s.headCell}`}>折溢價</th>
                                    </>
                                )}
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((v) => {
                                const lvl = premLevel(v.prem);
                                return (
                                    <tr
                                        key={v.code}
                                        data-code={v.code}
                                        className={`${c.tr} ${s.row}`}
                                        tabIndex={0}
                                        onClick={() => onPick(v.code)}
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') onPick(v.code);
                                        }}
                                    >
                                        <td className={`${c.td} ${s.symCell}`}>
                                            <span className={s.sym}>
                                                <span className={s.name} title={v.displayName}>
                                                    {v.displayName}
                                                </span>
                                                <span className={s.code}>{v.code}</span>
                                                {full && v.tag && <span className={c.tag()}>{v.tag}</span>}
                                            </span>
                                        </td>
                                        {full ? (
                                            <>
                                                <td className={`${c.td} ${c.numCell}`}>
                                                    {lvl === 'alert' ? (
                                                        <span className={`${c.tag({ tone: 'warning' })} ${s.alert}`}>{fmtPct(v.prem ?? undefined)}</span>
                                                    ) : (
                                                        <span className={lvl === 'watch' ? s.watch : undefined}>{fmtPct(v.prem ?? undefined)}</span>
                                                    )}
                                                </td>
                                                <td className={`${c.td} ${c.numCell}`}>{fmtPrice(v.price ?? undefined)}</td>
                                                <td className={`${c.td} ${c.numCell} ${s.wide}`}>{fmtPrice(v.nav ?? undefined)}</td>
                                                <td className={`${c.td} ${c.numCell} ${s.wide}`}>{fmtPct(v.yPrem ?? undefined)}</td>
                                                <td className={`${c.td} ${c.numCell} ${panel.dirText[DIR[dirOf(v.changeRate ?? 0)]]}`}>
                                                    {fmtPct(v.changeRate ?? undefined)}
                                                </td>
                                                <td className={`${c.td} ${c.numCell}`}>{fmtCompactInt(v.amount ?? undefined)}</td>
                                                <td className={`${c.td} ${c.numCell} ${s.wide} ${v.late ? s.late : ''}`}>{v.when || '—'}</td>
                                            </>
                                        ) : (
                                            <>
                                                <td className={`${c.td} ${c.numCell}`}>
                                                    {fmtPrice(v.price ?? undefined)}
                                                    {/* 沒有時間欄：淨值停更時，前面寫出是幾點（前幾天的寫日期）的 */}
                                                    <span className={s.nav}>{`${v.since ? `${v.since} ` : ''}淨值\u00a0${fmtPrice(v.nav ?? undefined)}`}</span>
                                                </td>
                                                <td className={`${c.td} ${c.numCell} ${lvl === 'alert' ? s.premAlert : s.prem}`}>{fmtPct(v.prem ?? undefined)}</td>
                                            </>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
            </div>
            {data && (
                <div className={s.foot}>
                    {/* 說明按鈕不放右下角：那裡是面板縮放把手，會蓋住按鈕 */}
                    <span className={s.source}>
                        預估淨值由各投信提供，僅供參考
                        <Tooltip label={note}>
                            <button type='button' className={c.iconButton()} aria-label={note}>
                                <Info className={c.icon.sm} aria-hidden />
                            </button>
                        </Tooltip>
                    </span>
                    {/* 資料不是讀取那天的（開盤前、假日）寫出日期，不讓前一天的看起來像今天的 */}
                    {asOf?.newest && (
                        <span className={s.updated}>
                            {`更新 ${asOf.day !== asOf.fetchDay ? `${fmtMonthDay(asOf.day)} ` : ''}${asOf.newest}`}
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}
