// src/hooks/use-odd-rank-feed.ts — 零股撿便宜排行榜的資料：挑候選名單（自選、熱門名單、整股成交值排行），照訂閱額度訂零股五檔（委賣一），
// 再看畫面停在哪個排行：便宜排行另外訂整股 Tick、正價差排行另外訂個股期貨近月 Tick（一檔兩個訂閱）。
// 照使用者選的更新頻率（預設每秒）從行情暫存（stream.ts 的 getQuote）算一次排行。
// 有設市值門檻時，候選名單先照 Sinotrade 公開資料（shioaji-data 的 tw/market）的收盤市值篩過，再分訂閱額度。
//
// 只用訂閱推播，不定時查快照或排行（官方規定盤中不能輪詢 snapshots；候選名單只在打開與按「重選名單」時查一次）。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiGet } from '../lib/api';
import { companyData } from '../lib/company-data';
import {
    HOT_ODD_CODES,
    ODD_SUB_MIN,
    scopeOf,
    REFRESH_DEFAULT,
    buildPool,
    capOf,
    capPasses,
    contractOf,
    isForeignCurrencyEtf,
    lastTradeFromTick,
    oddAskFromBidAsk,
    oddBudgetFor,
    rankCheap,
    rankFutures,
    stockFutMap,
    stocksFor,
    subCapFor,
    TOP_DEFAULT,
    twDate,
    type CheapRow,
    type CheapTab,
    type FutLeg,
    type LastTrade,
    type OddAsk,
    type PoolEntry,
    type PoolSource,
} from '../lib/odd-rank';
import { retainQuote } from '../lib/quote-ownership';
import { parseSubscriptions, type SubscriptionsReport } from '../lib/server-monitor';
import { fetchFutures, fetchScanner, fetchWatchlists, type ServerWatchlist } from '../lib/shioaji';
import { loadStockCatalog, type StockMeta } from '../lib/stock-index';
import { getQuote, registerCodeAlias } from '../lib/stream';
import type { ScannerItem } from '../lib/types/market';

/** 每 30 秒看一次本機伺服器的訂閱總數（不經券商） */
const SUB_CHECK_MS = 30_000;

export interface OddRankOptions {
    /** 股票市值至少幾億元；0＝不篩（ETF 一律不篩） */
    capMin?: number;
    /** 排行幾秒重算一次（讀行情暫存，不打任何 API）；1＝一有就更新 */
    refreshSec?: number;
    /** 熱門名單（使用者可以改）；沒給就是預設那份 */
    hot?: readonly string[];
}

export type CapState = 'off' | 'loading' | 'ok' | 'error';

export interface OddRankFeed {
    /** 排好的前 top 名 */
    rows: CheapRow[];
    /** 市場時鐘：看到的最新一筆委賣或成交的時間（epoch ms；NaN＝還沒有資料） */
    clock: number;
    /** 資料的交易日（YYYY-MM-DD；'' 沒資料） */
    date: string;
    /** 訂了零股五檔的檔數 */
    subscribed: number;
    /** 排行範圍：訂到的股票裡，自選、熱門、整股成交值排行各幾檔 */
    scope: Record<PoolSource, number>;
    /** 訂了整股（便宜排行）或股期（正價差排行）行情的檔數 */
    sideSubscribed: number;
    /** 這個排行的候選數（正價差排行＝候選裡有個股期貨的） */
    candidates: number;
    /** 使用者選的每榜檔數給的訂閱上限 */
    cap: number;
    /** 有零股委賣的檔數（還沒篩、沒排） */
    withAsk: number;
    loading: boolean;
    error: string | null;
    /** 個股期貨清單還在讀 */
    futLoading: boolean;
    /** 市值篩選：off＝沒設、loading＝讀市值中（先不篩）、ok＝篩好了、error＝讀不到（先不篩） */
    capState: CapState;
    /** 市值資料的日期（收盤市值是哪一天的） */
    capAsOf: string;
    /** 市值篩選前的候選數（沒篩時跟 candidates 一樣） */
    beforeCap: number;
    /** 重選名單：再查一次整股成交值排行與自選 */
    reload: () => void;
}

// 收盤市值整個網頁共用一份（Sinotrade 公開資料，跟「公司資訊」面板同一份；讀不到下次再試）
interface CapData {
    map: Map<string, number | null>;
    asOf: string;
}
let capCache: Promise<CapData> | null = null;
function loadCaps(): Promise<CapData> {
    capCache ??= companyData.getMarket().then(
        ({ data }) => ({
            map: new Map(Object.entries(data.quotes ?? {}).map(([code, q]) => [code, capOf(q)])),
            asOf: Object.values(data.as_of ?? {}).sort().at(-1) ?? '',
        }),
        (e: unknown) => {
            capCache = null;
            throw e;
        },
    );
    return capCache;
}

// 個股期貨近月清單整個網頁共用一份（重開面板不重抓）
let futCache: Promise<Map<string, FutLeg>> | null = null;
function loadFutures(): Promise<Map<string, FutLeg>> {
    futCache ??= fetchFutures().then(
        (list) => stockFutMap(list),
        (e: unknown) => {
            futCache = null; // 讀不到：下次再試
            throw e;
        },
    );
    return futCache;
}

