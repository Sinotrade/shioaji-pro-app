// src/hooks/use-odd-rank-feed.ts — 零股撿便宜排行榜的資料：挑候選名單（自選、熱門名單、整股成交值排行），照訂閱額度訂零股五檔（委賣一），
// 再看畫面停在哪個排行：便宜排行另外訂整股 Tick、正價差排行另外訂個股期貨近月 Tick（一檔兩個訂閱）。
// 照使用者選的更新頻率（預設每秒）從行情暫存（stream.ts 的 getQuote）算一次排行。
// 有設市值門檻時，候選名單先照 Sinotrade 公開資料（shioaji-data 的 tw/market）的收盤市值篩過，再分訂閱額度。
//
// 只用訂閱推播，不定時查快照或排行（官方規定盤中不能輪詢 snapshots；候選名單只在打開與按「重選名單」時查一次）。
// 股票目錄用 useStockCatalog（跟權證、個股期面板同一個）：目錄換版時自己重讀，換版前的回應丟掉；期貨清單、市值跟著它重讀（換月、換日）。
// 視窗藏起來時不讀行情暫存、不查訂閱數，訂閱留著；回到前景馬上重算（UX-PERF-1，寫法照 server-monitor.tsx）。
// 盤中整條行情停住（電腦時間 FEED_STALL_MS 沒有新的一筆）時排行先不列，畫面寫出來。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiGet } from '../lib/api';
import { companyData } from '../lib/company-data';
import {
    FEED_STALL_MS,
    HOT_ODD_CODES,
    ODD_SUB_MIN,
    scopeOf,
    REFRESH_DEFAULT,
    askIsFresh,
    buildPool,
    capOf,
    capPasses,
    contractOf,
    feedStaleAt,
    futClock,
    isForeignCurrencyEtf,
    lastTradeFromTick,
    noLaterThan,
    oddAskFromBidAsk,
    oddBudgetFor,
    rankCheap,
    rankFutures,
    refIsFresh,
    stockFutMap,
    stocksFor,
    subCapFor,
    tickTimeMs,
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
import { confirmEmpty, noRows } from '../lib/quote-quota';
import { parseSubscriptions, type SubscriptionsReport } from '../lib/server-monitor';
import { fetchFutures, fetchScanner, fetchWatchlists } from '../lib/shioaji';
import { getQuote } from '../lib/stream';
import { realTrade } from '../lib/trial-frame';
import { useStockCatalog } from './use-stock-catalog';

/** 每 30 秒看一次本機伺服器的訂閱總數（不經券商） */
const SUB_CHECK_MS = 30_000;
/** 剛訂閱、第一筆剛到的這段時間每秒重算：各檔行情陸續到（零股每 5 秒撮合一次），更新頻率調慢時，第一份排行才不會一直只有先到的幾檔 */
const FILL_MS = 10_000;
/** 電腦睡醒後，睡前還在路上的行情會晚一點才送到：這段時間只看行情自己的時間，不當成剛收到 */
const WAKE_MS = 5_000;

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
    /** 排好的，全部；列前幾名由畫面切（行情是舊的時候是空的，見 stale） */
    rows: CheapRow[];
    /** 市場時鐘：看到的最新一筆委賣或成交的時間，最晚到收盤（epoch ms；NaN＝還沒有資料） */
    clock: number;
    /** 資料的交易日（YYYY-MM-DD；'' 沒資料） */
    date: string;
    /** 行情是舊的（用電腦時間判斷）：old＝盤中還沒有今天的、quiet＝盤中停住了；null＝不是舊的 */
    stale: FeedStale | null;
    /** 盤中等了 1 分鐘以上都沒有新的一筆（剛訂的從訂的時候算）：不再寫「等待」 */
    idle: boolean;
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
    /** 零股委賣夠新的檔數（還沒篩、沒排） */
    withAsk: number;
    /** 整股成交（便宜排行）或股期成交（正價差排行）夠新的檔數（還沒篩、沒排）；收盤後才切過來的算 0 */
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

/** 收盤市值（Sinotrade 公開資料，跟「公司資訊」面板共用一份暫存，資料換日會自己更新） */
interface CapData {
    map: Map<string, number | null>;
    asOf: string;
}
async function loadCaps(): Promise<CapData> {
    const { data } = await companyData.getMarket();
    return {
        map: new Map(Object.entries(data.quotes ?? {}).map(([code, q]) => [code, capOf(q)])),
        asOf: Object.values(data.as_of ?? {}).sort().at(-1) ?? '',
    };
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

/** tab＝畫面停在哪個排行；top＝每個排行列幾檔（只決定訂閱上限，再跟別人留下的額度取小的）；opts＝市值門檻、更新頻率 */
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
        idle: boolean;
        filling: boolean;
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
        idle: false,
        filling: true,
        withAsk: 0,
        withRef: 0,
        held: 0,
        side: 0,
        scope: { watch: 0, hot: 0, scan: 0 },
    });
    const tabRef = useRef(tab);
    const futsRef = useRef(futs);
    tabRef.current = tab;
    futsRef.current = futs;
    // 判斷整條行情停住用。clock＝看過最新的市場時鐘；下面都是電腦時間：at＝那一筆是什麼時候來的、
    // checked＝上次重算（0＝剛訂了新的）、wokeAt＝電腦睡醒（或視窗藏了 1 分鐘以上才回來）、waitFrom＝開始等行情、
    // fillFrom＝剛訂了新的，或行情還沒到、came＝切到這個排行（一打開就在的是 0）、late＝收盤後才切過來、
    // left＝離開兩個排行（收盤後才切過來又離開的不算）
    const lastSeen = useRef({ clock: 0, at: 0, checked: 0, wokeAt: 0, waitFrom: Date.now(), fillFrom: 0, came: 0, late: false, left: { cheap: 0, futures: 0 } });
    useEffect(
        () => () => {
            const s = lastSeen.current;
            s.came = Date.now();
            if (!s.late) s.left[tab] = s.came;
        },
        [tab],
    );

    // 候選名單：自選 → 熱門名單 → 整股成交值前 200（只在打開和按「重選名單」「重試」時查）；一份讀不到，另一份照用
    useEffect(() => {
        let alive = true;
        setListsLoading(true);
        void Promise.allSettled([
            fetchWatchlists(),
            // 伺服器的 ascending 是反的：true＝由大到小（同官方排行榜）。查詢流量用完時會回空的，也算讀不到
            confirmEmpty(fetchScanner('AmountRank', 200, true), noRows),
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

    // 個股期貨近月清單（本機伺服器，不算永豐的查詢次數）；正價差排行才用得到。讀不到時記下來，畫面寫出來、給重試。
    // 合約更新（stock.version）就重讀：開著不關遇到換月，才會退舊月份、訂新月份
    useEffect(() => {
        let alive = true;
        // 已經讀到了：重讀時不再顯示讀取中
        if (futsRef.current.size === 0) setFutLoading(true);
        fetchFutures()
            .then(
                (list) => {
                    if (!alive) return;
                    setFuts(stockFutMap(list));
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
    }, [loadSeq, stock.version]);

    // 收盤市值：設了門檻才讀；合約更新（換日）、重選名單時再讀，讀不到就先用手上的
    const [caps, setCaps] = useState<CapData | null>(null);
    const [capErr, setCapErr] = useState(false);
    const wantCaps = capMin > 0;
    useEffect(() => {
        if (!wantCaps) return;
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
    }, [wantCaps, loadSeq, stock.version]);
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
        // 最晚算到收盤：整股 14:30 有盤後定價、台積電股期有夜盤，照算的話收盤的排行會整個被擠成過期
        const seen = (ms: number, close: string) => {
            const at = noLaterThan(ms, close);
            if (!(clock >= at)) clock = at;
        };
        for (const p of list) {
            const a = oddAskFromBidAsk(getQuote(p.code, true)?.bidask);
            if (a) {
                ask.set(p.code, a);
                seen(a.at, '13:30:00');
            }
            const leg = isFut ? futsRef.current.get(p.code) : undefined;
            // 試撮不是成交：收盤集合競價（13:25～13:30）照用最後一筆真成交
            const t = lastTradeFromTick(realTrade(getQuote(isFut ? (leg?.contract.code ?? '') : p.code)));
            if (t) {
                side.set(p.code, t);
                seen(t.at, isFut ? '13:45:00' : '13:30:00');
            }
        }
        const s = lastSeen.current;
        if (s.checked > 0 && now - s.checked > FEED_STALL_MS) s.wokeAt = now;
        if (clock > s.clock) {
            // 有新的一筆：來的時間照行情自己的，但一定在上次重算之後、現在之前。暫存裡本來就有的、視窗藏起來或闔上螢幕時收到的，
            // 才不會當成剛收到；電腦時鐘不準也判斷得出來
            const after = now - s.wokeAt < WAKE_MS ? 0 : s.checked;
            s.at = Math.max(s.at, Math.min(now, Math.max(after, clock)));
            s.clock = clock;
        }
        s.checked = now;
        if (list.length === 0) s.waitFrom = now; // 還沒訂，不算在等
        const stale = feedStaleAt(now, s.clock > 0 ? twDate(s.clock) : '', s.at);
        // 收盤時不在這個排行、收盤後才切過來：手上只有別的面板訂的那幾檔，排出來不完整，當成沒有。股期結算日 13:30 就收
        const day = twDate(s.clock);
        const settles = [...futsRef.current.values()].some((f) => f.lastDay === day);
        const close = tickTimeMs(day, isFut && !settles ? '13:45:00' : '13:30:00');
        s.late = s.came > close && s.left[tabRef.current] < close;
        const marketNow = isFut ? futClock(s.clock, now - s.at) : s.clock; // 拿來比新舊的市場時間
        const withAsk = [...ask.values()].filter((a) => askIsFresh(a, marketNow)).length;
        const withRef = s.late ? 0 : [...side].filter(([code, t]) => refIsFresh(t, marketNow, tabRef.current, futsRef.current.get(code)?.lastDay)).length;
        // 行情是舊的：排行先不列（面板不顯示委賣價，舊價格排上去看不出來）
        const rows = stale || s.late ? [] : isFut ? rankFutures(list, ask, side, futsRef.current, marketNow, list.length) : rankCheap(list, ask, side, marketNow, list.length);
        if (stale || withAsk === 0 || withRef === 0) s.fillFrom = now;
        setView({
            rows,
            clock,
            date: Number.isFinite(clock) ? twDate(clock) : '',
            stale,
            idle: feedStaleAt(now, twDate(now), Math.max(s.at, s.waitFrom)) !== null,
            filling: rows.length === 0 || now - s.fillFrom < FILL_MS,
            withAsk,
            withRef,
            held: heldOdd.current.size,
            side: heldSide.current.size,
            scope: scopeOf(list),
        });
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
            for (const [key, make] of wanted) {
                if (held.has(key)) continue;
                held.set(key, make());
                lastSeen.current.checked = 0; // 暫存裡可能有別的面板留下的舊行情：只看行情自己的時間
                lastSeen.current.fillFrom = Date.now();
            }
        };
        sync(heldOdd.current, new Map(pick.map((p) => [p.code, () => retainQuote(contractOf(p.code, p.exchange), 'BidAsk', { oddLot: true })])));
        const side = new Map<string, () => () => void>();
        for (const p of pick) {
            if (tab === 'futures') {
                const leg = futs.get(p.code);
                if (leg) side.set(`fut:${leg.contract.code}`, () => retainQuote(leg.contract, 'Tick'));
            } else {
                side.set(`reg:${p.code}`, () => retainQuote(contractOf(p.code, p.exchange), 'Tick'));
            }
        }
        sync(heldSide.current, side);
        compute();
    }, [filtered, futs, tab, budget, compute]);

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

    // 照使用者選的頻率重算排行（換頻率時先馬上算一次）；排行還是空的、剛開始有的時候每秒看一次。視窗藏起來時停掉，回到前景馬上算一次
    const every = view.filling ? 1 : Math.max(1, refreshSec);
    useEffect(() => {
        if (!visible) return;
        compute();
        const id = setInterval(compute, every * 1000);
        return () => clearInterval(id);
    }, [compute, every, visible]);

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
        idle: view.idle,
        subscribed: view.held,
        scope: view.scope,
        sideSubscribed: view.side,
        poolSize: pool.length,
        candidates,
        cap,
        withAsk: view.withAsk,
        withRef: view.withRef,
        loading: listsLoading || catalogLoading,
        failed: { catalog: catalogFailed, watch: !!lists?.watchFailed, scan: !!lists?.scanFailed, futures: futFailed && futs.size === 0 },
        futLoading,
        capState,
        capAsOf: caps?.asOf ?? '',
        beforeCap,
        visible,
        reload,
    };
}
