// src/hooks/use-odd-rank-feed.ts — 零股撿便宜排行榜的資料：挑候選名單（自選、熱門名單、整股成交值排行），照訂閱額度訂零股五檔（委賣一），
// 再看畫面停在哪個排行：便宜排行另外訂整股 Tick、正價差排行另外訂個股期貨近月 Tick（一檔兩個訂閱）。
// 照使用者選的更新頻率（預設每秒）從行情暫存（stream.ts 的 getQuote）算一次排行。
// 有設市值門檻時，候選名單先照 Sinotrade 公開資料（shioaji-data 的 tw/market）的收盤市值篩過，再分訂閱額度。
//
// 只用訂閱推播，不定時查快照或排行（官方規定盤中不能輪詢 snapshots；候選名單只在打開與按「重選名單」時查一次）。
// 股票目錄用 useStockCatalog（跟權證、個股期面板同一個）：目錄換版時自己重讀，換版前的回應丟掉。
// 視窗藏起來時不讀行情暫存、不查訂閱數，訂閱留著；回到前景馬上重算（UX-PERF-1，寫法照 server-monitor.tsx）。
// 盤中整條行情停住（電腦時間 FEED_STALL_MS 沒有新的一筆）時排行先不列，畫面寫出來。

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
    feedStaleAt,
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
    type FeedStale,
    type FutLeg,
    type LastTrade,
    type OddAsk,
    type PoolEntry,
    type PoolSource,
} from '../lib/odd-rank';
import { retainQuote } from '../lib/quote-ownership';
import { parseSubscriptions, type SubscriptionsReport } from '../lib/server-monitor';
import { fetchFutures, fetchScanner, fetchWatchlists } from '../lib/shioaji';
import { getQuote, registerCodeAlias } from '../lib/stream';
import { useStockCatalog } from './use-stock-catalog';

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

/** 讀不到的資料（按「重試」或「重選名單」再讀一次） */
export interface OddRankFailed {
    /** 股票目錄（沒有它排不出候選名單） */
    catalog: boolean;
    /** 自選清單 */
    watch: boolean;
    /** 整股成交值排行 */
    scan: boolean;
    /** 個股期貨清單（正價差排行才用得到） */
    futures: boolean;
}

export interface OddRankFeed {
    /** 排好的前 top 名（行情是舊的時候是空的，見 stale） */
    rows: CheapRow[];
    /** 市場時鐘：看到的最新一筆委賣或成交的時間（epoch ms；NaN＝還沒有資料） */
    clock: number;
    /** 資料的交易日（YYYY-MM-DD；'' 沒資料） */
    date: string;
    /** 盤中行情是舊的（用電腦時間判斷）：old＝不是今天的、quiet＝停住了；null＝不是舊的或不在盤中 */
    stale: FeedStale | null;
    /** 訂了零股五檔的檔數 */
    subscribed: number;
    /** 排行範圍：訂到的股票裡，自選、熱門、整股成交值排行各幾檔 */
    scope: Record<PoolSource, number>;
    /** 訂了整股（便宜排行）或股期（正價差排行）行情的檔數 */
    sideSubscribed: number;
    /** 候選名單總共幾檔（還沒照市值、個股期貨篩） */
    poolSize: number;
    /** 這個排行的候選數（正價差排行＝候選裡有個股期貨的） */
    candidates: number;
    /** 使用者選的每榜檔數給的訂閱上限 */
    cap: number;
    /** 有零股委賣的檔數（還沒篩、沒排） */
    withAsk: number;
    /** 有整股成交（便宜排行）或股期成交（正價差排行）的檔數（還沒篩、沒排） */
    withRef: number;
    /** 候選名單還在讀（自選、成交值排行，或第一次讀股票目錄） */
    loading: boolean;
    failed: OddRankFailed;
    /** 個股期貨清單還在讀 */
    futLoading: boolean;
    /** 市值篩選：off＝沒設、loading＝讀市值中（先不篩）、ok＝篩好了、error＝讀不到（先不篩） */
    capState: CapState;
    /** 市值資料的日期（收盤市值是哪一天的） */
    capAsOf: string;
    /** 市值篩選前的候選數（沒篩時跟 candidates 一樣） */
    beforeCap: number;
    /** 視窗看得到（藏起來時不重算、不查訂閱數） */
    visible: boolean;
    /** 重選名單、重試：再查一次自選與整股成交值排行；讀不到的股票目錄、個股期貨清單、市值也再讀一次 */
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

/** 視窗看不看得到（最小化、切到別的分頁＝看不到）；寫法照 server-monitor.tsx */
function usePageVisible(): boolean {
    const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const changed = () => setVisible(document.visibilityState !== 'hidden');
        document.addEventListener('visibilitychange', changed);
        return () => document.removeEventListener('visibilitychange', changed);
    }, []);
    return visible;
}

