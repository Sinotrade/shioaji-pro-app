import { RefreshButton } from './refresh-button';
import { fetchChartHistory, nextChartHistoryRevision } from '../lib/chart-history';
import { reloadAfterRecovery } from '../lib/chart-history-recovery';
import { emptyUnconfirmed, quotaMessage } from '../lib/quote-quota';
// src/components/intraday-chart.tsx — 當日走勢圖 (intraday time-price
// chart): baseline line vs 昨收參考價 with red/green fills, VWAP-style
// average line, volume strip, fixed full-session time axis. History from
// 1-min kbars, live-updated from the SSE tick stream. Sessions: stocks
// 09:00–13:30; futures/options day 08:45–13:45 or night 15:00–05:00,
// picked from where the data actually is (handles weekends/holidays and
// the night-session next-date filing quirk without wall-clock guessing).

import {
    BarSeries,
    BaselineSeries,
    ColorType,
    createChart,
    HistogramSeries,
    LineSeries,
    LineStyle,
    type AutoscaleInfo,
    type IChartApi,
    type IPriceLine,
    type ISeriesApi,
    type UTCTimestamp,
} from 'lightweight-charts';
import { Settings2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePanelEsc } from '../hooks/use-panel-esc';
import { useQuote } from '../hooks/use-stream';
import { useUsSnapshot } from '../hooks/use-us-snapshot';
import { contractLinkKey } from '../lib/contract-key';
import { usPriceDecimals } from '../lib/us/decimal';
import {
    contractReferenceApplies,
    getUsTickMeta,
    knownUsReference,
    isUsRegularLabel,
    nyDateTime,
    nyWallClockSec,
    subscribeUsSessionTicks,
} from '../lib/us/us-quotes';
import { createPriceFormatSync } from '../lib/chart-price-format';
import { twChartTrade, usChartTrade, usKindMinuteLabel } from '../lib/chart-trade';
import {
    US_CHART_SESSIONS,
    usChartSessionLabel,
    usChartSessionOf,
    usChartSessionTitle,
    usIntradaySessionValue,
    usKbarSessions,
    usSessionKind,
    usReferenceCutoff,
    usSessionAcceptsTrade,
} from '../lib/us/us-chart-session';
import { emptyCumulativeVolume, liveTradeVolume, PENDING_TRADE_LIMIT } from '../lib/chart-live-bars';
import { onAnyTick, streamConnectionEpoch } from '../lib/stream';
import { colorWithOpacity } from '../lib/indicator-defs';
import { limitStateOf, windowQuoteReference, windowValues } from '../lib/limit-state';
import { requestWindowSnapshot } from '../lib/window-snapshot';
import { useSnapshotBaseline } from '../hooks/use-display-book';
import {
    CLOSE_GRACE,
    followsSession,
    hasNightSession,
    isReviewingPastSession,
    normalizeIntradaySessionMode,
    parseIntradaySessionMode,
    isDaySessionLabel,
    pastSessionReference,
    pickIntradayWindow,
    isUsSessionKind,
    sessionKindOf,
    sessionMinutes,
    sessionNow,
    sessionWindowFor,
    tickBucket,
    type IntradaySessionMode,
    type SessionWindow,
} from '../lib/intraday-session';
import { getChartColors, useThemeSettings, themeKey as themeKeyOf, baseMode } from '../lib/theme-store';
import type { ContractInfo } from '../lib/types/contract';
import type { KBars, SseTick } from '../lib/types/market';
import { fmtNum, fmtPrice } from '../lib/utils/format';
import {
    dateStrOffset,
    wallClockToUtc,
    wallClockToUtcPrecise,
} from '../lib/utils/kbars';
import * as styles from './intraday-chart.css';
import { AsyncStatus } from './async-status';
import * as panel from './panel.css';

interface MinBar {
    time: number;
    open: number;
    close: number;
    high: number;
    low: number;
    vol: number;
    amt: number;
}

const NO_KBARS: KBars = { datetime: [], Open: [], High: [], Low: [], Close: [], Volume: [], Amount: [] };
function kbarsToMinBars(k: KBars): MinBar[] {
    const out: MinBar[] = [];
    for (let i = 0; i < k.datetime.length; i++) {
        const dt = k.datetime[i];
        if (!dt) continue;
        out.push({
            time: wallClockToUtc(dt),
            open: k.Open[i] ?? 0,
            close: k.Close[i] ?? 0,
            high: k.High[i] ?? 0,
            low: k.Low[i] ?? 0,
            vol: k.Volume[i] ?? 0,
            amt: k.Amount?.[i] ?? 0,
        });
    }
    out.sort((a, b) => a.time - b.time);
    return out;
}

// legend/live readout — kept in a ref, re-rendered via rAF-throttled bump
interface Readout {
    price: number;
    avg: number | null;
    high: number;
    low: number;
    total: number; // 張/口 — for IND, 成交金額 (yuan)
}

/** 只有只加量成交的即時那一分（OHLC 借前一筆的價）：第一筆算價的成交到了改用它的價格 */
const unpricedMinutes = new WeakSet<object>();

const fmtVol = (v: number) =>
    fmtNum(v, { max: 0 });
const fmtAmtYi = (v: number) => `${(v / 1e8).toFixed(1)}億`;

// Y 軸縮放模式：auto=依資料對稱縮放（上限為停板）、band=固定漲跌停區間。
// 依商品記憶：個股習慣看漲跌停全幅、指數/台指期習慣自動縮放 — 分類給
// 預設值，使用者對單一商品的切換記在該檔，另可套用同類/全部或重設。
export type ScaleMode = 'auto' | 'band';
type ScaleCat = 'index' | 'equity';
const SCALE_MEM_KEY = 'sj-pro-intraday-scale-mem';

function scaleCatOf(c: ContractInfo): ScaleCat {
    if (c.security_type === 'STK' || c.security_type === 'WRT') {
        return 'equity';
    }
    // 個股期/個股選擇權 underlying_kind 'S'；指數期選為 'I'
    if (
        (c.security_type === 'FUT' || c.security_type === 'OPT') &&
        c.underlying_kind === 'S'
    ) {
        return 'equity';
    }
    return 'index';
}

interface ScaleMem {
    perCode: Record<string, { m: ScaleMode; c: ScaleCat }>;
    catDefault: Partial<Record<ScaleCat, ScaleMode>>;
}

function loadScaleMem(): ScaleMem {
    try {
        const raw = localStorage.getItem(SCALE_MEM_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<ScaleMem>;
            return {
                perCode: parsed.perCode ?? {},
                catDefault: parsed.catDefault ?? {},
            };
        }
    } catch {
        // fall through
    }
    return { perCode: {}, catDefault: {} };
}

function saveScaleMem(mem: ScaleMem) {
    try {
        localStorage.setItem(SCALE_MEM_KEY, JSON.stringify(mem));
    } catch {
        // session only
    }
}

export function resolveScaleMode(contract: ContractInfo): ScaleMode {
    const mem = loadScaleMem();
    const cat = scaleCatOf(contract);
    return (
        mem.perCode[contract.code]?.m ??
        mem.catDefault[cat] ??
        (cat === 'equity' ? 'band' : 'auto')
    );
}

// 圖形樣式：line=收盤分時線、bars=美國線（每分鐘 OHLC，高低不失真）
type ChartStyle = 'line' | 'bars';
const CHART_STYLE_KEY = 'sj-pro-intraday-style';

function loadChartStyle(): ChartStyle {
    try {
        return localStorage.getItem(CHART_STYLE_KEY) === 'bars'
            ? 'bars'
            : 'line';
    } catch {
        return 'line';
    }
}

// 量能顯示：overlay=疊在主圖下緣（無獨立軸）、pane=獨立分欄含 Y 軸
type VolMode = 'overlay' | 'pane';
const VOL_MODE_KEY = 'sj-pro-intraday-vol';

function loadVolMode(): VolMode {
    try {
        return localStorage.getItem(VOL_MODE_KEY) === 'overlay'
            ? 'overlay'
            : 'pane';
    } catch {
        return 'pane';
    }
}

// legend 顯示項目 — 窄面板時可關掉次要資訊，價格與漲跌恆顯示
interface LegendItems {
    avg: boolean;
    hilo: boolean;
    total: boolean;
}
const LEGEND_ITEMS_KEY = 'sj-pro-intraday-legend';

function loadLegendItems(): LegendItems {
    const def: LegendItems = { avg: true, hilo: true, total: true };
    try {
        const raw = localStorage.getItem(LEGEND_ITEMS_KEY);
        if (!raw) return def;
        const parsed = JSON.parse(raw) as Partial<LegendItems>;
        return {
            avg: parsed.avg !== false,
            hilo: parsed.hilo !== false,
            total: parsed.total !== false,
        };
    } catch {
        return def;
    }
}

// 0.5–4，步進 0.5。lightweight-charts 的 LineWidth 型別標成 1|2|3|4，
// 但 renderer 直通 canvas lineWidth，小數實測有效（0.5 = 髮絲線）
const LINE_WIDTH_MIN = 0.5;
const LINE_WIDTH_MAX = 4;
const LINE_WIDTH_KEY = 'sj-pro-intraday-linewidth';

function loadLineWidth(): number {
    try {
        const n = Number(localStorage.getItem(LINE_WIDTH_KEY));
        if (!Number.isFinite(n)) return 2;
        return Math.min(LINE_WIDTH_MAX, Math.max(LINE_WIDTH_MIN, n));
    } catch {
        return 2;
    }
}

const fmtClock = (t: number) => {
    const d = new Date(t * 1000);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
};

/** 每張圖記住幾份歷史、幾個商品的成交筆數（同 chart-history 快取的筆數上限） */
const HISTORY_MEMO_MAX = 100;
function remember<V>(m: Map<string, V>, key: string, v: V) {
    m.delete(key);
    m.set(key, v);
    if (m.size > HISTORY_MEMO_MAX) m.delete(m.keys().next().value!);
}
/** 這張圖收過的成交筆數：台股期權分日盤／夜盤，其他商品都記在 day */
interface TradeCount { day: number; night: number }
/** 成交來源：台股＝商品；美股＝商品|盤別（歷史照盤別查） */
const tradeStreamKey = (quoteKey: string, us: boolean, usPick: string) => (us ? `${quoteKey}|${usPick}` : quoteKey);

const SESSION_MODES: { key: IntradaySessionMode; label: string; title: string }[] = [
    { key: 'auto', label: '自動', title: '依資料所在自動切換日盤/夜盤' },
    { key: 'day', label: '日盤', title: '固定顯示最近一段日盤（盤後複盤）' },
    { key: 'night', label: '夜盤', title: '固定顯示最近一段夜盤' },
];
// 美股沿用同一個時段選單：五個盤別（us-chart-session；一般盤＝預設 auto）
const US_SESSION_MODES: { key: IntradaySessionMode; label: string; title: string }[] = US_CHART_SESSIONS.map((m) => ({
    key: usIntradaySessionValue(m.key),
    label: m.label,
    title: m.title,
}));

// 美股時段框架所屬的交易日（框架結束日；全時段、夜盤從前一天 21:00 開始）
function usWindowTradeDate(win: SessionWindow): string {
    return new Date(win.end * 1000).toISOString().slice(0, 10);
}

