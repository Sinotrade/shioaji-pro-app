import { Button } from '@/components/ui/button';
import { isFubonBroker, FUBON_AUTOMATION_UNAVAILABLE } from '../lib/fubon-support';
import { canTrade } from '../lib/account-tradable';
import { reportOrderError } from '../lib/order-outcome';
import { RefreshButton } from './refresh-button';
import {
    appendTrade, availableDays, barsForWindow, compatibleHistory,
    historyTimeframe, prependPage, type MinuteHistory,
} from '../lib/chart-minute-history';
import { logicalToTime, timeToLogical } from '../lib/chart-drawing-geometry';
import { getApiBase } from '../lib/runtime';
import { fetchChartHistory, nextChartHistoryRevision } from '../lib/chart-history';
import { useMarketSessionVersion } from '../lib/market-session';
// src/components/candle-chart.tsx — K-bar candlestick + volume chart
// (lightweight-charts v5), live-updated from the SSE tick stream.

import {
    AreaSeries,
    CandlestickSeries,
    ColorType,
    createChart,
    HistogramSeries,
    LineSeries,
    LineStyle,
    LineType,
    TickMarkType,
    type IChartApi,
    type IPriceLine,
    type ISeriesApi,
    type MouseEventParams,
    type SeriesDataItemTypeMap,
    type Time,
    type UTCTimestamp,
} from 'lightweight-charts';
import {
    ArrowDown,
    ArrowUp,
    Bell,
    ArrowUpDown,
    ChartCandlestick,
    Copy,
    Crosshair,
    Eye,
    EyeOff,
    Grid2x2,
    Grid2x2X,
    Lock,
    LockOpen,
    Maximize2,
    MoreHorizontal,
    OctagonX,
    Rows3,
    Settings2,
    Star,
    X,
} from 'lucide-react';
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
    CHART_INTERVALS,
    DEFAULT_CHART_INTERVAL,
    isChartInterval,
    type ChartInterval,
} from '../lib/workspace';
import {
    chartHasFocus,
    inOrderLabelArea,
    isTypingTarget,
    orderLineMayTakePointer,
    orderLockKeyOf,
    useChartDrawings,
    type ChartDrawingsApi,
} from '../hooks/use-chart-drawings';
import {
    takeDrawingNotices,
    takeDrawingSaveErrorNotice,
    useDrawingNotices,
    useDrawingsSaveFailed,
} from '../lib/chart-drawings';
import { useQuote } from '../hooks/use-stream';
import {
    colorWithOpacity,
    DEF_BY_TYPE,
    duplicateInstance,
    instanceLabel,
    loadFavorites,
    loadInstances,
    newInstance,
    outputStyle,
    saveFavorites,
    saveInstances,
    type IndicatorInstance,
} from '../lib/indicator-defs';
import { IndicatorInstanceContext } from '../lib/indicator-instance-context';
import { addMALines, type MALinePreset } from '../lib/ma-presets';
import { requiredMABars, type HistoryPaging } from '../lib/ma-history';
import { useMAHistoryBackfill } from '../hooks/use-ma-history-backfill';
import { MAHistoryNotice } from './ma-history-notice';
import {
    daySessionLabel,
    hasNightSession,
    isDaySessionLabel,
    isDaySessionTick,
    parseChartSessionMode,
    type ChartSessionMode,
    supportsSessionSplit,
    type SessionContractLike,
} from '../lib/intraday-session';
import {
    IndicatorDialog,
    IndicatorSettingsModal,
} from './indicator-dialog';
// side-effect import順序：custom-indicators 在 module 載入時就把已存的
// 自訂指標註冊進 DEF_BY_TYPE，loadInstances() 的型別過濾才不會把它們丟掉
import { subscribeCustoms } from '../lib/custom-indicators';
import type { IndicatorPoint } from '../lib/indicators';
import { setHoverPickedPrice, setPickedPrice } from '../lib/price-sync';
import { cancelOrder, updateOrderPrice } from '../lib/shioaji';
import { canUpdateOrderPrice } from '../lib/odd-lot';
import { resetEscCancelArm } from '../lib/esc-cancel-arm';
import { activeCustom, baseMode, getChartColors, useThemeSettings, themeKey as themeKeyOf } from '../lib/theme-store';
import { chartGridOptions, nextChartGridStyle, setChartGridStyle, useChartGridStyle } from '../lib/chart-grid-prefs';
import { THEME_PALETTES } from '../lib/theme-palette';
import { buildChartAnalysisPayload, captureChartScreenshot } from '../lib/chart-ai-snapshot';
import type { ChartAiFibProposal } from '../lib/chart-ai';
import { AI_FIB_NAME_PREFIX } from '../lib/chart-drawing-fib';
import {
    registerChartAiSource,
    type ChartAiCaptureResult,
} from '../lib/chart-ai-registry';
import type { ChartAiCaptureOptions } from './chart-ai-dialog';
import {
    bandColors,
    bandRangeIn,
    PriceBandPrimitive,
    type PriceBandPoint,
} from '../lib/price-band';
import { notify, placeQuickOrder } from '../lib/trade';
import { captureServerMode } from '../lib/server-info-store';
import { creditEnquireCond, creditSideBlocks, creditStatus, prepareCreditOrder, useCreditEnquire, type CreditCheck } from '../lib/credit-eligibility';
import { creditLabel } from '../lib/odd-lot';
import { octypeLabel, quickOrderNote } from '../lib/order-conditions';
import { ORDER_CONTEXT_CHANGED_MESSAGE, useOrderContext } from '../hooks/use-order-context';
import {
    chartModeHint,
    chartActionCredit,
    chartCreditTag,
    chartEffective,
    chartExitBlocked,
    chartPlaceOptions,
    chartTriggerFields,
    loadChartOrderDefault,
    normalizeChartOrder,
    saveChartOrderDefault,
    warrantChartOrder,
    type ChartOrderMarket,
    type ChartOrderPanelState,
    type ChartOrderSettings,
} from '../lib/chart-order-settings';
import { ensureAccounts, useAccounts } from '../lib/account-store';
import { loadOrderLotPreference, saveOrderLotPreference, QUICK_ORDER_LOTS } from '../lib/order-lot-preference';
import { accountMatches, resolveFlashAccount } from '../lib/flash-account';
import { flashAccountLabels } from '../lib/flash-display';
import { usePrivacyMode } from '../lib/privacy';
import { getRiskSettings, setRiskSettings, subscribeRiskSettings } from '../lib/risk';
import type { Account } from '../lib/types/portfolio';
import { ChartOrderButton, type ChartOrderAccountView } from './chart-order-popover';
import { isCancelUnconfirmed } from '../lib/cancel-verification';
import { cancellationSummary } from '../lib/trade-mutations';
import {
    addTrigger,
    removeTrigger,
    useTriggers,
} from '../lib/trigger-engine';
import { currentProtectionEnv } from '../lib/protection-env';
import type { ContractBase } from '../lib/types/contract';
import type { Candle } from '../lib/types/market';
import type { Trade } from '../lib/types/order';
import { remainingWorkingOrderQuantity } from '../lib/working-order-quantity';
import { fmtPrice } from '../lib/utils/format';
import {
    aggregate,
    candleBucket,
    calendarHistoryDays,
    dateStrOffset,
    kbarsToCandles,
    wallClockToUtc
} from '../lib/utils/kbars';
import { roundToTick, tickDecimals, tickSizeFor } from '../lib/utils/ticksize';
import { createOhlcStore } from '../lib/ohlc-legend';
import { HighLowLayer, type HighLowStyle } from '../lib/chart-highlow';
import type { ChartColors } from '../lib/theme-store';
import { OhlcLegend } from './ohlc-legend';
import { MaLegend } from './ma-legend';
import { indicatorPeers, moveIndicatorInCategory, reorderIndicatorCategory } from '../lib/indicator-order';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu';
import { ChartIntervalToolbar } from './chart-interval-toolbar';
import { maReadout, type MaDirection } from '../lib/ma-readout';
import * as styles from './candle-chart.css';
import { ChartDrawingOverlays, ChartDrawingTools, ChartObjectList } from './chart-drawing-tools';
import { toolDef } from '../lib/chart-drawings';
import { AsyncStatus } from './async-status';
import * as panel from './panel.css';
import { contractMarket, isWarrantContract } from '../lib/contract-market';
import { WARRANT_FLASH_TEXT, warrantMarketOrderBlock } from '../lib/warrant-rules';
import { orderStatusWithNumber } from '../lib/order-status-label';

const TIMEFRAMES: Record<ChartInterval, { minutes: number; days: number }> = {
    '1m': { minutes: 1, days: 3 },
    '2m': { minutes: 2, days: 5 },
    '3m': { minutes: 3, days: 7 },
    '5m': { minutes: 5, days: 10 },
    '10m': { minutes: 10, days: 15 },
    '15m': { minutes: 15, days: 20 },
    '20m': { minutes: 20, days: 25 },
    '30m': { minutes: 30, days: 30 },
    '45m': { minutes: 45, days: 45 },
    '60m': { minutes: 60, days: 60 },
    '90m': { minutes: 90, days: 90 },
    '120m': { minutes: 120, days: 120 },
    '4h': { minutes: 240, days: 180 },
    '1D': { minutes: 1440, days: 240 },
    '1W': { minutes: 10080, days: 240 },
    '1M': { minutes: 43200, days: 240 },
};
const INDICATOR_TIMEFRAMES = CHART_INTERVALS.map(label => ({ label, minutes: TIMEFRAMES[label].minutes }));

// 圖表一次只在一種模式：交易模式（頂端工具列武裝）或畫圖／瀏覽模式
// （左側工具列）。'observe' 不是頂端的按鈕，而是「沒有武裝交易工具」的
// 中性狀態 — 中性時圖表就歸左側工具列管。
type TradeMode = 'observe' | 'buy' | 'sell' | 'stop' | 'take' | 'alert';

const TRADE_MODES: { key: TradeMode; label: string }[] = [
    { key: 'buy', label: '點價買' },
    { key: 'sell', label: '點價賣' },
    { key: 'stop', label: '停損' },
    { key: 'take', label: '停利' },
    { key: 'alert', label: '警示' },
];

// keep paging until this floor — one page per fetch, spans widen with tf
const MAX_HISTORY_DAYS = 1095; // ~3 years

export type { ChartSessionMode };

