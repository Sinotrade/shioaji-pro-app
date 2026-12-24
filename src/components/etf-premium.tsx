// src/components/etf-premium.tsx — ETF 溢價排行：證交所 MIS 的預估折溢價（15 秒一次，所有面板共用一份），
// 加上股票目錄的名稱、快照的成交值與漲跌（每分鐘一次）；可搜尋、依類型與成交值篩選，點一列換連動商品。
// 只讀行情，沒有送單。

import { Info, ListFilter } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
    buildViews,
    ETF_KINDS,
    ETF_PREM_REFRESH_MS,
    ETF_SORTS,
    filterSort,
    KIND_TAG,
    loadEtfPremium,
    MIN_AMOUNTS,
    premLevel,
    type EtfKind,
    type EtfPremData,
    type EtfQuote,
    type EtfSort,
} from '../lib/etf-premium';
import { fetchSnapshots } from '../lib/shioaji';
import { loadStockCatalog } from '../lib/stock-index';
import type { ContractBase, TwExchange } from '../lib/types/contract';
import { dirOf, fmtCompactInt, fmtPct, fmtPrice } from '../lib/utils/format';
import { Menu, Segmented, Tooltip } from '../ui';
import { AsyncStatus } from './async-status';
import * as c from './controls.css';
import * as panel from './panel.css';
import * as s from './etf-premium.css';

const SNAP_MS = 60_000;
const SNAP_CHUNK = 200;
const PREFS_KEY = 'sj-pro-etfprem-v1';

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
const twClock = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(11, 19);
const DIR = { 1: 'up', [-1]: 'down', 0: 'flat' } as const;

export function EtfPremiumPanel({ onPick }: { onPick: (code: string) => void }) {
    const [data, setData] = useState<EtfPremData | null>(null);
    const [error, setError] = useState('');
    const [names, setNames] = useState<Map<string, string>>(() => new Map());
    const [exchanges, setExchanges] = useState<Map<string, TwExchange>>(() => new Map());
    const [quotes, setQuotes] = useState<Map<string, EtfQuote>>(() => new Map());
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

    // 名稱與交易所：股票目錄（MIS 有幾家投信的名稱是亂碼）
    useEffect(() => {
        const controller = new AbortController();
        loadStockCatalog({ signal: controller.signal })
            .then((list) => {
                const tw = list.filter((m) => m.exchange === 'TSE' || m.exchange === 'OTC');
                setNames(new Map(tw.map((m) => [m.code, m.name])));
                setExchanges(new Map(tw.map((m) => [m.code, m.exchange as TwExchange])));
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, []);

    // 快照（成交值、漲跌、昨收）：每分鐘一次，一次最多 200 檔；視窗隱藏時暫停
    const codesKey = data ? data.rows.map((r) => r.code).join(',') : '';
    useEffect(() => {
        if (!visible || !codesKey || exchanges.size === 0) return;
        let alive = true;
        const contracts: ContractBase[] = codesKey
            .split(',')
            .filter((code) => exchanges.has(code))
            .map((code) => ({ code, exchange: exchanges.get(code)!, security_type: 'STK', target_code: null }));
        const run = async () => {
            if (contracts.length === 0) return;
            const next = new Map<string, EtfQuote>();
            for (let i = 0; i < contracts.length && alive; i += SNAP_CHUNK) {
                try {
                    for (const q of await fetchSnapshots(contracts.slice(i, i + SNAP_CHUNK))) {
                        next.set(q.code, { close: q.close, changePrice: q.change_price, changeRate: q.change_rate, amount: q.total_amount });
                    }
                } catch {
                    /* 這一批讀不到：下一輪再試，畫面先留上一次的 */
                }
            }
            if (alive && next.size > 0) setQuotes((prev) => new Map([...prev, ...next]));
        };
        void run();
        const t = setInterval(() => void run(), SNAP_MS);
        return () => {
            alive = false;
            clearInterval(t);
        };
    }, [visible, codesKey, exchanges]);

    const views = useMemo(() => (data ? buildViews(data.rows, names, quotes) : []), [data, names, quotes]);
    const shown = useMemo(
        () => filterSort(views, { kind: prefs.kind, minAmount: prefs.minAmount, query }, prefs.sort),
        [views, prefs, query],
    );
    const picked = [
        prefs.kind !== 'all' && ETF_KINDS.find((k) => k.value === prefs.kind)?.label,
        prefs.minAmount > 0 && MIN_AMOUNTS.find((m) => m.value === prefs.minAmount)?.label,
    ].filter((x): x is string => Boolean(x));
    const full = prefs.view === 'full';
    const alertN = views.filter((v) => premLevel(v.prem) === 'alert').length;
    const watchN = views.filter((v) => premLevel(v.prem) === 'watch').length;
    const newest = views.reduce((m, v) => (v.time > m ? v.time : m), '');
    const note = `溢價是市價比淨值貴，折價是比淨值便宜；證交所資料共 ${views.length} 檔，折溢價 3% 以上 ${alertN} 檔、1% 以上 ${watchN} 檔${full ? '，時間灰色是那家投信 3 分鐘以上沒更新' : ''}`;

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
            {data?.stale && <div className={s.stale}>{`${data.error ?? ''}，顯示 ${twClock(data.fetchedAt)} 的資料`}</div>}
            <div className={s.body}>
                {!data ? (
                    <div className={s.status}>
                        <AsyncStatus phase={error ? 'error' : 'loading'} text={error || '讀取證交所資料中'} />
                    </div>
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
                                const tag = KIND_TAG[v.kind];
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
                                                {full && tag && <span className={c.tag()}>{tag}</span>}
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
                                                <td className={`${c.td} ${c.numCell} ${s.wide} ${v.late ? s.late : ''}`}>{v.time || '—'}</td>
                                            </>
                                        ) : (
                                            <>
                                                <td className={`${c.td} ${c.numCell}`}>
                                                    {fmtPrice(v.price ?? undefined)}
                                                    {/* 沒有時間欄：淨值超過 3 分鐘沒更新時，前面寫出是幾點的 */}
                                                    <span className={s.nav}>{`${v.late ? `${v.time.slice(0, 5)} ` : ''}淨值\u00a0${fmtPrice(v.nav ?? undefined)}`}</span>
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
                    {newest && <span className={s.updated}>更新 {newest.slice(0, 5)}</span>}
                </div>
            )}
        </div>
    );
}