export function IntradayChart({
    contract,
    sessionMode: sessionModeProp,
    onSessionModeChange,
}: {
    contract: ContractInfo;
    // 時段選擇。有 onSessionModeChange（主視窗 block）時是受控值 —
    // 缺省 = 自動，換版面沒帶欄位就回自動；沒有時（彈出視窗）只當
    // 初始值，之後用元件內 state
    sessionMode?: IntradaySessionMode;
    onSessionModeChange?: (mode: IntradaySessionMode) => void;
}) {
    // 元件最外層：時段選單與顯示設定的 Esc 用它判斷最後一次操作是不是在這張圖（usePanelEsc）
    const wrapRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<IChartApi | null>(null);
    const priceSeriesRef = useRef<ISeriesApi<'Baseline'> | null>(null);
    const barSeriesRef = useRef<ISeriesApi<'Bar'> | null>(null);
    const pctSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
    const avgSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
    const volSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
    const fillerSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
    const refLineRef = useRef<IPriceLine | null>(null);
    const limitLinesRef = useRef<IPriceLine[]>([]);

    const sessionRef = useRef<SessionWindow | null>(null);
    // 上次畫出的時段（重載/載入失敗期間 sessionRef 為 null，時段鈕仍
    // 要能顯示與切換）
    const lastWinRef = useRef<{ code: string; win: SessionWindow } | null>(
        null,
    );
    // 顯示的是已結束的時段（手動回顧）— 參考價取歷史、不畫漲跌停
    const pastRef = useRef(false);
    // false：那個時段的參考價不知道，圖上只拿第一個價當基準，漲跌不顯示
    const refKnownRef = useRef(false);
    const refPriceRef = useRef(0);
    // 漲跌停界線；Y 軸縮放的硬上限（其他家常見的「軸飆出去」就是沒 cap）
    const limitsRef = useRef<{ up: number; down: number } | null>(null);
    const loadedKeyRef = useRef('');
    // live accumulation state
    const lastLabelRef = useRef(0);
    const minuteVolRef = useRef(0); // current-minute volume (IND: amount)
    // current-minute OHLC，美國線的即時 bar
    const minOhlcRef = useRef<{
        open: number;
        high: number;
        low: number;
        close: number;
    } | null>(null);
    const prevMinCloseRef = useRef(0); // previous bar close, for vol color
    const cumVRef = useRef(0);
    const cumPVRef = useRef(0);
    const liveRef = useRef<Readout | null>(null);
    // 試搓揭示（simtrade）— 不入圖，只在 legend 顯示「試搓 <價>」；
    // 第一筆真實成交進來即清除
    const simRef = useRef<{ price: number; chg?: number } | null>(null);
    const hoverRef = useRef<(Readout & { time: number }) | null>(null);
    const lastReloadRef = useRef(0);
    // 換時段重載的目標時段 — 試搓觸發切換時新時段還沒有 kbar，load
    // 不能又依最後一根 kbar 選回上一段（會空轉重載）
    const pendingWinRef = useRef<{ code: string; start: number } | null>(null);
    const drawnKeyRef = useRef('');

    const [loading, setLoading] = useState(false);
    const [empty, setEmpty] = useState(false);
    const [historyError, setHistoryError] = useState(false);
    const [historyQuota, setHistoryQuota] = useState<string | null>(null); // 流量用完的說明（#650）
    // 上一次成功的歷史、之後收到的即時分鐘：流量用完、更新拿到空的結果時用這兩份留著原本的走勢（#650）
    const goodHistoryRef = useRef<{ key: string; bars: MinBar[] }>({ key: '', bars: [] });
    const liveMinutesRef = useRef<{ key: string; minutes: Map<number, MinBar> }>({ key: '', minutes: new Map() });
    const [reloadSeq, setReloadSeq] = useState(0);
    // 時段：自動（依資料）/ 手動鎖日盤或夜盤 — 只對有夜盤的期/選有意義
    // 存檔值只認 auto|day|night，其餘退回自動
    const propMode = parseIntradaySessionMode(sessionModeProp);
    const [localSessionMode, setLocalSessionMode] =
        useState<IntradaySessionMode>(propMode ?? 'auto');
    // 美股也開放：五個盤別（一般盤＝auto 預設）
    const usContract = contract.region === 'US';
    // 美股指數（SDK 1.8.1）：只有一般盤、沒有逐筆成交 — 即時由 quote_idx 併入（同台股指數），不開盤別選單
    const usIndex = usContract && contract.security_type === 'IND';
    const canPickSession = (usContract && !usIndex) || hasNightSession(sessionKindOf(contract));
    const pickedMode: IntradaySessionMode = canPickSession
        ? onSessionModeChange
            ? (propMode ?? 'auto')
            : localSessionMode
        : 'auto';
    // 換商品後沿用的值只取這個商品認得的：美股只有一般盤（auto）與美股盤別，
    // 台股不認美股盤別
    const sessionMode: IntradaySessionMode = normalizeIntradaySessionMode(pickedMode, usContract);
    const usPick = usChartSessionOf(usContract && !usIndex ? sessionMode : undefined);
    const sessionModeRef = useRef(sessionMode);
    sessionModeRef.current = sessionMode;
    const historyLoadRef = useRef({
        code: contract.code,
        mode: sessionMode,
        reloadSeq,
        revision: reloadSeq,
    });
    // 切走再切回來（快取還沒過期）：快取的歷史停在當初查的時間點，之後的成交在重建時丟掉，
    // 當下那一分鐘的量就少了。送出查詢之後收過這份歷史涵蓋的成交，就換新的 revision 重抓
    // 一次；沒收過、查詢失敗照舊沿用（ADR 0002）。做法同 K 線 #552（candle-chart.tsx）。
    // 只記這張圖顯示過的商品：切走期間仍有行情（其他面板訂閱）時也算
    const tradeCountRef = useRef(new Map<string, TradeCount>());
    // 一份歷史（商品|美股盤別|日期範圍）→ 目前用的 revision、送出時的成交筆數、查詢失敗
    const historyMemoRef = useRef(new Map<string, { rev: number; seen: TradeCount; failed?: boolean }>());
    const [sessionPopOpen, setSessionPopOpen] = useState(false);
    // Esc 關時段選單，這一下不算進雙擊 Esc 全部刪單（UX-KEY-1）。
    // 點別的面板選單不會關（背景層只蓋住這一格），所以不登記 useEscClose：
    // 最後一次操作在別的面板時不收這下 Esc，和選單沒開時相同
    usePanelEsc(wrapRef, sessionPopOpen, () => setSessionPopOpen(false));
    const pickSessionMode = (m: IntradaySessionMode) => {
        setLocalSessionMode(m);
        onSessionModeChange?.(m);
        setSessionPopOpen(false);
    };
    // 依商品解析 Y 軸模式 — 換商品時在 render 階段同步重解（避免
    // effect 慢半拍造成的雙重載入）
    const [scaleState, setScaleState] = useState(() => ({
        code: contract.code,
        mode: resolveScaleMode(contract),
    }));
    if (scaleState.code !== contract.code) {
        setScaleState({
            code: contract.code,
            mode: resolveScaleMode(contract),
        });
    }
    const scaleMode = scaleState.mode;
    const scaleModeRef = useRef(scaleMode);
    scaleModeRef.current = scaleMode;
    const pickScaleMode = (m: ScaleMode) => {
        setScaleState({ code: contract.code, mode: m });
        const mem = loadScaleMem();
        mem.perCode[contract.code] = { m, c: scaleCatOf(contract) };
        saveScaleMem(mem);
    };
    const applyScaleToCat = () => {
        const cat = scaleCatOf(contract);
        const mem = loadScaleMem();
        mem.catDefault[cat] = scaleMode;
        mem.perCode = Object.fromEntries(
            Object.entries(mem.perCode).filter(([, v]) => v.c !== cat),
        );
        saveScaleMem(mem);
    };
    const applyScaleToAll = () => {
        saveScaleMem({
            perCode: {},
            catDefault: { index: scaleMode, equity: scaleMode },
        });
    };
    const resetScaleMem = () => {
        try {
            localStorage.removeItem(SCALE_MEM_KEY);
        } catch {
            // ignore
        }
        setScaleState({
            code: contract.code,
            mode: resolveScaleMode(contract),
        });
    };
    const [chartStyle, setChartStyle] = useState<ChartStyle>(loadChartStyle);
    const pickChartStyle = (s: ChartStyle) => {
        setChartStyle(s);
        try {
            localStorage.setItem(CHART_STYLE_KEY, s);
        } catch {
            // session only
        }
    };
    const [volMode, setVolMode] = useState<VolMode>(loadVolMode);
    const pickVolMode = (m: VolMode) => {
        setVolMode(m);
        try {
            localStorage.setItem(VOL_MODE_KEY, m);
        } catch {
            // session only
        }
    };
    const [lineWidth, setLineWidth] = useState<number>(loadLineWidth);
    const pickLineWidth = (w: number) => {
        setLineWidth(w);
        try {
            localStorage.setItem(LINE_WIDTH_KEY, String(w));
        } catch {
            // session only
        }
    };
    const [settingsOpen, setSettingsOpen] = useState(false);
    // Esc 關顯示設定，判斷和時段選單相同
    usePanelEsc(wrapRef, settingsOpen, () => setSettingsOpen(false));
    const [legendItems, setLegendItems] =
        useState<LegendItems>(loadLegendItems);
    const toggleLegendItem = (k: keyof LegendItems) => {
        setLegendItems((prev) => {
            const next = { ...prev, [k]: !prev[k] };
            try {
                localStorage.setItem(
                    LEGEND_ITEMS_KEY,
                    JSON.stringify(next),
                );
            } catch {
                // session only
            }
            return next;
        });
    };
    const [, setLegendSeq] = useState(0);
    const legendRafRef = useRef(false);
    const bumpLegend = () => {
        if (legendRafRef.current) return;
        legendRafRef.current = true;
        requestAnimationFrame(() => {
            legendRafRef.current = false;
            setLegendSeq((v) => v + 1);
        });
    };
    const bumpLegendRef = useRef(bumpLegend);
    bumpLegendRef.current = bumpLegend;

    // 美股（region US）走同一張走勢圖：時段框架是紐約一般盤 09:30–16:00
    // （sessionKindOf → 'US'），行情 key 是 US:CODE，即時成交從逐筆通知進來
    // 美股其他盤別的時段框架見 us-chart-session usSessionKind（全時段前一天
    // 21:00–20:00、夜盤 21:00–04:00、盤前 04:00–09:30、盤後 16:00–20:00）
    const sk = usContract ? usSessionKind(usPick) : sessionKindOf(contract);
    const isUs = isUsSessionKind(sk);
    const quoteKey = contractLinkKey(contract);
    const quote = useQuote(quoteKey);
    // 美股參考價（漲跌基準）：快照的 reference 優先 — 抓一次快照，
    // noteUsReference 會記下當天的參考價
    const usSnap = useUsSnapshot(contract, isUs);
    // 台股：畫面上那個時段的參考價看那個時段的快照；合約的早上就換成今天的（#707）
    const { snapshot: twSnap } = useSnapshotBaseline(isUs ? '' : contract.code, undefined, isUs ? undefined : contract);
    const twQuote = isUs ? {} : { snapshot: twSnap, tick: quote?.tick, index: quote?.index };
    const twQuoteRef = useRef(twQuote);
    twQuoteRef.current = twQuote;
    const themeSettings = useThemeSettings();
    const colors = getChartColors(themeSettings);
    const themeKey = themeKeyOf(themeSettings);
    // 顯示設定的組合鍵 — load effect 與 live guard 必須用同一份。
    // 線寬不進 key：滑桿拖動連發，不能每步都整段重載
    const optsKey = `${themeKey}|${scaleMode}|${chartStyle}|${volMode}`;
    const isIndex = contract.security_type === 'IND';
    const avgColor = baseMode(themeSettings) === 'light' ? '#b97f14' : '#e0a43c';

    // ---- chart lifecycle（theme 換色重建 — 便宜且罕見）----
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const c = colors;
        const chart = createChart(host, {
            layout: {
                background: { type: ColorType.Solid, color: 'transparent' },
                textColor: c.text,
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 10,
                attributionLogo: false,
                panes: {
                    separatorColor: c.border,
                    separatorHoverColor: colorWithOpacity(c.crosshair, 15),
                    enableResize: true,
                },
            },
            grid: {
                vertLines: { color: c.grid },
                horzLines: { color: c.grid },
            },
            crosshair: {
                vertLine: {
                    color: c.crosshair,
                    labelBackgroundColor: c.labelBg,
                },
                horzLine: {
                    color: c.crosshair,
                    labelBackgroundColor: c.labelBg,
                },
            },
            // 上下緣收緊讓停板線貼邊（量能已拆到獨立 pane）。
            // 左右兩軸 margins 必須相同，% 與價格刻度才會對齊
            rightPriceScale: {
                borderColor: c.border,
                scaleMargins: { top: 0.05, bottom: 0.05 },
            },
            leftPriceScale: {
                visible: true,
                borderColor: c.border,
                scaleMargins: { top: 0.05, bottom: 0.05 },
            },
            timeScale: {
                borderColor: c.border,
                timeVisible: true,
                secondsVisible: false,
                rightOffset: 0,
                lockVisibleTimeRangeOnResize: true,
                // 夜盤 14 小時 = 840 根 1 分 bar — 預設 minBarSpacing 0.5px
                // 會讓 fitContent 塞不進窄面板而截斷時段軸
                minBarSpacing: 0.01,
            },
            // 走勢圖是固定時間框 — 不捲動不縮放
            handleScroll: false,
            handleScale: false,
            autoSize: true,
        });

        // 以參考價上下對稱縮放，紅綠振幅視覺上可比（經典走勢圖比例）。
        // 範圍取自 session 真實高低（liveRef）而非序列資料 — 線圖模式
        // 只畫 close，若按序列資料縮放會把盤中高低截掉
        const symmetric = (
            original: () => AutoscaleInfo | null,
        ): AutoscaleInfo | null => {
            const lim = limitsRef.current;
            // 漲跌停模式：軸固定整段區間貼齊停板，行情多小都看得到全幅
            if (scaleModeRef.current === 'band' && lim) {
                return {
                    priceRange: {
                        minValue: lim.down,
                        maxValue: lim.up,
                    },
                };
            }
            const ref = refPriceRef.current;
            const live = liveRef.current;
            if (!ref || !live) return original();
            const span = Math.max(
                live.high - ref,
                ref - live.low,
                ref * 0.002,
            );
            let pad = span * 1.08;
            // 撐到漲跌停就到頂 — 鎖漲停時軸貼齊停板而不是繼續外擴
            if (lim) {
                pad = Math.min(
                    pad,
                    Math.max(lim.up - ref, ref - lim.down),
                );
            }
            return {
                priceRange: {
                    minValue: ref - pad,
                    maxValue: ref + pad,
                },
            };
        };

        const price = chart.addSeries(BaselineSeries, {
            baseValue: { type: 'price', price: refPriceRef.current },
            topLineColor: c.up,
            topFillColor1: colorWithOpacity(c.up, 20),
            topFillColor2: colorWithOpacity(c.up, 2),
            bottomLineColor: c.down,
            bottomFillColor1: colorWithOpacity(c.down, 2),
            bottomFillColor2: colorWithOpacity(c.down, 20),
            lineWidth: 2,
            priceLineVisible: false,
            autoscaleInfoProvider: symmetric,
        });
        // 美國線（每分鐘 OHLC）— 與分時線互斥顯示，資料同步餵兩邊
        const bars = chart.addSeries(BarSeries, {
            upColor: c.up,
            downColor: c.down,
            thinBars: false,
            openVisible: true,
            priceLineVisible: false,
            autoscaleInfoProvider: symmetric,
            visible: false,
        });
        // 左軸 ±% — 鏡射收盤值的隱形序列，帶自訂 % formatter
        const pct = chart.addSeries(LineSeries, {
            priceScaleId: 'left',
            color: 'transparent',
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            autoscaleInfoProvider: symmetric,
            priceFormat: {
                type: 'custom',
                minMove: 0.01,
                formatter: (p: number) => {
                    const ref = refPriceRef.current;
                    if (!ref || !refKnownRef.current) return '';
                    return `${(((p - ref) / ref) * 100).toFixed(2)}%`;
                },
            },
        });
        const avg = chart.addSeries(LineSeries, {
            color: avgColor,
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            // 均價恆在高低之間 — 不參與縮放，否則原生 autoscale 會跟
            // symmetric provider 的範圍做聯集，把軸撐歪
            autoscaleInfoProvider: () => null,
        });
        // 量能放獨立 pane — 右軸才有量的刻度，主圖 % 軸也不會
        // 延伸進量能區（priceFormat 依商品在 load 時套用）
        const vol = chart.addSeries(
            HistogramSeries,
            {
                priceFormat: { type: 'volume' },
                priceLineVisible: false,
                lastValueVisible: false,
            },
            1,
        );
        vol.priceScale().applyOptions({
            scaleMargins: { top: 0.15, bottom: 0 },
        });
        const panes = chart.panes();
        panes[0]?.setStretchFactor(78);
        panes[1]?.setStretchFactor(22);
        // 只負責把時間軸撐滿整個交易時段的 whitespace 序列
        const filler = chart.addSeries(LineSeries, {
            color: 'transparent',
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
            autoscaleInfoProvider: () => null,
        });
        // 參考線/停板線掛在常駐的 filler 序列上 — 掛在 price/bars 上
        // 的話，切換樣式把序列隱藏時線也會跟著消失
        refLineRef.current = filler.createPriceLine({
            price: refPriceRef.current,
            color: c.text,
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            lineVisible: refKnownRef.current,
            axisLabelVisible: false,
        });

        chart.subscribeCrosshairMove((param) => {
            if (!param.point || !param.time) {
                if (hoverRef.current) {
                    hoverRef.current = null;
                    bumpLegendRef.current();
                }
                return;
            }
            const lineDatum = param.seriesData.get(price) as
                | { value?: number }
                | undefined;
            const barDatum = param.seriesData.get(bars) as
                | { close?: number }
                | undefined;
            const p = { value: lineDatum?.value ?? barDatum?.close };
            if (typeof p.value !== 'number') {
                if (hoverRef.current) {
                    hoverRef.current = null;
                    bumpLegendRef.current();
                }
                return;
            }
            const a = param.seriesData.get(avg) as
                | { value?: number }
                | undefined;
            const v = param.seriesData.get(vol) as
                | { value?: number }
                | undefined;
            const live = liveRef.current;
            hoverRef.current = {
                time: param.time as number,
                price: p.value,
                avg: typeof a?.value === 'number' ? a.value : null,
                high: live?.high ?? p.value,
                low: live?.low ?? p.value,
                total: v?.value ?? 0,
            };
            bumpLegendRef.current();
        });

        chartRef.current = chart;
        priceSeriesRef.current = price;
        barSeriesRef.current = bars;
        priceFmtRef.current.reset(); // 新 series：下一次 sync 一定套用
        pctSeriesRef.current = pct;
        avgSeriesRef.current = avg;
        volSeriesRef.current = vol;
        fillerSeriesRef.current = filler;
        return () => {
            chart.remove();
            chartRef.current = null;
            priceSeriesRef.current = null;
            barSeriesRef.current = null;
            pctSeriesRef.current = null;
            avgSeriesRef.current = null;
            volSeriesRef.current = null;
            fillerSeriesRef.current = null;
            refLineRef.current = null;
            // price lines die with the chart — drop the stale handles so
            // the next load doesn't try to remove them from a new series
            limitLinesRef.current = [];
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [themeKey]);

    // 價格軸小數位：依目前商品與價位（美股未滿 1 美元 4 位；換回台股 2 位）
    const priceFmtRef = useRef(createPriceFormatSync((priceFormat) => {
        priceSeriesRef.current?.applyOptions({ priceFormat });
        barSeriesRef.current?.applyOptions({ priceFormat });
    }));
    // 空框架開好時還沒有參考價（新上市、快照未到）：時段軸等參考價到了再撐開
    const fillerPendingRef = useRef<SessionWindow | null>(null);
    // 美股逐筆的上一筆累計量（判斷睡醒／斷線期間有沒有漏收）
    const usPrevTotalRef = useRef<{ key: string; total: number }>({ key: '', total: 0 });
    // 歷史載入中收到的成交（key＝這次載入的 loadKey）：載入完成後補畫歷史
    // 沒涵蓋的部分。不能丟 — 美股的漏收判斷基準（累計量）照樣往前走，丟了
    // 就再也發現不了這段缺口
    const livePendingRef = useRef<{ key: string; items: PendingLive[]; overflow: boolean }>({ key: '', items: [], overflow: false });
    // 補畫中途有一筆觸發了重載（換時段、漏收）：它和之後的成交留給下一次載入
    const liveCarryRef = useRef<{ code: string; items: PendingLive[] } | null>(null);
    // 台股逐筆（#557）：每一筆先併進記憶體，畫面等行情 store 下一次通知（50ms 一批）再畫 —
    // 每分鐘只留最後一次的畫法；參考價變了也等到那時才套到圖上。見 paintLive
    const unpaintedRef = useRef(new Map<number, () => void>());
    const refUnpaintedRef = useRef(false);
    // 台股即時量的累計基準（liveTradeVolume，與 K 線同一套）：換商品、載入完歷史重新記
    const liveCumRef = useRef({ key: '', state: emptyCumulativeVolume() });
    const liveCum = (key: string) => {
        if (liveCumRef.current.key !== key) liveCumRef.current = { key, state: emptyCumulativeVolume() };
        return liveCumRef.current.state;
    };
    // 累計量的差只在同一條連線、同一天、同一個實際合約（連續月換約）內算
    const twCumScope = (date: string) => `${streamConnectionEpoch()}|${date}|${targetCodeRef.current}`;
    const targetCodeRef = useRef('');
    targetCodeRef.current = contract.target_code ?? '';
    // 成交在這個時段框架的分鐘標籤：台股照 main 的 tickBucket；美股收盤
    // 競價（16:00:00–16:00:15）歸 16:00、各盤別夾在自己的框架（見 chart-trade）
    const liveLabel = (win: SessionWindow, t: number) =>
        isUs ? Math.min(usKindMinuteLabel(sk, t), win.end) : tickBucket(win, t);
    // 價格軸小數位依「目前價格」（最新成交／歷史最後一筆）決定；還沒有價格
    // 才用參考價。參考價（快照晚到、price_chg 回推）不能蓋掉成交價定的位數
    const syncPricePrecision = () => {
        const live = liveRef.current?.price;
        const ref = refPriceRef.current;
        priceFmtRef.current.sync(
            contract,
            live !== undefined && live > 0 ? live : ref > 0 ? ref : Number(contract.reference) || null,
        );
    };

    // 價格/美國線/%/均價/量能資料清空（filler 時段軸另外處理）
    const clearSeries = () => {
        priceSeriesRef.current?.setData([]);
        barSeriesRef.current?.setData([]);
        pctSeriesRef.current?.setData([]);
        avgSeriesRef.current?.setData([]);
        volSeriesRef.current?.setData([]);
    };

    // 美股：win 所在交易日（紐約）的參考價；不知道回 0（呼叫端退回歷史推算）。
    // 交易日看框架的結束日（全時段、夜盤從前一天 21:00 開始）
    const usSessionReference = (win: SessionWindow): number => {
        const date = usWindowTradeDate(win);
        const known = Number(knownUsReference(quoteKey, date));
        if (known > 0) return known;
        if (contract.us_reference && contractReferenceApplies(contract.reference_date, date)) {
            const r = Number(contract.us_reference);
            if (r > 0) return r;
        }
        return 0;
    };

    // 不知道參考價時，平盤線和左邊的漲跌幅刻度都不顯示
    const markRefKnown = (known: boolean) => {
        if (refKnownRef.current === known) return;
        refKnownRef.current = known;
        refLineRef.current?.applyOptions({ lineVisible: known });
        pctSeriesRef.current?.applyOptions({}); // 讓刻度重畫
    };
    const applyRefPrice = (ref: number) => {
        if (!Number.isFinite(ref) || ref <= 0) return;
        if (Math.abs(ref - refPriceRef.current) < 1e-9) return;
        refPriceRef.current = ref;
        paintRefPrice();
    };
    const paintRefPrice = () => {
        const ref = refPriceRef.current;
        refUnpaintedRef.current = false;
        priceSeriesRef.current?.applyOptions({
            baseValue: { type: 'price', price: ref },
        });
        refLineRef.current?.applyOptions({ price: ref });
        syncPricePrecision();
        const pendingWin = fillerPendingRef.current;
        if (pendingWin && fillerSeriesRef.current) {
            fillerPendingRef.current = null;
            const minutes = sessionMinutes(pendingWin);
            fillerSeriesRef.current.setData(
                minutes.map((m, i) =>
                    i === 0 || i === minutes.length - 1
                        ? { time: m as UTCTimestamp, value: ref }
                        : { time: m as UTCTimestamp },
                ),
            );
        }
    };

    // ---- history load: pick the last session present in the data ----
    useEffect(() => {
        const loadKey = `${contract.code}|${reloadSeq}|${optsKey}|${sessionMode}`;
        // 換商品（美股 ↔ 台股）先回到這個商品的預設位數，價格到了再細調
        priceFmtRef.current.sync(contract, Number(contract.reference) || null);
        const carry = liveCarryRef.current;
        liveCarryRef.current = null;
        livePendingRef.current = {
            key: loadKey,
            items: carry && carry.code === contract.code ? carry.items : [],
            overflow: false,
        };
        // 還沒畫的是舊的一組，不能再畫
        unpaintedRef.current.clear();
        refUnpaintedRef.current = false;
        fillerPendingRef.current = null;
        const now = sessionNow(sk);
        const current = sessionWindowFor(sk, now);
        const previousLoad = historyLoadRef.current;
        const sameContractAndRefresh =
            previousLoad.code === contract.code && previousLoad.reloadSeq === reloadSeq;
        const switchedMode = sameContractAndRefresh && previousLoad.mode !== sessionMode;
        const switchedToActiveSession =
            switchedMode &&
            now > current.start && now <= current.end &&
            (sessionMode === 'auto' || (sessionMode === 'night') === current.night);
        // A completed request may be minutes old when switching back to the
        // running session. Give that transition a new cache revision immediately;
        // retain it for settings rebuilds. Closed sessions use the base revision.
        const historyRevision = switchedToActiveSession
            ? nextChartHistoryRevision()
            : sameContractAndRefresh && !switchedMode
              ? previousLoad.revision
              : reloadSeq;
        historyLoadRef.current = {
            code: contract.code,
            mode: sessionMode,
            reloadSeq,
            revision: historyRevision,
        };
        loadedKeyRef.current = '';
        sessionRef.current = null;
        liveRef.current = null;
        simRef.current = null;
        hoverRef.current = null;
        lastLabelRef.current = 0;
        minuteVolRef.current = 0;
        prevMinCloseRef.current = 0;
        cumVRef.current = 0;
        cumPVRef.current = 0;
        refPriceRef.current = 0;
        limitsRef.current = null;
        pastRef.current = false;
        markRefKnown(isUs);
        minOhlcRef.current = null;
        for (const line of limitLinesRef.current) {
            fillerSeriesRef.current?.removePriceLine(line);
        }
        limitLinesRef.current = [];
        // 換商品或換時段選擇：清掉前一段殘影 — 載入（或載入卡住/
        // 失敗）期間不能在「日盤」標籤下繼續掛著夜盤走勢；同商品同
        // 時段的設定/主題重載不清，切換才不閃
        // 用連動 key：COMP 個股（US:COMP）與 COMP 指數（US:IND:COMP）切換時要清
        const drawnId = contractLinkKey(contract);
        if (!drawnKeyRef.current.startsWith(`${drawnId}|`)) {
            pendingWinRef.current = null;
        }
        const drawnKey = `${drawnId}|${sessionMode}`;
        if (drawnKeyRef.current !== drawnKey) {
            drawnKeyRef.current = drawnKey;
            clearSeries();
            fillerSeriesRef.current?.setData([]);
        }
        // 樣式切換：line=分時線；bars=美國線疊在透明漸層上（baseline
        // 線色轉透明、保留填色，讓美國線下方也有紅綠漸層）
        priceSeriesRef.current?.applyOptions({
            visible: true,
            topLineColor: chartStyle === 'line' ? colors.up : 'transparent',
            bottomLineColor:
                chartStyle === 'line' ? colors.down : 'transparent',
            lastValueVisible: chartStyle === 'line',
            crosshairMarkerVisible: chartStyle === 'line',
        });
        barSeriesRef.current?.applyOptions({
            visible: chartStyle === 'bars',
        });
        // 量能顯示：pane=獨立分欄含 Y 軸；overlay=疊回主圖下緣無獨立軸
        const vs = volSeriesRef.current;
        if (vs) {
            vs.moveToPane(volMode === 'pane' ? 1 : 0);
            vs.applyOptions({
                priceScaleId: volMode === 'pane' ? 'right' : 'vol',
            });
            if (volMode === 'pane') {
                vs.priceScale().applyOptions({
                    scaleMargins: { top: 0.15, bottom: 0 },
                });
                const panes = chartRef.current?.panes();
                panes?.[0]?.setStretchFactor(78);
                panes?.[1]?.setStretchFactor(22);
            } else {
                chartRef.current?.priceScale('vol').applyOptions({
                    scaleMargins: { top: 0.78, bottom: 0 },
                });
            }
        }
        // 上下 margins 永遠等距 — ±% 才對稱（疊圖量能一律畫在價格區
        // 下緣「內」，不另開空間打破比例）。左右兩軸 margins 必須同
        // 步，% 與價格刻度才對齊
        const smPad = scaleMode === 'band' ? 0.015 : 0.05;
        const sm = { top: smPad, bottom: smPad };
        chartRef.current?.priceScale('right').applyOptions({
            scaleMargins: sm,
        });
        chartRef.current?.priceScale('left').applyOptions({
            scaleMargins: sm,
        });
        // 量能軸刻度：股/期=口數張數（K/M 縮寫）、指數=成交額（億）
        volSeriesRef.current?.applyOptions({
            priceFormat: isIndex
                ? {
                      type: 'custom',
                      minMove: 1,
                      formatter: (v: number) =>
                          `${(v / 1e8).toFixed(v >= 1e9 ? 0 : v >= 1e8 ? 1 : 2)}億`,
                  }
                : { type: 'volume' },
        });
        setLoading(true);
        setEmpty(false);
        setHistoryError(false);
        let cancelled = false;
        let stopWaiting = () => {};
        // 載入期間暫存的成交：分鐘標籤比歷史最後一根新的才補，併好後每
        // 分鐘只畫一次、legend 只更新一次。暫存滿過 → 重抓歷史補回。
        // 補到一半有一筆排了重載（換時段、漏收）→ 那筆和之後的留給下一次
        const replayPending = () => {
            const pend = livePendingRef.current;
            livePendingRef.current = { key: '', items: [], overflow: false };
            if (pend.key !== loadKey) return;
            if (pend.overflow) setReloadSeq(nextChartHistoryRevision());
            const covered = lastLabelRef.current;
            const win = sessionRef.current;
            // 上一筆成交（不看試搓）已含在歷史裡：累計量重新記基準，下一筆的差不跨過歷史已有的量
            //（上一筆是歷史之後的暫存成交就接著算）
            let newest: PendingLive | undefined;
            for (let i = pend.items.length - 1; i >= 0 && !newest; i--) {
                const it = pend.items[i]!;
                if (it.tick && !it.tick.simtrade) newest = it;
            }
            const newestT = newest ? (newest.opts?.t ?? wallClockToUtcPrecise(`${newest.lq.date}T${newest.lq.time}`)) : NaN;
            if (!(win && liveLabel(win, newestT) > covered)) liveCumRef.current = { key: quoteKey, state: emptyCumulativeVolume() };
            const sink = new Map<number, () => void>();
            for (let i = 0; i < pend.items.length; i++) {
                const it = pend.items[i]!;
                const t = it.opts?.t ?? wallClockToUtcPrecise(`${it.lq.date}T${it.lq.time}`);
                if (win && covered > 0 && t <= win.end + CLOSE_GRACE && liveLabel(win, t) <= covered) continue;
                if (processLiveRef.current(it.lq, it.tick, it.index, { ...it.opts, t, sink, defer: false })) {
                    liveCarryRef.current = { code: contract.code, items: pend.items.slice(i) };
                    break;
                }
            }
            if (sink.size === 0) return;
            for (const draw of sink.values()) draw();
            setEmpty(false);
            setHistoryError(false);
            bumpLegendRef.current();
        };
        // 歷史拿不到（server 掛/上游未發布/冷門新掛牌）不能讓面板卡在
        // 空白＋spinner：直接把「空的時段框架」開好 — 參考價/停板/時段
        // 軸都來自 contract 與現在時間，並讓 loadedKey 成立，live tick
        // 立刻開始作畫；手動更新歷史後整段覆蓋
        const scaffoldEmptyFrame = () => {
            if (!priceSeriesRef.current || !fillerSeriesRef.current) return;
            // 空框架＝沒有這段的歷史（零 kbars/載入失敗/403）— 先清掉
            // 圖上殘留的前一次資料，live 從現在開始重畫
            clearSeries();
            const pend =
                pendingWinRef.current?.code === contract.code
                    ? pendingWinRef.current.start
                    : 0;
            const win = pickIntradayWindow(
                sk,
                [],
                sessionMode,
                sessionNow(sk),
                pend,
            );
            const values = windowValues(contract, win, twQuoteRef.current);
            const ref = isUs ? usSessionReference(win) : Number(values.reference);
            const hasRef = Number.isFinite(ref) && ref > 0;
            markRefKnown(isUs || hasRef);
            // 沒有參考價（新上市、快照還沒到）照樣把時段框架開好，讓晚到的
            // 快照或第一筆成交接手；時段軸等參考價到了再撐開
            if (hasRef) applyRefPrice(ref);
            else fillerPendingRef.current = win;
            // 空框架沒有歷史可推參考價 — 已結束時段至少不畫漲跌停
            const past = isReviewingPastSession(
                sk,
                sessionMode,
                win,
                [],
                sessionNow(sk),
                pend,
            );
            if (!isUs && !hasRef && !past) requestWindowSnapshot(contract, win.start);
            pastRef.current = past;
            const minutes = sessionMinutes(win);
            fillerSeriesRef.current.setData(
                hasRef
                    ? minutes.map((m, i) =>
                          i === 0 || i === minutes.length - 1
                              ? { time: m as UTCTimestamp, value: ref }
                              : { time: m as UTCTimestamp },
                      )
                    : [],
            );
            const lu = values.up;
            const ld = values.down;
            if (
                !past &&
                Number.isFinite(lu) &&
                Number.isFinite(ld) &&
                lu > ld &&
                ld > 0
            ) {
                limitsRef.current = { up: lu, down: ld };
                if (scaleMode === 'band') {
                    limitLinesRef.current = [
                        fillerSeriesRef.current.createPriceLine({
                            price: lu,
                            color: colors.up,
                            lineWidth: 1,
                            lineStyle: LineStyle.Dotted,
                            axisLabelVisible: true,
                        }),
                        fillerSeriesRef.current.createPriceLine({
                            price: ld,
                            color: colors.down,
                            lineWidth: 1,
                            lineStyle: LineStyle.Dotted,
                            axisLabelVisible: true,
                        }),
                    ];
                }
            }
            sessionRef.current = win;
            lastWinRef.current = { code: contract.code, win };
            loadedKeyRef.current = loadKey;
            chartRef.current?.timeScale().fitContent();
        };
        // Query recent data first. A night can begin before the first queried
        // midnight (or before a long holiday); only then backfill. Shioaji
        // limits a kbars request to 30 calendar days, so the older chunk starts
        // 29 days back and overlaps the recent query at its boundary.
        const recentStart = dateStrOffset(4);
        const recentEnd = dateStrOffset(-1);
        const usSessions = isUs ? usKbarSessions(usPick) : undefined;
        // 只有含當日的這一份會過時；下面補抓的舊資料照用原本的 revision
        const stream = tradeStreamKey(quoteKey, isUs, usPick);
        const traded = tradeCountRef.current.get(stream) ?? { day: 0, night: 0 };
        remember(tradeCountRef.current, stream, traded);
        const historyKey = `${stream}|${recentStart}|${recentEnd}`;
        const memo = historyMemoRef.current.get(historyKey);
        let recentRevision = Math.max(historyRevision, memo?.rev ?? 0);
        // 只看日盤（夜盤）時，另一個時段的成交不影響
        if (memo?.rev === recentRevision && !memo.failed &&
            ((sessionMode !== 'night' && traded.day > memo.seen.day) || (sessionMode !== 'day' && traded.night > memo.seen.night))) {
            recentRevision = nextChartHistoryRevision();
        }
        // 送出時就記：查詢還在路上時切回來不重複送
        if (memo?.rev !== recentRevision) remember(historyMemoRef.current, historyKey, { rev: recentRevision, seen: { ...traded } });
        const goodKey = `${drawnKey}|${stream}`;
        if (liveMinutesRef.current.key !== goodKey) liveMinutesRef.current = { key: goodKey, minutes: new Map() };
        // 流量用完（或查不到流量）拿到空的結果：上一次成功的歷史＋之後收到的即時分鐘；
        // 都沒有、或其他原因的失敗（403 等）就照失敗處理，清掉舊的走勢
        const keepOld = (error: unknown): MinBar[] => {
            const good = goodHistoryRef.current;
            const bars = new Map((good.key === goodKey ? good.bars : []).map((b) => [b.time, b]));
            for (const b of liveMinutesRef.current.minutes.values()) bars.set(b.time, b);
            const why = quotaMessage(error);
            if (cancelled || !why || !bars.size) throw error;
            stopWaiting();
            stopWaiting = reloadAfterRecovery(error,
                { contract, start: recentStart, end: recentEnd, revision: recentRevision, usSessions }, setReloadSeq);
            void import('../lib/trade').then(({ notify }) =>
                notify({ kind: 'err', title: '走勢歷史沒有更新，保留原本的資料', body: why }));
            return [...bars.values()].map((b) => ({ ...b })).sort((a, b) => a.time - b.time);
        };
        let kept = false;
        fetchChartHistory(contract, recentStart, recentEnd, { revision: recentRevision, usSessions })
            .then(kbarsToMinBars, (e: unknown) => {
                const failed = historyMemoRef.current.get(historyKey);
                if (failed?.rev === recentRevision) failed.failed = !emptyUnconfirmed(e);
                kept = true;
                return keepOld(e);
            })
            .then(async (loaded) => {
                if (cancelled || !priceSeriesRef.current) return;
                let all = loaded;
                // 美股參考價一律取一般盤：只留一般盤的 K 棒（延長時段時歷史本身
                // 就有延長時段），免得前一天盤後的最後一筆被當成昨收
                const usRegular = isUs ? all.filter((b) => isUsRegularLabel(b.time)) : all;
                // 參考價的退路（沒有快照、合約檔參考價時）是前一個交易日的一般盤收盤：
                // 盤前、盤後、夜盤的歷史不含一般盤，需要時另外抓一般盤歷史（與一般盤圖
                // 共用快取）；抓不到就照舊往下退
                const usRegularForReference = async (): Promise<MinBar[]> => {
                    if (!usSessions || usSessions.includes('Regular')) return usRegular;
                    try {
                        const r = await fetchChartHistory(contract, recentStart, dateStrOffset(-1), { revision: historyRevision });
                        return kbarsToMinBars(r).filter((b) => isUsRegularLabel(b.time));
                    } catch {
                        return [];
                    }
                };
                const lastRecent = all[all.length - 1];
                const needNight = !kept && (sessionMode === 'night' ||
                    (sessionMode === 'auto' && lastRecent !== undefined &&
                        sessionWindowFor(sk, lastRecent.time).night));
                if (needNight) {
                    const lastNight = [...all].reverse().find((b) =>
                        sessionWindowFor(sk, b.time).night,
                    );
                    const queryStart = wallClockToUtc(`${recentStart}T00:00:00`);
                    if (!lastNight || sessionWindowFor(sk, lastNight.time).start < queryStart) {
                        const older = kbarsToMinBars(await fetchChartHistory(
                            contract, dateStrOffset(29), recentStart,
                            { revision: historyRevision, usSessions },
                        ).catch((e: unknown) => {
                            // 流量在這兩次查詢之間用完：照畫已經查到的（#650）
                            if (quotaMessage(e)) return NO_KBARS;
                            throw e;
                        }));
                        if (cancelled || !priceSeriesRef.current) return;
                        // The boundary date is intentionally queried twice.
                        all = [...new Map([...older, ...all].map((b) => [b.time, b])).values()]
                            .sort((a, b) => a.time - b.time);
                    }
                }
                // 下面會改動這些物件，存一份
                if (!kept && all.length) {
                    goodHistoryRef.current = { key: goodKey, bars: all.map((b) => ({ ...b })) };
                    const covered = all[all.length - 1]!.time;
                    for (const t of liveMinutesRef.current.minutes.keys()) if (t <= covered) liveMinutesRef.current.minutes.delete(t);
                }
                const last = all[all.length - 1];
                const pend =
                    pendingWinRef.current?.code === contract.code
                        ? pendingWinRef.current.start
                        : 0;
                if (!last && !pend) {
                    // 零 kbars — 開空框架讓 live 直接畫，60s 後補歷史
                    scaffoldEmptyFrame();
                    setEmpty(true);
                    replayPending();
                    return;
                }
                // 資料驅動選時段；但換時段重載帶著目標時段時（試搓/
                // 開盤，新時段 kbar 還沒出）目標較新就用目標 — 畫出
                // 空的新時段框架等第一筆成交。手動鎖日/夜盤時取有資料
                // 的最近一段該種時段
                const win = pickIntradayWindow(
                    sk,
                    all.map((b) => b.time),
                    sessionMode,
                    sessionNow(sk),
                    pend,
                );
                const bars = all.filter(
                    (b) =>
                        b.time > win.start &&
                        b.time <= win.end + CLOSE_GRACE,
                );
                for (let i = bars.length - 1; i >= 0; i--) {
                    const b = bars[i]!;
                    if (b.time <= win.end) break;
                    b.time = win.end;
                }
                for (let i = 1; i < bars.length; i++) {
                    const prev = bars[i - 1]!;
                    const b = bars[i]!;
                    if (b.time === prev.time) {
                        prev.close = b.close;
                        prev.high = Math.max(prev.high, b.high);
                        prev.low = Math.min(prev.low, b.low);
                        prev.vol += b.vol;
                        prev.amt += b.amt;
                        bars.splice(i, 1);
                        i--;
                    }
                }
                // 手動回顧已結束的時段：合約參考價/漲跌停屬於現在（自動
                // 會選）的時段 — 參考價改由歷史推，漲跌停不畫
                const past = isReviewingPastSession(
                    sk,
                    sessionMode,
                    win,
                    all.map((b) => b.time),
                    sessionNow(sk),
                    pend,
                );
                pastRef.current = past;
                const values = windowValues(contract, win, twQuoteRef.current);
                // 美股：這個交易日的參考價（快照／適用的合約檔），沒有時用
                // 歷史裡前一個交易日的一般盤最後收盤
                let usKnownRef = isUs ? usSessionReference(win) : 0;
                const usHistRef = isUs && !usKnownRef
                    ? pastSessionReference(sessionKindOf(contract), await usRegularForReference(), {
                          ...win,
                          start: usReferenceCutoff(win),
                      })
                    : null;
                if (cancelled || !priceSeriesRef.current) return;
                // 等歷史時快照可能已到（框架還沒落定，快照 effect 套不上）：再讀一次
                if (isUs && !usKnownRef) usKnownRef = usSessionReference(win);
                // 選擇權夜盤沒有自己的參考價：先用日盤收盤，收到成交後換成交易所的。
                // 其他商品不知道時不拿前一天收盤代替（除權息日不同）
                const byHistory = past || contract.security_type === 'OPT';
                const knownRef = isUs
                    ? usKnownRef || usHistRef
                    : (past || !values.reference) && byHistory && pastSessionReference(sk, all, win) || Number(values.reference);
                markRefKnown(isUs || !!knownRef);
                if (!isUs && !knownRef) requestWindowSnapshot(contract, win.start);
                const ref =
                    knownRef ||
                    // 完全沒有前一日資料（如新上市）：美股先找這段第一根一般盤 K
                    (isUs
                        ? (bars.find((b) => isDaySessionLabel(sessionKindOf(contract), b.time)) ?? bars[0])
                        : bars[0]
                    )?.close ||
                    last?.close ||
                    0;
                if (!Number.isFinite(ref) || ref <= 0) {
                    // 沒參考價也沒任何 bar（換時段目標還沒有資料）— 開空框架，
                    // 讓晚到的參考價或第一筆成交接手
                    scaffoldEmptyFrame();
                    setEmpty(true);
                    replayPending();
                    return;
                }
                applyRefPrice(ref);

                let cumV = 0;
                let cumPV = 0;
                let hi = -Infinity;
                let lo = Infinity;
                let totAmt = 0;
                const lineData = [];
                const ohlcData = [];
                const avgData = [];
                const volData = [];
                let prevClose = ref;
                for (const b of bars) {
                    const size = isIndex ? b.amt || b.vol : b.vol;
                    cumV += b.vol;
                    cumPV += ((b.high + b.low + b.close) / 3) * b.vol;
                    totAmt += b.amt;
                    hi = Math.max(hi, b.high);
                    lo = Math.min(lo, b.low);
                    const t = b.time as UTCTimestamp;
                    lineData.push({ time: t, value: b.close });
                    ohlcData.push({
                        time: t,
                        open: b.open,
                        high: b.high,
                        low: b.low,
                        close: b.close,
                    });
                    if (!isIndex && cumV > 0) {
                        avgData.push({ time: t, value: cumPV / cumV });
                    }
                    volData.push({
                        time: t,
                        value: size,
                        color:
                            b.close >= prevClose
                                ? colors.upVol
                                : colors.downVol,
                    });
                    prevClose = b.close;
                }
                priceSeriesRef.current.setData(lineData);
                barSeriesRef.current?.setData(ohlcData);
                pctSeriesRef.current?.setData([...lineData]);
                avgSeriesRef.current?.setData(avgData);
                volSeriesRef.current?.setData(volData);
                // 純 whitespace 序列不會計入時間軸（v5 行為，實測 data()
                // 為空）— 首尾各放一個透明實值點，中間夾 whitespace，
                // 軸才會撐滿整個時段
                const minutes = sessionMinutes(win);
                fillerSeriesRef.current?.setData(
                    minutes.map((m, i) =>
                        i === 0 || i === minutes.length - 1
                            ? { time: m as UTCTimestamp, value: ref }
                            : { time: m as UTCTimestamp },
                    ),
                );
                // 漲跌停：Y 軸 cap 兩種模式都用；界線只在停板模式畫
                // （指數等無停板商品 limit 為 0 → 略過）
                const lu = values.up;
                const ld = values.down;
                if (
                    !past &&
                    Number.isFinite(lu) &&
                    Number.isFinite(ld) &&
                    lu > ld &&
                    ld > 0
                ) {
                    limitsRef.current = { up: lu, down: ld };
                }
                const filler = fillerSeriesRef.current;
                if (limitsRef.current && scaleMode === 'band' && filler) {
                    limitLinesRef.current = [
                        filler.createPriceLine({
                            price: lu,
                            color: colors.up,
                            lineWidth: 1,
                            lineStyle: LineStyle.Dotted,
                            axisLabelVisible: true,
                        }),
                        filler.createPriceLine({
                            price: ld,
                            color: colors.down,
                            lineWidth: 1,
                            lineStyle: LineStyle.Dotted,
                            axisLabelVisible: true,
                        }),
                    ];
                }
                sessionRef.current = win;
                lastWinRef.current = { code: contract.code, win };
                const lastBar = bars[bars.length - 1];
                if (lastBar) {
                    lastLabelRef.current = lastBar.time;
                    minuteVolRef.current = isIndex
                        ? lastBar.amt || lastBar.vol
                        : lastBar.vol;
                    minOhlcRef.current = {
                        open: lastBar.open,
                        high: lastBar.high,
                        low: lastBar.low,
                        close: lastBar.close,
                    };
                    prevMinCloseRef.current =
                        bars[bars.length - 2]?.close ?? ref;
                    liveRef.current = {
                        price: lastBar.close,
                        avg: !isIndex && cumV > 0 ? cumPV / cumV : null,
                        high: hi,
                        low: lo,
                        total: isIndex ? totAmt : cumV,
                    };
                } else {
                    setEmpty(true);
                }
                cumVRef.current = cumV;
                cumPVRef.current = cumPV;
                loadedKeyRef.current = loadKey;
                syncPricePrecision();
                chartRef.current?.timeScale().fitContent();
                bumpLegendRef.current();
                replayPending();
            })
            .catch((error: unknown) => {
                if (cancelled) return;
                // kbars 連重試都失敗（server 掛/開盤壅塞）— 開空框架
                // 讓 live tick 從現在開始畫，歷史由使用者手動更新；
                // 連線還沒接上造成的，恢復後重抓一次（#398）
                stopWaiting = reloadAfterRecovery(error,
                    { contract, start: recentStart, end: recentEnd, revision: recentRevision, usSessions }, setReloadSeq);
                scaffoldEmptyFrame();
                setEmpty(true);
                setHistoryError(true);
                setHistoryQuota(quotaMessage(error));
                replayPending();
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
            stopWaiting();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contract, reloadSeq, optsKey, sessionMode]);

    // 線寬即時套用 — 獨立於資料載入，滑桿拖動不觸發 refetch。
    // optsKey 在 deps 裡是為了主題重建 chart 後把寬度補回去
    useEffect(() => {
        priceSeriesRef.current?.applyOptions({
            lineWidth: lineWidth as unknown as 1 | 2 | 3 | 4,
        });
    }, [lineWidth, optsKey]);

    // ---- live tick / index quote -> extend the current minute ----
    const liveQuote = quote?.tick ?? quote?.index;
    // 一筆成交（或指數 quote_idx）併進目前這分鐘。成交從逐筆通知進來（見下方；美股
    // 的 tick 帶單筆量、不帶 price_chg），指數與試搓從行情 store 進來
    type LiveTick = SseTick | NonNullable<typeof quote>['index'];
    // opts.t：已算好的牆鐘秒數（美股用 µs 時間）；opts.missed：呼叫端自己
    // 判斷過有沒有漏收（美股累計量的定義和走勢的一般盤量不同）
    // opts.sink：補畫載入期間的成交時用 — 圖表更新先收進 sink（每分鐘留最後
    // 一次），呼叫端最後一次畫出
    // opts.volumeOnly：只加量、不動價格（美股完整成交裡的零股、特殊條件成交，見 isUsTiclTrade）
    // opts.volume：這筆要算的量（台股：累計量前後兩筆的差），沒給用 tick 的單筆量
    // opts.defer：只併進記憶體，畫面等 paintLive（台股逐筆，UX-PERF-1）
    type LiveOpts = { t?: number; missed?: boolean; sink?: Map<number, () => void>; volumeOnly?: boolean; volume?: number; defer?: boolean };
    type PendingLive = { lq: NonNullable<LiveTick>; tick: SseTick | undefined; index: NonNullable<typeof quote>['index']; opts?: LiveOpts };
    // 回傳 true＝這筆排了一次歷史重載而沒有入圖（補畫時要把它留給下一次載入）
    const processLiveRef = useRef<(lq: NonNullable<LiveTick>, tick: SseTick | undefined, index: NonNullable<typeof quote>['index'], opts?: LiveOpts) => boolean>(() => false);
    processLiveRef.current = (liveQuote, tick, index, opts) => {
        const liveKey = `${contract.code}|${reloadSeq}|${optsKey}|${sessionModeRef.current}`;
        if (loadedKeyRef.current !== liveKey) {
            // 歷史還沒到：暫存，載入完成後補（見 replayPending）
            const pend = livePendingRef.current;
            if (!opts?.sink && pend.key === liveKey) {
                if (pend.items.length >= PENDING_TRADE_LIMIT) pend.overflow = true;
                else pend.items.push({ lq: liveQuote, tick, index, opts });
            }
            return false;
        }
        const win = sessionRef.current;
        const series = priceSeriesRef.current;
        if (!win || !series) return false;
        const vol = opts?.volume ?? tick?.volume ?? 0;
        const setRef = (v: number) => {
            if (!opts?.defer) return applyRefPrice(v);
            if (!Number.isFinite(v) || v <= 0 || Math.abs(v - refPriceRef.current) < 1e-9) return;
            refPriceRef.current = v;
            refUnpaintedRef.current = true;
        };
        // 保留小數秒：10:01:00.5 屬於 10:02 那根，09:30:00.x 的開盤成交不能被當成開盤前
        const t = opts?.t ?? wallClockToUtcPrecise(`${liveQuote.date}T${liveQuote.time}`);
        const stale = lastLabelRef.current;
        const throttledReload = (): boolean => {
            if (Date.now() - lastReloadRef.current > 30_000) {
                lastReloadRef.current = Date.now();
                setReloadSeq(nextChartHistoryRevision());
                return true;
            }
            return false;
        };
        // 收盤 grace 之外的 tick：真的換時段（夜→日、日→夜、隔日開盤）
        // 才整段重載 — 試搓 tick 也算數：08:30 第一筆試搓就切到新時段
        // 框架，不必等正式開盤首筆成交。同時段的盤後零星成交（股票
        // 定盤 14:30）只丟棄，否則每筆都會白打一次 kbars
        // 手動鎖定時段時，另一種時段的 tick 整個略過（不重載、不入圖）
        if (t > win.end + CLOSE_GRACE) {
            const next = sessionWindowFor(sk, t);
            if (
                next.start !== win.start &&
                followsSession(sessionModeRef.current, next)
            ) {
                pendingWinRef.current = {
                    code: contract.code,
                    start: next.start,
                };
                return throttledReload();
            }
            return false;
        }
        // 試撮揭示價可以是天地價，畫進走勢會撐爆比例 — 只允許觸發
        // 上面的換時段與 legend 的「試搓」讀值，不入圖、不進 gap 判斷
        if ('simtrade' in liveQuote && liveQuote.simtrade) {
            const sp = Number(liveQuote.close);
            if (Number.isFinite(sp) && sp > 0) {
                const sc = Number(tick?.price_chg);
                simRef.current = {
                    price: sp,
                    chg: Number.isFinite(sc) ? sc : undefined,
                };
                bumpLegendRef.current();
            }
            return false;
        }
        const tradeP = Number(liveQuote.close);
        if (!Number.isFinite(tradeP) || tradeP <= 0) return false;
        // 只加量：價格沿用目前最新價（伺服器 1 分 K 的開高低收只看一般成交）；
        // 還沒有最新價就不畫
        const p = opts?.volumeOnly ? (liveRef.current?.price ?? NaN) : tradeP;
        if (!Number.isFinite(p) || p <= 0) return false;
        // 斷圖 >3 分鐘：僅在 total_volume 顯示真有漏量（睡醒/斷線補洞）
        // 時重載 — 冷門股每隔幾分鐘一筆成交是常態，不該筆筆重載
        if (stale > 0 && liveLabel(win, t) > stale + 180) {
            const missedVolume =
                opts?.missed ??
                (!tick ||
                    (tick.total_volume ?? 0) >
                        cumVRef.current + vol);
            if (missedVolume) return throttledReload();
        }
        // 開盤那一刻：美股 09:30:00 整的成交歸 09:31；台股照 main 不收
        if (isUs ? t < win.start : t <= win.start) return false;
        const label = liveLabel(win, t);
        if (label < lastLabelRef.current) return false; // out-of-order tick
        if (simRef.current) simRef.current = null; // 開盤了 — 試搓讀值退場

        // tick 才帶 price_chg — 用它回推最新參考價（比合約快取新鮮）
        const chg = Number(tick?.price_chg);
        if (tick && Number.isFinite(chg)) {
            setRef(p - chg);
            if (p > chg) markRefKnown(true);
        } else if (index) {
            setRef(Number(index.reference));
            if (Number(index.reference) > 0) markRefKnown(true);
        }
        // 空框架還沒有參考價：第一筆成交先當基準，參考價（快照）到了會換掉
        if (!(refPriceRef.current > 0)) setRef(p);
        const ref = refPriceRef.current;

        const size = isIndex ? Number(index?.amount ?? 0) : vol;
        if (label > lastLabelRef.current) {
            prevMinCloseRef.current = liveRef.current?.price ?? ref;
            lastLabelRef.current = label;
            minuteVolRef.current = size;
            minOhlcRef.current = { open: p, high: p, low: p, close: p };
            // 只加量的成交開的這一分：價格是借來的，第一筆算價的成交到了再從它開始
            if (opts?.volumeOnly) unpricedMinutes.add(minOhlcRef.current);
        } else {
            minuteVolRef.current += size;
            const m = minOhlcRef.current;
            if (m && !opts?.volumeOnly && unpricedMinutes.delete(m)) {
                m.open = m.high = m.low = m.close = p;
            } else if (m) {
                m.high = Math.max(m.high, p);
                m.low = Math.min(m.low, p);
                m.close = p;
            } else {
                minOhlcRef.current = {
                    open: p,
                    high: p,
                    low: p,
                    close: p,
                };
            }
        }
        cumVRef.current += vol;
        cumPVRef.current += tradeP * vol;

        const tickAvg = Number(tick?.avg_price);
        const avg = isIndex
            ? null
            : Number.isFinite(tickAvg) && tickAvg > 0
              ? tickAvg
              : cumVRef.current > 0
                ? cumPVRef.current / cumVRef.current
                : null;
        const totalVol = Math.max(
            cumVRef.current,
            tick?.total_volume ?? 0,
        );
        const total = isIndex
            ? Number(index?.amount_sum ?? 0)
            : totalVol;
        const prev = liveRef.current;
        liveRef.current = {
            price: p,
            avg,
            high: Math.max(prev?.high ?? -Infinity, p),
            low: Math.min(prev?.low ?? Infinity, p),
            total: Math.max(prev?.total ?? 0, total),
        };

        if (!opts?.defer) syncPricePrecision();

        const time = label as UTCTimestamp;
        const ohlc = minOhlcRef.current ? { ...minOhlcRef.current } : null;
        const minuteVol = minuteVolRef.current;
        if (ohlc) liveMinutesRef.current.minutes.set(label, { time: label, ...ohlc, vol: isIndex ? 0 : minuteVol, amt: isIndex ? minuteVol : 0 });
        const volColor = p >= prevMinCloseRef.current ? colors.upVol : colors.downVol;
        const draw = () => {
            try {
                series.update({ time, value: p });
                if (ohlc) {
                    barSeriesRef.current?.update({ time, ...ohlc });
                }
                pctSeriesRef.current?.update({ time, value: p });
                if (avg !== null) {
                    avgSeriesRef.current?.update({ time, value: avg });
                }
                volSeriesRef.current?.update({ time, value: minuteVol, color: volColor });
            } catch {
                // series torn down mid-update (symbol/theme switch) — ignore
            }
        };
        if (opts?.sink) {
            opts.sink.set(label, draw);
            return false;
        }
        if (opts?.defer) {
            unpaintedRef.current.set(label, draw);
            return false;
        }
        draw();
        // 空時段框架（試搓切換後等開盤）收到第一筆成交 → 清空狀態
        // chip；同值 setState React 會 bail out，逐筆呼叫無代價
        setEmpty(false);
        setHistoryError(false);
        bumpLegendRef.current();
        return false;
    };
    // 台股逐筆併好、還沒畫的：一次畫出，legend 只更新一次
    const paintLive = () => {
        if (refUnpaintedRef.current) paintRefPrice();
        const unpainted = unpaintedRef.current;
        if (unpainted.size === 0) return;
        syncPricePrecision();
        for (const draw of unpainted.values()) draw();
        unpainted.clear();
        setEmpty(false);
        setHistoryError(false);
        bumpLegendRef.current();
    };
    const seededKeyRef = useRef('');
    useEffect(() => {
        paintLive();
        // 剛掛上圖／換商品：逐筆通知還沒開始收，store 目前那一筆由這裡補進來
        const seed = seededKeyRef.current !== quoteKey;
        seededKeyRef.current = quoteKey;
        // 美股個股不走這裡：行情 store 會把相近的多筆合併成最後一筆（量會漏）。
        // 美股指數沒有逐筆，和台股指數一樣用 quote_idx（時間是美東牆鐘）
        if (isUs && !usIndex) return;
        if (!liveQuote || liveQuote.code !== quoteKey) return;
        // 台股成交同樣只看得到每批最後一筆（開高低、量會漏，#557）：每一筆由下方的逐筆
        // 通知併入。這裡只處理逐筆通知不送的（試搓、量 0）與指數
        const tick = quote?.tick;
        if (tick && !tick.simtrade && tick.volume > 0) {
            if (!seed) return;
            const trade = twChartTrade(tick.date, tick.time, Number(tick.close), tick.volume);
            if (trade) liveTradeVolume(liveCum(quoteKey), tick.total_volume, tick.volume, trade.time, twCumScope(tick.date));
        }
        // 指數沒有逐筆通知，在這裡計數（剛換過來時 store 既有的那一筆不算）
        const traded = quote?.index && !seed ? tradeCountRef.current.get(tradeStreamKey(quoteKey, isUs, usPick)) : undefined;
        if (traded) traded.day += 1;
        processLiveRef.current(liveQuote, tick, quote?.index);
        // NOTE: 依賴 liveQuote 物件本身而非 quote.seq — seq 在 bidask 更新
        // 也會跳，若當 dep 會把同一筆 tick 的量重複累加
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [liveQuote, quoteKey, isUs, usIndex]);
    // 台股：每筆成交（onAnyTick，已排除試搓與零股）只併進記憶體，畫面跟著行情 store 的
    // 通知一批畫（UX-PERF-1，known-exceptions.md；做法與 K 線 #555 相同）。量用累計量
    // 前後兩筆的差；亂序晚到的不入圖
    useEffect(() => {
        if (isUs) return;
        return onAnyTick((tick) => {
            const traded = tradeCountRef.current.get(tick.code);
            if (traded) traded[tick.time < '06:00' || tick.time >= '14:55' ? 'night' : 'day'] += 1;
            if (tick.code !== quoteKey) return;
            const trade = twChartTrade(tick.date, tick.time, Number(tick.close), tick.volume);
            if (!trade) return;
            const volume = liveTradeVolume(liveCum(quoteKey), tick.total_volume, tick.volume, trade.time, twCumScope(tick.date));
            if (volume === null) return;
            processLiveRef.current(tick, tick, undefined, { t: trade.time, volume, defer: true });
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isUs, quoteKey]);
    // 美股：每筆成交（帶 session 與單筆量）。依選定盤別畫（usChartTrade）；
    // 參考價不從成交回推（price_chg 不帶），用快照／合約檔的參考價
    useEffect(() => {
        if (!isUs || usIndex) return;
        return subscribeUsSessionTicks(quoteKey, () => {
            const meta = getUsTickMeta(quoteKey);
            if (!meta) return;
            // 累計量前後兩筆的差比這筆量大＝中間有漏收（睡醒／斷線），所有
            // 時段的成交都要記，盤前盤後的量才不會被誤判成漏收
            const prev = usPrevTotalRef.current;
            const total = meta.totalVolume ?? 0;
            const missed = prev.key === quoteKey && prev.total > 0 && total > 0 && total - prev.total > meta.volume;
            usPrevTotalRef.current = { key: quoteKey, total };
            // 這筆成交算進每個收它的盤別；牆鐘只有盤後要看（收盤競價歸一般盤）
            const wall = meta.session === 'AfterHours' ? nyWallClockSec(meta.tsUs !== undefined ? meta.tsUs / 1000 : meta.ts) : 0;
            if (meta.volume > 0) {
                for (const s of US_CHART_SESSIONS) {
                    const traded = tradeCountRef.current.get(tradeStreamKey(quoteKey, true, s.key));
                    if (traded && usSessionAcceptsTrade(s.key, meta.session, wall)) traded.day += 1;
                }
            }
            // 依 session 欄位只畫選定盤別：一般盤＝一般盤＋收盤競價，盤後成交不能
            // 動到一般盤的收盤與量
            const trade = usChartTrade(meta, usPick);
            if (!trade) return;
            const t = trade.time;
            const { date, time } = nyDateTime(meta.tsUs ?? meta.ts * 1000);
            if (!date) return;
            const tick = {
                code: quoteKey, date, time, close: meta.price, open: '', high: '', low: '',
                volume: meta.volume, total_volume: 0, tick_type: meta.tickType ?? 0, simtrade: false,
            } as SseTick;
            processLiveRef.current(tick, tick, undefined, { t, missed, volumeOnly: trade.volumeOnly });
        });
    }, [isUs, usIndex, quoteKey, sk, usPick]);
    // 快照晚到：當天的參考價補上（只在畫的就是快照那個交易日時）
    useEffect(() => {
        const win = sessionRef.current;
        if (!isUs || !usSnap?.reference || !win) return;
        if (usWindowTradeDate(win) !== usSnap.tradeDate) return;
        applyRefPrice(usSnap.reference);
        bumpLegendRef.current();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isUs, usSnap]);
    // 台股快照晚到：同樣補上。合約的漲跌停若是別的時段的，一起拿掉
    useEffect(() => {
        const win = sessionRef.current;
        if (isUs || !win || pastRef.current || loadedKeyRef.current === '') return;
        const ref = windowQuoteReference(contract, win, { snapshot: twSnap });
        if (!ref) return;
        markRefKnown(true);
        if (!windowValues(contract, win, twQuoteRef.current).up) {
            limitsRef.current = null;
            for (const line of limitLinesRef.current.splice(0)) fillerSeriesRef.current?.removePriceLine(line);
        }
        applyRefPrice(ref);
        bumpLegendRef.current();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isUs, twSnap]);

    // ---- legend ----
    // 重載/載入失敗期間沿用上次畫出的時段（同商品、且與目前選的時段
    // 同種），時段鈕才不會消失
    const lastWin =
        lastWinRef.current?.code === contract.code
            ? lastWinRef.current.win
            : null;
    const win =
        sessionRef.current ??
        (lastWin && followsSession(sessionMode, lastWin) ? lastWin : null);
    const live = liveRef.current;
    const hover = hoverRef.current;
    const refPrice = refPriceRef.current;
    const sim = simRef.current;
    const simPct =
        sim?.chg !== undefined && sim.price - sim.chg > 0
            ? (sim.chg / (sim.price - sim.chg)) * 100
            : undefined;
    const shownPrice = hover?.price ?? live?.price;
    const dir =
        shownPrice === undefined || !refPrice || !refKnownRef.current || shownPrice === refPrice
            ? 'flat'
            : shownPrice > refPrice
              ? 'up'
              : 'down';
    const chg = shownPrice !== undefined && refKnownRef.current ? shownPrice - refPrice : undefined;
    // 美股價格固定位數（1 美元以上 2 位、未滿 4 位），寬度不隨 sub-penny 成交跳動；
    // 台股維持原本的 fmtPrice 預設
    const pxDigits = isUs ? usPriceDecimals(shownPrice ?? refPrice) : undefined;
    const chgPct =
        chg !== undefined && refPrice ? (chg / refPrice) * 100 : undefined;
    const shownAvg = hover ? hover.avg : live?.avg;
    // 量欄位恆為累計總量 — hover 的該分鐘單量另外放在最前面的 chip
    const shownTotal = live?.total;
    const sessionLabel =
        win &&
        (contract.security_type === 'FUT' || contract.security_type === 'OPT')
            ? win.night
                ? '夜盤'
                : '日盤'
            : null;
    const chipLabel =
        sessionLabel ??
        (usContract
            ? usChartSessionLabel(usPick)
            : sessionMode === 'day'
            ? '日盤'
            : sessionMode === 'night'
              ? '夜盤'
              : '自動');
    // 顯示的不是今天的時段（週末/收盤後看盤）→ 標日期提示。
    // 夜盤跨午夜：起訖任一落在今天都算「今天的時段」，否則週二凌晨
    // 正在交易的夜盤會被誤標成昨天的舊資料
    // 牆鐘的「今天」：台股台北、美股紐約（與時段框架同一套編碼）
    const taiwanNow = new Date(sessionNow(sk) * 1000);
    const sameTwDay = (d: Date) =>
        d.getUTCFullYear() === taiwanNow.getUTCFullYear() &&
        d.getUTCMonth() === taiwanNow.getUTCMonth() &&
        d.getUTCDate() === taiwanNow.getUTCDate();
    const sessionDate = win
        ? new Date((win.night ? win.start : win.end) * 1000)
        : null;
    // 手動鎖定但該時段沒資料（假日/範圍外）— 一律標日期，不讓空框架
    // 看起來像今天
    const staleDate =
        win &&
        sessionDate &&
        ((!sameTwDay(new Date(win.start * 1000)) &&
            !sameTwDay(new Date(win.end * 1000))) ||
            (sessionMode !== 'auto' && empty))
            ? `${String(sessionDate.getUTCMonth() + 1).padStart(2, '0')}/${String(
                  sessionDate.getUTCDate(),
              ).padStart(2, '0')}`
            : null;
    // 鎖漲停/跌停 → 現價亮燈（停板色底）
    // 歷史日不亮（合約的漲跌停價是今天的）
    const locked = pastRef.current || !limitsRef.current
        ? null
        : limitStateOf(contract, shownPrice);

    return (
        <div className={styles.wrap} ref={wrapRef}>
            <div className={styles.legend}>
                {/* 時段控制放在 stats 外 — stats 會裁切溢出，選單冒不出來 */}
                {canPickSession ? (
                    // 期/選：時段標籤即切換鈕 — 自動 / 鎖日盤 / 鎖夜盤
                    <span className={styles.settingsWrap}>
                        <button
                            className={
                                styles.sessionChipBtn[
                                    sessionMode === 'auto' ? 'auto' : 'manual'
                                ]
                            }
                            title={
                                usContract
                                    ? `時段：${usChartSessionTitle(usPick)} — 點選切換`
                                    : sessionMode === 'auto'
                                    ? '時段：自動（點選可固定日盤/夜盤）'
                                    : `時段：固定${sessionMode === 'day' ? '日盤' : '夜盤'}（點選切換）`
                            }
                            aria-haspopup='menu'
                            aria-expanded={sessionPopOpen}
                            onClick={() => setSessionPopOpen((v) => !v)}
                        >
                            {staleDate ? `${staleDate} ` : ''}
                            {chipLabel}
                        </button>
                        {sessionPopOpen && (
                            <>
                                <span
                                    className={styles.settingsBackdrop}
                                    onClick={() => setSessionPopOpen(false)}
                                />
                                <span
                                    className={styles.sessionPop}
                                    role='menu'
                                >
                                    <span className={styles.settingsRow}>
                                        <span
                                            className={styles.settingsLabel}
                                        >
                                            時段
                                        </span>
                                        {(usContract ? US_SESSION_MODES : SESSION_MODES).map((m) => (
                                            <button
                                                key={m.key}
                                                role='menuitemradio'
                                                aria-checked={
                                                    sessionMode === m.key
                                                }
                                                className={
                                                    styles.scaleBtn[
                                                        sessionMode === m.key
                                                            ? 'active'
                                                            : 'normal'
                                                    ]
                                                }
                                                title={m.title}
                                                onClick={() =>
                                                    pickSessionMode(m.key)
                                                }
                                            >
                                                {m.label}
                                            </button>
                                        ))}
                                    </span>
                                </span>
                            </>
                        )}
                    </span>
                ) : (
                    (sessionLabel || staleDate || isUs) && (
                        <span
                            className={styles.sessionChip}
                            title={isUs ? '美東時間・一般盤 09:30–16:00（盤前／盤後成交不入圖）' : undefined}
                        >
                            {staleDate ? `${staleDate} ` : ''}
                            {sessionLabel ?? (isUs ? '美東' : '日盤')}
                        </span>
                    )
                )}
                <span className={styles.stats}>
                {sim && (
                    <span className={styles.simChip}>
                        試搓 {fmtPrice(sim.price, pxDigits)}
                        {simPct !== undefined
                            ? ` ${simPct > 0 ? '+' : ''}${simPct.toFixed(2)}%`
                            : ''}
                    </span>
                )}
                <span
                    className={
                        locked
                            ? styles.lockPrice[locked]
                            : `${styles.price} ${panel.dirText[dir]}`
                    }
                >
                    {shownPrice !== undefined ? fmtPrice(shownPrice, pxDigits) : '—'}
                </span>
                <span
                    className={panel.dirText[dir]}
                    title={
                        pastRef.current
                            ? '回顧已結束的時段：參考價以前一個日盤最後收盤近似（非官方結算價），漲跌僅供參考'
                            : undefined
                    }
                >
                    {pastRef.current && chg !== undefined ? '≈' : ''}
                    {chg !== undefined
                        ? `${chg > 0 ? '+' : ''}${fmtPrice(chg, pxDigits)}`
                        : ''}
                    {chgPct !== undefined
                        ? ` (${chgPct > 0 ? '+' : ''}${chgPct.toFixed(2)}%)`
                        : ''}
                </span>
                {!isIndex && legendItems.avg && (
                    <span className={styles.kv}>
                        均{' '}
                        <span className={styles.avgVal}>
                            {shownAvg != null ? fmtPrice(shownAvg, pxDigits) : '—'}
                        </span>
                    </span>
                )}
                {legendItems.hilo && (
                    <span className={styles.kv}>
                        高{' '}
                        <span className={panel.dirText.up}>
                            {live ? fmtPrice(live.high, pxDigits) : '—'}
                        </span>{' '}
                        低{' '}
                        <span className={panel.dirText.down}>
                            {live ? fmtPrice(live.low, pxDigits) : '—'}
                        </span>
                    </span>
                )}
                {legendItems.total && (
                    <span className={styles.kv}>
                        {isIndex ? '額 ' : '量 '}
                        <span className={styles.kvVal}>
                            {shownTotal !== undefined
                                ? isIndex
                                    ? fmtAmtYi(shownTotal)
                                    : fmtVol(shownTotal)
                                : '—'}
                        </span>
                    </span>
                )}
                </span>
                <span className={styles.toggles}>
                    <RefreshButton label="更新歷史" loading={loading} onClick={() => setReloadSeq(nextChartHistoryRevision())} />
                    <span className={styles.settingsWrap}>
                        <button
                            className={styles.scaleBtn.normal}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                            }}
                            title='顯示設定（樣式/Y 軸/量能/線寬）'
                            onClick={() => setSettingsOpen((v) => !v)}
                        >
                            <Settings2 size={12} />
                        </button>
                        {settingsOpen && (
                            <>
                                <span
                                    className={styles.settingsBackdrop}
                                    onClick={() => setSettingsOpen(false)}
                                />
                                <span className={styles.settingsPop}>
                                    <span className={styles.settingsRow}>
                                        <span
                                            className={styles.settingsLabel}
                                        >
                                            樣式
                                        </span>
                                        <button
                                            className={
                                                styles.scaleBtn[
                                                    chartStyle === 'line'
                                                        ? 'active'
                                                        : 'normal'
                                                ]
                                            }
                                            title='收盤價分時線'
                                            onClick={() =>
                                                pickChartStyle('line')
                                            }
                                        >
                                            線圖
                                        </button>
                                        <button
                                            className={
                                                styles.scaleBtn[
                                                    chartStyle === 'bars'
                                                        ? 'active'
                                                        : 'normal'
                                                ]
                                            }
                                            title='美國線 — 每分鐘開高低收，高低點不失真'
                                            onClick={() =>
                                                pickChartStyle('bars')
                                            }
                                        >
                                            美國線
                                        </button>
                                    </span>
                                    {contract.limit_up >
                                        contract.limit_down &&
                                        contract.limit_down > 0 && (
                                            <span
                                                className={
                                                    styles.settingsRow
                                                }
                                            >
                                                <span
                                                    className={
                                                        styles.settingsLabel
                                                    }
                                                >
                                                    Y 軸
                                                </span>
                                                <button
                                                    className={
                                                        styles.scaleBtn[
                                                            scaleMode ===
                                                            'auto'
                                                                ? 'active'
                                                                : 'normal'
                                                        ]
                                                    }
                                                    title='Y 軸依當日行情自動縮放'
                                                    onClick={() =>
                                                        pickScaleMode('auto')
                                                    }
                                                >
                                                    自動
                                                </button>
                                                <button
                                                    className={
                                                        styles.scaleBtn[
                                                            scaleMode ===
                                                            'band'
                                                                ? 'active'
                                                                : 'normal'
                                                        ]
                                                    }
                                                    title={
                                                        pastRef.current
                                                            ? '回顧已結束的時段沒有該時段的漲跌停資料，暫以自動縮放顯示'
                                                            : 'Y 軸固定為漲跌停整段區間並標出漲停/跌停線'
                                                    }
                                                    onClick={() =>
                                                        pickScaleMode('band')
                                                    }
                                                >
                                                    漲跌停
                                                </button>
                                                {pastRef.current &&
                                                    scaleMode === 'band' && (
                                                        <span
                                                            className={
                                                                styles.settingsHint
                                                            }
                                                        >
                                                            回顧時段無停板，暫以自動縮放
                                                        </span>
                                                    )}
                                            </span>
                                        )}
                                    <span className={styles.settingsRow}>
                                        <span
                                            className={styles.settingsLabel}
                                        >
                                            記憶
                                        </span>
                                        <button
                                            className={styles.scaleBtn.normal}
                                            title={`把目前 Y 軸模式套用到整個${scaleCatOf(contract) === 'equity' ? '個股' : '指數'}類（並清除同類的單檔記憶）`}
                                            onClick={applyScaleToCat}
                                        >
                                            套用同類
                                        </button>
                                        <button
                                            className={styles.scaleBtn.normal}
                                            title='把目前 Y 軸模式套用到所有商品（清除所有單檔記憶）'
                                            onClick={applyScaleToAll}
                                        >
                                            套用全部
                                        </button>
                                        <button
                                            className={styles.scaleBtn.normal}
                                            title='清空 Y 軸記憶，回到預設（指數=自動、個股=漲跌停）'
                                            onClick={resetScaleMem}
                                        >
                                            重設
                                        </button>
                                    </span>
                                    <span className={styles.settingsRow}>
                                        <span
                                            className={styles.settingsLabel}
                                        >
                                            量能
                                        </span>
                                        <button
                                            className={
                                                styles.scaleBtn[
                                                    volMode === 'overlay'
                                                        ? 'active'
                                                        : 'normal'
                                                ]
                                            }
                                            title='量能疊在主圖下緣，不佔獨立空間'
                                            onClick={() =>
                                                pickVolMode('overlay')
                                            }
                                        >
                                            疊圖
                                        </button>
                                        <button
                                            className={
                                                styles.scaleBtn[
                                                    volMode === 'pane'
                                                        ? 'active'
                                                        : 'normal'
                                                ]
                                            }
                                            title='量能獨立分欄，含自己的 Y 軸刻度'
                                            onClick={() =>
                                                pickVolMode('pane')
                                            }
                                        >
                                            分欄
                                        </button>
                                    </span>
                                    <span className={styles.settingsRow}>
                                        <span
                                            className={styles.settingsLabel}
                                        >
                                            顯示
                                        </span>
                                        {!isIndex && (
                                            <button
                                                className={
                                                    styles.scaleBtn[
                                                        legendItems.avg
                                                            ? 'active'
                                                            : 'normal'
                                                    ]
                                                }
                                                onClick={() =>
                                                    toggleLegendItem('avg')
                                                }
                                            >
                                                均價
                                            </button>
                                        )}
                                        <button
                                            className={
                                                styles.scaleBtn[
                                                    legendItems.hilo
                                                        ? 'active'
                                                        : 'normal'
                                                ]
                                            }
                                            onClick={() =>
                                                toggleLegendItem('hilo')
                                            }
                                        >
                                            高低
                                        </button>
                                        <button
                                            className={
                                                styles.scaleBtn[
                                                    legendItems.total
                                                        ? 'active'
                                                        : 'normal'
                                                ]
                                            }
                                            onClick={() =>
                                                toggleLegendItem('total')
                                            }
                                        >
                                            {isIndex ? '總額' : '總量'}
                                        </button>
                                    </span>
                                    <span className={styles.settingsRow}>
                                        <span
                                            className={styles.settingsLabel}
                                        >
                                            線寬
                                        </span>
                                        <input
                                            type='range'
                                            className={styles.slider}
                                            style={
                                                {
                                                    '--sj-fill': `${(((lineWidth - LINE_WIDTH_MIN) / (LINE_WIDTH_MAX - LINE_WIDTH_MIN)) * 100).toFixed(1)}%`,
                                                } as React.CSSProperties
                                            }
                                            min={LINE_WIDTH_MIN}
                                            max={LINE_WIDTH_MAX}
                                            step={0.5}
                                            value={lineWidth}
                                            onChange={(e) =>
                                                pickLineWidth(
                                                    Number(e.target.value),
                                                )
                                            }
                                        />
                                        <span
                                            className={styles.widthPreview}
                                            style={{
                                                height: `${lineWidth}px`,
                                            }}
                                        />
                                        <span className={styles.sliderVal}>
                                            {lineWidth.toFixed(1)}
                                        </span>
                                    </span>
                                </span>
                            </>
                        )}
                    </span>
                </span>
            </div>
            <div className={styles.chartHost}>
                <div ref={hostRef} style={{ position: 'absolute', inset: 0 }} />
                {hover && (
                    <span className={styles.hoverFloat}>
                        {fmtClock(hover.time)}{' '}
                        {isIndex
                            ? fmtAmtYi(hover.total)
                            : `${fmtVol(hover.total)}${
                                  contract.security_type === 'FUT' ||
                                  contract.security_type === 'OPT'
                                      ? '口'
                                      : isUs ? '股' : '張'
                              }`}
                    </span>
                )}
                {loading && (
                    <div className={styles.emptyMsg}>
                        <AsyncStatus phase='loading' text='載入走勢中…' className={panel.mono} />
                    </div>
                )}
                {empty && !loading && (
                    <div className={styles.emptyMsg}>
                        <AsyncStatus phase={historyError ? 'error' : 'empty'}
                            text={historyError ? historyQuota ?? '走勢歷史無法取得，請更新歷史' : '本時段尚無成交資料'}
                            className={panel.mono} />
                    </div>
                )}
            </div>
        </div>
    );
}

// HMR 對 imperative 的 chart 生命週期清不乾淨 — 熱更新會疊出第二個
// chart（幽靈停板線/分隔線壓軸）。此模組一變更就強制整頁重載。
if (import.meta.hot) {
    import.meta.hot.accept(() => {
        import.meta.hot?.invalidate();
    });
}