export function CandleChart({
    panelId,
    contract,
    trades = [],
    onOrdersChanged,
    sessionMode: sessionModeProp,
    onSessionModeChange,
    interval: intervalProp,
    onIntervalChange,
    orderSettings: orderSettingsProp,
    onOrderSettingsChange,
    showOhlc: showOhlcProp,
    onShowOhlcChange,
    showHighLow: showHighLowProp,
    onShowHighLowChange,
}: {
    panelId?: string;
    contract: ContractBase;
    trades?: Trade[];
    onOrdersChanged?: () => void;
    // 全盤 / 僅日盤。有 onSessionModeChange（主視窗 block）時是受控值
    // — 缺省 = 全盤，換版面沒帶欄位就回全盤；沒有時（彈出視窗）只當
    // 初始值，之後用元件內 state
    sessionMode?: ChartSessionMode;
    onSessionModeChange?: (mode: ChartSessionMode) => void;
    // K 線週期（#331）：有 onIntervalChange（主視窗 block）時是受控值、跟版面
    // 一起存 — 缺省 = 5m；沒有時（彈出視窗）只當初始值
    interval?: ChartInterval;
    onIntervalChange?: (interval: ChartInterval) => void;
    // 圖表下單設定（#204）：有 onOrderSettingsChange（主視窗 block）時跟版面
    // 一起存；沒有時（彈出視窗）只在元件內
    orderSettings?: ChartOrderPanelState;
    onOrderSettingsChange?: (next: ChartOrderPanelState) => void;
    // K 棒讀值列（開高低收，#240）：有 onShowOhlcChange（主視窗 block）時
    // 跟版面一起存；沒有時（彈出視窗）只在元件內。缺省 = 顯示
    showOhlc?: boolean;
    onShowOhlcChange?: (show: boolean) => void;
    // 可見範圍最高／最低標記（#240）：存法同 K 棒讀值。缺省 = 顯示
    showHighLow?: boolean;
    onShowHighLowChange?: (show: boolean) => void;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<IChartApi | null>(null);
    const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
    const storedInterval = isChartInterval(intervalProp) ? intervalProp : DEFAULT_CHART_INTERVAL;
    const [localInterval, setLocalInterval] = useState(storedInterval);
    const interval = onIntervalChange ? storedInterval : localInterval;
    const tf = TIMEFRAMES[interval];
    const pickTimeframe = (label: ChartInterval) => {
        setLocalInterval(label);
        onIntervalChange?.(label);
    };
    // 僅日盤：aggregate 前濾掉夜盤 1 分 K、live 夜盤 tick 不入圖，指標
    // 也就只吃日盤 K 棒。只開給日盤 08:45–13:45 的期/選，其他商品一律全盤
    // 存檔值只認 all|day，其餘退回全盤
    const propMode = parseChartSessionMode(sessionModeProp);
    const [localSessionMode, setLocalSessionMode] =
        useState<ChartSessionMode>(propMode ?? 'all');
    const canDayOnly = supportsSessionSplit(contract as SessionContractLike);
    // 長日盤期選不適用一般期貨的 13:45 收盤，沿用整點分桶。
    const sessionType = canDayOnly || !hasNightSession(contract.security_type) ? contract.security_type : undefined;
    const dayOnly =
        canDayOnly &&
        (onSessionModeChange ? (propMode ?? 'all') : localSessionMode) ===
            'day';
    const pickSessionMode = (m: ChartSessionMode) => {
        setLocalSessionMode(m);
        onSessionModeChange?.(m);
    };
    const [localShowOhlc, setLocalShowOhlc] = useState(showOhlcProp ?? true);
    const showOhlc = onShowOhlcChange ? showOhlcProp !== false : localShowOhlc;
    const toggleOhlc = () => {
        setLocalShowOhlc(!showOhlc);
        onShowOhlcChange?.(!showOhlc);
    };
    const [localShowHighLow, setLocalShowHighLow] = useState(showHighLowProp ?? true);
    const showHighLow = onShowHighLowChange ? showHighLowProp !== false : localShowHighLow;
    const toggleHighLow = () => {
        setLocalShowHighLow(!showHighLow);
        onShowHighLowChange?.(!showHighLow);
    };
    // A view choice, like a manual price-axis zoom: keep it local to this chart.
    // Far-away overlays stay outside the candle-focused view until requested.
    const [includeIndicatorsInScale, setIncludeIndicatorsInScale] = useState(false);
    const toggleIndicatorScale = () => {
        setIncludeIndicatorsInScale(value => !value);
        candleSeriesRef.current?.priceScale().applyOptions({ autoScale: true });
    };
    const highLowRef = useRef<HighLowLayer | null>(null);
    // 讀值列自己訂閱這個 store：讀值變動只重繪讀值列
    const ohlcStore = useMemo(createOhlcStore, []);
    const [hostWidth, setHostWidth] = useState(0);
    const [empty, setEmpty] = useState(false);
    const [loading, setLoading] = useState(false);
    const [historyError, setHistoryError] = useState(false);
    // 歷史斷層自癒（issue #18）：開盤前抓的歷史可能缺少上游尚未發布的
    // 跨午夜夜盤段，live 進來出現大斷層時補抓一次
    const [historySeq, setHistorySeq] = useState(0);
    const [maHistoryGeneration, setMAHistoryGeneration] = useState(0);
    const refreshHistory = () => {
        setMAHistoryGeneration(value => value + 1);
        setHistorySeq(nextChartHistoryRevision());
    };
    const gapReloadAtRef = useRef(0);
    const gapRevisionRef = useRef<number | null>(null);
    // 覆蓋率自癒（issue #18 二報）：live 斷層觸發的那次補抓常常太早
    // （上游還沒發布），live bar 一堆積洞就變「內部洞」再也偵測不到 —
    // 載入後直接驗覆蓋率，有缺口就退避排程重抓直到上游補齊（封頂）
    // ticks must NOT touch the series until history for the current
    // (symbol, timeframe) is in place — updating a freshly-switched series
    // with a bucket older than its last point makes lightweight-charts
    // throw inside the effect, which unmounts the whole app (issue #1)
    const loadedKeyRef = useRef('');
    // 圖上目前畫的是哪一組（商品|週期|僅日盤）— 換組時同步清圖
    const drawnRef = useRef({ source: '', minutes: 0 });
    // A second switch can happen while a cold fetch has cleared the series.
    const pendingViewRef = useRef<{
        span: number;
        padding: number;
        rightTime: number | null;
        prices: { from: number; to: number } | null;
    } | null>(null);
    const quote = useQuote(contract.code);
    const marketSession = useMarketSessionVersion(contract.code);
    const themeSettings = useThemeSettings();
    // 只取這個布林：別的風控欄位變動時不必重繪整張圖
    const orderLineLock = useSyncExternalStore(subscribeRiskSettings, () => getRiskSettings().orderLineLock);
    // 平台只判斷一次（每筆報價都會重繪）
    const [orderLockShortcut] = useState(() => (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent) ? '⌘L' : 'Ctrl+L'));
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.repeat) return;
            if (!orderLockKeyOf(e)) return;
            if (isTypingTarget(e.target)) return;
            // 範圍含頂端工具列（鎖定鈕本身有焦點時也要能用快捷鍵）
            if (!chartHasFocus(hostRef.current?.closest?.(`.${styles.wrap}`) ?? hostRef.current?.parentElement ?? hostRef.current)) return;
            e.preventDefault();
            setRiskSettings({ orderLineLock: !getRiskSettings().orderLineLock });
        };
        // 與畫圖快捷鍵相同：capture 先於工具列的 stopPropagation 處理按鍵。
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);
    const colors = getChartColors(themeSettings);
    const themeKey = themeKeyOf(themeSettings);
    const gridStyle = useChartGridStyle();
    const gridStyleRef = useRef(gridStyle);
    gridStyleRef.current = gridStyle;
    const [mode, setMode] = useState<TradeMode>('observe');
    // 圖表下單設定（#204）：每張圖自己一組（每市場一份），缺省取「設為預設」
    const orderMarket: ChartOrderMarket | null = contractMarket(contract.security_type);
    const warrant = isWarrantContract(contract);
    // 外國標的權證：K 線圖停損／停利觸發後是市價，交易所不收 → 按鈕停用並寫原因
    const warrantExitBlock = warrantMarketOrderBlock(contract) ? WARRANT_FLASH_TEXT.chartForeign : null;
    const [localOrder, setLocalOrder] = useState<ChartOrderPanelState>(() => orderSettingsProp ?? {});
    const panelOrder = onOrderSettingsChange ? (orderSettingsProp ?? {}) : localOrder;
    // 沒有自訂過的市場用「設為預設」的值 — 圖表建立時就對股票與期貨兩種
    // 市場各取一份快照，之後別的圖按「設為預設」不會改到這張圖（包括它之後
    // 才切到的市場）；這張圖自己的「設為預設」才更新快照（#204）
    const defaultSnapshot = useRef<Record<ChartOrderMarket, ChartOrderSettings> | null>(null);
    defaultSnapshot.current ??= { S: loadChartOrderDefault('S'), F: loadChartOrderDefault('F') };
    const defaultFor = (m: ChartOrderMarket) => defaultSnapshot.current![m];
    const savedOrder = panelOrder[orderMarket ?? 'S'];
    const marketSettings: ChartOrderSettings = useMemo(() => {
        const m = orderMarket ?? 'S';
        return savedOrder ? normalizeChartOrder(savedOrder, m) : defaultFor(m);
        // defaultFor reads a per-chart snapshot, stable for the chart's lifetime
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [savedOrder, orderMarket]);
    const lotPreferences = useRef(new Map<string, ChartOrderSettings['lot']>());
    const stockSettingsFor = (initial: boolean, previous?: ChartOrderSettings) => {
        const lot = lotPreferences.current.get(contract.code) ?? loadOrderLotPreference(
            'chart', contract, QUICK_ORDER_LOTS, initial ? marketSettings.lot : defaultFor('S').lot,
        );
        // 換商品不沿用上一檔的單位；股數不能成為張數，零股換檔也歸 1。
        const reset = lot !== marketSettings.lot || (previous && (previous.lot !== lot || previous.lot === 'IntradayOdd'));
        return normalizeChartOrder({ ...marketSettings, lot, ...(reset ? { qty: 1 } : {}) }, 'S');
    };
    const [stockOrder, setStockOrder] = useState(() => ({
        code: contract.code, source: savedOrder,
        settings: orderMarket === 'S' ? stockSettingsFor(true) : marketSettings,
    }));
    // 在 render 中先套用新商品，確保行情訂閱與送單 ref 不會短暫使用舊單位。
    if (orderMarket === 'S' && stockOrder.code !== contract.code) {
        setStockOrder({ code: contract.code, source: savedOrder, settings: stockSettingsFor(false, stockOrder.settings) });
    } else if (orderMarket === 'S' && stockOrder.source !== savedOrder) {
        // 父元件更新帳戶／委託或重建設定物件時，仍以本商品單位解讀數量。
        const previousSource = normalizeChartOrder(stockOrder.source ?? defaultFor('S'), 'S');
        const lot = stockOrder.settings.lot;
        const qty = marketSettings.lot !== lot ? 1
            : marketSettings.qty === previousSource.qty ? stockOrder.settings.qty : marketSettings.qty;
        setStockOrder({ ...stockOrder, source: savedOrder, settings: normalizeChartOrder({ ...marketSettings, lot, qty }, 'S') });
    }
    const orderSettings = orderMarket === 'S'
        ? (warrant ? warrantChartOrder(stockOrder.settings) : stockOrder.settings)
        : marketSettings;
    const setOrderSettings = (next: ChartOrderSettings) => {
        if (!orderMarket) return;
        const settings = normalizeChartOrder({ ...next, ...(next.lot !== orderSettings.lot ? { qty: 1 } : {}) }, orderMarket);
        if (orderMarket === 'S') {
            lotPreferences.current.set(contract.code, settings.lot);
            saveOrderLotPreference('chart', contract, settings.lot);
            setStockOrder({ code: contract.code, source: savedOrder, settings });
        }
        const value = { ...panelOrder, [orderMarket]: settings };
        if (onOrderSettingsChange) onOrderSettingsChange(value);
        else setLocalOrder(value);
    };
    const orderSettingsRef = useRef(orderSettings);
    orderSettingsRef.current = orderSettings;
    // 點下去實際套用的條件（零股只用 ROD＋現股；設定保留，切回整股恢復）
    const orderEff = chartEffective(orderSettings, orderMarket ?? 'S');
    const creditApplies = orderMarket === 'S' && orderSettings.lot === 'Common';
    // 可否融資券：與閃電共用（只在融資／融券時查，當日快取；確定是 0 才擋，查詢失敗不擋）
    const creditCond = creditApplies ? creditEnquireCond(orderEff.credit) : null;
    const creditEnquiry = useCreditEnquire(contract, creditCond !== null);
    const creditCheck: CreditCheck = creditCond === null ? 'ok'
        : creditEnquiry.loading ? 'loading' : creditEnquiry.failed ? 'unknown' : creditStatus(creditEnquiry.row, creditCond);
    const creditSides = creditSideBlocks(contract as { code: string; day_trade?: string }, orderEff.credit, creditCheck);
    const exitBlocked = orderMarket ? chartExitBlocked(orderSettings, orderMarket) : null;
    const creditTagText = chartCreditTag(orderEff.credit);
    // 設定面板信用列下的一句話（同閃電的提示）
    const creditStatusNote: { text: string; bad: boolean } | undefined = !creditApplies || !creditTagText ? undefined
        : creditSides.creditBlocked || creditSides.dayTradeBlocked ? { text: (creditSides.creditBlocked ?? creditSides.dayTradeBlocked)!, bad: true }
            : creditCheck === 'unknown' ? { text: '無法確認可否融資券（不擋單，由券商端決定）', bad: false }
                : creditCheck === 'loading' ? { text: '確認可否融資券中…', bad: false }
                    : creditSides.sellOnly ? { text: `${creditTagText}：只能點價賣（${creditTagText}賣出）；點價買停用`, bad: false }
                        : undefined;
    // 送單時的固定規則（融券不能買、不可當沖）；可否融資券在點擊時重新查詢
    const creditRuleRef = useRef(creditSides.rule);
    creditRuleRef.current = creditSides.rule;
    // 委託條件的鍵：換信用、當沖、效期、倉別、單位任何一項都算換條件
    const conditionKey = `${orderSettings.lot}:${orderEff.credit.cond}:${orderEff.credit.daytradeShort ? 'dt' : ''}:${orderEff.orderType}:${orderEff.octype ?? ''}`;
    // 確認視窗開著時條件改變（換回來也一樣）：那筆不送（同閃電）
    const captureContext = useOrderContext(contract, conditionKey);
    // 帳號：沒固定就跟隨主畫面；固定的帳號不可用時絕不改用別的帳號
    const accountState = useAccounts();
    const privacy = usePrivacyMode();
    useEffect(ensureAccounts, []);
    const orderAccountView: ChartOrderAccountView = useMemo(() => {
        const m = orderMarket ?? 'S';
        const eligible = accountState.accounts.filter(a => canTrade(a) && a.account_type === m);
        const global = m === 'S' ? accountState.selectedStock : accountState.selectedFutures;
        const resolved = resolveFlashAccount(accountState.accounts, m, orderSettings.accountKey, global, true);
        const labels = flashAccountLabels(eligible, privacy);
        return { eligible, active: resolved.account, following: resolved.following, missing: resolved.missing, ...labels };
    }, [accountState, orderMarket, orderSettings.accountKey, privacy]);
    const orderAccountRef = useRef(orderAccountView);
    orderAccountRef.current = orderAccountView;
    // 點價買賣（一次性）：條件取點下去當下的設定；信用檢查、確認後重查、送出前
    // 檢查都沿用閃電的共用函式（credit-eligibility／placeQuickOrder）
    const sendPointOrder = async (
        c: ContractBase, action: 'Buy' | 'Sell', price: number, settings: ChartOrderSettings, market: ChartOrderMarket,
        account: Account, isAccountCurrent: () => boolean,
    ) => {
        const isContextCurrent = captureContext();
        const qty = settings.qty;
        const odd = market === 'S' && settings.lot === 'IntradayOdd';
        const eff = chartEffective(settings, market);
        const creditOn = market === 'S' && !odd;
        const label = creditOn ? chartActionCredit(eff.credit, action) : '';
        try {
            // 不能用的一邊不送（不會改成現股）
            const ruleBlock = creditOn ? creditRuleRef.current[action] : null;
            if (ruleBlock) throw new Error(ruleBlock);
            // 伺服器模式在點下去的當下（任何等待之前）就固定
            const serverMode = captureServerMode();
            const gate = creditOn ? await prepareCreditOrder(c, action, eff.credit) : null;
            if (gate?.afterConfirm && !isContextCurrent()) throw new Error(ORDER_CONTEXT_CHANGED_MESSAGE);
            const trade = await placeQuickOrder(c, action, price, qty, {
                ...chartPlaceOptions(settings, market), account, isAccountCurrent, serverMode,
                ...(gate?.afterConfirm ? { afterConfirm: gate.afterConfirm } : {}),
                beforeSend: () => {
                    if (!isContextCurrent()) throw new Error(ORDER_CONTEXT_CHANGED_MESSAGE);
                    gate?.check();
                    // 確認期間合約更新（例如變成不可當沖）：照目前的規則再看一次
                    const nowBlocked = creditOn ? creditRuleRef.current[action] : null;
                    if (nowBlocked) throw new Error(nowBlocked);
                    if (!isAccountCurrent()) throw new Error('帳戶已變更，已停止後續下單');
                },
            });
            const conditions = quickOrderNote({ market: false, futures: market === 'F', orderType: eff.orderType, octype: eff.octype });
            notify({
                kind: 'ok',
                title: `📈 圖表${label}${action === 'Buy' ? '買進' : '賣出'}已送出`,
                body: `${c.code} ${qty}${odd ? ' 股（零股）' : ''} @ ${fmtPrice(price)}${conditions ? ` · ${conditions}` : ''}（${orderStatusWithNumber(trade)}）`,
            });
        } catch (e) {
            reportOrderError('圖表下單', e, notify);
        }
    };
    const sendPointOrderRef = useRef(sendPointOrder);
    sendPointOrderRef.current = sendPointOrder;
    // 組合商品（合成合約）只能用組合單下單 — 圖上禁用交易模式
    const isCombo = Boolean((contract as { combo?: unknown }).combo);
    // 在點價/停損/停利模式中切到組合商品 → 強制回觀察，殘留的交易
    // 模式不能對組合圖繼續吃點擊
    useEffect(() => {
        if (isCombo && mode !== 'observe' && mode !== 'alert') {
            setMode('observe');
        }
    }, [isCombo, mode]);
    const [legacyInstances, setInstances] =
        useState<IndicatorInstance[]>(loadInstances);
    const service = useContext(IndicatorInstanceContext);
    const panelService = panelId ? service : null;
    const panelState = useSyncExternalStore(
        panelService?.subscribe ?? (() => () => {}),
        () => panelService && panelId ? panelService.snapshot(panelId) : null,
    );
    useEffect(() => panelService && panelId ? panelService.registerPanel(panelId) : undefined, [panelService, panelId]);
    const savedInstances = panelState?.instances ?? legacyInstances;
    const maRequired = requiredMABars(savedInstances, tf.minutes);
    const maRequiredRef = useRef(maRequired);
    maRequiredRef.current = maRequired;
    const [settingsDraft, setSettingsDraft] = useState<IndicatorInstance | null>(null);
    const settingsRevisionRef = useRef('');
    const settingsNewRef = useRef(false);
    const instances = settingsDraft
        ? savedInstances.some(i => i.id === settingsDraft.id)
            ? savedInstances.map(i => i.id === settingsDraft.id ? settingsDraft : i)
            : [...savedInstances, settingsDraft]
        : savedInstances;
    const [pickerOpen, setPickerOpen] = useState(false);
    const [settingsFor, setSettingsFor] = useState<string | null>(null);
    // legend live values: instId -> per-output {label,text,color}
    const [legendValues, setLegendValues] = useState<
        Record<string, { label: string; text: string; color: string; direction?: MaDirection }[]>
    >({});
    const legendMetaRef = useRef(
        new Map<
            string,
            {
                label: string;
                color: string;
                series: ISeriesApi<'Line' | 'Histogram'>;
                last?: number;
                precision?: number;
                points?: readonly IndicatorPoint[];
                showDirection?: boolean;
                volume?: boolean;
            }[]
        >(),
    );
    const legendRafRef = useRef(false);
    // 同一個 frame 內多次 crosshair 事件只處理最後一次（游標停下時讀值
    // 對準游標最後所在的 K 棒）
    const crosshairParamRef = useRef<MouseEventParams | null>(null);
    // Sub-pane assignment and user-resized proportions survive series rebuilds.
    const paneAssignRef = useRef(new Map<string, number>());
    // stretch factor 是比例值 — 用它保存/還原上下圖比例才不會像 px
    // 高度那樣每次重建累積捨入漂移；'__main' 鍵保存主圖那份
    const paneStretchRef = useRef(new Map<string, number>());
    // 副圖 legend 定位：instId -> pane 在 chartHost 內的 top offset px
    const [paneLayouts, setPaneLayouts] = useState<Record<string, { top: number; height: number; axisWidth: number }>>({});
    const paneInfoHeight = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 44 : 28;
    const paneRoRef = useRef<ResizeObserver | null>(null);
    const [dataVersion, setDataVersion] = useState(0);
    const barsRef = useRef<Candle[]>([]);
    const historyRef = useRef({ key: '', cache: new Map<number, MinuteHistory>() });
    const liveQuote = quote?.tick ?? quote?.index;
    const appliedQuoteRef = useRef<typeof liveQuote>(undefined);
    const loadMoreRef = useRef<(() => boolean) | null>(null);
    const [historyPaging, setHistoryPaging] = useState<HistoryPaging>({ busy: false, error: false, exhausted: false });
    const indSeriesRef = useRef<ISeriesApi<'Line' | 'Histogram'>[]>([]);
    const triggers = useTriggers().filter((t) => t.code === contract.code);
    const workingOrders = useMemo(
        () =>
            trades.filter(
                (t) =>
                    (t.contract.code === contract.code ||
                        (contract.target_code &&
                            t.contract.code === contract.target_code)) &&
                    remainingWorkingOrderQuantity(t) > 0,
            ),
        [trades, contract],
    );
    const workingOrdersRef = useRef(workingOrders);
    workingOrdersRef.current = workingOrders;
    const orderLinesRef = useRef(new Map<string, IPriceLine>());
    const onOrdersChangedRef = useRef(onOrdersChanged);
    onOrdersChangedRef.current = onOrdersChanged;

    // refs so the chart click handler always sees current values
    const modeRef = useRef(mode);
    modeRef.current = mode;
    const armedDrawingSequenceRef = useRef<number | null>(null);
    // 武裝時的商品與委託條件：任何一項改變（含外部改變，例如切換版面）就在
    // 同一次 render 解除點價／停損停利，不等 effect（同閃電）
    const tradeKey = `${contract.security_type}:${contract.code}:${conditionKey}`;
    const armedTradeKeyRef = useRef(tradeKey);
    const setTradeMode = (next: TradeMode) => {
        modeRef.current = next;
        armedTradeKeyRef.current = tradeKey;
        armedDrawingSequenceRef.current = next === 'observe' ? null : drawingsRef.current?.interactionSequence() ?? null;
        setMode(next);
    };
    if (mode !== 'observe' && mode !== 'alert' && armedTradeKeyRef.current !== tradeKey) {
        modeRef.current = 'observe';
        armedDrawingSequenceRef.current = null;
        setMode('observe');
    }
    // 這次 render 的模式（解除的那次 render 不再顯示提示）
    const shownMode: TradeMode = mode !== 'observe' && mode !== 'alert' && armedTradeKeyRef.current !== tradeKey ? 'observe' : mode;
    const contractRef = useRef(contract);
    contractRef.current = contract;
    const lastPriceRef = useRef<number | null>(null);
    // 零股停損停利：觸價引擎看零股成交價，建立時判斷在現價上方／下方也必須
    // 用零股成交價（#204），否則兩市場價格分處觸發價兩側時方向會判反
    const oddChartQuote = useQuote(
        orderMarket === 'S' && orderSettings.lot === 'IntradayOdd' ? contract.code : null,
        { oddLot: true },
    );
    const oddLastRef = useRef<number | null>(null);
    oddLastRef.current = oddChartQuote?.tick && Number(oddChartQuote.tick.close) > 0 ? Number(oddChartQuote.tick.close) : null;

    // legend readout — crosshair position when hovering, latest bar otherwise
    const fmtLegendVal = (v: number, precision?: number) =>
        precision !== undefined
            ? v.toFixed(precision)
            : Math.abs(v) >= 10000
              ? v.toLocaleString('en-US', { maximumFractionDigits: 0 })
              : Math.abs(v) >= 100
                ? v.toFixed(1)
                : v.toFixed(2);
    const updateLegend = (param?: MouseEventParams) => {
        const out: Record<
            string,
            { label: string; text: string; color: string; direction?: MaDirection }[]
        > = {};
        legendMetaRef.current.forEach((metas, instId) => {
            out[instId] = metas.map((m) => {
                const readout = m.points ? maReadout(m.points, typeof param?.time === 'number' ? param.time : undefined) : null;
                let v = readout ? readout.value : m.last;
                const d = param?.seriesData?.get(m.series) as
                    | { value?: number }
                    | undefined;
                if (!readout && d && typeof d.value === 'number') v = d.value;
                return {
                    label: m.label,
                    text:
                        v === undefined
                            ? '—'
                            : m.volume ? v.toLocaleString('en-US', { minimumFractionDigits: m.precision ?? 0, maximumFractionDigits: m.precision ?? 0 }) : fmtLegendVal(v, m.precision),
                    color: m.color,
                    direction: m.showDirection ? readout?.direction : undefined,
                };
            });
        });
        // 沒有指標時游標移動不必重繪整張圖表元件
        setLegendValues((prev) =>
            legendMetaRef.current.size === 0 && Object.keys(prev).length === 0
                ? prev
                : out,
        );
    };
    const updateLegendRef = useRef(updateLegend);
    updateLegendRef.current = updateLegend;

    // chart lifecycle
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        const c = getChartColors(themeSettingsRef.current);
        const chart = createChart(host, {
            layout: {
                background: { type: ColorType.Solid, color: 'transparent' },
                textColor: c.text,
                fontFamily: "'JetBrains Mono', monospace",
                fontSize: 10,
                attributionLogo: false,
                panes: { enableResize: true, separatorColor: c.border, separatorHoverColor: c.refLine },
            },
            grid: chartGridOptions(gridStyleRef.current, c.grid),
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
            rightPriceScale: { borderColor: c.border },
            timeScale: {
                borderColor: c.border,
                timeVisible: true,
                secondsVisible: false,
            },
            autoSize: true,
        });
        const candles = chart.addSeries(CandlestickSeries, {
            upColor: c.up,
            downColor: c.down,
            borderUpColor: c.up,
            borderDownColor: c.down,
            wickUpColor: c.up,
            wickDownColor: c.down,
        });
        chartRef.current = chart;
        candleSeriesRef.current = candles;
        // 可見範圍最高／最低標記（#240）：樣式與顯示由下方 effect 套用
        const highLow = new HighLowLayer({ ...highLowColors(c), visible: false, format: (p) => String(p) });
        candles.attachPrimitive(highLow);
        highLowRef.current = highLow;

        chart.subscribeClick((param) => {
            // 第二道防線：畫圖選取／草稿／拖曳／文字／量測均不能進入下單路徑。
            if (drawingsRef.current?.drawingBusy()) return;
            const m = modeRef.current;
            // 武裝以後只要發生畫圖互動，這次授權就失效；即使 mode 的更新
            // 尚未 render 或某入口未清模式，也不得進入 placeQuickOrder。
            if (m !== 'observe' && (armedDrawingSequenceRef.current === null ||
                armedDrawingSequenceRef.current !== drawingsRef.current?.interactionSequence())) return;
            if (!param.point || (param.paneIndex !== undefined && param.paneIndex !== 0)) return;
            const raw = candles.coordinateToPrice(param.point.y);
            if (raw === null) return;
            const c = contractRef.current;
            const price = roundToTick(c, Number(raw));
            if (m === 'observe') {
                setPickedPrice(c.code, price); // sync to order tickets
                return;
            }
            const market: ChartOrderMarket = contractMarket(c.security_type) ?? 'F';
            const settings = orderSettingsRef.current;
            const qty = settings.qty;
            const last = lastPriceRef.current;
            const oddLast = oddLastRef.current;
            const odd = market === 'S' && settings.lot === 'IntradayOdd';
            const view = orderAccountRef.current;
            const account: Account | undefined = view.active;
            modeRef.current = 'observe';
            armedDrawingSequenceRef.current = null;
            setMode('observe'); // one-shot
            if (m !== 'alert' && (view.missing || !account)) {
                notify({ kind: 'err', title: '圖表下單未送出', body: view.missing ? '圖表設定的固定帳號已不可用，請在下單設定重新選擇' : '沒有可用的下單帳號' });
                return;
            }
            // a pinned account must still be this chart's account when the
            // (optional) confirmation returns
            const isAccountCurrent = () => accountMatches(orderAccountRef.current.active, account);
            if (m === 'buy' || m === 'sell') {
                void sendPointOrderRef.current(c, m === 'buy' ? 'Buy' : 'Sell', price, settings, market, account as Account, isAccountCurrent);
                return;
            }
            // stop / take triggers — direction inferred from click vs last
            // alerts stay on the round-lot price; odd-lot stops/takes decide
            // their side from the odd-lot trade price they will fire on
            const ref = m !== 'alert' && odd ? oddLast : last;
            if (ref === null) {
                notify({
                    kind: 'err',
                    title: '無法掛觸價單',
                    body: m !== 'alert' && odd ? '等待零股行情：尚未收到盤中零股成交價' : '尚未收到即時成交價',
                });
                return;
            }
            const below = price <= ref;
            if (m === 'alert') {
                addTrigger({
                    code: c.code,
                    condition: below ? 'below' : 'above',
                    price,
                    action: 'Sell', // unused for alerts
                    quantity: 0,
                    kind: 'alert',
                });
                return;
            }
            // 停損停利只送現股：信用條件生效時不建立（按鈕已停用，這裡再擋一次）；
            // 外國標的權證觸發後的市價不會被接受，同樣不建立
            const exitBlock = (warrantMarketOrderBlock(c) ? WARRANT_FLASH_TEXT.chartForeign : null) ?? chartExitBlocked(settings, market);
            if (exitBlock) {
                notify({ kind: 'err', title: '無法掛觸價單', body: exitBlock });
                return;
            }
            const fields = chartTriggerFields(settings, market);
            const fixed = view.following ? undefined : { account };
            if (m === 'stop') {
                addTrigger({
                    code: c.code,
                    condition: below ? 'below' : 'above',
                    price,
                    action: below ? 'Sell' : 'Buy',
                    quantity: qty,
                    kind: 'stop',
                    ...fields,
                }, c, fixed);
            } else {
                addTrigger({
                    code: c.code,
                    condition: below ? 'below' : 'above',
                    price,
                    action: below ? 'Buy' : 'Sell',
                    quantity: qty,
                    kind: 'take',
                    ...fields,
                }, c, fixed);
            }
        });

        chart.subscribeCrosshairMove((param) => {
            // legend value readout follows the crosshair（rAF-throttled）
            crosshairParamRef.current = param;
            if (!legendRafRef.current) {
                legendRafRef.current = true;
                requestAnimationFrame(() => {
                    legendRafRef.current = false;
                    const p = crosshairParamRef.current;
                    const hovering = p?.point ? p : undefined;
                    updateLegendRef.current(hovering);
                    // K 棒讀值：游標所在 K 棒；離開圖表／不在 K 棒上 → 最新一根
                    ohlcStore.hover(
                        hovering && typeof hovering.time === 'number'
                            ? hovering.time
                            : null,
                    );
                });
            }
            if (!param.point || (param.paneIndex !== undefined && param.paneIndex !== 0)) return;
            const raw = candles.coordinateToPrice(param.point.y);
            if (raw === null) return;
            const c = contractRef.current;
            // 游標移動帶價受設定控制（#58，預設關閉）；點擊帶價不受影響
            setHoverPickedPrice(c.code, roundToTick(c, Number(raw)));
        });

        // TradingView-style infinite history: panning near the left edge
        // pulls an older page of kbars (handler injected by the load effect)
        chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
            // While warming up a visible MA, its bounded runner owns paging.
            // setData can emit range changes without a user scrolling.
            if (range && range.from < 30 && maRequiredRef.current <= barsRef.current.length) loadMoreRef.current?.();
        });

        return () => {
            chart.remove();
            chartRef.current = null;
            candleSeriesRef.current = null;
            highLowRef.current = null;
        };
    }, []);

    // Keep close times as the shared key for trades, drawings and indicators.
    // On a 3m chart the first 08:45–08:48 candle is identified by its open.
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart) return;
        const opening = (time: number) => new Date((time - 3 * 60) * 1000).toISOString();
        chart.applyOptions({
            localization: {
                timeFormatter(time: Time) {
                    if (tf.minutes === 3 && typeof time === 'number') {
                        const start = opening(time);
                        return start.slice(0, 10) + ' ' + start.slice(11, 16);
                    }
                    const scale = chart.horzBehaviour();
                    return scale.formatHorzItem(scale.convertHorzItemToInternal(time));
                },
            },
            timeScale: {
                tickMarkFormatter(time: Time, type: TickMarkType) {
                    if (tf.minutes !== 3 || typeof time !== 'number') return null;
                    // The close at midnight still belongs to the previous day.
                    if (time % 86400 === 0 || type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds) {
                        return opening(time).slice(11, 16);
                    }
                    return null;
                },
            },
        });
    }, [tf.minutes]);

    // keep latest theme readable inside the chart-creation effect
    const themeSettingsRef = useRef(themeSettings);
    themeSettingsRef.current = themeSettings;

    // restyle chart on theme change
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart) return;
        chart.applyOptions({
            layout: { textColor: colors.text, panes: { separatorColor: colors.border, separatorHoverColor: colors.refLine } },
            grid: chartGridOptions(gridStyle, colors.grid),
            crosshair: {
                vertLine: {
                    color: colors.crosshair,
                    labelBackgroundColor: colors.labelBg,
                },
                horzLine: {
                    color: colors.crosshair,
                    labelBackgroundColor: colors.labelBg,
                },
            },
            rightPriceScale: { borderColor: colors.border },
            timeScale: { borderColor: colors.border },
        });
        candleSeriesRef.current?.applyOptions({
            upColor: colors.up,
            downColor: colors.down,
            borderUpColor: colors.up,
            borderDownColor: colors.down,
            wickUpColor: colors.up,
            wickDownColor: colors.down,
        });
    }, [themeKey, gridStyle]);

    // K 棒讀值：歷史載入／換商品／換週期後重算
    useEffect(() => {
        ohlcStore.bump();
    }, [dataVersion, ohlcStore]);

    // 圖表寬度 → 讀值列完整／縮短（窄面板不讓讀值擋住 K 棒）
    useEffect(() => {
        const host = hostRef.current;
        if (!host || typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver((entries) => {
            const w = Math.round(entries[0]?.contentRect.width ?? 0);
            setHostWidth((prev) => (prev === w ? prev : w));
        });
        ro.observe(host);
        return () => ro.disconnect();
    }, []);
    // 讀值小數位依跳動價位；指數沒有跳動價位，固定兩位（與價格軸一致）
    const ohlcDecimals = useMemo(
        () => (price: number) =>
            contract.security_type === 'IND'
                ? 2
                : tickDecimals(tickSizeFor(contract, price)),
        [contract],
    );

    // 最高／最低標記：顯示開關、主題配色、價格小數位（與 K 棒讀值一致）
    useEffect(() => {
        highLowRef.current?.setStyle({
            ...highLowColors(colors),
            visible: showHighLow,
            format: (price: number) => {
                const d = Math.max(0, Math.min(8, ohlcDecimals(price)));
                return price.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
            },
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showHighLow, themeKey, ohlcDecimals]);

    // load kbars on symbol/timeframe change; pages of older history are
    // pulled on demand by the visible-range subscription (loadMoreRef)
    useEffect(() => {
        let cancelled = false;
        const loadKey = `${contract.code}|${tf.minutes}|${dayOnly}|${marketSession}`;
        loadedKeyRef.current = ''; // freeze tick updates while loading
        const timeframe = historyTimeframe(contract.security_type, tf.minutes);
        const toRaw = (k: Parameters<typeof kbarsToCandles>[0]) => {
            const raw = kbarsToCandles(k);
            const resolution = k.timeframe ?? 1;
            if (resolution !== 1 && resolution !== timeframe) throw new Error('K 線週期不符');
            if (!dayOnly) return raw;
            // A closing print at 13:45 may sit in the bucket ending 14:00.
            return raw.filter(b => isDaySessionLabel(contract.security_type, b.time) ||
                isDaySessionLabel(contract.security_type, b.time - (resolution - 1) * 60));
        };
        const today = dateStrOffset(0);
        const source = JSON.stringify([getApiBase(), contract, dayOnly, marketSession, today]);
        const key = `${source}|${historySeq}`;
        const drawn = drawnRef.current;
        const sameSource = drawn.source === source;
        const sameView = sameSource && drawn.minutes === tf.minutes;
        if (!sameSource || drawn.minutes >= 1440 || tf.minutes >= 1440) {
            pendingViewRef.current = null;
        } else if (!sameView && barsRef.current.length) {
            const range = chartRef.current?.timeScale().getVisibleLogicalRange();
            const price = candleSeriesRef.current?.priceScale();
            if (range && range.to > range.from) {
                const bars = barsRef.current;
                const offset = range.to - (bars.length - 1);
                // Follow the newest bar with the same padding, or preserve
                // the time under the right edge when viewing older candles.
                pendingViewRef.current = {
                    span: range.to - range.from,
                    padding: Math.max(0, offset),
                    rightTime: offset >= 0 ? null : logicalToTime(bars.map(b => b.time), drawn.minutes * 60, range.to),
                    prices: price?.options().autoScale === false ? price.getVisibleRange() : null,
                };
            }
        }
        const viewport = pendingViewRef.current;
        // A shorter interval normally requests fewer days. Include the
        // user's historical anchor within the API's single-request limit.
        const anchorDays = viewport?.rightTime == null ? 0 :
            Math.min(365, Math.max(0, Math.ceil((wallClockToUtc(today) - viewport.rightTime) / 86400) + 1));
        const initialDays = calendarHistoryDays(Math.max(tf.days, anchorDays), tf.minutes);
        // A gap refresh is triggered by a real trade. Keep its source current
        // while REST catches up, but never carry it to another chart context.
        const repairing = gapRevisionRef.current === historySeq && sameView &&
            historyRef.current.key !== key;
        if (historyRef.current.key !== key) {
            const cache = repairing ? new Map(historyRef.current.cache) : new Map<number, MinuteHistory>();
            historyRef.current = { key, cache };
            if (!repairing) appliedQuoteRef.current = undefined;
        }
        const { cache } = historyRef.current;
        const previous = compatibleHistory(cache, initialDays, timeframe);
        const repairSource = repairing ? previous : undefined;
        if (repairSource) loadedKeyRef.current = loadKey;
        const cached = repairing ? undefined : previous;
        const previewDays = cached ? availableDays(cached, initialDays, tf.minutes) : -1;
        const reusable = cached !== undefined && previewDays >= anchorDays;
        let history: MinuteHistory = reusable ? cached : {
            resolution: timeframe, days: initialDays, raw: [],
            includePreviousNight: contract.security_type === 'FUT' && canDayOnly && !dayOnly,
        };
        loadMoreRef.current = null;
        // 週期可直接重算時一起換圖。換商品或交易時段則立即清掉舊資料，
        // 同組手動更新／斷層補抓保留原圖。
        if (!sameView) {
            drawnRef.current = { source, minutes: tf.minutes };
            crosshairParamRef.current = null;
            if (!reusable) {
                candleSeriesRef.current?.setData([]);
                barsRef.current = [];
                setDataVersion((v) => v + 1); // 指標跟著清
            }
            gapReloadAtRef.current = 0;
        }
        setEmpty(false);
        setLoading(!reusable);
        setHistoryError(false);
        setHistoryPaging({ busy: false, error: false, exhausted: false });
        const clearSeries = () => {
            // the series must never keep a stale timeframe's data — a later
            // tick bucketed for the new timeframe would be "older" than the
            // stale tail and crash the chart library
            candleSeriesRef.current?.setData([]);
            barsRef.current = [];
            setDataVersion((v) => v + 1);
            loadedKeyRef.current = loadKey; // live bars may build from here
        };
        const applyBars = (bars: Candle[]) => {
            candleSeriesRef.current?.setData(
                bars.map((b) => ({
                    time: b.time as UTCTimestamp,
                    open: b.open,
                    high: b.high,
                    low: b.low,
                    close: b.close,
                })),
            );
            barsRef.current = bars;
            setDataVersion((v) => v + 1);
        };

        // ---- older-history paging (TradingView-style infinite scroll) ----
        const maxDays = calendarHistoryDays(MAX_HISTORY_DAYS, tf.minutes);
        let oldestDay = reusable ? previewDays : initialDays;
        let fetching = false;
        let pageError = false;
        let pagingRevision = historySeq;
        let dryPages = 0; // consecutive empty pages → assume exhausted
        const loadMore = () => {
            if (fetching || cancelled) return false;
            if (loadedKeyRef.current !== loadKey) return false;
            if (dryPages >= 3 || oldestDay >= maxDays) return false;
            fetching = true;
            // MA warmup pauses via paging.error; a new user scroll can retry.
            // Failed history is cached, so the retry needs a fresh request key.
            if (pageError) pagingRevision = nextChartHistoryRevision();
            pageError = false;
            setHistoryPaging({ busy: true, error: false, exhausted: false });
            const targetDays = oldestDay < initialDays ? initialDays : oldestDay + tf.days;
            const from = Math.min(calendarHistoryDays(targetDays, tf.minutes), maxDays);
            const page = from <= history.days ? Promise.resolve(null) : fetchChartHistory(
                contract,
                dateStrOffset(from),
                dateStrOffset(history.days + 1),
                { timeoutMs: 30_000, revision: pagingRevision, timeframe },
            );
            page
                .then((k) => {
                    if (cancelled || loadedKeyRef.current !== loadKey) return;
                    const hadHiddenMinutes = oldestDay < history.days;
                    let added = false;
                    if (k) {
                        const page = toRaw(k);
                        const boundary = history.raw[0]?.time ?? Infinity;
                        added = (page[0]?.time ?? Infinity) < boundary;
                        history = prependPage(history, page, k.timeframe ?? 1, from);
                        cache.set(history.resolution, history);
                    }
                    oldestDay = from;
                    if (!added && !hadHiddenMinutes) {
                        dryPages += 1;
                        return;
                    }
                    dryPages = 0;
                    const bars = barsForWindow(history, oldestDay, tf.minutes, sessionType);
                    applyBars(bars);
                    setEmpty(!bars.length);
                    setHistoryError(false);
                })
                .catch(() => {
                    if (!cancelled) pageError = true;
                })
                .finally(() => {
                    fetching = false;
                    if (!cancelled) setHistoryPaging({ busy: false, error: pageError, exhausted: dryPages >= 3 || oldestDay >= maxDays });
                });
            return true;
        };

        let warmTimer: ReturnType<typeof setTimeout> | undefined;
        const showHistory = () => {
            const bars = barsForWindow(history, oldestDay, tf.minutes, sessionType);
            applyBars(bars);
            loadedKeyRef.current = loadKey;
            loadMoreRef.current = loadMore;
            if (!bars.length) {
                setEmpty(true);
                return;
            }
            // Only warm the short 1m window once the user settles on a
            // visible intraday chart. A click in flight shares this request.
            if (history.resolution > 1 && tf.minutes < 1440 && !cache.has(1)) {
                warmTimer = setTimeout(() => {
                    if (document.visibilityState !== 'visible' || !hostRef.current?.clientWidth ||
                        cache.has(1) || dateStrOffset(0) !== today) return;
                    const days = TIMEFRAMES['1m'].days;
                    void fetchChartHistory(contract, dateStrOffset(days), today, {
                        revision: historySeq, timeframe: 1, timeoutMs: 30_000, preload: true,
                    }).then(k => {
                        if (historyRef.current.cache !== cache || cache.has(1) || (k.timeframe ?? 1) !== 1) return;
                        const raw = toRaw(k);
                        if (raw.length) cache.set(1, { ...history, resolution: 1, days, raw });
                    }).catch(() => { /* optional, never affect the visible series */ });
                }, 650);
            }
            const timeScale = chartRef.current?.timeScale();
            const priceScale = candleSeriesRef.current?.priceScale();
            if (viewport) {
                pendingViewRef.current = null;
                const last = bars.length - 1;
                const to = viewport.rightTime == null ? last + viewport.padding :
                    Math.max(0, Math.min(last, timeToLogical(bars.map(b => b.time), tf.minutes * 60, viewport.rightTime)));
                timeScale?.setVisibleLogicalRange({ from: to - viewport.span, to });
                if (viewport.prices) priceScale?.setVisibleRange(viewport.prices);
            } else if (!sameView) {
                // Avoid an animation that can keep running into a later switch.
                timeScale?.scrollToPosition(0, false);
                priceScale?.applyOptions({ autoScale: true });
            }
        };
        if (reusable) {
            showHistory();
            // Extend only the missing prefix. Live trades continue to update
            // the same minute source while the older page is in flight.
            if (oldestDay < initialDays) loadMore();
        } else {
            fetchChartHistory(contract, dateStrOffset(initialDays), today, {
                revision: historySeq, timeframe,
                timeoutMs: 30_000,
            })
                .then((k) => {
                    if (cancelled || !candleSeriesRef.current) return;
                    history.raw = toRaw(k);
                    history.resolution = k.timeframe ?? 1;
                    if (repairSource) {
                        // A REST snapshot can still end at 05:00 after the
                        // 08:45 trade. Only append absent buckets, never add
                        // volume twice when the snapshot already includes one.
                        const end = history.raw.at(-1)?.time;
                        if (end === undefined) {
                            history = repairSource;
                            oldestDay = Math.min(initialDays, history.days);
                        } else if (history.resolution % repairSource.resolution === 0) {
                            const { raw } = repairSource;
                            let start = raw.length;
                            while (start && raw[start - 1]!.time > end) start--;
                            if (start < raw.length) {
                                const tail = aggregate(raw.slice(start), history.resolution);
                                history.raw = history.raw.concat(tail);
                            }
                        }
                        cache.clear();
                    }
                    cache.set(history.resolution, history);
                    showHistory();
                })
                .catch(() => {
                    if (cancelled) return;
                    if (repairSource) {
                        history = repairSource;
                        oldestDay = Math.min(initialDays, history.days);
                        showHistory();
                    } else {
                        clearSeries();
                        setEmpty(true);
                    }
                    setHistoryError(true);
                })
                .finally(() => {
                    if (!cancelled) setLoading(false);
                });
        }
        return () => {
            cancelled = true;
            clearTimeout(warmTimer);
        };
    }, [contract, tf, historySeq, dayOnly, marketSession, sessionType]);

    const { status: maHistoryStatus, retryBackfill: retryMAHistory } = useMAHistoryBackfill({
        // Automatic gap healing may reload history, but only a user refresh
        // or a different chart context starts a fresh MA paging budget.
        contextKey: `${contract.security_type}|${contract.code}|${tf.minutes}|${dayOnly}|${maHistoryGeneration}|${marketSession}`,
        required: maRequired, available: barsRef.current.length,
        loading, historyError, paging: historyPaging, loadMore: loadMoreRef,
        restart: refreshHistory,
    });

    // Live trade/index quote -> update the current bar. Index products use
    // quote_idx rather than the regular tick stream in Shioaji 1.7.
    if (liveQuote && liveQuote.code === contract.code) {
        const p = Number(liveQuote.close);
        if (Number.isFinite(p)) lastPriceRef.current = p;
    }
    useEffect(() => {
        if (!liveQuote || liveQuote.code !== contract.code) return;
        // 試撮 (simtrade) 揭示價可以是漲跌停天地價 — 畫進 K 棒會把
        // Y 軸尺度撐爆（issue #5），一律排除
        if ('simtrade' in liveQuote && liveQuote.simtrade) return;
        const series = candleSeriesRef.current;
        if (!series) return;
        const price = Number(liveQuote.close);
        if (!Number.isFinite(price)) return;
        const tickTime = wallClockToUtc(
            `${liveQuote.date}T${liveQuote.time}`,
        );
        // 僅日盤：夜盤/盤外成交不入圖（與歷史濾法同一套 label 判斷）
        if (dayOnly && !isDaySessionTick(contract.security_type, tickTime)) {
            return;
        }
        const bucketSec = tf.minutes * 60;
        // close-label-right（與 aggregate/1 分 K 歷史同慣例）：成交 τ 屬
        // 於哪個「收盤 label」桶 — floor 會把 live 桶標早一格，1 分 K
        // 時甚至會併進前一分鐘的歷史 bar
        const bucket = candleBucket(tickTime, tf.minutes, 'tick', sessionType);
        // A timeframe change re-runs this effect with the previous quote.
        if (appliedQuoteRef.current === liveQuote) return;
        appliedQuoteRef.current = liveQuote;
        const volume = quote?.tick?.volume ?? 0;
        // Keep inactive resolutions current even during a cold switch.
        for (const entry of historyRef.current.cache.values()) {
            appendTrade(entry.raw, candleBucket(tickTime, entry.resolution, 'tick'), price, volume);
        }
        if (loadedKeyRef.current !== `${contract.code}|${tf.minutes}|${dayOnly}|${marketSession}`) return;
        const last = barsRef.current.at(-1);
        // live 桶與歷史尾端出現 3 個桶以上的斷層（換時段/上游資料晚發布）
        // → 排程一次歷史補抓把洞補起來；live 桶照常先畫，補抓完成後
        // 整段重建。120s 節流避免上游持續缺料時反覆打
        if (
            last &&
            bucket - last.time > bucketSec * 3 &&
            Date.now() - gapReloadAtRef.current > 120_000
        ) {
            gapReloadAtRef.current = Date.now();
            gapRevisionRef.current = nextChartHistoryRevision();
            setHistorySeq(gapRevisionRef.current);
        }
        const bar = appendTrade(barsRef.current, bucket, price, volume);
        if (!bar) return;
        if (bar !== last) setDataVersion((v) => v + 1);
        try {
            series.update({
                time: bar.time as UTCTimestamp,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
            });
        } catch {
            // a rejected update (e.g. timestamp older than the series tail)
            // must never take the app down — history reload will resync
        }
        ohlcStore.bump(); // K 棒讀值跟著最新成交
        // 歷史載入失敗後 live bar 已開始堆 — 圖上有東西就不該再掛
        // 「無 K 線資料」（同值 setState React 會 bail out）
        setEmpty(false);
        // Live candles do not repair a failed history read. Keep its retry
        // state until history succeeds, including for MA warmup.
    }, [liveQuote, quote?.tick?.volume, contract.code, tf.minutes, dayOnly, marketSession, sessionType]);

    // 自訂指標增刪改 → 重算指標 effect；被刪掉的型別把殘留實例一併清掉
    const [customVer, setCustomVer] = useState(0);
    useEffect(
        () =>
            subscribeCustoms(() => {
                setCustomVer((v) => v + 1);
                if (!panelService) setInstances((cur) => {
                    const kept = cur.filter((i) => DEF_BY_TYPE.has(i.type));
                    if (kept.length === cur.length) return cur;
                    saveInstances(kept);
                    return kept;
                });
            }),
        [panelService],
    );

    // indicator instances → chart series: overlays on the main pane,
    // every oscillator instance in its own sub-pane (lightweight-charts v5)
    const instancesKey = JSON.stringify(instances);
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart) return;
        // remember the user-dragged proportions of every pane BEFORE
        // teardown — rebuilds must not reset the 上下圖比例
        try {
            const panes = chart.panes();
            const mainSf = panes[0]?.getStretchFactor();
            if (paneAssignRef.current.size && mainSf) paneStretchRef.current.set('__main', mainSf);
            paneAssignRef.current.forEach((paneIdx, instId) => {
                const sf = panes[paneIdx]?.getStretchFactor();
                if (sf) paneStretchRef.current.set(instId, sf);
            });
        } catch {
            // pane API differences must never take the chart down
        }
        for (const series of indSeriesRef.current) {
            try {
                chart.removeSeries(series);
            } catch {
                // already gone with chart teardown
            }
        }
        indSeriesRef.current = [];
        // drop the now-empty sub-panes (pane 0 = main chart)
        try {
            for (let i = chart.panes().length - 1; i >= 1; i--) {
                chart.removePane(i);
            }
        } catch {
            // pane API differences must never take the chart down
        }
        const paneAssign = new Map<string, number>();
        const bars = barsRef.current;
        if (bars.length === 0) {
            paneAssignRef.current = paneAssign; // no panes exist right now
            // 讀值也要清 — 序列移除了但 legend 讀 legendMetaRef，不清
            // 會殘留上一檔商品的指標數值（無 K 線資料卻顯示 MA 值）
            legendMetaRef.current = new Map();
            setLegendValues({});
            setPaneLayouts({});
            return;
        }

        const toLineData = (pts: IndicatorPoint[]) =>
            pts.map((p) =>
                p.value === undefined
                    ? { time: p.time as UTCTimestamp }
                    : { time: p.time as UTCTimestamp, value: p.value },
            ) as SeriesDataItemTypeMap['Line'][];

        let paneIdx = 1;
        const candleByTime = new Map(bars.map(bar => [bar.time, bar]));
        legendMetaRef.current = new Map();
        for (const inst of instances) {
            const def = DEF_BY_TYPE.get(inst.type);
            if (!def) continue;
            if (inst.hidden) continue; // 眼睛關閉 — 保留設定不畫線
            // 時框顯示設定（TradingView Visibility on intervals）
            if (inst.visibleTf && !inst.visibleTf.includes(tf.minutes)) {
                continue;
            }
            const params: Record<string, number> = {};
            for (const p of def.params) {
                params[p.key] = inst.params[p.key] ?? p.def;
            }
            let out: Record<string, IndicatorPoint[]>;
            try {
                out = def.compute(bars, params);
            } catch {
                continue; // a bad param combination must not kill the chart
            }
            const pane = def.category === 'pane' ? paneIdx++ : 0;
            if (pane > 0) paneAssign.set(inst.id, pane);
            let firstSeries: ISeriesApi<'Line' | 'Histogram'> | null = null;
            const metas: {
                label: string;
                color: string;
                series: ISeriesApi<'Line' | 'Histogram'>;
                last?: number;
                precision?: number;
                points?: readonly IndicatorPoint[];
                showDirection?: boolean;
                volume?: boolean;
            }[] = [];
            const lastVal = (pts: IndicatorPoint[]) => {
                for (let i = pts.length - 1; i >= 0; i--) {
                    if (pts[i]!.value !== undefined) return pts[i]!.value;
                }
                return undefined;
            };
            // per-instance precision → axis/legend number formatting
            const priceFormatOpt =
                inst.precision !== undefined
                    ? {
                          priceFormat: {
                              type: 'price' as const,
                              precision: inst.precision,
                              minMove: Math.pow(10, -inst.precision),
                          },
                      }
                    : inst.type === 'volume' ? { priceFormat: { type: 'volume' as const } } : {};
            const labelOpts = {
                priceLineVisible: false,
                lastValueVisible: inst.showLabels ?? false,
            };
            // By default, distant overlays do not flatten the visible candles.
            // The explicit scale toggle includes them without changing the
            // time window. Sub-panes always keep their native autoscaling.
            const scaleOpts = pane === 0 && !includeIndicatorsInScale
                ? { autoscaleInfoProvider: () => null } : {};
            for (const o of def.outputs) {
                const pts = out[o.key];
                if (!pts) continue;
                const st = outputStyle(inst, def, o.key);
                if (!st.visible) continue;
                const color = colorWithOpacity(st.color, st.opacity);
                // 價格帶（上下緣序列之間的填色區域）：逐根交給
                // PriceBandPrimitive 繪製，anchor series 用中線供座標、
                // legend 與 hover（三者一致）。下緣序列在 `<key>_lo`。
                // 只有下緣序列真的存在才走 band 分支；編輯器把一般輸出誤選成
                // 「區域帶」時不會憑空消失，而是退回以一般線繪製（看得見）
                const loSer = o.kind === 'band' ? out[`${o.key}_lo`] : undefined;
                if (o.kind === 'band' && loSer) {
                    const loByTime = new Map(
                        loSer.map((p) => [p.time, p.value]),
                    );
                    const bandPoints: PriceBandPoint[] = [];
                    const midPts: IndicatorPoint[] = [];
                    for (const p of pts) {
                        const lo = loByTime.get(p.time);
                        if (p.value === undefined || lo === undefined) {
                            midPts.push({ time: p.time }); // 缺值 → 斷開
                            continue;
                        }
                        bandPoints.push({
                            time: p.time as UTCTimestamp,
                            top: p.value,
                            bottom: lo,
                        });
                        midPts.push({ time: p.time, value: (p.value + lo) / 2 });
                    }
                    if (bandPoints.length === 0) continue;
                    // 主圖：使用者開啟「含指標」才把上下緣納入縮放。
                    // 副圖：band 就是這個 pane 唯一的內容，必須提供價格範圍，
                    // 否則整個 pane 沒有尺度（預設 -0.5~0.5），畫了也看不見。
                    // 範圍取可見區間內的上下緣，縮放/捲動時 y 軸跟著調整；
                    // 可見區間沒有點時才退回全歷史範圍。
                    let bandMin = Infinity;
                    let bandMax = -Infinity;
                    for (const bp of bandPoints) {
                        const lo = Math.min(bp.top, bp.bottom);
                        const hi = Math.max(bp.top, bp.bottom);
                        if (lo < bandMin) bandMin = lo;
                        if (hi > bandMax) bandMax = hi;
                    }
                    const anchor = chart.addSeries(
                        LineSeries,
                        {
                            color: 'rgba(0,0,0,0)',
                            lineVisible: false,
                            crosshairMarkerVisible: false,
                            autoscaleInfoProvider:
                                pane === 0 && !includeIndicatorsInScale
                                    ? () => null
                                    : () => {
                                          const vr = chart
                                              .timeScale()
                                              .getVisibleRange();
                                          const r = vr
                                              ? bandRangeIn(
                                                    bandPoints,
                                                    vr.from as number,
                                                    vr.to as number,
                                                )
                                              : null;
                                          return {
                                              priceRange: r ?? {
                                                  minValue: bandMin,
                                                  maxValue: bandMax,
                                              },
                                          };
                                      },
                            ...labelOpts,
                            ...priceFormatOpt,
                        },
                        pane,
                    );
                    anchor.setData(toLineData(midPts));
                    anchor.attachPrimitive(
                        new PriceBandPrimitive({
                            points: bandPoints,
                            // 淡填色＋略透明的細邊（見 price-band.ts 的
                            // BAND_*_OPACITY）；透明度設定等比例套用
                            ...bandColors(st.color, st.opacity),
                            borderStyle: o.border ?? 'solid',
                            borderWidth: st.width,
                        }),
                    );
                    indSeriesRef.current.push(
                        anchor as ISeriesApi<'Line' | 'Histogram'>,
                    );
                    firstSeries ??= anchor as ISeriesApi<'Line' | 'Histogram'>;
                    const lastMid = midPts.reduce<number | undefined>(
                        (acc, p) => (p.value !== undefined ? p.value : acc),
                        undefined,
                    );
                    metas.push({
                        label: o.label,
                        color: st.color,
                        series: anchor as ISeriesApi<'Line' | 'Histogram'>,
                        last: lastMid,
                        precision: inst.precision,
                        points: midPts,
                    });
                    continue;
                }
                let s: ISeriesApi<'Line' | 'Histogram' | 'Area'>;
                if (st.plot === 'histogram') {
                    s = chart.addSeries(
                        HistogramSeries,
                        { color, ...labelOpts, ...priceFormatOpt, ...scaleOpts },
                        pane,
                    );
                    s.setData(
                        pts
                            .filter((p) => p.value !== undefined)
                            .map((p) => ({
                                time: p.time as UTCTimestamp,
                                value: p.value!,
                                color: o.colorByCandle && !(inst.styles?.[o.key]?.color ?? inst.colors[o.key])
                                    ? candleByTime.get(p.time)!.close >= candleByTime.get(p.time)!.open
                                        ? colorWithOpacity(colors.up, st.opacity * 0.42)
                                        : colorWithOpacity(colors.down, st.opacity * 0.4)
                                    : o.signed
                                    ? p.value! >= 0
                                        ? colors.upVol
                                        : colors.downVol
                                    : color,
                            })),
                    );
                } else if (st.plot === 'area') {
                    s = chart.addSeries(
                        AreaSeries,
                        {
                            lineColor: color,
                            lineWidth: st.width,
                            topColor: colorWithOpacity(
                                st.color,
                                Math.min(st.opacity, 28),
                            ),
                            bottomColor: 'rgba(0, 0, 0, 0)',
                            crosshairMarkerVisible: false,
                            ...labelOpts,
                            ...priceFormatOpt,
                            ...scaleOpts,
                        },
                        pane,
                    );
                    s.setData(toLineData(pts));
                } else {
                    s = chart.addSeries(
                        LineSeries,
                        {
                            color,
                            lineWidth: st.width,
                            lineStyle:
                                o.kind === 'dashed'
                                    ? LineStyle.Dashed
                                    : LineStyle.Solid,
                            lineType:
                                st.plot === 'step'
                                    ? LineType.WithSteps
                                    : LineType.Simple,
                            crosshairMarkerVisible: false,
                            ...(st.plot === 'circles'
                                ? {
                                      lineVisible: false,
                                      pointMarkersVisible: true,
                                      pointMarkersRadius: 1.5,
                                  }
                                : {}),
                            ...labelOpts,
                            ...priceFormatOpt,
                            ...scaleOpts,
                        },
                        pane,
                    );
                    s.setData(toLineData(pts));
                }
                indSeriesRef.current.push(
                    s as ISeriesApi<'Line' | 'Histogram'>,
                );
                firstSeries ??= s as ISeriesApi<'Line' | 'Histogram'>;
                metas.push({
                    label: o.label,
                    color: inst.type === 'volume' && !(inst.styles?.[o.key]?.color ?? inst.colors[o.key]) ? colors.text : st.color,
                    series: s as ISeriesApi<'Line' | 'Histogram'>,
                    last: lastVal(pts),
                    precision: inst.precision,
                    points: pts,
                    showDirection: inst.type === 'sma',
                    volume: inst.type === 'volume',
                });
            }
            // 圖上不顯示數值時 legend 只留名稱
            legendMetaRef.current.set(
                inst.id,
                (inst.showValues ?? true) ? metas : [],
            );
            // reference levels（RSI 30/70、KD 20/80…）in the sub-pane
            if (pane > 0 && firstSeries && def.levels) {
                for (const lv of def.levels) {
                    firstSeries.createPriceLine({
                        price: lv,
                        color: colors.refLine,
                        lineWidth: 1,
                        lineStyle: LineStyle.Dotted,
                        axisLabelVisible: false,
                        title: '',
                    });
                }
            }
        }
        // Restore existing proportions; new panes share the space below a
        // main chart with a larger default weight.
        try {
            const panes = chart.panes();
            if (panes[0]) panes[0].setStretchFactor(paneStretchRef.current.get('__main') ?? 3);
            paneAssign.forEach((paneIdx, instId) => {
                const sf = paneStretchRef.current.get(instId);
                if (sf) {
                    panes[paneIdx]?.setStretchFactor(sf);
                } else {
                    panes[paneIdx]?.setStretchFactor(1);
                }
            });
        } catch {
            // pane API differences must never take the chart down
        }
        paneAssignRef.current = paneAssign;
        // Reserve an opaque information strip above each pane's data. Keep
        // its position and price-scale inset in sync when panes are resized.
        let disposed = false;
        let measureFrame: number | undefined;
        let stopSizeTracking = () => {};
        try {
            const host = hostRef.current;
            const observed = new Set<HTMLElement>();
            const margins = new Map<number, number>();
            let pendingFrames = 0;
            const schedule = () => {
                if (!disposed && measureFrame === undefined) measureFrame = requestAnimationFrame(measure);
            };
            const ro = new ResizeObserver(schedule);
            const observe = (element: HTMLElement | null) => {
                if (!element || observed.has(element)) return;
                observed.add(element);
                ro.observe(element);
            };
            const measure = () => {
                measureFrame = undefined;
                if (disposed) return;
                // LWC creates pane widgets on its next animation frame. Bind
                // observers when those live elements actually become available.
                const panes = chart.panes();
                panes.forEach(pane => observe(pane.getHTMLElement()));
                const hostTop = host?.getBoundingClientRect().top ?? 0;
                const layouts: Record<string, { top: number; height: number; axisWidth: number }> = {};
                let changedMargin = false;
                paneAssign.forEach((paneIdx, instId) => {
                    const pane = panes[paneIdx];
                    const el = pane?.getHTMLElement();
                    if (pane && el && Number.isFinite(el.getBoundingClientRect().top)) {
                        const height = pane.getHeight();
                        layouts[instId] = { top: el.getBoundingClientRect().top - hostTop,
                            height, axisWidth: pane.priceScale('right').width() };
                        const margin = Math.min(0.86, (paneInfoHeight + 6) / height);
                        if (height > 0 && margins.get(paneIdx) !== margin) {
                            margins.set(paneIdx, margin);
                            pane.priceScale('right').applyOptions({ scaleMargins: { top: margin, bottom: 0.06 } });
                            changedMargin = true;
                        }
                    }
                });
                setPaneLayouts(previous => Object.keys(previous).length === Object.keys(layouts).length
                    && Object.entries(layouts).every(([id, layout]) => previous[id]?.top === layout.top
                        && previous[id]?.height === layout.height && previous[id]?.axisWidth === layout.axisWidth) ? previous : layouts);
                if (changedMargin || (Object.keys(layouts).length < paneAssign.size && pendingFrames++ < 4)) schedule();
            };
            observe(host);
            paneRoRef.current = ro;
            chart.timeScale().subscribeSizeChange(schedule);
            stopSizeTracking = () => chart.timeScale().unsubscribeSizeChange(schedule);
            schedule();
        } catch {
            setPaneLayouts({}); // pane API 不可用 → 副圖 legend 退回主圖堆疊
        }
        // Rebuilds replace series identities; MA readouts use bar time so a
        // stationary crosshair keeps its selected bar when new data arrives.
        const hover = crosshairParamRef.current;
        updateLegendRef.current(hover?.point ? hover : undefined);
        return () => {
            disposed = true;
            stopSizeTracking();
            if (measureFrame !== undefined) cancelAnimationFrame(measureFrame);
            paneRoRef.current?.disconnect();
            paneRoRef.current = null;
        };
    }, [dataVersion, instancesKey, themeKey, tf.minutes, customVer, paneInfoHeight, includeIndicatorsInScale]);

    const commitInstances = (list: IndicatorInstance[]) => {
        if (panelService && panelId && panelState) {
            try { panelService.replace(panelId, list, panelState.revision); }
            catch (e) { notify({ kind: 'err', title: '指標設定未儲存', body: e instanceof Error ? e.message : String(e) }); }
            return;
        }
        setInstances(list);
        saveInstances(list);
    };
    // 點選指標 → 先開設定（圖上即時預覽），確定才算加入、取消整個撤掉
    const addIndicator = (type: string) => {
        const inst = newInstance(type);
        settingsRevisionRef.current = panelState?.revision ?? '';
        settingsNewRef.current = true;
        setSettingsDraft(inst);
        setPickerOpen(false);
        setSettingsFor(inst.id);
    };
    const addMAGroup = (lines: readonly MALinePreset[]) => {
        const next = addMALines(savedInstances, lines);
        if (next !== savedInstances) commitInstances(next);
    };
    const removeIndicator = (id: string) => {
        if (settingsFor === id) { setSettingsFor(null); setSettingsDraft(null); }
        commitInstances(savedInstances.filter((i) => i.id !== id));
    };
    const patchInstance = (id: string, patch: Partial<IndicatorInstance>) => {
        if (settingsDraft?.id === id) { setSettingsDraft({ ...settingsDraft, ...patch }); return; }
        commitInstances(
            instances.map((i) => (i.id === id ? { ...i, ...patch } : i)),
        );
    };
    const openSettings = (id: string) => {
        settingsRevisionRef.current = panelState?.revision ?? '';
        settingsNewRef.current = false;
        setSettingsDraft(structuredClone(savedInstances.find(i => i.id === id)!));
        setPickerOpen(false);
        setSettingsFor(id);
    };
    const duplicateIndicator = (id: string) => {
        const idx = instances.findIndex((i) => i.id === id);
        if (idx < 0) return;
        const dup = duplicateInstance(instances[idx]!);
        const next = [...instances];
        next.splice(idx + 1, 0, dup);
        commitInstances(next);
    };
    // 視覺順序：陣列順序 = 疊圖 z-order 與副圖 pane 排序
    const moveIndicator = (id: string, dir: -1 | 1) => {
        const next = moveIndicatorInCategory(instances, id, dir);
        if (next !== instances) commitInstances(next);
    };
    const reorderIndicators = (id: string, order: readonly string[]) => {
        const next = reorderIndicatorCategory(instances, id, order);
        if (next !== instances) commitInstances(next);
    };
    const toggleFavorite = (type: string) => {
        const favs = loadFavorites();
        if (favs.has(type)) favs.delete(type);
        else favs.add(type);
        saveFavorites(favs);
    };
    const cancelSettings = () => {
        setSettingsDraft(null);
        setSettingsFor(null);
    };
    const commitSettings = () => {
        if (!settingsDraft) return;
        const list = settingsNewRef.current ? [...savedInstances, settingsDraft]
            : savedInstances.map(i => i.id === settingsDraft.id ? settingsDraft : i);
        try {
            if (panelService && panelId) panelService.replace(panelId, list, settingsRevisionRef.current);
            else commitInstances(list);
            cancelSettings();
        } catch (e) {
            notify({ kind: 'err', title: '指標設定已變更，請重新開啟設定', body: e instanceof Error ? e.message : String(e) });
            cancelSettings();
        }
    };
    const settingsInst = instances.find((i) => i.id === settingsFor) ?? null;

    // recalibrate the view — re-fit both axes after the user has panned or
    // dragged the price scale into a corner (issue #6: no reset control)
    const resetView = () => {
        const chart = chartRef.current;
        if (!chart) return;
        candleSeriesRef.current?.priceScale().applyOptions({ autoScale: true });
        chart.timeScale().fitContent();
    };

    // draw working-order price lines (buy=up color / sell=down color)
    const orderKey = JSON.stringify(
        workingOrders.map((t) => [
            t.order.id,
            t.status.modified_price || t.order.price,
            remainingWorkingOrderQuantity(t),
        ]),
    );
    useEffect(() => {
        const series = candleSeriesRef.current;
        if (!series) return;
        const lines = new Map<string, IPriceLine>();
        for (const t of workingOrdersRef.current) {
            const price = t.status.modified_price || t.order.price;
            const remaining = remainingWorkingOrderQuantity(t);
            lines.set(
                t.order.id,
                series.createPriceLine({
                    price,
                    color: t.order.action === 'Buy' ? colors.up : colors.down,
                    lineWidth: 2,
                    lineStyle: 0, // solid
                    axisLabelVisible: true,
                    // 非現股的委託標出信用條件（融資買2、現沖賣1）
                    title: `${creditLabel(t.order.action, t.order.order_cond, t.order.daytrade_short) ?? ''}${t.order.action === 'Buy' ? '買' : '賣'}${remaining}${orderLineLock || !canUpdateOrderPrice(t.order) ? '' : ' ⠿'}`,
                }),
            );
        }
        orderLinesRef.current = lines;
        return () => {
            for (const line of lines.values()) series.removePriceLine(line);
            orderLinesRef.current = new Map();
        };
    }, [orderKey, themeKey, contract.code, orderLineLock]);

    // 畫圖工具武裝中（下方 useChartDrawings 每次 render 更新）。委託線的
    // 拖曳 effect 宣告在畫圖 hook 之前，靠這個 ref 讀最新狀態
    const drawingArmedRef = useRef(false);
    const drawingsRef = useRef<ChartDrawingsApi | null>(null);
    const cancelOrderDragRef = useRef<() => boolean>(() => false);
    const orderDragContext = `${contract.security_type}:${contract.code}:${tf.minutes}:${dayOnly}:${historySeq}:${marketSession}`;
    const orderDragContextRef = useRef(orderDragContext);
    orderDragContextRef.current = orderDragContext;
    // 舊委託線被重建前也要還原／解除拖曳；render 後、effect 前的事件由 context 核對阻擋。
    useLayoutEffect(() => { cancelOrderDragRef.current(); }, [orderDragContext, orderKey, themeKey, orderLineLock]);

    // drag an order line to modify its price
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        let sequence = 0;
        let dragging: { trade: Trade; line: IPriceLine; price: number; originalPrice: number; sequence: number; drawingSequence: number; context: string } | null =
            null;
        // active document listeners — removed on unmount if a drag is live
        let activeMove: ((e: MouseEvent) => void) | null = null;
        let activeUp: ((e: MouseEvent) => void) | null = null;

        const releasePointer = () => {
            if (activeMove) document.removeEventListener('mousemove', activeMove, true);
            if (activeUp) document.removeEventListener('mouseup', activeUp, true);
            activeMove = null;
            activeUp = null;
            window.removeEventListener('keydown', escape, true);
            chartRef.current?.applyOptions({ handleScroll: true, handleScale: true });
            if (host.style.cursor === 'ns-resize') host.style.cursor = '';
        };
        const cancel = () => {
            sequence++;
            const d = dragging;
            dragging = null;
            if (!d) return false;
            // cleanup 時圖表可能已移除；仍必須釋放 document listeners。
            try { d.line.applyOptions({ price: d.originalPrice }); } catch { /* series 已釋放 */ }
            releasePointer();
            return true;
        };
        cancelOrderDragRef.current = cancel;
        const current = (d: NonNullable<typeof dragging>) => dragging === d && d.sequence === sequence &&
            d.drawingSequence === drawingsRef.current?.interactionSequence() && d.context === orderDragContextRef.current;
        const escape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || !dragging) return;
            drawingsRef.current?.onInteraction();
            cancel();
            e.preventDefault();
            resetEscCancelArm();
        };

        const yOf = (e: MouseEvent) =>
            e.clientY - host.getBoundingClientRect().top;

        // includeFixed：連不能改價的線（零股）也算 — 鎖定時「點在線上不下單」要涵蓋圖上每一條委託線
        const findNear = (y: number, includeFixed = false) => {
            const height = chartRef.current?.paneSize(0).height;
            if (typeof height === 'number' && (y < 0 || y >= height)) return null;
            const series = candleSeriesRef.current;
            if (!series) return null;
            // 兩條線很近時抓離游標最近的那條；距離相同取先出現的
            let best: { trade: Trade; line: IPriceLine; coord: number } | null = null;
            for (const t of workingOrdersRef.current) {
                // 零股委託不能改價（#204）：委託線不可拖曳
                if (!includeFixed && !canUpdateOrderPrice(t.order)) continue;
                const line = orderLinesRef.current.get(t.order.id);
                if (!line) continue;
                const coord = series.priceToCoordinate(line.options().price);
                if (coord !== null && Math.abs(coord - y) <= 6 &&
                    (!best || Math.abs(coord - y) < Math.abs(best.coord - y))) {
                    best = { trade: t, line, coord };
                }
            }
            return best;
        };

        // 畫圖的浮動工具列／文字框蓋在委託線上時，那一下屬於它們
        const onOverlay = (e: MouseEvent) =>
            !!(e.target as HTMLElement | null)?.closest?.('[data-drawing-overlay]');

        // 委託線能不能接手這一下（見 orderLineMayTakePointer）。右側把手
        // 區＝價格軸上委託線自己的價格標籤（不含繪圖區）
        const mayTake = (e: MouseEvent) => {
            const d = drawingsRef.current;
            const rect = host.getBoundingClientRect();
            const axis = chartRef.current?.priceScale('right').width() ?? 60;
            const onLabel = inOrderLabelArea(e.clientX - rect.left, rect.width, axis);
            // 交易模式武裝中，畫布上的畫圖物件讓出滑鼠給點價下單與鎖定委託線防呆
            const tradeArmed = modeRef.current !== 'observe';
            return orderLineMayTakePointer({
                drawingLabelAtPointer: !tradeArmed && onLabel && (d?.drawingLabelAt(e.clientY) ?? false),
                drawingArmed: drawingArmedRef.current,
                defaultPrevented: e.defaultPrevented,
                // 價格軸上沒有畫圖物件（只畫在繪圖區）；線端的命中容差不算
                drawingHit: tradeArmed || onLabel ? null : (d?.drawingAt(e) ?? null),
                drawingBusy: d?.drawingBusy() ?? false,
                inGrip: onLabel,
            });
        };

        const hover = (e: MouseEvent) => {
            if (dragging || onOverlay(e)) return;
            // 防拖中不找線，下面一併清掉改價游標
            const near = getRiskSettings().orderLineLock ? null : findNear(yOf(e));
            // 武裝畫圖工具、或這個位置歸畫圖物件時委託線不接手，游標交給畫圖
            if (!near || !mayTake(e)) {
                if (host.style.cursor === 'ns-resize') host.style.cursor = '';
                return;
            }
            host.style.cursor = 'ns-resize';
        };

        const down = (e: MouseEvent) => {
            if (getRiskSettings().orderLineLock && modeRef.current === 'observe') return;
            if (e.button !== 0 || onOverlay(e)) return;
            // 「委託線優先」只在瀏覽模式：武裝畫圖工具時這一下屬於畫圖，
            // 在委託價附近畫線不能變成改價；別的 handler 已經接手的一下
            // 也不能同時拖畫圖又送出改價
            const locked = getRiskSettings().orderLineLock;
            const hit = findNear(yOf(e), locked);
            if (!hit || !mayTake(e)) return;
            if (locked) {
                // 已武裝時仍吃掉委託線點擊，避免穿透成新委託。
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            // 價格軸把手可接手，但不能與未結束的畫圖拖曳／文字／量測共存。
            drawingsRef.current?.prepareOrderDrag();
            e.preventDefault();
            e.stopPropagation();
            chartRef.current?.applyOptions({
                handleScroll: false,
                handleScale: false,
            });
            dragging = {
                trade: hit.trade,
                line: hit.line,
                price: hit.line.options().price,
                originalPrice: hit.line.options().price,
                sequence: ++sequence,
                drawingSequence: drawingsRef.current?.interactionSequence() ?? -1,
                context: orderDragContextRef.current,
            };
            const session = dragging;

            const move = (ev: MouseEvent) => {
                const series = candleSeriesRef.current;
                if (!series || dragging !== session) return;
                if (!current(session)) { cancel(); return; }
                const raw = series.coordinateToPrice(yOf(ev));
                if (raw === null) return;
                const np = roundToTick(contractRef.current, Number(raw));
                // 拖出圖外會外推到 0 以下：保留上一個有效價
                if (!(np > 0)) return;
                dragging.price = np;
                dragging.line.applyOptions({ price: np });
            };
            const up = (ev: MouseEvent) => {
                // 遲到的舊 mouseup 不得接手新拖曳，更不能送出舊的改價。
                if (dragging !== session) return;
                if (!current(session)) { cancel(); return; }
                // 在主窗格外放開視為取消（host 還含副圖與時間軸）：窗格外的價格
                // 是外推的，送出可能遠離市價而成交。
                const rect = (chartRef.current?.panes()[0]?.getHTMLElement() ?? host).getBoundingClientRect();
                if (ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom) {
                    cancel();
                    return;
                }
                releasePointer();
                const d = dragging;
                dragging = null;
                sequence++;
                if (!d) return;
                const orig =
                    d.trade.status.modified_price || d.trade.order.price;
                if (d.price === orig) return;
                updateOrderPrice(d.trade.order.id, d.price)
                    .then(() => {
                        notify({
                            kind: 'ok',
                            title: '✏️ 改價已送出',
                            body: `${d.trade.contract.code} ${fmtPrice(orig)} → ${fmtPrice(d.price)}`,
                        });
                        onOrdersChangedRef.current?.();
                    })
                    .catch((err) => {
                        // 失敗時委託價沒變，orderKey 不變，畫線 effect 不會重跑。
                        if (orderLinesRef.current.get(d.trade.order.id) === d.line) {
                            // 正在拖同一條線：只改取消時的還原目標，不搶游標下的線。
                            if (dragging?.line === d.line) dragging.originalPrice = orig;
                            else try { d.line.applyOptions({ price: orig }); } catch { /* series 已釋放 */ }
                        }
                        reportOrderError('改價', err, notify);
                        onOrdersChangedRef.current?.();
                    });
            };
            document.addEventListener('mousemove', move, true);
            document.addEventListener('mouseup', up, true);
            activeMove = move;
            activeUp = up;
            window.addEventListener('keydown', escape, true);
        };

        host.addEventListener('mousedown', down, true); // capture: beat chart pan
        host.addEventListener('mousemove', hover, true);
        return () => {
            cancel();
            cancelOrderDragRef.current = () => false;
            host.removeEventListener('mousedown', down, true);
            host.removeEventListener('mousemove', hover, true);
            window.removeEventListener('keydown', escape, true);
        };
    }, []);

    // 畫圖工具（issue #122 二／三）。宣告位置有兩個前提（同一個元件的
    // effect 依宣告順序執行）：
    // - 在建立圖表的 effect 之後 — 掛 primitive 時 candleSeriesRef 才有值
    // - 在委託線拖曳的 effect 之後 — host 上的 mousedown／mousemove 由
    //   委託線先處理：真實委託優先於畫圖物件，游標也由它先決定
    const barTimesRef = useRef<number[]>([]);
    useEffect(() => {
        barTimesRef.current = barsRef.current.map((b) => b.time);
    }, [dataVersion]);
    const drawings = useChartDrawings({
        contract,
        contextKey: `${tf.minutes}:${dayOnly}:${historySeq}:${marketSession}`,
        hostRef,
        chartRef,
        seriesRef: candleSeriesRef,
        getTimes: () => barTimesRef.current,
        tradeArmed: mode !== 'observe',
        onInvalidateInteraction: () => cancelOrderDragRef.current(),
        onEnterDrawingMode: () => {
            modeRef.current = 'observe';
            setMode('observe');
        },
        themeMode: baseMode(themeSettings),
        getBars: () => barsRef.current,
        // 量測換算損益：期貨／選擇權＝口數 × 乘數；股票＝張數 × 1000 股
        // （零股＝股數）。不知道乘數時不顯示損益
        pnlPerPoint: drawingPnlPerPoint(contract, orderMarket, orderSettings),
        chartBackground: colors.labelBg,
    });
    drawingArmedRef.current = drawings.tool !== null;
    drawingsRef.current = drawings;

    // 畫圖存不進 localStorage（配額滿）— 畫面上的物件還在，但關掉就沒了。
    // 多張圖同時訂閱，notice 只由第一張拿到的圖發出
    const drawingsSaveFailed = useDrawingsSaveFailed();
    useEffect(() => {
        if (!drawingsSaveFailed || !takeDrawingSaveErrorNotice()) return;
        notify({
            kind: 'err',
            title: '畫圖未能儲存',
            body: '瀏覽器儲存空間已滿，新的畫圖只保留到關閉視窗為止。請刪除部分畫圖後再試。',
        });
    }, [drawingsSaveFailed]);

    // 物件上限、載入截斷、復原／重做衝突共用畫圖通知
    const drawingNotices = useDrawingNotices();
    useEffect(() => {
        if (!drawingNotices.length) return;
        for (const body of takeDrawingNotices()) notify({ kind: 'err', title: '畫圖工具', body });
    }, [drawingNotices]);

    // draw trigger price lines on the candle series
    useEffect(() => {
        const series = candleSeriesRef.current;
        if (!series) return;
        const lines = triggers.map((t) =>
            series.createPriceLine({
                price: t.price,
                color:
                    t.kind === 'stop'
                        ? '#e0a43c'
                        : t.kind === 'alert'
                          ? '#8b94a7'
                          : colors.crosshair,
                lineWidth: 1,
                lineStyle: 2, // dashed
                axisLabelVisible: true,
                title:
                    t.kind === 'alert'
                        ? '警示'
                        : `${t.kind === 'stop' ? '停損' : '停利'}${t.action === 'Buy' ? '買' : '賣'}${t.quantity}${t.orderLot === 'IntradayOdd' ? '股' : ''}`,
            }),
        );
        return () => {
            for (const line of lines) series.removePriceLine(line);
        };
    }, [JSON.stringify(triggers), themeKey, contract.code]);

    // 單列 legend（主圖堆疊與各副圖 pane 共用同一套列與控制）
    const renderLegendRow = (inst: IndicatorInstance) => {
        const def = DEF_BY_TYPE.get(inst.type);
        if (!def) return null;
        const peers = indicatorPeers(instances, inst.id);
        const vals = legendValues[inst.id] ?? [];
        const offTf = !!inst.visibleTf && !inst.visibleTf.includes(tf.minutes);
        const dimmed = inst.hidden || offTf;
        const label = instanceLabel(inst);
        const nameColor = outputStyle(inst, def, def.outputs[0]!.key).color;
        return <div key={inst.id} data-indicator-readout={inst.type} data-indicator-id={inst.id}
            className={styles.legendItem[dimmed ? 'hidden' : 'normal']}>
            <Button size="compact" variant="ghost" className={styles.legendLabel} style={{ color: nameColor }}
                title={`${label}；開啟指標設定`} onClick={() => openSettings(inst.id)}>{label}</Button>
            {dimmed && <span className={styles.legendNote}>{inst.hidden ? '已隱藏' : '此時框停用'}</span>}
            {!dimmed && <span className={styles.legendVals} tabIndex={0} role="group" aria-label={`${label} 數值，可左右捲動`}>
                {vals.map((value, index) => <span key={index} data-indicator-output={value.label} className={styles.legendVal}
                    style={{ color: value.color }} title={value.label}>{value.text}</span>)}
            </span>}
            <span className={styles.legendCtrls}>
                <Button size="compact-icon" variant="ghost" className={styles.legendCtrlBtn} title={inst.hidden ? '顯示' : '隱藏'}
                    aria-label={`${label} ${inst.hidden ? '顯示' : '隱藏'}`} onClick={() => patchInstance(inst.id, { hidden: !inst.hidden })}>
                    {inst.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
                </Button>
                <Button size="compact-icon" variant="ghost" className={styles.legendCtrlBtn} title="設定" aria-label={`${label} 設定`}
                    onClick={() => openSettings(inst.id)}><Settings2 size={13} /></Button>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button size="compact-icon" variant="ghost" className={styles.legendCtrlBtn}
                        title="更多" aria-label={`${label} 更多操作`}><MoreHorizontal size={13} /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuGroup>
                        <DropdownMenuItem onSelect={() => moveIndicator(inst.id, -1)} disabled={peers[0]?.id === inst.id}><ArrowUp />上移（視覺順序）</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => moveIndicator(inst.id, 1)} disabled={peers.at(-1)?.id === inst.id}><ArrowDown />下移（視覺順序）</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => duplicateIndicator(inst.id)}><Copy />複製指標</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => toggleFavorite(inst.type)}><Star />加入 / 移除我的最愛</DropdownMenuItem>
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                        <DropdownMenuItem className={styles.legendRemove} onSelect={() => removeIndicator(inst.id)}><X />移除</DropdownMenuItem>
                        </DropdownMenuGroup>
                    </DropdownMenuContent>
                </DropdownMenu>
            </span>
        </div>;
    };
    // 主圖堆疊只放：主圖疊加類、被隱藏/此時框停用、或 pane 尚未量到位置的
    const mainLegendInsts = instances.filter((inst) => {
        const def = DEF_BY_TYPE.get(inst.type);
        if (!def) return false;
        const offTf =
            !!inst.visibleTf && !inst.visibleTf.includes(tf.minutes);
        return (
            def.category === 'overlay' ||
            !!inst.hidden ||
            offTf ||
            paneLayouts[inst.id] === undefined
        );
    });
    // 交易／畫圖模式提示（在左上角圖例欄的流裡，見 styles.hintSlot）
    const hintMaxWidth = hostWidth > 0 ? { maxWidth: Math.max(120, hostWidth - 80) } : undefined;
    const modeHintEl = shownMode !== 'observe' ? (
        <div className={styles.hintSlot}>
            <div className={styles.modeHint} style={hintMaxWidth}>
                交易模式 · {chartModeHint(shownMode, orderSettings, orderMarket ?? 'S')}
                {/* 鎖定時點在委託線上會被吃掉不下單，先講清楚免得挪一下就在旁邊價位下單 */}
                {orderLineLock && <span className={styles.modeHintNote}>委託線鎖定中：點在線上不下單</span>}
            </div>
        </div>
    ) : mode === 'observe' && drawings.tool ? (
        <div className={styles.hintSlot}>
            <div className={styles.drawHint} style={hintMaxWidth}>
                畫圖模式 · {toolDef(drawings.tool).label}：{DRAW_HINT[drawings.tool]}（Esc 取消）
            </div>
        </div>
    ) : null;

    const fallbackChartId = useId();
    const chartSourceId = panelId ?? fallbackChartId;
    const chartContextKey = `${contract.code}|${interval}|${dayOnly ? 'day' : 'all'}`;
    const hasChartBars = barsRef.current.length > 0;
    const captureAiSnapshotRef = useRef<(options: ChartAiCaptureOptions) => ChartAiCaptureResult | null>(() => null);
    captureAiSnapshotRef.current = (options: ChartAiCaptureOptions) => {
        const bars = barsRef.current;
        if (bars.length === 0) return null;
        const bgColor = activeCustom(themeSettings)?.panel
            ?? THEME_PALETTES[baseMode(themeSettings)].panel;
        const screenshotUrl = options.includeScreenshot
            ? captureChartScreenshot(chartRef.current, bgColor)
            : null;
        const payload = buildChartAnalysisPayload({
            contract: contract as ContractBase & { name?: string },
            interval,
            sessionMode: dayOnly ? 'day' : 'all',
            bars,
            chart: chartRef.current,
            instances,
            tfMinutes: tf.minutes,
            drawings: drawings.drawings,
            historyCache: historyRef.current.cache,
            sessionType,
            quote,
            provider: options.provider,
            model: options.model,
            effort: options.effort,
            focus: options.focus,
            customPrompt: options.customPrompt,
            screenshotDataUrl: screenshotUrl,
        });
        return { payload, screenshotUrl };
    };

    const applyAiFibRef = useRef<(fib: ChartAiFibProposal) => boolean>(() => false);
    applyAiFibRef.current = (fib: ChartAiFibProposal) => {
        const name = `${AI_FIB_NAME_PREFIX}（${interval} ${fib.trend === 'up' ? '上升' : '下跌'}）`;
        return drawings.applyAiFib(
            [
                { time: fib.start.time, price: fib.start.price },
                { time: fib.end.time, price: fib.end.price },
            ],
            { name },
        ) !== null;
    };
    const clearAiFibRef = useRef<() => number>(() => 0);
    clearAiFibRef.current = () => drawings.clearAiFib();
    const unregisterChartAiRef = useRef<(() => void) | null>(null);
    const contractCode = contract.code;
    const contractName = (contract as { name?: string }).name;

    useEffect(() => {
        unregisterChartAiRef.current = registerChartAiSource({
            id: chartSourceId,
            contextKey: chartContextKey,
            symbol: contractCode,
            name: contractName,
            interval,
            sessionMode: dayOnly ? 'day' : 'all',
            hasBars: hasChartBars,
            hasAiFib: drawings.hasAiFib,
            captureSnapshot: (options) => captureAiSnapshotRef.current(options),
            applyFib: (fib) => applyAiFibRef.current(fib),
            clearAiFib: () => clearAiFibRef.current(),
        });
    }, [
        chartSourceId,
        chartContextKey,
        contractCode,
        contractName,
        interval,
        dayOnly,
        hasChartBars,
        drawings.hasAiFib,
    ]);

    useEffect(() => () => {
        unregisterChartAiRef.current?.();
        unregisterChartAiRef.current = null;
    }, [chartSourceId]);

    return (
        <div className={styles.wrap}
            onPointerDownCapture={() => { if (panelService && panelId) panelService.focus(panelId); }}
            onFocusCapture={() => { if (panelService && panelId) panelService.focus(panelId); }}>
            <div className={styles.toolbar}>
                <ChartIntervalToolbar interval={interval} onPick={pickTimeframe} />
                {canDayOnly && (
                    // 單一切換鈕（亮＝僅日盤）— 工具列寬度吃緊，不另開
                    // 「全盤」鈕與分隔線，窄面板才不會提早折行
                    <Button size="compact" variant="outline"
                        className={styles.tfBtn[dayOnly ? 'active' : 'normal']}
                        title={
                            dayOnly
                                ? `僅日盤（${daySessionLabel(contract.security_type)}），指標也只用日盤計算 — 點擊切回全盤`
                                : `全盤（日盤＋夜盤）— 點擊改為僅日盤 ${daySessionLabel(contract.security_type)}`
                        }
                        aria-pressed={dayOnly}
                        onClick={() => pickSessionMode(dayOnly ? 'all' : 'day')}
                    >
                        日盤
                    </Button>
                )}
                <Button size="compact" variant="ghost"
                    className={styles.iconBtn}
                    onClick={resetView}
                    title='重設視圖（自動縮放）'
                    aria-label='重設視圖'
                >
                    <Maximize2 size={12} />
                </Button>
                <Button size="compact" variant="outline"
                    className={styles.tfBtn[includeIndicatorsInScale ? 'active' : 'normal']}
                    aria-label="縮放包含主圖指標"
                    aria-pressed={includeIndicatorsInScale}
                    title={includeIndicatorsInScale
                        ? '已將主圖指標納入價格範圍；點擊恢復以 K 棒為主的縮放'
                        : '將 MA200 等主圖指標一起納入價格範圍；較遠的指標會使 K 棒變小'}
                    onClick={toggleIndicatorScale}
                >
                    含指標
                </Button>
                <Button size="compact" variant="ghost"
                    className={styles.iconBtnToggle[showOhlc ? 'on' : 'off']}
                    onClick={toggleOhlc}
                    title={showOhlc ? 'K 棒讀值（開高低收）：顯示中 — 點擊隱藏' : 'K 棒讀值（開高低收）：已隱藏 — 點擊顯示'}
                    aria-label='K 棒讀值'
                    aria-pressed={showOhlc}
                >
                    <ChartCandlestick size={12} />
                </Button>
                <Button size="compact" variant="ghost"
                    className={styles.iconBtnToggle[showHighLow ? 'on' : 'off']}
                    onClick={toggleHighLow}
                    title={showHighLow ? '最高／最低標記（目前畫面範圍）：顯示中 — 點擊隱藏' : '最高／最低標記（目前畫面範圍）：已隱藏 — 點擊顯示'}
                    aria-label='最高最低標記'
                    aria-pressed={showHighLow}
                >
                    <ArrowUpDown size={12} />
                </Button>
                <Button size="compact" variant="ghost"
                    className={styles.iconBtnToggle[gridStyle === 'none' ? 'off' : 'on']}
                    onClick={() => setChartGridStyle(nextChartGridStyle(gridStyle))}
                    title={gridStyle === 'horz'
                        ? '背景格線：僅橫線 — 點擊切換淡方格'
                        : gridStyle === 'both'
                            ? '背景格線：淡方格 — 點擊關閉'
                            : '背景格線：已關閉 — 點擊顯示僅橫線'}
                    aria-label='背景格線'
                    aria-pressed={gridStyle !== 'none'}
                >
                    {gridStyle === 'both'
                        ? <Grid2x2 size={12} />
                        : gridStyle === 'none'
                            ? <Grid2x2X size={12} />
                            : <Rows3 size={12} />}
                </Button>
                <span className={styles.toolbarDivider} />
                <Button size="compact" variant="outline"
                    type='button'
                    // 放在下單區塊開頭：委託線是下單互動，與點價買／賣同一組。
                    // 鎖定＝按下；未鎖定時只有圖上真的有拖得動的委託線才用強調色提醒
                    className={styles.orderLockBtn[orderLineLock ? 'locked' : workingOrders.some((t) => canUpdateOrderPrice(t.order)) ? 'live' : 'idle']}
                    onClick={() => setRiskSettings({ orderLineLock: !orderLineLock })}
                    title={orderLineLock
                        ? `委託線已鎖定（所有圖表）：按住線只會平移圖表，點價時點在線上不下單 — 點擊或按 ${orderLockShortcut} 解鎖`
                        : `委託線可拖曳改價 — 點擊或按 ${orderLockShortcut} 鎖定，避免誤拖（所有圖表，重開後保留）`}
                    aria-label='委託線鎖定'
                    aria-keyshortcuts='Control+L Meta+L'
                    aria-pressed={orderLineLock}
                >
                    {orderLineLock ? <Lock size={12} /> : <LockOpen size={12} />}
                </Button>
                {TRADE_MODES.filter(
                    // 組合商品只能用組合單下單 — 圖上僅保留警示，
                    // 點價買賣與觸價停損停利（flat code 會被 server 拒）
                    // 一律不給
                    (m) => !isCombo || m.key === 'alert',
                ).map((m) => {
                    // 這張圖的條件不能送的一邊停用並說明（不會改成現股送出）
                    const blocked = m.key === 'buy' ? creditSides.buy
                        : m.key === 'sell' ? creditSides.sell
                            : m.key === 'stop' || m.key === 'take' ? exitBlocked : null;
                    const ruleBlocked = isFubonBroker() && ['stop', 'take', 'alert'].includes(m.key) ? FUBON_AUTOMATION_UNAVAILABLE : (m.key === 'stop' || m.key === 'take') ? warrantExitBlock : null;
                    const off = (!!blocked && creditApplies) || !!ruleBlocked;
                    return (
                    <Button size="compact" variant="outline"
                        key={m.key}
                        className={styles.modeBtn[shownMode === m.key ? 'armed' : 'normal']}
                        disabled={off || undefined}
                        data-rule-locked={ruleBlocked ? 'warrant' : undefined}
                        title={off ? `${m.label}停用：${ruleBlocked ?? blocked}` : `交易模式：${m.label}`}
                        // 再按一次退出交易模式。頂端不再有「游標」按鈕，
                        // 這是留在頂端的解除方式（另一個是點左側工具列）
                        onClick={() => { if (!off) setTradeMode(shownMode === m.key ? 'observe' : m.key); }}
                    >
                        {ruleBlocked && <Lock size={10} aria-hidden />}
                        {m.label}
                    </Button>
                    );
                })}
                {orderMarket && !isCombo && !warrant && (
                    <ChartOrderButton
                        market={orderMarket}
                        settings={orderSettings}
                        onChange={setOrderSettings}
                        onSaveDefault={() => {
                            saveChartOrderDefault(orderMarket, orderSettings);
                            defaultSnapshot.current![orderMarket] = orderSettings;
                            notify({ kind: 'info', title: '已設為圖表下單預設', body: `新開的${orderMarket === 'F' ? '期貨' : '股票'}圖表使用這組設定（不含帳號）；其他現有圖表維持原設定。` });
                        }}
                        account={orderAccountView}
                        disabled={creditApplies && !!(creditSides.creditBlocked || creditSides.dayTradeBlocked)}
                        credit={orderMarket === 'S' ? {
                            suspended: creditApplies ? null : '零股只能以現股買賣，不能融資、融券或當沖；切回整股時恢復這張圖的信用設定。',
                            dayTradeOk: (contract as { day_trade?: string }).day_trade === 'Yes',
                            ...(creditStatusNote ? { status: creditStatusNote } : {}),
                        } : undefined}
                        contractLabel={`${contract.code}${(contract as { name?: string }).name ? ` ${(contract as { name?: string }).name}` : ''}`}
                    />
                )}
                <div className={styles.chartTools} role="group" aria-label="圖表工具">
                    <Button size="compact" variant="outline"
                        className={
                            styles.indicatorBtn[
                                instances.length > 0 ? 'active' : 'normal'
                            ]
                        }
                        onClick={() => setPickerOpen(true)}
                    >
                        指標
                    </Button>
                    <RefreshButton label="更新歷史" loading={loading} onClick={refreshHistory} />
                </div>
                {pickerOpen && (
                    <IndicatorDialog
                        instances={instances}
                        management={{ timeframe: tf.minutes, onSettings: openSettings,
                            onToggle: id => patchInstance(id, { hidden: !instances.find(instance => instance.id === id)?.hidden }),
                            onReorder: reorderIndicators, onRemove: removeIndicator, onDuplicate: duplicateIndicator }}
                        onAdd={addIndicator}
                        onAddMAGroup={addMAGroup}
                        maHistoryStatus={maHistoryStatus}
                        onRetryMAHistory={retryMAHistory}
                        onClose={() => setPickerOpen(false)}
                        onSaveDefaults={panelService ? () => {
                            saveInstances(savedInstances);
                            notify({ kind: 'info', title: '已儲存指標預設', body: '新圖與回測圖表使用此設定；其他現有面板維持原設定。' });
                        } : undefined}
                    />
                )}
                {settingsInst && (
                    <IndicatorSettingsModal
                        inst={settingsInst}
                        isNew={settingsNewRef.current}
                        currentTimeframe={tf.minutes}
                        timeframes={INDICATOR_TIMEFRAMES}
                        onPatch={(patch) =>
                            patchInstance(settingsInst.id, patch)
                        }
                        onRemove={() => removeIndicator(settingsInst.id)}
                        onCommit={commitSettings}
                        onCancel={cancelSettings}
                    />
                )}

            </div>
            <MAHistoryNotice status={maHistoryStatus} onRetry={retryMAHistory} />
            <div className={styles.chartRow}>
            <ChartDrawingTools api={drawings} />
            <div className={styles.chartColumn}>
                {(showOhlc || mainLegendInsts.length > 0) && <div className={styles.chartReadouts} data-chart-readouts="main" data-drawing-overlay>
                    {showOhlc && <OhlcLegend store={ohlcStore} getBars={() => barsRef.current}
                        decimalsFor={ohlcDecimals} width={hostWidth} colors={colors} />}
                    <MaLegend
                        items={mainLegendInsts.filter(inst => inst.type === 'sma').map(inst => {
                            const value = legendValues[inst.id]?.[0];
                            return {
                                id: inst.id, period: inst.params.period ?? 20,
                                color: value?.color ?? outputStyle(inst, DEF_BY_TYPE.get('sma')!, 'line').color,
                                text: value?.text ?? '—', direction: value?.direction ?? null,
                                hidden: inst.hidden, offTf: !!inst.visibleTf && !inst.visibleTf.includes(tf.minutes),
                                showValues: inst.showValues ?? true,
                                first: indicatorPeers(instances, inst.id)[0]?.id === inst.id,
                                last: indicatorPeers(instances, inst.id).at(-1)?.id === inst.id,
                            };
                        })}
                        maxWidth={Math.max(80, (hostWidth || 800) - 16)}
                        onSettings={openSettings}
                        onToggle={id => patchInstance(id, { hidden: !instances.find(inst => inst.id === id)?.hidden })}
                        onRemove={removeIndicator} onDuplicate={duplicateIndicator} onMove={moveIndicator}
                        onFavorite={() => toggleFavorite('sma')}
                    />
                    {mainLegendInsts.filter(inst => inst.type !== 'sma').map(renderLegendRow)}
                </div>}
            <div ref={hostRef} className={styles.chartHost} data-chart-canvas="true">
                {loading && (
                    <div className={styles.emptyMsg}>
                        <AsyncStatus phase='loading' text={`載入 ${interval} K 線…`} className={panel.mono} />
                    </div>
                )}
                {empty && !loading && (
                    <div className={styles.emptyMsg}>
                        <AsyncStatus phase={historyError ? 'error' : 'empty'}
                            text={historyError ? 'K 線歷史無法取得，請更新歷史' : '無 K 線資料'}
                            className={panel.mono} />
                    </div>
                )}
                {(modeHintEl ||
                    workingOrders.length > 0 ||
                    triggers.length > 0) && (
                    <div className={styles.triggerList}>
                        {modeHintEl}
                        {workingOrders.map((t) => {
                            const price =
                                t.status.modified_price || t.order.price;
                            const remaining = remainingWorkingOrderQuantity(t);
                            return (
                                <div
                                    key={t.order.id}
                                    className={styles.triggerRow}
                                >
                                    <span
                                        className={
                                            panel.dirText[
                                                t.order.action === 'Buy'
                                                    ? 'up'
                                                    : 'down'
                                            ]
                                        }
                                    >
                                        委{t.order.action === 'Buy' ? '買' : '賣'}
                                        {remaining} @{fmtPrice(price)}
                                    </span>
                                    <Button size="compact" variant="ghost"
                                        className={styles.orderCancel}
                                        title='刪單'
                                        onClick={() =>
                                            cancelOrder(t.order.id)
                                                .then((trade) => {
                                                    // Cancelled, filled first, or a working-looking
                                                    // broker status whose cancel covers everything.
                                                    const summary = cancellationSummary([{ status: 'fulfilled', value: trade }]);
                                                    notify({
                                                        kind: summary.kind,
                                                        title: '刪單結果',
                                                        body: `${t.contract.code} @${fmtPrice(price)}：${summary.body}`,
                                                    });
                                                    onOrdersChangedRef.current?.();
                                                })
                                                .catch((e) =>
                                                    notify({
                                                        kind: 'err',
                                                        title: isCancelUnconfirmed(e) ? '刪單未確認' : '刪單失敗',
                                                        body:
                                                            e instanceof Error
                                                                ? e.message
                                                                : String(e),
                                                    }),
                                                )
                                        }
                                    >
                                        CANCEL
                                    </Button>
                                </div>
                            );
                        })}
                        {triggers.map((t) => (
                            <div key={t.id} className={styles.triggerRow}>
                                <span>
                                    {t.kind === 'stop' ? (
                                        <OctagonX size={10} />
                                    ) : t.kind === 'take' ? (
                                        <Crosshair size={10} />
                                    ) : (
                                        <Bell size={10} />
                                    )}{' '}
                                    {t.condition === 'below' ? '≤' : '≥'}
                                    {fmtPrice(t.price)}
                                    {t.kind !== 'alert' &&
                                        ` ${t.action === 'Buy' ? '買' : '賣'}${t.quantity}${t.orderLot === 'IntradayOdd' ? '股' : ''}`}
                                    {t.suspended && (
                                        <span title={t.suspended}> 未啟用</span>
                                    )}
                                    {t.pending && (
                                        <span title='離線期間已穿價，未自動送出；請在待確認視窗選擇送出、保留或取消'>
                                            {' '}待確認
                                        </span>
                                    )}
                                    {t.awaitingRecross && (
                                        <span title='價格回到觸價另一側後，再次穿價才會觸發'>
                                            {' '}待重新穿價
                                        </span>
                                    )}
                                    {!t.suspended &&
                                        t.kind !== 'alert' &&
                                        t.env !== currentProtectionEnv() && (
                                            <span title='建立於其他伺服器或模擬／正式模式，目前不執行'>
                                                {' '}未在此環境
                                            </span>
                                        )}
                                </span>
                                <Button size="compact" variant="destructive"
                                    className={styles.triggerRemove}
                                    onClick={() => removeTrigger(t.id)}
                                >
                                    <X size={10} />
                                </Button>
                            </div>
                        ))}
                    </div>
                )}
                {/* Opaque headers reserve their own strip above each pane's data. */}
                {instances.map((inst) => {
                    const def = DEF_BY_TYPE.get(inst.type);
                    if (!def || def.category !== 'pane' || inst.hidden) {
                        return null;
                    }
                    if (
                        inst.visibleTf &&
                        !inst.visibleTf.includes(tf.minutes)
                    ) {
                        return null;
                    }
                    const layout = paneLayouts[inst.id];
                    if (!layout) return null;
                    return (
                        <div
                            key={`pane-legend-${inst.id}`}
                            className={styles.paneLegend}
                            data-chart-readouts="pane"
                            data-pane-indicator={inst.type}
                            data-drawing-overlay
                            data-collapsed={layout.height < paneInfoHeight}
                            style={{ top: layout.top, height: Math.min(paneInfoHeight, layout.height), right: layout.axisWidth }}
                        >
                            {renderLegendRow(inst)}
                        </div>
                    );
                })}
                <ChartDrawingOverlays api={drawings} />
            </div>
            </div>
            <ChartObjectList api={drawings} />
            </div>
        </div>
    );
}