/** 測試用：清掉共用的期貨清單與市值 */
export function __resetOddRankCache() {
    futCache = null;
    capCache = null;
}

/** tab＝畫面停在哪個排行；top＝每個排行列幾檔（訂閱上限照它算，再跟別人留下的額度取小的）；opts＝市值門檻、更新頻率 */
export function useOddRankFeed(tab: CheapTab, top: number = TOP_DEFAULT, opts: OddRankOptions = {}): OddRankFeed {
    const capMin = opts.capMin ?? 0;
    const refreshSec = opts.refreshSec ?? REFRESH_DEFAULT;
    const hot = opts.hot ?? HOT_ODD_CODES;
    const heldOdd = useRef(new Map<string, () => void>());
    const heldSide = useRef(new Map<string, () => void>());
    const chosen = useRef<PoolEntry[]>([]);
    // 查回來的原始名單；熱門名單改了只重排候選，不再查一次
    const [src, setSrc] = useState<{ cat: Map<string, StockMeta>; watch: string[]; scan: string[] } | null>(null);
    const pool = useMemo<PoolEntry[]>(() => (src ? buildPool({ watch: src.watch, hot, scan: src.scan }, src.cat) : []), [src, hot]);
    const [futs, setFuts] = useState<Map<string, FutLeg>>(() => new Map());
    const [futLoading, setFutLoading] = useState(true);
    const [avail, setAvail] = useState(ODD_SUB_MIN);
    const cap = subCapFor(top);
    const budget = Math.min(avail, cap);
    const [loadSeq, setLoadSeq] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [view, setView] = useState<{ rows: CheapRow[]; clock: number; date: string; withAsk: number; held: number; side: number; scope: Record<PoolSource, number> }>({
        rows: [],
        clock: NaN,
        date: '',
        withAsk: 0,
        held: 0,
        side: 0,
        scope: { watch: 0, hot: 0, scan: 0 },
    });
    const tabRef = useRef(tab);
    const topRef = useRef(top);
    const futsRef = useRef(futs);
    tabRef.current = tab;
    topRef.current = top;
    futsRef.current = futs;

    // 候選名單：自選 → 熱門名單 → 整股成交值前 200（只在打開和按「重選名單」時查）
    useEffect(() => {
        let alive = true;
        setLoading(true);
        setError(null);
        (async () => {
            const [catalog, lists, scan] = await Promise.all([
                loadStockCatalog(),
                fetchWatchlists().catch((): ServerWatchlist[] => []),
                // 伺服器的 ascending 是反的：true＝由大到小（同官方排行榜）
                fetchScanner('AmountRank', 200, true).catch((): ScannerItem[] => []),
            ]);
            if (!alive) return;
            const cat = new Map(catalog.filter((r) => !isForeignCurrencyEtf(r.code)).map((r) => [r.code, r]));
            const watch = lists
                .flatMap((l) => l.contracts)
                .filter((c) => (c.region ?? 'TW') === 'TW' && c.security_type === 'STK')
                .map((c) => c.code);
            setSrc({ cat, watch, scan: scan.map((s) => s.code) });
        })()
            .catch((e: unknown) => {
                if (alive) setError(e instanceof Error ? e.message : '候選名單載入失敗');
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [loadSeq]);

    // 個股期貨近月清單（本機伺服器，不算永豐的查詢次數）；正價差排行才用得到
    useEffect(() => {
        let alive = true;
        setFutLoading(true);
        loadFutures()
            .then(
                (m) => {
                    if (alive) setFuts(m);
                },
                () => {
                    if (alive) setFuts(new Map());
                },
            )
            .finally(() => {
                if (alive) setFutLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [loadSeq]);

    // 收盤市值：設了門檻才讀（讀一次就留著）
    const [caps, setCaps] = useState<CapData | null>(null);
    const [capErr, setCapErr] = useState(false);
    const wantCaps = capMin > 0;
    useEffect(() => {
        if (!wantCaps || caps) return;
        let alive = true;
        setCapErr(false);
        loadCaps().then(
            (c) => {
                if (alive) setCaps(c);
            },
            () => {
                if (alive) setCapErr(true);
            },
        );
        return () => {
            alive = false;
        };
    }, [wantCaps, caps, loadSeq]);
    const capState: CapState = !wantCaps ? 'off' : caps ? 'ok' : capErr ? 'error' : 'loading';
    // 市值讀好才篩；讀取中或讀不到就先不篩（畫面會寫）
    const filtered = useMemo(
        () => (wantCaps && caps ? pool.filter((p) => capPasses(p, caps.map.get(p.code) ?? null, capMin)) : pool),
        [pool, caps, capMin, wantCaps],
    );

    // 訂閱額度：別人用掉多少，就讓出多少；少了馬上縮，多了 5 個以上才加（避免訂閱跳來跳去）
    useEffect(() => {
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const check = () => {
            apiGet<SubscriptionsReport>('/api/v1/monitor/subscriptions?limit=1', {
                headers: { 'X-Shioaji-Activity': 'dashboard' },
            })
                .then(parseSubscriptions)
                .then(
                    (r) => {
                        if (!alive) return;
                        const next = r.unavailable ? ODD_SUB_MIN : oddBudgetFor(r.market_data, heldOdd.current.size + heldSide.current.size);
                        setAvail((cur) => (next < cur || next >= cur + 5 ? next : cur));
                    },
                    () => {
                        if (alive) setAvail(ODD_SUB_MIN);
                    },
                )
                .finally(() => {
                    if (alive) timer = setTimeout(check, SUB_CHECK_MS);
                });
        };
        check();
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, []);

    /** 照目前的排行算一次（讀行情暫存） */
    const compute = useCallback(() => {
        const list = chosen.current;
        const ask = new Map<string, OddAsk>();
        const side = new Map<string, LastTrade>();
        const isFut = tabRef.current === 'futures';
        let clock = NaN;
        const seen = (at: number) => {
            if (!(clock >= at)) clock = at;
        };
        for (const p of list) {
            const a = oddAskFromBidAsk(getQuote(p.code, true)?.bidask);
            if (a) {
                ask.set(p.code, a);
                seen(a.at);
            }
            const leg = isFut ? futsRef.current.get(p.code) : undefined;
            const t = lastTradeFromTick(getQuote(isFut ? (leg?.contract.code ?? '') : p.code)?.tick);
            if (t) {
                side.set(p.code, t);
                seen(t.at);
            }
        }
        const rows = isFut ? rankFutures(list, ask, side, futsRef.current, clock, topRef.current) : rankCheap(list, ask, side, clock, topRef.current);
        const date = Number.isFinite(clock) ? twDate(clock) : '';
        setView({ rows, clock, date, withAsk: ask.size, held: heldOdd.current.size, side: heldSide.current.size, scope: scopeOf(list) });
    }, []);

    // 照名單、排行、額度訂閱：前 N 檔訂零股五檔，另外訂整股（便宜排行）或股期近月（正價差排行）的 Tick
    useEffect(() => {
        const n = stocksFor(budget);
        const list = tab === 'futures' ? filtered.filter((p) => futs.has(p.code)) : filtered;
        const pick = list.slice(0, n);
        chosen.current = pick;
        const sync = (held: Map<string, () => void>, wanted: Map<string, () => () => void>) => {
            for (const [key, release] of held) {
                if (!wanted.has(key)) {
                    release();
                    held.delete(key);
                }
            }
            for (const [key, make] of wanted) if (!held.has(key)) held.set(key, make());
        };
        sync(heldOdd.current, new Map(pick.map((p) => [p.code, () => retainQuote(contractOf(p.code, p.exchange), 'BidAsk', { oddLot: true })])));
        const side = new Map<string, () => () => void>();
        for (const p of pick) {
            if (tab === 'futures') {
                const leg = futs.get(p.code);
                if (!leg) continue;
                side.set(`fut:${leg.contract.code}`, () => {
                    // 期貨近月 R1 的即時行情用實際月份代號送來，掛別名才收得到
                    if (leg.contract.target_code) registerCodeAlias(leg.contract.target_code, leg.contract.code);
                    return retainQuote(leg.contract, 'Tick');
                });
            } else {
                side.set(`reg:${p.code}`, () => retainQuote(contractOf(p.code, p.exchange), 'Tick'));
            }
        }
        sync(heldSide.current, side);
        compute();
    }, [filtered, futs, tab, budget, compute]);

    // 換了每榜檔數：馬上重排（不用等下一秒）
    useEffect(() => {
        compute();
    }, [top, compute]);

    // 面板關掉：退掉這個面板自己訂的（retainQuote 有計數：別的面板也訂著的同一檔不會被退）
    useEffect(() => {
        const odd = heldOdd.current;
        const side = heldSide.current;
        return () => {
            for (const release of odd.values()) release();
            for (const release of side.values()) release();
            odd.clear();
            side.clear();
        };
    }, []);

    // 照使用者選的頻率重算排行（換頻率時先馬上算一次）
    useEffect(() => {
        compute();
        const id = setInterval(compute, Math.max(1, refreshSec) * 1000);
        return () => clearInterval(id);
    }, [compute, refreshSec]);

    const reload = useCallback(() => setLoadSeq((n) => n + 1), []);
    const candidates = tab === 'futures' ? filtered.filter((p) => futs.has(p.code)).length : filtered.length;
    const beforeCap = tab === 'futures' ? pool.filter((p) => futs.has(p.code)).length : pool.length;

    return {
        rows: view.rows,
        clock: view.clock,
        date: view.date,
        subscribed: view.held,
        scope: view.scope,
        sideSubscribed: view.side,
        candidates,
        cap,
        withAsk: view.withAsk,
        loading,
        error,
        futLoading,
        capState,
        capAsOf: caps?.asOf ?? '',
        beforeCap,
        reload,
    };
}