/** 自選清單與整股成交值排行查到的代號；讀不到的那一份是空的，另外記下來（畫面寫出哪一份讀不到） */
interface Lists {
    watch: string[];
    scan: string[];
    watchFailed: boolean;
    scanFailed: boolean;
}

/** tab＝畫面停在哪個排行；top＝每個排行列幾檔（訂閱上限照它算，再跟別人留下的額度取小的）；opts＝市值門檻、更新頻率 */
export function useOddRankFeed(tab: CheapTab, top: number = TOP_DEFAULT, opts: OddRankOptions = {}): OddRankFeed {
    const capMin = opts.capMin ?? 0;
    const refreshSec = opts.refreshSec ?? REFRESH_DEFAULT;
    const hot = opts.hot ?? HOT_ODD_CODES;
    const heldOdd = useRef(new Map<string, () => void>());
    const heldSide = useRef(new Map<string, () => void>());
    const chosen = useRef<PoolEntry[]>([]);
    const visible = usePageVisible();
    const visibleRef = useRef(visible);
    visibleRef.current = visible;
    // 股票目錄：跟權證、個股期面板同一個 hook。行情第一次連上時目錄會換版，換版前還在讀的那一次丟掉、照新版重讀，不會變成讀取失敗
    const stock = useStockCatalog();
    const cat = useMemo(() => new Map(stock.catalog.filter((r) => !isForeignCurrencyEtf(r.code)).map((r) => [r.code, r])), [stock.catalog]);
    // 已經有目錄時重讀失敗，照舊用手上的（目錄幾乎不會變）；一份都沒有才算讀不到
    const catalogFailed = stock.error && stock.catalog.length === 0;
    const catalogLoading = stock.catalog.length === 0 && !stock.error && !stock.ready;
    // 查回來的原始名單；熱門名單改了只重排候選，不再查一次
    const [lists, setLists] = useState<Lists | null>(null);
    const [listsLoading, setListsLoading] = useState(true);
    const pool = useMemo<PoolEntry[]>(() => (lists && cat.size > 0 ? buildPool({ watch: lists.watch, hot, scan: lists.scan }, cat) : []), [lists, cat, hot]);
    const [futs, setFuts] = useState<Map<string, FutLeg>>(() => new Map());
    const [futLoading, setFutLoading] = useState(true);
    const [futFailed, setFutFailed] = useState(false);
    const [avail, setAvail] = useState(ODD_SUB_MIN);
    const cap = subCapFor(top);
    const budget = Math.min(avail, cap);
    const [loadSeq, setLoadSeq] = useState(0);
    const [view, setView] = useState<{
        rows: CheapRow[];
        clock: number;
        date: string;
        stale: FeedStale | null;
        withAsk: number;
        withRef: number;
        held: number;
        side: number;
        scope: Record<PoolSource, number>;
    }>({
        rows: [],
        clock: NaN,
        date: '',
        stale: null,
        withAsk: 0,
        withRef: 0,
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
    // 最後一次看到新行情：當時的市場時鐘與電腦時間（判斷整條行情停住用）
    const lastSeen = useRef({ clock: NaN, at: 0 });

    // 候選名單：自選 → 熱門名單 → 整股成交值前 200（只在打開和按「重選名單」「重試」時查）；一份讀不到，另一份照用
    useEffect(() => {
        let alive = true;
        setListsLoading(true);
        void Promise.allSettled([
            fetchWatchlists(),
            // 伺服器的 ascending 是反的：true＝由大到小（同官方排行榜）
            fetchScanner('AmountRank', 200, true),
        ]).then(([watch, scan]) => {
            if (!alive) return;
            setLists({
                watch:
                    watch.status === 'fulfilled'
                        ? watch.value
                              .flatMap((l) => l.contracts)
                              .filter((c) => (c.region ?? 'TW') === 'TW' && c.security_type === 'STK')
                              .map((c) => c.code)
                        : [],
                scan: scan.status === 'fulfilled' ? scan.value.map((s) => s.code) : [],
                watchFailed: watch.status === 'rejected',
                scanFailed: scan.status === 'rejected',
            });
            setListsLoading(false);
        });
        return () => {
            alive = false;
        };
    }, [loadSeq]);

    // 個股期貨近月清單（本機伺服器，不算永豐的查詢次數）；正價差排行才用得到。讀不到時記下來，畫面寫出來、給重試
    useEffect(() => {
        let alive = true;
        // 已經讀到了：重選名單時不再顯示讀取中（共用的那一份不會重讀）
        if (futsRef.current.size === 0) setFutLoading(true);
        loadFutures()
            .then(
                (m) => {
                    if (!alive) return;
                    setFuts(m);
                    setFutFailed(false);
                },
                () => {
                    if (alive) setFutFailed(true);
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

    // 訂閱額度：別人用掉多少，就讓出多少；少了馬上縮，多了 5 個以上才加（避免訂閱跳來跳去）。
    // 視窗藏起來時不查；回到前景時，離上次查不到 30 秒就等滿 30 秒再查
    const lastSubCheck = useRef(0);
    useEffect(() => {
        if (!visible) return;
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const check = () => {
            lastSubCheck.current = Date.now();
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
        const wait = lastSubCheck.current + SUB_CHECK_MS - Date.now();
        if (wait > 0) timer = setTimeout(check, wait);
        else check();
        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [visible]);

    /** 照目前的排行算一次（讀行情暫存）；視窗藏起來時不讀 */
    const compute = useCallback(() => {
        if (!visibleRef.current) return;
        const now = Date.now();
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
        // 市場時鐘有動就記下電腦時間：整條行情停住時市場時鐘也停，只能用電腦時間看出停了多久
        if (Number.isFinite(clock) && clock !== lastSeen.current.clock) lastSeen.current = { clock, at: now };
        const date = Number.isFinite(clock) ? twDate(clock) : '';
        const stale = feedStaleAt(now, date, lastSeen.current.at);
        // 行情是舊的：排行先不列（面板不顯示委賣價，舊價格排上去看不出來）
        const rows = stale ? [] : isFut ? rankFutures(list, ask, side, futsRef.current, clock, topRef.current) : rankCheap(list, ask, side, clock, topRef.current);
        setView({ rows, clock, date, stale, withAsk: ask.size, withRef: side.size, held: heldOdd.current.size, side: heldSide.current.size, scope: scopeOf(list) });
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

    // 照使用者選的頻率重算排行（換頻率時先馬上算一次）。視窗藏起來時停掉，回到前景馬上算一次
    useEffect(() => {
        if (!visible) return;
        compute();
        const id = setInterval(compute, Math.max(1, refreshSec) * 1000);
        return () => clearInterval(id);
    }, [compute, refreshSec, visible]);

    const { error: catalogError, retry: retryCatalog } = stock;
    const reload = useCallback(() => {
        if (catalogError) retryCatalog();
        setLoadSeq((n) => n + 1);
    }, [catalogError, retryCatalog]);
    const candidates = tab === 'futures' ? filtered.filter((p) => futs.has(p.code)).length : filtered.length;
    const beforeCap = tab === 'futures' ? pool.filter((p) => futs.has(p.code)).length : pool.length;

    return {
        rows: view.rows,
        clock: view.clock,
        date: view.date,
        stale: view.stale,
        subscribed: view.held,
        scope: view.scope,
        sideSubscribed: view.side,
        poolSize: pool.length,
        candidates,
        cap,
        withAsk: view.withAsk,
        withRef: view.withRef,
        loading: listsLoading || catalogLoading,
        failed: { catalog: catalogFailed, watch: !!lists?.watchFailed, scan: !!lists?.scanFailed, futures: futFailed },
        futLoading,
        capState,
        capAsOf: caps?.asOf ?? '',
        beforeCap,
        visible,
        reload,
    };
}