const DRAW_HINT: Record<string, string> = {
    horizontal: '點擊價位放置水平線',
    vertical: '點擊時間放置垂直線',
    trend: '點兩下決定起點與終點（按住 Shift 水平）',
    ray: '點兩下決定起點與方向（按住 Shift 水平）',
    extended: '點兩下決定斜率（按住 Shift 水平）',
    channel: '點兩下畫基準線（按住 Shift 水平），第三下決定通道寬度',
    box: '點兩下決定方框的兩個對角',
    fib: '點兩下：起點（1）到終點（0）',
    text: '點一下放置文字，輸入後按 Enter',
    measure: '點兩下量測價差、K 棒數與時間',
};

function drawingPnlPerPoint(
    contract: ContractBase,
    market: ChartOrderMarket | null | undefined,
    s: ChartOrderSettings,
): number | null {
    if (market === 'F') {
        const mult = (contract as { multiplier?: number }).multiplier;
        return mult && mult > 0 ? mult * s.qty : null;
    }
    if (market === 'S') return s.qty * (s.lot === 'IntradayOdd' ? 1 : 1000);
    return null;
}

// 最高標記用漲色、最低用跌色（跟著紅漲綠跌／綠漲紅跌設定）；字樣與底色
// 用圖表標籤的配色，壓在 K 棒上也看得清楚
function highLowColors(c: ChartColors): Pick<HighLowStyle, 'highColor' | 'lowColor' | 'labelBg' | 'border' | 'mutedText'> {
    return { highColor: c.up, lowColor: c.down, labelBg: c.labelBg, border: c.border, mutedText: c.text };
}
