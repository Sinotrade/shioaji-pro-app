import { canTrade } from '../lib/account-tradable';
import { reconcileAfterUnknownOutcome, reportOrderError, UPDATE_UNKNOWN_GUIDANCE } from '../lib/order-outcome';
import { RefreshButton } from './refresh-button';
import { fetchChartHistory, nextChartHistoryRevision } from '../lib/chart-history';
import { reloadAfterRecovery } from '../lib/chart-history-recovery';
import { checkQuoteQuota, EmptyAnswerError, emptyUnconfirmed, isQuotaUsedText, quotaMessage, QUOTA_CHECK_TTL_MS, QUOTA_RECHECK_MS, quotaUsedText } from '../lib/quote-quota';
import { PARTIAL_HISTORY_TEXT, scheduleRetry, sessionHistory, type SessionHistory } from '../lib/history-retry';
import { getApiBase } from '../lib/runtime';
// src/components/candle-chart.tsx — K-bar candlestick + volume chart
// (lightweight-charts v5), live-updated from the SSE tick stream.

import {
    AreaSeries,
    CandlestickSeries,
    ColorType,
    createChart,
    CrosshairMode,
    HistogramSeries,
    LineSeries,
    LineStyle,
    PriceScaleMode,
    type IChartApi,
    type IPriceLine,
    type ISeriesApi,
    type MouseEventParams,
    type SeriesDataItemTypeMap,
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
    TriangleAlert,
    Lock,
    LockOpen,
    Maximize2,
    MoreHorizontal,
    OctagonX,
    Settings2,
    Star,
    X,
} from 'lucide-react';
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
    CHART_INTERVALS,
    DEFAULT_CHART_INTERVAL,
    fetchDaysFor,
    intervalLabel,
    intervalMinutes,
    parseChartInterval,
    useChartBucketAnchor,
    useChartFavorites,
    type ChartInterval,
} from '../lib/chart-interval';
import { anchoredBarTime, bucketAnchorKind } from '../lib/chart-bucket-anchor';
import { ChartIntervalPicker } from './chart-interval-picker';
import { useChartShortcuts } from '../hooks/use-chart-shortcuts';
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
import { onAnyTick, onUsTickStreamReset, streamConnectionEpoch } from '../lib/stream';
import { useChartFills } from '../hooks/use-chart-fills';
import { highLowAvoid } from '../lib/chart-fill-marks';
import {
    chartFillColors, isLightColor, useChartFillBuy, useChartFillColor, useChartFillScope, useChartFillSell, useChartFillShape, useChartFillStyle,
    type ChartFillsState,
} from '../lib/chart-fill-prefs';
import { ChartFillDetails } from './chart-fill-details';
import { ChartFillSettings, FillShapeIcon } from './chart-fill-settings';
import { icon, iconButton } from './controls.css';
import * as fillStyles from './chart-fill-details.css';
import {
    colorWithOpacity,
    DEF_BY_TYPE,
    duplicateInstance,
    indicatorShownOnTf,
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
import {
    daySessionLabel,
    filterDaySession,
    hasNightSession,
    isDaySessionLabel,
    sessionKindOf,
    normalizeChartSessionMode,
    parseChartSessionMode,
    type ChartSessionMode,
} from '../lib/intraday-session';
import {
    IndicatorDialog,
    IndicatorSettingsModal,
} from './indicator-dialog';
// side-effect import順序：custom-indicators 在 module 載入時就把已存的
// 自訂指標註冊進 DEF_BY_TYPE，loadInstances() 的型別過濾才不會把它們丟掉
import { CustomFeed } from '../lib/custom-compute';
import { subscribeCustoms } from '../lib/custom-indicators';
import type { IndicatorPoint } from '../lib/indicators';
import { setHoverPickedPrice, setPickedPrice } from '../lib/price-sync';
import { useChartCrosshairFree } from '../lib/chart-price-prefs';
import { cancelOrder, updateOrderPrice } from '../lib/shioaji';
import { changeNotAppliedLater, changeResult, changeUnconfirmedNotice } from '../lib/change-confirm';
import { isSharedOrder, orderRowId } from '../lib/shared-order';
import { SharedOrderLock } from './shared-order-lock';
import { canUpdateOrderPrice } from '../lib/odd-lot';
import { isTrialFrame, realTrade } from '../lib/trial-frame';
import { sessionPrices } from '../lib/session-price';
import { lastOpen } from '../lib/limit-state';
import { resetEscCancelArm } from '../lib/esc-cancel-arm';
import { baseMode, getChartColors, useThemeSettings, themeKey as themeKeyOf } from '../lib/theme-store';
import {
    bandColors,
    bandRangeIn,
    PriceBandPrimitive,
    type PriceBandPoint,
} from '../lib/price-band';
import { addIndicatorLineSeries } from '../lib/gapped-line';
import { notify, placeQuickOrder } from '../lib/trade';
import { captureServerMode, type ServerModeGuard } from '../lib/server-info-store';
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
    chartOrderUnit,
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
import { chartExitPlan } from '../lib/chart-exit';
import { chartTouchPlan, type ChartTouchPlan } from '../lib/chart-touch';
import { accountConfirmLabel, requestOrderConfirm } from '../lib/order-confirm';
import { triggerCreditText } from '../lib/trigger-credit';
import { ensureAccounts, useAccounts } from '../lib/account-store';
import { loadOrderLotPreference, saveOrderLotPreference, QUICK_ORDER_LOTS } from '../lib/order-lot-preference';
import { accountMatches, resolveFlashAccount } from '../lib/flash-account';
import { flashAccountLabels } from '../lib/flash-display';
import { usePrivacyMode } from '../lib/privacy';
import { getRiskSettings, setRiskSettings, subscribeRiskSettings } from '../lib/risk';
import type { Account } from '../lib/types/portfolio';
import { ChartOrderButton, chartAccountLabel, type ChartOrderAccountView } from './chart-order-popover';
import { CANCEL_WAITING_NOTICE, cancelErrorNotice, cancellationSummary } from '../lib/trade-mutations';
import {
    addChartExit,
    addTrigger,
    removeTrigger,
    useTriggers,
} from '../lib/trigger-engine';
import { currentProtectionEnv, protectionEnvLabel } from '../lib/protection-env';
import type { ContractBase } from '../lib/types/contract';
import type { Candle } from '../lib/types/market';
import type { Action, Trade } from '../lib/types/order';
import { remainingWorkingOrderQuantity } from '../lib/working-order-quantity';
import { fmtNum, fmtPrice } from '../lib/utils/format';
import {
    aggregate,
    dateStrOffset,
    kbarsToCandles,
    nowWallClockUtc,
    wallClockToUtc,
} from '../lib/utils/kbars';
import { roundToTick, tickDecimals, tickSizeFor } from '../lib/utils/ticksize';
import { createOhlcStore } from '../lib/ohlc-legend';
import { HighLowLayer, type HighLowStyle } from '../lib/chart-highlow';
import type { ChartColors } from '../lib/theme-store';
import { OhlcLegend } from './ohlc-legend';
import * as styles from './candle-chart.css';
import { ChartDrawingOverlays, ChartDrawingTools, ChartObjectList, Popover } from './chart-drawing-tools';
import { ContextMenu } from '../ui';
import { toolDef } from '../lib/chart-drawings';
import { AsyncStatus } from './async-status';
import * as panel from './panel.css';
import { contractMarket, isWarrantContract } from '../lib/contract-market';
import { WARRANT_FLASH_TEXT, warrantMarketOrderBlock } from '../lib/warrant-rules';
import { orderStatusWithNumber } from '../lib/order-status-label';
import { contractLinkKey } from '../lib/contract-key';
import { getUsTickMeta, isUsRegularLabel, isUsRegularTrade, nyWallClockSec, subscribeUsSessionTicks, US_TRADING_DAY_SHIFT_SEC } from '../lib/us/us-quotes';
import {
    US_CHART_SESSIONS,
    usChartSessionLabel,
    usChartSessionOf,
    usChartSessionTitle,
    usChartSessionValue,
    usKbarSessions,
    usSessionAcceptsTrade,
    usSessionKind,
} from '../lib/us/us-chart-session';
import { createPriceFormatSync } from '../lib/chart-price-format';
import { useTickBandsVersion } from '../lib/tick-bands';
import { emptyCumulativeVolume, emptyPending, liveTradeVolume, mergePendingTrades, mergeTradeIntoBars, pushPending } from '../lib/chart-live-bars';
import { candleBarTime, candleMinuteLabel, twChartTrade, usChartTrade, type ChartTrade } from '../lib/chart-trade';
import { useNumberGrouping } from '../lib/number-format-prefs';

// 成交圖例列的圖示按鈕：共用的 iconButton，大小貼齊圖例列（不撐高列）
const fillCtrl = `${iconButton({ size: 'sm' })} ${fillStyles.legendCtrl}`;

// NOTE: the kbars API only serves 1-minute bars, so 1D aggregates a huge
// payload (a year of TXF ≈ 280k bars / 18MB) — keep the range tight enough
// to load on slow machines without looking dead。週期 id、分鐘數與載入天數見
// lib/chart-interval（#444：任意 1–240 分 K）

// 指標「在哪些週期顯示」的清單：預設週期＋常用（含自訂）＋目前週期，依分鐘排序
function indicatorTimeframes(favorites: readonly ChartInterval[], current: ChartInterval): { label: string; minutes: number }[] {
    const byMinutes = new Map<number, string>();
    for (const id of [...CHART_INTERVALS, ...favorites, current]) byMinutes.set(intervalMinutes(id), intervalLabel(id));
    return [...byMinutes].sort((x, y) => x[0] - y[0]).map(([minutes, label]) => ({ label, minutes }));
}

/** 打開右鍵選單那一刻的價位與會掛的單：選單開著時行情照走，選了掛的就是看到的那一張 */
interface ChartMenuPoint {
    price: number;
    Buy: ChartTouchPlan;
    Sell: ChartTouchPlan;
    account: Account | undefined;
    serverMode: ServerModeGuard;
    /** 商品與委託條件還是那一刻的（換走再換回來也不算） */
    isCurrent: () => boolean;
}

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
// #545／#552 每張圖記住各組查歷史時的成交筆數、各組重抓用的 revision 最多這麼多組
// （同 chart-history 快取的筆數上限）
const HISTORY_KEY_MEMO_MAX = 100;
/** 成交來源：台股＝商品（歷史含全盤，僅日盤只是畫法）；美股＝商品|盤別（歷史照盤別查） */
const tradeStreamKey = (quoteKey: string, us: boolean, usPick: string) => (us ? `${quoteKey}|${usPick}` : quoteKey);
// 明細「這根 K 棒」：提示框停留這麼久才算查看那根
const FILL_DWELL_MS = 300;

// 成交待確認時的處置：小視窗沒有委託分頁，要指回主視窗
const REFRESH_HINT = typeof location !== 'undefined' && new URLSearchParams(location.search).has('popout')
    ? '可到主視窗的委託分頁按更新' : '可到委託分頁按更新';

export type { ChartSessionMode };

export function CandleChart({
    panelId, startAlert,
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
    logScale: logScaleProp,
    onLogScaleChange,
    fills: fillsProp,
    onFillsChange,
    fillsReady = false,
    fillsNote,
    fillsHint,
    fillsRetain = false,
    fillsEnv = null,
}: {
    panelId?: string;
    /** 自選清單開啟的單次到價警示，仍由使用者點選價位。 */
    startAlert?: () => void;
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
    // 價格座標用對數（#415）：存法同 K 棒讀值。缺省 = 線性
    logScale?: boolean;
    onLogScaleChange?: (log: boolean) => void;
    // 成交標記在這張圖的狀態（on 顯示／hidden 暫時隱藏、圖例列留著／off 已移除、從「指標」加回）：存法同 K 棒讀值。缺省 = on
    fills?: ChartFillsState;
    onFillsChange?: (state: ChartFillsState) => void;
    // LiveCandleChart 以共享 owner 的環境證據與對帳狀態傳入；沒傳就視為尚未確認（不畫標記）。
    fillsReady?: boolean;
    // 成交來源未確認（fillsReady 為 false）時顯示在工具列的原因，例如「成交待對帳：串流中斷」
    fillsNote?: string;
    // 未確認時的處置說明；沒傳就請使用者到委託分頁按更新
    fillsHint?: string;
    // 待確認時可保留上次確認的淡色標記（LiveCandleChart 傳入；彈出視窗的主視窗鏡像失效時為 false）。沒傳就不保留
    fillsRetain?: boolean;
    // 目前的交易環境（null = 暫時未知）：換成另一個已知環境時清掉保留的標記
    fillsEnv?: string | null;
}) {
    const hostRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<IChartApi | null>(null);
    const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
    const volSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
    const lastBarRef = useRef<Candle | null>(null);
    // 價格軸小數位：每次載入與每筆成交依「目前商品＋價格」決定（美股未滿
    // 1 美元 4 位；換回台股恢復 2 位）
    // K 棒序列的價格格式：台股有跳動點的商品依跳動點顯示（#422：十字線、現價、委託線標籤都是可下單的價位）
    const priceFmtRef = useRef(createPriceFormatSync((priceFormat) => candleSeriesRef.current?.applyOptions({ priceFormat }), { snapToTick: true }));
    // 級距表（tick_rule）晚到：重新決定 minMove（formatter 本身每次都查最新級距）
    const tickBandsVersion = useTickBandsVersion();
    useEffect(() => {
        if (tickBandsVersion === 0) return;
        priceFmtRef.current.reset();
        priceFmtRef.current.sync(contract, lastBarRef.current?.close ?? lastPriceRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tickBandsVersion]);
    // 歷史載入中收到的成交（key＝這次載入的 loadKey）：歷史回來後併進
    // 歷史沒涵蓋的部分，空結果或載入失敗時整批補上；暫存滿了改重抓歷史
    const pendingTradesRef = useRef(emptyPending());
    const [localInterval, setLocalInterval] = useState<ChartInterval>(
        () => parseChartInterval(intervalProp) ?? DEFAULT_CHART_INTERVAL,
    );
    const interval = onIntervalChange
        ? (parseChartInterval(intervalProp) ?? DEFAULT_CHART_INTERVAL)
        : localInterval;
    const pickInterval = (id: ChartInterval) => {
        setLocalInterval(id);
        onIntervalChange?.(id);
    };
    const favoriteIntervals = useChartFavorites();
    // 僅日盤：aggregate 前濾掉夜盤 1 分 K、live 夜盤 tick 不入圖，指標
    // 也就只吃日盤 K 棒。只開給期貨、選擇權（日盤時間照商品），其他商品一律全盤
    // 存檔值只認已知值，其餘退回全盤
    // 美股：五個盤別（us-chart-session）— 一般盤＝預設 all，全時段＝ext（舊版的
    // 含盤前盤後），盤前 pre、盤後 after、夜盤 overnight。用獨立的值，台股的 all
    // 仍是 spec 省略的預設值，美股的選擇才能套版保留
    const propMode = parseChartSessionMode(sessionModeProp);
    const [localSessionMode, setLocalSessionMode] =
        useState<ChartSessionMode | undefined>(propMode);
    const usContract = contract.region === 'US';
    // 美股指數（SDK 1.8.1）：K 線只有一般盤，沒有逐筆成交 — 即時 K 棒由 quote_idx 併入（同台股指數），
    // 不顯示盤別選單
    const usIndex = usContract && contract.security_type === 'IND';
    // 換商品後沿用的值只取這個商品認得的（台股不認美股盤別、美股不認僅日盤）
    const sessionPick = normalizeChartSessionMode(
        (onSessionModeChange ? propMode : localSessionMode) ?? 'all',
        usContract,
    );
    const canDayOnly = hasNightSession(sessionKindOf(contract));
    const dayOnly = canDayOnly && sessionPick === 'day';
    // 美股盤別：歷史帶對應的 sessions；即時成交依 session 欄位併入（美股指數只有一般盤）
    const usPick = usChartSessionOf(usContract && !usIndex ? sessionPick : undefined);
    const usExtended = usContract && usPick !== 'regular';
    const [usSessionMenuOpen, setUsSessionMenuOpen] = useState(false);
    // N 分 K 起算點（全域設定，#421）：從開盤起算時的時段種類（null＝整點對齊）。歷史 aggregate、即時成交、
    // 成交標記用同一個；只有 2–240 分 K、商品有時段表時才有作用，其他情況切換設定不必重建
    const anchorPref = bucketAnchorKind(useChartBucketAnchor(), usContract ? usSessionKind(usPick) : sessionKindOf(contract));
    const anchorKind = intervalMinutes(interval) > 1 && intervalMinutes(interval) < 1440 ? anchorPref : null;
    // 載入／即時判斷用的時段鍵（全盤、僅日盤、美股盤別）＋起算點：換切法要整組重建 K 棒
    //（歷史快取與重抓記號用另外的 historyKey，不分週期與起算點，#552）
    const sessionKey = `${dayOnly ? 'day' : usContract ? usPick : 'all'}${anchorKind ? '|open' : ''}`;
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
    const highLowRef = useRef<HighLowLayer | null>(null);
    const [localLogScale, setLocalLogScale] = useState(logScaleProp ?? false);
    const logScale = onLogScaleChange ? logScaleProp === true : localLogScale;
    const toggleLogScale = () => {
        setLocalLogScale(!logScale);
        onLogScaleChange?.(!logScale);
    };
    const [localFills, setLocalFills] = useState<ChartFillsState>(fillsProp ?? 'on');
    const fills = onFillsChange ? fillsProp ?? 'on' : localFills;
    const showFills = fills === 'on';
    const setFills = (state: ChartFillsState) => {
        setLocalFills(state);
        onFillsChange?.(state);
    };
    // 設定面板（圖例列「成交」或「指標」打開）：錨點是圖例列，用 state 存元素，剛加回來那一列掛上後才定位
    const [fillSettingsOpen, setFillSettingsOpen] = useState(false);
    const [fillLegendEl, setFillLegendEl] = useState<HTMLElement | null>(null);
    // 要調外觀就要看得到：隱藏中或已移除時先恢復顯示
    const openFillSettings = () => {
        if (fills !== 'on') setFills('on');
        setFillSettingsOpen(true);
    };
    const toggleFillSettings = () => (fillSettingsOpen ? setFillSettingsOpen(false) : openFillSettings());
    const setFillsClosing = (state: ChartFillsState) => {
        setFillSettingsOpen(false);
        setFills(state);
    };
    // 從「指標」打開設定會當場拿掉全視窗遮罩：雙擊那一列的第二下不能穿到底下的閃電下單、刪單鈕或已武裝的圖。
    // 按圖例列的 × 會整列移除，下面的委託列移到游標下：雙擊 × 的第二下不能按到 CANCEL（直接刪單、不經確認）。
    // 透明遮罩接住雙擊間隔內的點擊；在 window 就攔下，剛打開的設定面板也不會當成點外面而關掉
    const [clickShield, setClickShield] = useState(false);
    useEffect(() => {
        if (!clickShield) return;
        const swallow = (e: Event) => {
            // 鍵盤按下按鈕產生的 click（detail 0）不是雙擊的第二下：放行，剛打開的面板可以馬上用鍵盤操作
            if (e.type === 'click' && (e as MouseEvent).detail === 0) return;
            // 第二下按在遮罩上：擋掉預設的焦點移動，面板裡的焦點才不會掉到 body
            if (e.type === 'mousedown') e.preventDefault();
            e.stopPropagation();
        };
        const types = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick'];
        types.forEach((t) => window.addEventListener(t, swallow, true));
        const timer = setTimeout(() => setClickShield(false), 500);
        return () => {
            clearTimeout(timer);
            types.forEach((t) => window.removeEventListener(t, swallow, true));
        };
    }, [clickShield]);
    const [fillListOpen, setFillListOpen] = useState(false);
    // 明細「這根 K 棒」：最近查看的那根（提示框停留夠久才算，移到工具列途中掠過的別根不算；render 時寫 ref，不多 render；用一次就忘，不設時間限制）
    const lastFillBarRef = useRef<{ scope: string; time: number } | null>(null);
    // 目前提示框是哪一根、從什麼時候開始顯示（換根或消失時才判斷停留夠不夠久）
    const tipBarRef = useRef<{ scope: string; time: number; since: number } | null>(null);
    // 讀值列自己訂閱這個 store：讀值變動只重繪讀值列
    const ohlcStore = useMemo(createOhlcStore, []);
    const [hostWidth, setHostWidth] = useState(0);
    const [empty, setEmpty] = useState(false);
    const [loading, setLoading] = useState(false);
    const [historyError, setHistoryError] = useState(false);
    const [historyQuota, setHistoryQuota] = useState<string | null>(null); // 流量用完的說明（#650）
    // 歷史斷層自癒（issue #18）：開盤前抓的歷史可能缺少上游尚未發布的
    // 跨午夜夜盤段，live 進來出現大斷層時補抓一次
    const [historySeq, setHistorySeq] = useState(0);
    // 連線恢復後重抓（#398）：只換失敗那份歷史的 revision（keyRevisionRef），這裡只負責重跑載入
    const [recoverySeq, setRecoverySeq] = useState(0);
    // 部分歷史沒有查到（#650）：圖上的說明；載入後等第一筆行情比對有沒有缺；哪些重查過了；
    // 等重查或等重置時不另外補抓斷層
    const [historyNotice, setHistoryNotice] = useState<string | null>(null);
    const [historyWatch, setHistoryWatch] = useState<{ last: number; askedAt: number; settle: (state: SessionHistory) => void } | null>(null);
    const historyRetriedRef = useRef(new Set<string>());
    const historyHoldRef = useRef(false);
    const gapReloadAtRef = useRef(0);
    // #545／#552 切走再切回來：快取的歷史停在當初查的時間點，之後即時畫的 K 棒在重建時丟掉、
    // 切走期間這組也沒收成交。送出查詢之後這張圖收過這份歷史涵蓋的成交，快取就已過時：
    // 這份歷史用新的 revision 重抓一次，否則當下 K 棒少掉這段成交（開盤價、量不對；空結果則
    // 把剛畫的 K 棒清掉）。沒收過成交照舊沿用快取、查詢失敗也照舊沿用（重建不反覆重打，
    // ADR 0002）；只換這一份的 revision，其他份不跟著重抓。
    // 「一份歷史」＝同一個查詢：商品|美股盤別|查詢日期範圍（週期不同但天數相同、台股全盤／
    // 僅日盤都共用同一份；換日就是另一份）；成交依來源（商品|美股盤別）計數，美股一筆成交算進每個收它的盤別
    const tradeSeqRef = useRef(new Map<string, number>());
    // 歷史 → 這份目前用的 revision、送出查詢時的成交筆數、查詢失敗
    const historyMemoRef = useRef(new Map<string, { rev: number; seq: number; failed?: boolean }>());
    const keyRevisionRef = useRef(new Map<string, number>());
    // 台股行情 store 的報價在換週期／盤別時會重播、掛上圖時已有的是之前的報價：
    // 只算這個商品掛上之後換過的新報價
    const seenQuoteRef = useRef<{ key: string; quote: unknown }>({ key: '', quote: undefined });
    const remember = <V,>(m: Map<string, V>, key: string, v: V) => {
        m.delete(key);
        m.set(key, v);
        if (m.size > HISTORY_KEY_MEMO_MAX) m.delete(m.keys().next().value!);
    };
    const countTrade = (stream: string) => {
        const n = tradeSeqRef.current.get(stream);
        if (n === undefined) remember(tradeSeqRef.current, stream, 1);
        else tradeSeqRef.current.set(stream, n + 1);
    };
    // 覆蓋率自癒（issue #18 二報）：live 斷層觸發的那次補抓常常太早
    // （上游還沒發布），live bar 一堆積洞就變「內部洞」再也偵測不到 —
    // 載入後直接驗覆蓋率，有缺口就退避排程重抓直到上游補齊（封頂）
    // ticks must NOT touch the series until history for the current
    // (symbol, timeframe) is in place — updating a freshly-switched series
    // with a bucket older than its last point makes lightweight-charts
    // throw inside the effect, which unmounts the whole app (issue #1)
    const loadedKeyRef = useRef('');
    // 圖上目前畫的是哪一組（商品|週期|僅日盤）— 換組時同步清圖
    const drawnKeyRef = useRef('');
    // 美股（region US）走同一張圖：行情 key 是 US:CODE、歷史由 chart-history
    // 轉接美股 kbars、即時成交逐筆併入（見下方美股 effect）；圖上下單、委託線、
    // 觸價警示是台股功能，美股不顯示
    const isUs = contract.region === 'US';
    // 時段切換鈕：台股期選是單一切換鈕（亮＝僅日盤）；美股同一個位置是盤別
    // 選單（見工具列）
    const sessionBtn: { active: boolean; label: string; title: string; next: ChartSessionMode } = isUs
        ? {
              active: usExtended,
              label: usChartSessionLabel(usPick),
              title: `時段：${usChartSessionTitle(usPick)} — 點選切換`,
              next: usChartSessionValue(usPick),
          }
        : {
              active: dayOnly,
              label: '日盤',
              title: dayOnly
                  ? `僅日盤（${daySessionLabel(sessionKindOf(contract))}），指標也只用日盤計算 — 點擊切回全盤`
                  : `全盤（日盤＋夜盤）— 點擊改為僅日盤 ${daySessionLabel(sessionKindOf(contract))}`,
              next: dayOnly ? 'all' : 'day',
          };
    const kind = usContract ? usSessionKind(usPick) : sessionKindOf(contract);
    // 日 K 分桶：美股交易日在美東 21:00 換日（夜盤 21:00–24:00 歸下一個交易日）
    const dayShift = usContract ? US_TRADING_DAY_SHIFT_SEC : 0;
    const usSessions = usContract ? usKbarSessions(usPick) : undefined;
    const quoteKey = contractLinkKey(contract);
    const quote = useQuote(quoteKey);
    // 同一組 (週期, 台股/美股) 給同一個物件：載入歷史的 effect 依賴它
    const tf = useMemo(() => {
        const minutes = intervalMinutes(interval);
        return { label: intervalLabel(interval), minutes, days: fetchDaysFor(minutes, isUs) };
    }, [interval, isUs]);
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
    // 圖上的文字（K 棒讀值、最高最低標記）跟著設定「數字千分位」重畫
    const grouping = useNumberGrouping();
    const [mode, setMode] = useState<TradeMode>('observe');
    // 圖表下單設定（#204）：每張圖自己一組（每市場一份），缺省取「設為預設」
    const orderMarket: ChartOrderMarket | null = isUs ? null : contractMarket(contract.security_type);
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
    const [legendMenuFor, setLegendMenuFor] = useState<string | null>(null);
    // legend live values: instId -> per-output {label,text,color}
    const [legendValues, setLegendValues] = useState<
        Record<string, { label: string; text: string; color: string }[]>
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
            }[]
        >(),
    );
    const legendRafRef = useRef(false);
    // 同一個 frame 內多次 crosshair 事件只處理最後一次（游標停下時讀值
    // 對準游標最後所在的 K 棒）
    const crosshairParamRef = useRef<MouseEventParams | null>(null);
    // sub-pane layout memory: instId -> pane index（上次重建的配置）與
    // instId -> 高度 px（使用者拖出來的上下圖比例，重建時還原）
    const paneAssignRef = useRef(new Map<string, number>());
    // stretch factor 是比例值 — 用它保存/還原上下圖比例才不會像 px
    // 高度那樣每次重建累積捨入漂移；'__main' 鍵保存主圖那份
    const paneStretchRef = useRef(new Map<string, number>());
    const paneHeightsRef = useRef(new Map<string, number>());
    // 副圖 legend 定位：instId -> pane 在 chartHost 內的 top offset px
    const [paneTops, setPaneTops] = useState<Record<string, number>>({});
    const paneRoRef = useRef<ResizeObserver | null>(null);
    const [dataVersion, setDataVersion] = useState(0);
    const barsRef = useRef<Candle[]>([]);
    // raw 1-min candles backing the current view — history pages merge here
    // and re-aggregate so buckets spanning a page seam stay correct
    const rawRef = useRef<Candle[]>([]);
    const loadMoreRef = useRef<(() => void) | null>(null);
    const indSeriesRef = useRef<ISeriesApi<'Line' | 'Histogram'>[]>([]);
    // 觸價警示與委託線只有台股（美股委託走下單／閃電面板與委託分頁）
    // 時間條件（指定時間送單、收盤前平倉、括號單的時間出場）沒有觸發價，圖上不畫線、不列標籤
    const triggers = useTriggers().filter((t) => !isUs && t.code === contract.code && !t.time);
    // 停損停利二擇一：同組的另一邊（圖上標 OCO）
    const pairedOf = (t: (typeof triggers)[number]) =>
        t.group ? triggers.find((x) => x.id !== t.id && x.group === t.group && x.env === t.env) : undefined;
    const workingOrders = useMemo(
        () =>
            isUs ? [] : trades.filter(
                (t) =>
                    (t.contract.code === contract.code ||
                        (contract.target_code &&
                            t.contract.code === contract.target_code)) &&
                    remainingWorkingOrderQuantity(t) > 0,
            ),
        [trades, contract, isUs],
    );
    const workingOrdersRef = useRef(workingOrders);
    workingOrdersRef.current = workingOrders;
    const orderLinesRef = useRef(new Map<string, IPriceLine>());
    // 'all'：連不能改價的線（零股）也算 — 鎖定時「點在線上不下單」要涵蓋圖上每一條委託線
    // 'draggable'：只找可改價的線；零股委託不能改價（#204）。離游標最近的是不能改價的共用編號
    // 委託（#563）時當作沒有，不改抓旁邊那條
    const findOrderLine = (y: number, scope: 'all' | 'draggable') => {
        const series = candleSeriesRef.current;
        if (!series) return null;
        // 兩條線很近時抓離游標最近的那條；距離相同取先出現的，但不能改價的（#563）讓給可以改的
        let best: { trade: Trade; line: IPriceLine; coord: number } | null = null;
        for (const t of workingOrdersRef.current) {
            if (scope === 'draggable' && !canUpdateOrderPrice(t.order)) continue;
            const line = orderLinesRef.current.get(orderRowId(t));
            if (!line) continue;
            const coord = series.priceToCoordinate(line.options().price);
            if (coord !== null && Math.abs(coord - y) <= 6 &&
                (!best || Math.abs(coord - y) < Math.abs(best.coord - y)
                    || (Math.abs(coord - y) === Math.abs(best.coord - y) && isSharedOrder(best.trade) && !isSharedOrder(t)))) {
                best = { trade: t, line, coord };
            }
        }
        return scope === 'draggable' && best && isSharedOrder(best.trade) ? null : best;
    };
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
    // 只碰 ref 與 setMode，事件處理器可直接呼叫；同一個事件內的 click 不等 render 就已解除
    const disarmTrade = () => {
        modeRef.current = 'observe';
        armedDrawingSequenceRef.current = null;
        setMode('observe');
    };
    // 美股圖沒有交易工具：從台股切過來時連警示模式也一併解除
    const disarm = mode !== 'observe' && (isUs || (mode !== 'alert' && armedTradeKeyRef.current !== tradeKey));
    if (disarm) {
        modeRef.current = 'observe';
        armedDrawingSequenceRef.current = null;
        setMode('observe');
    }
    // 這次 render 的模式（解除的那次 render 不再顯示提示）
    const shownMode: TradeMode = disarm ? 'observe' : mode;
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
    oddLastRef.current = Number(realTrade(oddChartQuote)?.close) || null; // 試撮不算成交

    // legend readout — crosshair position when hovering, latest bar otherwise
    const fmtLegendVal = (v: number, precision?: number) =>
        precision !== undefined
            ? v.toFixed(precision)
            : Math.abs(v) >= 10000
              ? fmtNum(v, { max: 0 })
              : Math.abs(v) >= 100
                ? v.toFixed(1)
                : v.toFixed(2);
    const updateLegend = (param?: MouseEventParams) => {
        const out: Record<
            string,
            { label: string; text: string; color: string }[]
        > = {};
        legendMetaRef.current.forEach((metas, instId) => {
            out[instId] = metas.map((m) => {
                let v = m.last;
                const d = param?.seriesData?.get(m.series) as
                    | { value?: number }
                    | undefined;
                if (d && typeof d.value === 'number') v = d.value;
                return {
                    label: m.label,
                    text:
                        v === undefined
                            ? '—'
                            : fmtLegendVal(v, m.precision),
                    color: m.color,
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
        const vol = chart.addSeries(HistogramSeries, {
            priceFormat: { type: 'volume' },
            priceScaleId: 'vol',
        });
        chart.priceScale('vol').applyOptions({
            scaleMargins: { top: 0.82, bottom: 0 },
        });
        chartRef.current = chart;
        candleSeriesRef.current = candles;
        volSeriesRef.current = vol;
        priceFmtRef.current.reset(); // 新 series：下一次 sync 一定套用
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
            // 副圖的 y 是該窗格自己的座標，換算成主圖價格會是別的價位：不下單、也不帶價
            if (!param.point || param.paneIndex) return;
            if (m !== 'observe') {
                // 委託線的滑鼠按下由下方拖曳 effect 接手，不會走到這裡；觸控沒有 mousedown，
                // 或按在線旁、放開時落在線上，都在這裡擋。點在自己的委託線上不新增委託：
                // 可改價的線解除點價，鎖定或不能改價（零股）的線維持點價，與滑鼠一致
                if (!getRiskSettings().orderLineLock && findOrderLine(param.point.y, 'draggable')) {
                    disarmTrade();
                    return;
                }
                if (findOrderLine(param.point.y, 'all')) return;
                // 觸控可直接觸發圖表點擊，沒有先經過 mousedown。選取文字會同步解除點價。
                const textId = drawingsRef.current?.editableTextAt(param.point);
                if (textId) {
                    drawingsRef.current?.select(textId);
                    return;
                }
            }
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
                notify({ kind: 'err', title: '圖表下單未送出', body: view.missing ? '圖表設定的固定帳號已不可用，請在下單設定重新選擇' : chartAccountLabel(view) });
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
            // 只保護現有部位（chart-exit）：方向與數量看持倉，沒有持倉不建立；
            // 停損與停利由觸價引擎配成二擇一
            const fields = chartTriggerFields(settings, market);
            const fixed = view.following ? undefined : { account };
            const plan = chartExitPlan({
                market, kind: m, account: account as Account, orderCode: c.target_code || c.code,
                label: c.code, price, ref, qty,
                ...(fields.orderLot ? { orderLot: fields.orderLot } : {}),
            });
            if (!plan.ok) {
                notify({ kind: 'err', title: `${m === 'stop' ? '停損' : '停利'}未建立`, body: plan.reason });
                return;
            }
            if (plan.quantity < qty) {
                notify({ kind: 'info', title: `${m === 'stop' ? '停損' : '停利'}數量依持倉調整`,
                    body: `設定 ${qty} ${plan.unit}，持倉只有 ${plan.held} ${plan.unit}，以 ${plan.quantity} ${plan.unit} 建立` });
            }
            void addChartExit({
                code: c.code,
                condition: plan.condition,
                price,
                action: plan.action,
                quantity: plan.quantity,
                kind: m,
                ...fields,
            }, c, fixed);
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
            if (!param.point || param.paneIndex) return; // 副圖的 y 不是主圖價位
            const raw = candles.coordinateToPrice(param.point.y);
            if (raw === null) return;
            const c = contractRef.current;
            // 游標移動帶價受設定控制（#58，預設關閉）；點擊帶價不受影響
            setHoverPickedPrice(c.code, roundToTick(c, Number(raw)));
        });

        // TradingView-style infinite history: panning near the left edge
        // pulls an older page of kbars (handler injected by the load effect)
        chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
            if (range && range.from < 30) loadMoreRef.current?.();
        });

        return () => {
            chart.remove();
            chartRef.current = null;
            candleSeriesRef.current = null;
            volSeriesRef.current = null;
            highLowRef.current = null;
        };
    }, []);

    // keep latest theme readable inside the chart-creation effect
    const themeSettingsRef = useRef(themeSettings);
    themeSettingsRef.current = themeSettings;

    // restyle chart on theme change
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart) return;
        chart.applyOptions({
            layout: { textColor: colors.text },
            grid: {
                vertLines: { color: colors.grid },
                horzLines: { color: colors.grid },
            },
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
    }, [themeKey]);

    // recolor volume bars from cached data on theme change — never refetch
    useEffect(() => {
        const bars = barsRef.current;
        if (bars.length === 0) return;
        volSeriesRef.current?.setData(
            bars.map((b) => ({
                time: b.time as UTCTimestamp,
                value: b.volume,
                color: b.close >= b.open ? colors.upVol : colors.downVol,
            })),
        );
    }, [themeKey]);

    // K 棒讀值：歷史載入／換商品／換週期後重算
    useEffect(() => {
        ohlcStore.bump();
    }, [dataVersion, ohlcStore]);

    // 設定「數字千分位」切換：K 棒讀值與指標讀值重算（最高最低標記在下面的 effect）
    useEffect(() => {
        ohlcStore.bump();
        updateLegendRef.current();
    }, [grouping, ohlcStore]);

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

    // 價格座標模式（#415）：只改主圖右側價格軸；均線等疊在主圖的指標與畫圖都用同一個軸換算，
    // 成交量（vol）與副圖指標各有自己的軸不受影響。組合商品的價差可能是負的，對數軸畫不出來，一律線性
    const priceScaleLog = logScale && !isCombo;
    useEffect(() => {
        // 一併打開自動縮放：手動拖過價格軸（autoScale 關閉）後切換，會用舊的價格範圍換算，K 棒可能跑出畫面
        chartRef.current?.priceScale('right').applyOptions({
            mode: priceScaleLog ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
            autoScale: true,
        });
    }, [priceScaleLog]);

    // 最高／最低標記：顯示開關、主題配色、價格小數位（與 K 棒讀值一致）
    useEffect(() => {
        highLowRef.current?.setStyle({
            ...highLowColors(colors),
            visible: showHighLow,
            format: (price: number) => {
                const d = Math.max(0, Math.min(8, ohlcDecimals(price)));
                return fmtNum(price, { min: d, max: d });
            },
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showHighLow, themeKey, ohlcDecimals, grouping]);

    // load kbars on symbol/timeframe change; pages of older history are
    // pulled on demand by the visible-range subscription (loadMoreRef)
    useEffect(() => {
        let cancelled = false;
        let stopWaiting = () => {};
        const loadKey = `${contractLinkKey(contract)}|${tf.minutes}|${sessionKey}`;
        const barOfLabel = (label: number) => anchoredBarTime(anchorKind, label, tf.minutes, dayShift);
        loadedKeyRef.current = ''; // freeze tick updates while loading — 期間的成交先暫存
        unpaintedRef.current = { key: '', bars: [] }; // 還沒畫的是舊 K 棒物件，不能再畫
        replayDueRef.current = true; // 行情 store 目前那一筆補進這一組（見下方 replay）
        pendingTradesRef.current = emptyPending(loadKey);
        const toRaw = (k: Parameters<typeof kbarsToCandles>[0]) => {
            const raw = kbarsToCandles(k);
            return dayOnly
                ? filterDaySession(sessionKindOf(contract), raw)
                : raw;
        };
        lastBarRef.current = null;
        loadMoreRef.current = null;
        // 換商品/週期/全盤↔日盤：新歷史回來前立刻清掉前一組 K 棒 —
        // 請求還在路上（或卡住）時，不能在「日盤」亮著的狀態下繼續掛著
        // 日夜盤混合的舊 K 棒。同組重載（更新歷史/斷層補抓）不清，免閃
        if (drawnKeyRef.current !== loadKey) {
            drawnKeyRef.current = loadKey;
            candleSeriesRef.current?.setData([]);
            volSeriesRef.current?.setData([]);
            barsRef.current = [];
            rawRef.current = [];
            gapReloadAtRef.current = 0;
            setHistoryNotice(null);
            setDataVersion((v) => v + 1); // 指標跟著清
        }
        setEmpty(false);
        setLoading(true);
        setHistoryError(false);
        const clearSeries = () => {
            // the series must never keep a stale timeframe's data — a later
            // tick bucketed for the new timeframe would be "older" than the
            // stale tail and crash the chart library
            candleSeriesRef.current?.setData([]);
            volSeriesRef.current?.setData([]);
            barsRef.current = [];
            rawRef.current = [];
            setDataVersion((v) => v + 1);
            lastBarRef.current = null;
            priceFmtRef.current.sync(contract, lastPriceRef.current);
            loadedKeyRef.current = loadKey; // live bars may build from here
        };
        // 載入期間暫存的成交：1 分 K 標籤比歷史最後一根新的才補（之前的已在
        // 歷史裡），先在記憶體併成 K 棒，回傳整組讓呼叫端一次畫出。暫存滿過
        //（中間有成交沒記到）→ 排一次歷史重抓，不讓缺的量就這樣掉了
        // 暫存裡最新的一筆在歷史之後（不在歷史裡）：累計基準就是它，不用重新記
        let newestPendingPastHistory = false;
        const takePending = (bars: Candle[], coveredLabel: number): Candle | null => {
            const pend = pendingTradesRef.current;
            pendingTradesRef.current = emptyPending();
            if (pend.key !== loadKey) return bars[bars.length - 1] ?? null;
            const newest = pend.trades[pend.trades.length - 1];
            newestPendingPastHistory = !!newest && candleMinuteLabel(kind, newest.time) > coveredLabel;
            if (pend.overflow) setHistorySeq(nextChartHistoryRevision());
            return mergePendingTrades(
                bars,
                pend.trades,
                coveredLabel,
                (t) => candleMinuteLabel(kind, t),
                (label, t) => (dayOnly && !isDaySessionLabel(kind, label) ? null : candleBarTime(kind, t, tf.minutes, anchorKind)),
            );
        };
        // 沒有歷史（空結果／失敗）：載入期間的成交全部補上，有就清掉空狀態
        const drawPendingOnly = () => {
            const bars: Candle[] = [];
            const tail = takePending(bars, -Infinity);
            if (!tail) return;
            priceFmtRef.current.sync(contract, tail.close);
            applyBars(bars);
            lastBarRef.current = tail;
            setEmpty(false);
            setHistoryError(false);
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
            volSeriesRef.current?.setData(
                bars.map((b) => ({
                    time: b.time as UTCTimestamp,
                    value: b.volume,
                    color: b.close >= b.open ? colors.upVol : colors.downVol,
                })),
            );
            barsRef.current = bars;
            setDataVersion((v) => v + 1);
        };

        // ---- older-history paging (TradingView-style infinite scroll) ----
        let oldestDay: number = tf.days; // days-ago covered so far
        let holdPagesUntil = 0; // 流量用完：先不翻更舊的，也不算到底（#650）
        let fetching = false;
        let dryPages = 0; // consecutive empty pages → assume exhausted
        const loadMore = () => {
            if (fetching || cancelled) return;
            if (loadedKeyRef.current !== loadKey) return;
            if (dryPages >= 3 || oldestDay >= MAX_HISTORY_DAYS || Date.now() < holdPagesUntil) return;
            fetching = true;
            const from = Math.min(oldestDay + tf.days, MAX_HISTORY_DAYS);
            fetchChartHistory(
                contract,
                dateStrOffset(from),
                dateStrOffset(oldestDay + 1),
                // 長區間翻頁量大 — 放寬 timeout，timeout 誤計 dryPages
                // 會讓無限捲動提早罷工
                { timeoutMs: 30_000, usSessions },
            )
                .then((k) => {
                    if (cancelled || loadedKeyRef.current !== loadKey) return;
                    oldestDay = from;
                    pagedDaysRef.current = { key: loadKey, days: from };
                    const boundary = rawRef.current[0]?.time ?? Infinity;
                    const older = toRaw(k).filter(
                        (b) => b.time < boundary,
                    );
                    if (older.length === 0) {
                        dryPages += 1;
                        return;
                    }
                    dryPages = 0;
                    rawRef.current = [...older, ...rawRef.current];
                    const bars = aggregate(rawRef.current, tf.minutes, dayShift, barOfLabel);
                    // re-attach the live tail built from ticks since load —
                    // raw history doesn't contain those bars
                    const existing = barsRef.current;
                    const lastAgg =
                        bars.length > 0
                            ? bars[bars.length - 1]!.time
                            : -Infinity;
                    for (const b of existing) {
                        if (b.time === lastAgg) bars[bars.length - 1] = b;
                        else if (b.time > lastAgg) bars.push(b);
                    }
                    applyBars(bars);
                })
                .catch((error: unknown) => {
                    if (error instanceof EmptyAnswerError) {
                        holdPagesUntil = Date.now() + (error.quota === 'used' ? QUOTA_RECHECK_MS : QUOTA_CHECK_TTL_MS);
                        return;
                    }
                    dryPages += 1;
                })
                .finally(() => {
                    fetching = false;
                });
        };

        // #545／#552 這份歷史送出查詢之後收過成交：換新的 revision 重抓。之後重建照用這個
        // revision（沿用這次的結果）；更新歷史／斷層補抓的 revision 較新時用那個。
        // 送出時就記下成交筆數：查詢還在路上時切回來不重複送，載入期間的成交下次切回來才補抓
        const stream = tradeStreamKey(contractLinkKey(contract), usContract, usPick);
        const historyKey = `${stream}|${dateStrOffset(tf.days)}|${dateStrOffset(0)}`;
        const tradeSeq = tradeSeqRef.current.get(stream) ?? 0;
        let revision = Math.max(historySeq, keyRevisionRef.current.get(historyKey) ?? 0);
        const memo = historyMemoRef.current.get(historyKey);
        if (memo?.rev === revision && !memo.failed && tradeSeq > memo.seq) {
            revision = nextChartHistoryRevision();
            remember(keyRevisionRef.current, historyKey, revision);
        }
        if (memo?.rev !== revision) remember(historyMemoRef.current, historyKey, { rev: revision, seq: tradeSeq });
        const [start, end] = [dateStrOffset(tf.days), dateStrOffset(0)];
        // 這一組已經有畫：留著（含即時畫的），接上載入期間的成交
        const keepDrawn = () => {
            const bars = barsRef.current;
            const raw = rawRef.current;
            // 重抓時補進來的「行情 store 目前那一筆」早就畫過，不重複加量
            const pend = pendingTradesRef.current;
            pend.trades = pend.trades.filter((t) => t !== replayedTradeRef.current);
            const tail = takePending(bars, raw[raw.length - 1]?.time ?? -Infinity);
            applyBars(bars);
            lastBarRef.current = tail;
            loadedKeyRef.current = loadKey;
            if (pagedDaysRef.current.key === loadKey) oldestDay = pagedDaysRef.current.days;
            loadMoreRef.current = loadMore;
        };
        // 部分歷史沒有查到（#650）：流量用完就等恢復；否則再查一次（見 history-retry），
        // 還是沒有就請使用者更新。離開這一組（換商品、關閉、手動更新）時由 cleanup 取消
        const reload = (next: number) => {
            remember(keyRevisionRef.current, historyKey, next);
            setRecoverySeq(next);
        };
        const waitForReset = () => {
            if (cancelled) return;
            historyHoldRef.current = true;
            setHistoryNotice(quotaUsedText());
            stopWaiting();
            stopWaiting = reloadAfterRecovery(new EmptyAnswerError('used'), { contract, start, end, revision }, reload);
        };
        const settle = (state: SessionHistory) => {
            if (cancelled) return;
            const retried = historyRetriedRef.current.has(historyKey);
            if (state === 'early') {
                // 開盤前後查的本來就沒有這一盤：不多查一次歷史，只看流量是不是用完了
                void checkQuoteQuota().then((quota) => {
                    if (quota === 'used' && !cancelled && !historyHoldRef.current) waitForReset();
                });
                return;
            }
            if (state !== 'missing') {
                historyRetriedRef.current.delete(historyKey);
                setHistoryNotice(null);
                return;
            }
            historyHoldRef.current = true;
            void checkQuoteQuota().then((quota) => {
                if (cancelled) return;
                if (quota === 'used') waitForReset();
                else if (retried) {
                    historyHoldRef.current = false;
                    setHistoryNotice(PARTIAL_HISTORY_TEXT);
                } else {
                    stopWaiting();
                    stopWaiting = scheduleRetry(`chart|${JSON.stringify([getApiBase(), contract, start, end])}`, (next) => {
                        historyRetriedRef.current.add(historyKey);
                        reload(next);
                    }, waitForReset);
                }
            });
        };
        setHistoryWatch(null);
        historyHoldRef.current = false;
        const askedAt = nowWallClockUtc();
        fetchChartHistory(contract, start, end, {
            revision,
            timeoutMs: 30_000, // 大週期初載可達數十天，不能用 10s
            usSessions,
        })
            .then((k) => {
                if (cancelled || !candleSeriesRef.current) return;
                // 美股延長時段：歷史本身就照盤別回（kbars 帶 sessions）
                const raw = toRaw(k);
                const bars = aggregate(raw, tf.minutes, dayShift, barOfLabel);
                if (!usContract) {
                    const newest = k.datetime[k.datetime.length - 1];
                    const last = newest ? wallClockToUtc(newest) : -Infinity;
                    setHistoryWatch({ last, askedAt, settle });
                    // 平日還沒有今天的：流量用完的話，收盤後沒有成交可以比對也要說明
                    const now = nowWallClockUtc();
                    const weekday = new Date(now * 1000).getUTCDay();
                    if (last >= now - (now % 86400)) setHistoryNotice(null);
                    else if (newest) {
                        void checkQuoteQuota().then((quota) => {
                            if (cancelled) return;
                            // 流量還有、這次也查到了：先前「流量用完」的說明不再適用
                            if (quota === 'left') setHistoryNotice((text) => (isQuotaUsedText(text) ? null : text));
                            else if (quota === 'used' && weekday > 0 && weekday < 6 && !historyHoldRef.current) waitForReset();
                        });
                    }
                    // 自動重查還是沒有更新的：不蓋掉這段期間即時畫的
                    if (historyRetriedRef.current.has(historyKey) && barsRef.current.length && last <= (rawRef.current[rawRef.current.length - 1]?.time ?? -Infinity)) {
                        keepDrawn();
                        return;
                    }
                }
                if (bars.length === 0) {
                    clearSeries();
                    setEmpty(true);
                    loadMoreRef.current = loadMore; // history may still exist
                    drawPendingOnly();
                    return;
                }
                rawRef.current = raw;
                pagedDaysRef.current = { key: loadKey, days: tf.days };
                // 1 分 K 標籤是結束時間：標籤 ≤ 歷史最後一根的成交都已在歷史裡
                const tail = takePending(bars, raw[raw.length - 1]!.time);
                priceFmtRef.current.sync(contract, tail?.close ?? null);
                applyBars(bars);
                lastBarRef.current = tail;
                loadedKeyRef.current = loadKey;
                // 歷史已含到查詢那一刻的量：上一筆在歷史裡時累計量重新記基準，下一筆的差
                // 不跨過歷史（上一筆是歷史之後的暫存成交就接著算）
                if (!newestPendingPastHistory) liveCumRef.current = { key: quoteKey, state: emptyCumulativeVolume() };
                loadMoreRef.current = loadMore;
                chartRef.current?.timeScale().scrollToRealTime();
                // a manual price-axis drag disables autoScale and pins the
                // range; without re-enabling it the prior symbol's price band
                // sticks (e.g. a 1000元 stock leaves a 10元 stock off-screen,
                // issue #6) — restore auto-fit for every freshly loaded symbol
                candleSeriesRef.current
                    .priceScale()
                    .applyOptions({ autoScale: true });
            })
            .catch((error: unknown) => {
                // 失敗照舊沿用（不因切回來重打），等使用者手動更新；連線還沒接上的，恢復後重抓一次
                const failed = historyMemoRef.current.get(historyKey);
                if (failed?.rev === revision) failed.failed = !emptyUnconfirmed(error);
                if (cancelled) return;
                stopWaiting = reloadAfterRecovery(error, { contract, start, end, revision, usSessions }, (next) => {
                    remember(keyRevisionRef.current, historyKey, next);
                    setRecoverySeq(next);
                });
                // 流量用完、更新拿到空的結果，這一組已經有畫：留著（含即時畫的），接上載入期間的成交（#650）
                const quota = quotaMessage(error);
                const retried = historyRetriedRef.current.has(historyKey);
                // 整段都空、流量也查不到：不是剛開盤還沒有，過了寬限仍要再查一次
                if (emptyUnconfirmed(error) && !usContract) setHistoryWatch({ last: -Infinity, askedAt: Infinity, settle });
                if ((quota || retried) && barsRef.current.length) {
                    keepDrawn();
                    // 自動重查的結果寫在圖上就好，不每次跳通知；重查時出錯也不清掉已有的圖
                    if (retried) setHistoryNotice(quota ?? PARTIAL_HISTORY_TEXT);
                    else notify({ kind: 'err', title: 'K 線歷史沒有更新，保留原本的資料', body: quota! });
                    return;
                }
                // 保留即時作畫；其他原因的失敗由使用者手動更新。
                clearSeries();
                setEmpty(true);
                setHistoryError(true);
                setHistoryQuota(quota);
                setHistoryNotice(quota); // 之後收到即時成交、空狀態清掉了，圖上仍有說明
                // 失敗也照畫即時：載入期間的成交全部補上（有成交就會清掉空狀態）
                drawPendingOnly();
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
            stopWaiting();
        };
    }, [contract, tf, historySeq, recoverySeq, dayOnly, usPick, anchorKind]);

    // Live trade/index quote -> update the current bar. Index products use
    // quote_idx rather than the regular tick stream in Shioaji 1.7.
    const liveQuote = quote?.tick ?? quote?.index;
    if (liveQuote && liveQuote.code === quoteKey) {
        const p = Number(liveQuote.close);
        if (Number.isFinite(p)) lastPriceRef.current = p;
    }
    // 一筆成交併進目前的 K 棒（成交從逐筆通知、指數從行情 store 進來）。
    // 時間、時段與分桶都由 chart-trade 決定（與走勢圖同一套）
    // deferPaint：只併進記憶體裡的 K 棒，畫面等行情 store 下一次通知（50ms 一批）再一起畫
    // （台股逐筆，UX-PERF-1：逐筆通知不直接更新畫面）；見 paintLiveBars
    const applyTradeRef = useRef<(trade: ChartTrade, deferPaint?: boolean) => void>(() => {});
    // 即時量的累計基準（liveTradeVolume）：換商品、載入完歷史、美股成交串流重連時重新記
    const liveCumRef = useRef({ key: '', state: emptyCumulativeVolume() });
    const liveCum = (key: string) => {
        if (liveCumRef.current.key !== key) liveCumRef.current = { key, state: emptyCumulativeVolume() };
        return liveCumRef.current.state;
    };
    // 逐筆熱路徑：三個部分都沒變就用上一次的字串（不每筆組一次）
    const twCumScopeRef = useRef({ epoch: NaN, date: '', code: '', scope: '' });
    const twCumScope = (date: string) => {
        const m = twCumScopeRef.current;
        const epoch = streamConnectionEpoch();
        if (epoch !== m.epoch || date !== m.date || targetCodeRef.current !== m.code) {
            twCumScopeRef.current = { epoch, date, code: targetCodeRef.current, scope: `${epoch}|${date}|${targetCodeRef.current}` };
        }
        return twCumScopeRef.current.scope;
    };
    // 載入歷史（掛上圖、換週期／盤別、重抓）後要把行情 store 目前那一筆補進新的一組
    const replayDueRef = useRef(false);
    const replayedTradeRef = useRef<ChartTrade | null>(null);
    // 這一組已往前翻到幾天前（更新失敗、留著原本的 K 棒時接著翻）
    const pagedDaysRef = useRef({ key: '', days: 0 });
    // 台股逐筆的 scope 要帶實際合約（連續月換約時累計量不能接著相減）
    const targetCodeRef = useRef('');
    targetCodeRef.current = contract.target_code ?? '';
    // 併好、還沒畫的 K 棒（依時間；同一根只留一筆）。載入歷史時清掉（舊的 K 棒物件不能再畫）
    const unpaintedRef = useRef<{ key: string; bars: { bar: Candle; isNew: boolean; priced: boolean }[] }>({ key: '', bars: [] });
    const drawLiveBar = (bar: Candle, isNew: boolean, priced: boolean) => {
        const series = candleSeriesRef.current;
        if (!series) return;
        // 價格精度／跳動點（#422）跟著實際入圖的收盤價：被丟掉的亂序成交、僅日盤濾掉的夜盤
        // 成交不能改格式；只加量的成交（美股零股等）價格不入圖，也不拿來決定
        if (priced) priceFmtRef.current.sync(contract, bar.close);
        if (isNew) setDataVersion((v) => v + 1);
        try {
            series.update({
                time: bar.time as UTCTimestamp,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
            });
            volSeriesRef.current?.update({
                time: bar.time as UTCTimestamp,
                value: bar.volume,
                color: bar.close >= bar.open ? colors.upVol : colors.downVol,
            });
        } catch {
            // a rejected update (e.g. timestamp older than the series tail)
            // must never take the app down — history reload will resync
        }
        ohlcStore.bump(); // K 棒讀值跟著最新成交
        // 歷史載入失敗後 live bar 已開始堆 — 圖上有東西就不該再掛
        // 「無 K 線資料」（同值 setState React 會 bail out）
        setEmpty(false);
        setHistoryError(false);
    };
    const paintLiveBars = () => {
        const pending = unpaintedRef.current;
        if (!pending.bars.length) return;
        unpaintedRef.current = { key: '', bars: [] };
        if (pending.key !== loadedKeyRef.current) return;
        for (const { bar, isNew, priced } of pending.bars) drawLiveBar(bar, isNew, priced);
    };
    const liveKey = `${quoteKey}|${tf.minutes}|${sessionKey}`;
    applyTradeRef.current = (trade, deferPaint = false) => {
        const { time: tickTime, price, volume } = trade;
        if (!Number.isFinite(price) || !Number.isFinite(tickTime)) return;
        // history for this (symbol, timeframe) not in place yet — 暫存，
        // 載入完成後補（見 takePending）；滿了會標 overflow 並重抓歷史
        if (loadedKeyRef.current !== liveKey) {
            const pend = pendingTradesRef.current;
            if (pend.key === liveKey) pushPending(pend, trade);
            return;
        }
        const series = candleSeriesRef.current;
        if (!series) return;
        const label = candleMinuteLabel(kind, tickTime);
        // 僅日盤：夜盤/盤外成交不入圖（與歷史濾法同一套 label 判斷）
        if (dayOnly && !isDaySessionLabel(kind, label)) return;
        const bucketSec = tf.minutes * 60;
        // 分桶見 chart-trade：台股照 main（[m, m+60) → m+60），美股 close-label-
        // right＋收盤競價歸 16:00
        const bucket = candleBarTime(kind, tickTime, tf.minutes, anchorKind);
        const tail = lastBarRef.current;
        // live 桶與歷史尾端出現 3 個桶以上的斷層（換時段/上游資料晚發布）
        // → 排程一次歷史補抓把洞補起來；live 桶照常先畫，補抓完成後
        // 整段重建。120s 節流避免上游持續缺料時反覆打
        // 美股延長時段：盤前、盤後、夜盤成交稀疏，隔很久才一筆是常態，不補抓
        const usExtendedOnly =
            usExtended && !isUsRegularLabel(label);
        if (
            tail &&
            !usExtendedOnly &&
            !historyHoldRef.current &&
            bucket - tail.time > bucketSec * 3 &&
            Date.now() - gapReloadAtRef.current > 120_000
        ) {
            gapReloadAtRef.current = Date.now();
            setHistorySeq(nextChartHistoryRevision());
            // 補抓會換掉還沒畫的 K 棒：這一筆照舊馬上畫（120s 節流，不是熱路徑）
            deferPaint = false;
        }
        // 比尾端舊的桶（亂序或晚到的成交）丟掉：舊 K 棒已含在歷史裡，
        // 尾端也不能動
        const merged = mergeTradeIntoBars(barsRef.current, tail, bucket, price, volume, trade.volumeOnly);
        if (!merged) return;
        const bar = merged.bar;
        lastBarRef.current = bar;
        if (!deferPaint) {
            drawLiveBar(bar, merged.kind === 'new', !trade.volumeOnly);
            return;
        }
        const pending = unpaintedRef.current;
        if (pending.key !== liveKey) unpaintedRef.current = { key: liveKey, bars: [] };
        const list = unpaintedRef.current.bars;
        const last = list[list.length - 1];
        if (last?.bar === bar) {
            last.isNew ||= merged.kind === 'new';
            last.priced ||= !trade.volumeOnly;
        } else list.push({ bar, isNew: merged.kind === 'new', priced: !trade.volumeOnly });
    };
    useEffect(() => {
        // 台股逐筆併好的 K 棒：行情 store 每 50ms 通知一次，跟著這一批一起畫
        paintLiveBars();
        // 載入歷史（掛上圖、換週期／盤別、重抓）的 effect 在這之前跑：store 目前那一筆
        // 補進新的一組（歷史可能還沒有進行中的這一分）
        const replay = replayDueRef.current;
        replayDueRef.current = false;
        // 美股個股不走這裡：見下方的逐筆通知。美股指數沒有逐筆，和台股指數一樣用
        // quote_idx（時間是美東牆鐘）
        if (isUs && !usIndex) return;
        const seen = seenQuoteRef.current;
        const fresh = seen.key === quoteKey && seen.quote !== liveQuote;
        seenQuoteRef.current = { key: quoteKey, quote: liveQuote };
        if (!liveQuote || liveQuote.code !== quoteKey) return;
        // 台股成交：每一筆由下方的逐筆通知併入（行情 store 只看得到每一批的最後一筆，
        // 開盤價、量會漏，#555）；這裡只補 store 目前那一筆
        const isTick = liveQuote === quote?.tick;
        if (isTick && !replay) return;
        // 試撮 (simtrade) 揭示價可以是漲跌停天地價 — 畫進 K 棒會把
        // Y 軸尺度撐爆（issue #5），一律排除
        if ('simtrade' in liveQuote && liveQuote.simtrade) return;
        const trade = twChartTrade(liveQuote.date, liveQuote.time, Number(liveQuote.close), quote?.tick?.volume ?? 0);
        if (!trade) return;
        // 成交筆數（#552）：逐筆通知已經算過台股成交；指數在這裡算
        if (fresh && !isTick) countTrade(tradeStreamKey(quoteKey, isUs, usPick));
        // 還沒有累計基準（剛掛上圖）：補進來的這一筆就是基準
        const cum = liveCum(quoteKey);
        if (isTick && !(cum.total > 0)) liveTradeVolume(cum, quote?.tick?.total_volume, trade.volume, trade.time, twCumScope(liveQuote.date));
        if (replay) replayedTradeRef.current = trade;
        applyTradeRef.current(trade);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    // 依賴含載入歷史 effect 的全部依賴：補入要和那次載入在同一輪跑
    }, [liveQuote, quoteKey, isUs, usIndex, contract, tf, dayOnly, historySeq, recoverySeq, usPick, anchorKind]);
    // 載入後的行情：它那一盤已經有成交，歷史卻一根都沒有，就是沒查到；剛開盤的等過了寬限再判斷（#650）
    useEffect(() => {
        if (!historyWatch || !liveQuote || liveQuote.code !== quoteKey || ('simtrade' in liveQuote && liveQuote.simtrade)) return;
        const tick = quote?.tick;
        const time = wallClockToUtc(`${liveQuote.date}T${liveQuote.time}`);
        if (!Number.isFinite(time)) return;
        const state = sessionHistory(kind, historyWatch.last, historyWatch.askedAt, { time, volume: tick?.volume, total: tick?.total_volume });
        if (state === 'wait') return;
        setHistoryWatch(null);
        historyWatch.settle(state);
    }, [liveQuote, historyWatch, kind, quoteKey, quote?.tick]);
    // 台股：每筆成交（onAnyTick，已排除試撮與零股）併進記憶體裡的 K 棒，畫面跟著行情
    // store 的通知一批一起畫。量用累計量前後兩筆的差（liveTradeVolume）：伺服器端落後
    // 丟掉的成交也算得到；重新連線、換日重新記基準；亂序晚到的不入圖
    // UX-PERF-1 核准的逐筆用法（維護者 2026-12-19；known-exceptions.md）：逐筆只動記憶體，效能測試見 candle-chart-live-perf.test.tsx
    useEffect(() => {
        if (isUs) return;
        return onAnyTick((tick) => {
            if (tick.code !== quoteKey) return;
            const trade = twChartTrade(tick.date, tick.time, Number(tick.close), tick.volume);
            if (!trade) return;
            countTrade(tradeStreamKey(quoteKey, false, ''));
            const volume = liveTradeVolume(liveCum(quoteKey), tick.total_volume, tick.volume, trade.time, twCumScope(tick.date));
            if (volume === null) return;
            trade.volume = volume;
            applyTradeRef.current(trade, true);
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isUs, quoteKey]);
    // 美股：每筆成交（recordUsTick 的通知，帶 session 與單筆量）依 session 欄位
    // 只併選定盤別的成交（一般盤＝一般盤＋收盤競價；與歷史查的 sessions 一致）。
    // 零股、特殊條件成交只加量（usChartTrade 的 volumeOnly）。量用累計量前後兩筆的差：
    // 預設訂的 Tick 不含零股與特殊條件成交（#555）。每一筆都要記累計（不論畫不畫），
    // 差只在同一個盤別內算；美股成交串流斷線重連後重新記基準；亂序晚到的不入圖
    useEffect(() => {
        if (!isUs || usIndex) return;
        const offReset = onUsTickStreamReset(() => { liveCumRef.current = { key: quoteKey, state: emptyCumulativeVolume() }; });
        const offTicks = subscribeUsSessionTicks(quoteKey, () => {
            const meta = getUsTickMeta(quoteKey);
            if (!meta) return;
            // 這筆成交算進每個收它的盤別（與 usChartTrade 同一套判斷）。牆鐘只有盤後要看
            // （收盤競價歸一般盤），其他盤別只看 session 欄位：逐筆熱路徑上不多換算一次牆鐘
            const wall = meta.session === 'AfterHours' ? nyWallClockSec(meta.tsUs !== undefined ? meta.tsUs / 1000 : meta.ts) : 0;
            // 累計量的差只在同一個盤別內算；收盤競價（session 是盤後）算一般盤
            const scope = meta.session === 'AfterHours' && isUsRegularTrade(meta.session, wall) ? 'Regular' : meta.session;
            const volume = liveTradeVolume(liveCum(quoteKey), meta.totalVolume, meta.volume, meta.tsUs !== undefined ? meta.tsUs / 1e6 : meta.ts / 1000, scope);
            if (meta.volume > 0 && Number.isFinite(wall) && Number.isFinite(Number(meta.price))) {
                for (const s of US_CHART_SESSIONS) if (usSessionAcceptsTrade(s.key, meta.session, wall)) countTrade(tradeStreamKey(quoteKey, true, s.key));
            }
            const trade = usChartTrade(meta, usPick);
            if (!trade || volume === null) return;
            trade.volume = volume;
            // 只加量的成交沒有量可加（重複、亂序）就不用動 K 棒
            if (trade.volumeOnly && !(volume > 0)) return;
            applyTradeRef.current(trade);
        });
        return () => {
            offReset();
            offTicks();
        };
    }, [isUs, usIndex, quoteKey, usPick]);

    // 自訂指標在背景計算（custom-compute.ts）：算好了再重畫一次，出錯的寫在圖例上
    const [customResultVer, setCustomResultVer] = useState(0);
    const [customErrors, setCustomErrors] = useState<Record<string, string>>({});
    const customFeedRef = useRef<CustomFeed | null>(null);
    useEffect(() => () => {
        customFeedRef.current?.close();
        customFeedRef.current = null;
    }, []);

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
    // visibleTf 白名單可到兩百多個分鐘數，只在 instances 換了才重新序列化
    const instancesKey = useMemo(() => JSON.stringify(instances), [instances]);
    useEffect(() => {
        const chart = chartRef.current;
        if (!chart) return;
        // remember the user-dragged proportions of every pane BEFORE
        // teardown — rebuilds must not reset the 上下圖比例
        try {
            const panes = chart.panes();
            const mainSf = panes[0]?.getStretchFactor();
            if (mainSf) paneStretchRef.current.set('__main', mainSf);
            paneAssignRef.current.forEach((paneIdx, instId) => {
                const sf = panes[paneIdx]?.getStretchFactor();
                if (sf) paneStretchRef.current.set(instId, sf);
                const h = panes[paneIdx]?.getHeight();
                if (h && h > 0) paneHeightsRef.current.set(instId, h);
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
            setPaneTops({});
            return;
        }

        const toLineData = (pts: IndicatorPoint[]) =>
            pts.map((p) =>
                p.value === undefined
                    ? { time: p.time as UTCTimestamp }
                    : { time: p.time as UTCTimestamp, value: p.value },
            ) as SeriesDataItemTypeMap['Line'][];

        let paneIdx = 1;
        const customIds = new Set<string>();
        const errors: Record<string, string> = {};
        legendMetaRef.current = new Map();
        for (const inst of instances) {
            const def = DEF_BY_TYPE.get(inst.type);
            if (!def) continue;
            if (inst.hidden) continue; // 眼睛關閉 — 保留設定不畫線
            // 時框顯示設定（TradingView Visibility on intervals）
            if (!indicatorShownOnTf(inst, tf.minutes)) {
                continue;
            }
            const params: Record<string, number> = {};
            for (const p of def.params) {
                params[p.key] = inst.params[p.key] ?? p.def;
            }
            let out: Record<string, IndicatorPoint[]>;
            try {
                if (def.customSource !== undefined) {
                    customFeedRef.current ??= new CustomFeed(() => setCustomResultVer((v) => v + 1));
                    const res = customFeedRef.current.read(inst.id, def, bars, params, drawnKeyRef.current, dataVersion);
                    customIds.add(inst.id);
                    if (res.error) errors[inst.id] = res.error;
                    out = res.points;
                } else {
                    out = def.compute(bars, params);
                }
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
                    : {};
            const labelOpts = {
                priceLineVisible: false,
                lastValueVisible: inst.showLabels ?? false,
            };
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
                    // 主圖：不參與自動縮放（牆在畫面外時不硬拉比例）。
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
                                pane === 0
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
                    });
                    continue;
                }
                let s: ISeriesApi<'Line' | 'Histogram' | 'Area'>;
                if (st.plot === 'histogram') {
                    s = chart.addSeries(
                        HistogramSeries,
                        { color, ...labelOpts, ...priceFormatOpt },
                        pane,
                    );
                    s.setData(
                        pts
                            .filter((p) => p.value !== undefined)
                            .map((p) => ({
                                time: p.time as UTCTimestamp,
                                value: p.value!,
                                color: o.signed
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
                        },
                        pane,
                    );
                    s.setData(toLineData(pts));
                } else {
                    s = addIndicatorLineSeries(
                        chart,
                        pane,
                        pts,
                        toLineData(pts),
                        {
                            color,
                            width: st.width,
                            dashed: o.kind === 'dashed',
                            plot: st.plot,
                            extraOptions: { ...labelOpts, ...priceFormatOpt },
                        },
                    );
                }
                indSeriesRef.current.push(
                    s as ISeriesApi<'Line' | 'Histogram'>,
                );
                firstSeries ??= s as ISeriesApi<'Line' | 'Histogram'>;
                metas.push({
                    label: o.label,
                    color: st.color,
                    series: s as ISeriesApi<'Line' | 'Histogram'>,
                    last: lastVal(pts),
                    precision: inst.precision,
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
                        color: colors.grid,
                        lineWidth: 1,
                        lineStyle: LineStyle.Dotted,
                        axisLabelVisible: false,
                        title: '',
                    });
                }
            }
        }
        customFeedRef.current?.retain(customIds);
        setCustomErrors((prev) => (JSON.stringify(prev) === JSON.stringify(errors) ? prev : errors));
        // restore the remembered proportions（stretch factor 精確還原，
        // 含主圖；px 只當第一次出現的 pane 的預設值用）
        try {
            const panes = chart.panes();
            const mainSf = paneStretchRef.current.get('__main');
            if (mainSf && panes[0]) panes[0].setStretchFactor(mainSf);
            paneAssign.forEach((paneIdx, instId) => {
                const sf = paneStretchRef.current.get(instId);
                if (sf) {
                    panes[paneIdx]?.setStretchFactor(sf);
                } else {
                    panes[paneIdx]?.setHeight(
                        paneHeightsRef.current.get(instId) ?? 110,
                    );
                }
            });
        } catch {
            // pane API differences must never take the chart down
        }
        // 對數座標只給主圖（#415）：lightweight-charts 會把主圖 right 軸的設定當成之後新建
        // pane 的預設，副圖重建後明確設回線性
        try {
            for (let i = chart.panes().length - 1; i >= 1; i--) {
                chart.priceScale('right', i).applyOptions({ mode: PriceScaleMode.Normal });
            }
        } catch {
            // pane API differences must never take the chart down
        }
        paneAssignRef.current = paneAssign;
        // 副圖 legend 跟著自己的 pane 走 — 量出每個 pane 在 host 內的
        // top offset，pane 被拖動改高度時 ResizeObserver 會重新量
        try {
            const host = hostRef.current;
            const panes = chart.panes();
            const measure = () => {
                const hostTop = host?.getBoundingClientRect().top ?? 0;
                const tops: Record<string, number> = {};
                paneAssign.forEach((paneIdx, instId) => {
                    const el = panes[paneIdx]?.getHTMLElement();
                    if (el) {
                        tops[instId] =
                            el.getBoundingClientRect().top - hostTop;
                    }
                });
                setPaneTops(tops);
            };
            const ro = new ResizeObserver(measure);
            paneAssign.forEach((paneIdx) => {
                const el = panes[paneIdx]?.getHTMLElement();
                if (el) ro.observe(el);
            });
            paneRoRef.current = ro;
            requestAnimationFrame(measure);
        } catch {
            setPaneTops({}); // pane API 不可用 → 副圖 legend 退回主圖堆疊
        }
        updateLegendRef.current(); // seed legend with latest values
        return () => {
            paneRoRef.current?.disconnect();
            paneRoRef.current = null;
        };
    }, [dataVersion, instancesKey, themeKey, tf.minutes, customVer, customResultVer]);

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
        setLegendMenuFor(null);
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
        const idx = instances.findIndex((i) => i.id === id);
        const to = idx + dir;
        if (idx < 0 || to < 0 || to >= instances.length) return;
        const next = [...instances];
        const [item] = next.splice(idx, 1);
        next.splice(to, 0, item!);
        commitInstances(next);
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

    // 與圖例列「成交」、工具列「明細」同一條件：不能下單的圖表（指數、組合）不畫也不留清單。
    // 權證也先不畫：對帳後的權證委託可能標成 STK，和 WRT 圖的投影範圍對不上，會少畫又不顯示缺漏
    const fillsEnabled = !isCombo && !!orderMarket && !warrant;
    // 標記被外面收起（工作區改成隱藏／移除、換成不能畫成交的商品）時一併關掉設定面板：
    // 不然 aria-expanded 還是開著，恢復顯示時面板會自己彈出來。只在「顯示 → 不顯示」那一下關，
    // 隱藏中按設定（先交回 on、工作區稍後才回傳）不受影響
    const fillsShown = showFills && fillsEnabled;
    const [fillsShownBefore, setFillsShownBefore] = useState(fillsShown);
    if (fillsShownBefore !== fillsShown) {
        setFillsShownBefore(fillsShown);
        if (fillsShownBefore) setFillSettingsOpen(false);
    }
    const fillStyle = useChartFillStyle();
    // 全部帳戶：同一市場（股票 → 證券、期貨／選擇權 → 期貨）的所有可交易帳戶，合併成點、明細逐筆保留帳戶
    const fillScope = useChartFillScope();
    const fillColorMode = useChartFillColor();
    const fillShape = useChartFillShape();
    const fillBuy = useChartFillBuy();
    const fillSell = useChartFillSell();
    // 進出點的顏色：預設藍買橘賣，和 K 棒的紅綠分開（設定可改回同 K 棒）
    // 深淺色組看標籤底色的亮度：自訂主題的起始底色是深色、面板卻改成淺色時也挑對
    const fillColors = chartFillColors((isLightColor(colors.labelBg) ?? baseMode(themeSettings) === 'light') ? 'light' : 'dark', colors, fillColorMode, { buy: fillBuy, sell: fillSell });
    const fillAccounts = fillScope === 'all' ? orderAccountView.eligible : undefined;
    const fillContext = `${contract.security_type}:${contract.exchange}:${contract.code}:${contract.target_code}|${tf.minutes}|${dayOnly}|${currentProtectionEnv()}`;
    // 和歷史載入的 loadKey 同一種寫法（main 改成 contractLinkKey＋時段鍵）
    const fillBarsKey = `${contractLinkKey(contract)}|${tf.minutes}|${sessionKey}`;
    // 換組時先清圖再抓歷史：K 棒回來前不能說成「沒有成交」（同組重載保留舊 K 棒，不算）
    const fillBarsLoading = drawnKeyRef.current !== fillBarsKey || (loading && barsRef.current.length === 0);
    const fillListId = useId();
    const fillView = useChartFills({
        chartRef, seriesRef: candleSeriesRef, trades, contract, account: orderAccountView.active, accounts: fillAccounts,
        bars: barsRef.current, dataVersion, minutes: tf.minutes, dayOnly, anchorKind, visible: showFills && fillsEnabled,
        ready: fillsReady && drawnKeyRef.current === fillBarsKey, retain: fillsRetain, env: fillsEnv,
        context: fillContext, style: fillStyle, shape: fillShape, priceDecimals: ohlcDecimals, up: fillColors.buy, down: fillColors.sell, labelBg: colors.labelBg,
        // 成交標籤避開最高／最低標記
        avoid: () => highLowAvoid(highLowRef.current?.marks() ?? [], chartRef.current?.paneSize() ?? { width: 0, height: 0 }),
    });
    // 不要在 handler 裡直接用 fillView：V8 同一 scope 的閉包共用 context，會讓這次 render 的所有 handler 留住整份成交
    const fillFocusRef = useRef(fillView.focusBar);
    fillFocusRef.current = fillView.focusBar;
    // 成交明細缺漏（數量對不上）也當成未確認，處置一律是重新讀回委託。來源本身還沒確認時先講來源
    // （例如連線尚未就緒），來源確認了、明細對不上才講缺漏。
    const fillsOk = fillsReady && !fillView.incomplete;
    const fillGap = fillsReady && fillView.incomplete;
    const fillNote = fillGap ? '成交待對帳：成交明細缺漏' : fillsNote;
    const fillHint = fillGap ? REFRESH_HINT : fillsHint ?? REFRESH_HINT;
    // 明細筆數含圖上沒有對應 K 棒的成交（清單一起列）
    const fillCount = fillsOk && !fillBarsLoading ? fillView.fills.length + fillView.unplaced.length : '…';
    // 保留中：圖上畫的是上次確認的淡色標記，明細不列
    const fillPendingNote = `${fillNote ?? '成交待確認'}${fillView.retained ? '（顯示的是上次確認的成交）' : ''}`;
    // 有範圍才提示待確認；斷線時帳戶暫時解析不出來、但圖上畫著保留的淡色標記，也要提示
    const fillScoped = !!fillAccounts || !!orderAccountView.active || fillView.retained;

    // draw working-order price lines (buy=up color / sell=down color)
    const orderKey = JSON.stringify(
        workingOrders.map((t) => [
            orderRowId(t),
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
                orderRowId(t),
                series.createPriceLine({
                    price,
                    color: t.order.action === 'Buy' ? colors.up : colors.down,
                    lineWidth: 2,
                    lineStyle: 0, // solid
                    axisLabelVisible: true,
                    // 非現股的委託標出信用條件（融資買2、現沖賣1）
                    title: `${creditLabel(t.order.action, t.order.order_cond, t.order.daytrade_short) ?? ''}${t.order.action === 'Buy' ? '買' : '賣'}${remaining}${orderLineLock || isSharedOrder(t) || !canUpdateOrderPrice(t.order) ? '' : ' ⠿'}`,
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
    const orderDragContext = `${contract.security_type}:${contract.code}:${tf.minutes}:${sessionKey}:${historySeq}:${recoverySeq}`;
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

        // 畫圖的浮動工具列／文字框蓋在委託線上時，那一下屬於它們
        const onOverlay = (e: MouseEvent) =>
            !!(e.target as HTMLElement | null)?.closest?.('[data-drawing-overlay]');

        // 委託線能不能接手這一下（見 orderLineMayTakePointer）。右側把手
        // 區＝價格軸上委託線自己的價格標籤（不含繪圖區）
        const mayTake = (e: MouseEvent) => {
            // 看不到的委託線，換算出的 y 會落在主圖之外（副圖、時間軸）：那裡抓不到線
            const pane = chartRef.current?.panes()[0]?.getHTMLElement()?.getBoundingClientRect();
            if (pane && (e.clientY < pane.top || e.clientY > pane.bottom)) return false;
            const d = drawingsRef.current;
            const rect = host.getBoundingClientRect();
            const axis = chartRef.current?.priceScale('right').width() ?? 60;
            const onLabel = inOrderLabelArea(e.clientX - rect.left, rect.width, axis);
            return orderLineMayTakePointer({
                drawingLabelAtPointer: onLabel && (d?.drawingLabelAt(e.clientY) ?? false),
                drawingArmed: drawingArmedRef.current,
                defaultPrevented: e.defaultPrevented,
                // 價格軸上沒有畫圖物件（只畫在繪圖區）；線端的命中容差不算
                // 點價時畫圖物件不收滑鼠，重疊處由委託線接手
                drawingHit: onLabel || modeRef.current !== 'observe' ? null : (d?.drawingAt(e) ?? null),
                drawingBusy: d?.drawingBusy() ?? false,
                inGrip: onLabel,
            });
        };

        const hover = (e: MouseEvent) => {
            if (dragging || onOverlay(e)) return;
            // 防拖中不找線，下面一併清掉改價游標
            const near = getRiskSettings().orderLineLock ? null : findOrderLine(yOf(e), 'draggable');
            // 武裝畫圖工具、或這個位置歸畫圖物件時委託線不接手，游標交給畫圖
            if (!near || !mayTake(e)) {
                if (host.style.cursor === 'ns-resize') host.style.cursor = '';
                return;
            }
            host.style.cursor = 'ns-resize';
        };

        const down = (e: MouseEvent) => {
            const armed = modeRef.current !== 'observe';
            const locked = getRiskSettings().orderLineLock;
            if (locked && !armed) return;
            if (e.button !== 0 || onOverlay(e)) return;
            // 武裝畫圖工具時這一下屬於畫圖，在委託價附近畫線不能變成改價；
            // 別的 handler 已經接手的一下也不能同時拖畫圖又送出改價
            const hit = locked ? null : findOrderLine(yOf(e), 'draggable');
            if (!(hit || (armed && findOrderLine(yOf(e), 'all'))) || !mayTake(e)) return;
            if (!hit) {
                // 已武裝時，鎖定或不能改價（零股、共用編號）的線仍吃掉點擊，避免穿透成新委託。
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            // 開始改價就結束這次點價：下面的 prepareOrderDrag 會使武裝序號失效，
            // 不一起解除的話提示還在、之後點圖卻不會下單
            if (armed) disarmTrade();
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
                const change = `${d.trade.contract.code} ${fmtPrice(orig)} → ${fmtPrice(d.price)}`;
                // 委託價沒變時 orderKey 不變，畫線 effect 不會重跑。
                const restoreLine = () => {
                    if (orderLinesRef.current.get(d.trade.order.id) !== d.line) return;
                    // 正在拖同一條線：只改取消時的還原目標，不搶游標下的線。
                    if (dragging?.line === d.line) dragging.originalPrice = orig;
                    else try { d.line.applyOptions({ price: orig }); } catch { /* series 已釋放 */ }
                };
                const sentAt = Date.now();
                updateOrderPrice(d.trade.order.id, d.price)
                    .then(() => {
                        notify({ kind: 'info', title: '改價已送出', body: `${change}；等待確認` });
                        onOrdersChangedRef.current?.();
                        void changeResult(d.trade, { kind: 'price', price: d.price }, sentAt).then(r => {
                            if (r === 'refused') restoreLine();
                            if (r !== 'unconfirmed') return;
                            // 可能只是慢：線先留在新價格，之後的回報或更新委託看出沒改成才拉回
                            notify(changeUnconfirmedNotice('改價', change));
                            void changeNotAppliedLater(d.trade, { kind: 'price', price: d.price }, sentAt).then(unchanged => { if (unchanged) restoreLine(); });
                        });
                    })
                    .catch((err) => {
                        restoreLine();
                        reportOrderError('改價', err, notify, UPDATE_UNKNOWN_GUIDANCE);
                        if ((err as { orderRefused?: boolean } | null)?.orderRefused) reconcileAfterUnknownOutcome(); // 清掉「改單結果待確認」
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
    const crosshairFree = useChartCrosshairFree();
    const drawings = useChartDrawings({
        contract,
        panelId,
        contextKey: `${tf.minutes}:${sessionKey}:${historySeq}:${recoverySeq}`,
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
        // 設定「十字線自由移動」（#422）：開＝游標在哪就在哪（Normal）；預設 Magnet 吸到收盤價
        crosshairMode: crosshairFree ? CrosshairMode.Normal : CrosshairMode.Magnet,
    });
    drawingArmedRef.current = drawings.tool !== null;
    drawingsRef.current = drawings;
    useEffect(() => {
        if (!startAlert) return;
        if (!isUs) setTradeMode('alert');
        startAlert();
    }, [startAlert]);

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

    // ---- 在主圖的價位上按右鍵：觸價買進／賣出 ----
    const oddUnit = orderMarket === 'S' && orderSettings.lot === 'IntradayOdd';
    /** 判斷漲到或跌到用的成交價：換商品、換時段後還沒有新成交就是不知道，不沿用舊的。
     * 整股試撮中還沒有成交時先用試撮價；試撮不算零股成交 */
    const touchRef = (): number | null => {
        const q = oddUnit ? oddChartQuote : quote;
        const { last, traded } = sessionPrices(q, undefined, lastOpen(contract));
        return traded ?? (!oddUnit && isTrialFrame(q?.tick) ? last : null);
    };
    const orderEnv = currentProtectionEnv();
    const planTouch = (action: Action, price: number) => chartTouchPlan({
        contract, market: orderMarket ?? 'S', settings: orderSettings, account: orderAccountView.active, action, price, ref: touchRef(),
        blocked: orderAccountView.missing ? '圖表設定的固定帳號已不可用，請在下單設定重新選擇'
            : !orderEnv ? '伺服器模式（模擬／正式）尚未確認'
                : creditApplies ? (action === 'Buy' ? creditSides.buy : creditSides.sell) : null,
    });
    const planTouchRef = useRef(planTouch);
    planTouchRef.current = planTouch;
    const placeTouch = async (action: Action, at: ChartMenuPoint) => {
        const { [action]: plan, account, serverMode } = at;
        if (!plan.ok || !account) return;
        // 選單或確認視窗開著時，價格越過了、換了商品、設定或帳戶：會掛的已經不是看到的那一張
        const check = () => {
            const now = planTouchRef.current(action, at.price);
            if (!at.isCurrent() || !now.ok || JSON.stringify(now.order) !== JSON.stringify(plan.order) || !serverMode()
                || !accountMatches(orderAccountRef.current.active, account)) throw new Error('價格或下單設定剛剛改變了，請在圖上再按一次右鍵');
        };
        try {
            check();
            if (getRiskSettings().confirmManualOrders) {
                const approved = await requestOrderConfirm({
                    code: contract.code, name: (contract as { name?: string }).name, action, price: null, quantity: plan.order.quantity,
                    unit: chartOrderUnit(orderMarket ?? 'S', orderSettings.lot), note: plan.text, credit: triggerCreditText(plan.order) || undefined,
                    accountLabel: accountConfirmLabel(account),
                }, { serverMode });
                if (!approved) return;
                check();
            }
            await addTrigger(plan.order, contract, { account });
        } catch (e) {
            notify({ kind: 'err', title: '觸價單未建立', body: e instanceof Error ? e.message : String(e) });
        }
    };

    const menuOff = !orderMarket || isCombo || drawings.tool !== null;
    const [menuAt, setMenuAt] = useState<ChartMenuPoint | null>(null);
    // 選單開著時圖表換了商品、委託條件或帳戶（連動的面板、別的視窗）就收起來：裡面的單是原本的
    const menuStale = !!menuAt && (!menuAt.isCurrent() || menuAt.account !== orderAccountView.active);
    useEffect(() => { if (menuStale) setMenuAt(null); }, [menuStale]);
    const menuAimedRef = useRef(false);
    /** 這一點在主圖上就記下價位與會掛的單；副圖、價格軸與圖例不算。用鍵盤開的（Shift+F10、選單鍵）事件落在圖的本體上，沒有指著哪個價位：用主圖中央 */
    const aimMenu = ({ clientX, clientY }: { clientX: number; clientY: number }, target: EventTarget) => {
        const chart = chartRef.current;
        const pane = chart?.panes()[0]?.getHTMLElement()?.getBoundingClientRect();
        const size = chart?.paneSize();
        if (!pane || !size) return menuAimedRef.current = false;
        const x = clientX - pane.left, y = target === hostRef.current ? size.height / 2 : clientY - pane.top;
        const inside = target === hostRef.current || (!!(target as Element).closest?.('canvas')
            && x >= 0 && x < size.width && y >= 0 && y < size.height);
        const price = inside ? roundToTick(contract, Number(candleSeriesRef.current?.coordinateToPrice(y))) : 0;
        menuAimedRef.current = price > 0;
        if (price > 0) {
            setMenuAt({
                price, Buy: planTouch('Buy', price), Sell: planTouch('Sell', price),
                account: orderAccountView.active, serverMode: captureServerMode(), isCurrent: captureContext(),
            });
        }
        return price > 0;
    };
    const menuGroups = menuAt ? [{
        label: [fmtPrice(menuAt.price), orderEnv && protectionEnvLabel(orderEnv), menuAt.account && accountConfirmLabel(menuAt.account)].filter(Boolean).join('・'),
        items: (['Buy', 'Sell'] as const).map((action) => {
            const plan = menuAt[action];
            return { key: action, label: plan.label, description: plan.ok ? plan.text : plan.reason, disabled: !plan.ok, onSelect: () => void placeTouch(action, menuAt) };
        }),
    }] : [];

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
                // 價格軸標籤依跳動點顯示（#422）；觸發價不在跳動點上（警示可以設任意價）時
                // 標題補上實際觸發價，不讓吸附後的標籤當成觸發價
                title:
                    (t.kind === 'alert'
                        ? '警示'
                        : `${t.role === 'entry' ? '觸價' : t.kind === 'stop' ? '停損' : '停利'}${t.action === 'Buy' ? '買' : '賣'}${t.quantity}${t.orderLot === 'IntradayOdd' ? '股' : ''}${pairedOf(t) ? ' OCO' : ''}`) +
                    (contract.region === 'US' || contract.security_type === 'IND' || roundToTick(contract, t.price) === t.price ? '' : ` ${t.price}`),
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
        const idx = instances.findIndex((i) => i.id === inst.id);
        const vals = legendValues[inst.id] ?? [];
        const offTf = !indicatorShownOnTf(inst, tf.minutes);
        const dimmed = inst.hidden || offTf;
        const nameColor = outputStyle(inst, def, def.outputs[0]!.key).color;
        return (
                                <div
                                    key={inst.id}
                                    className={
                                        styles.legendItem[
                                            dimmed ? 'hidden' : 'normal'
                                        ]
                                    }
                                >
                                    <button
                                        className={styles.legendLabel}
                                        style={{ color: nameColor }}
                                        title='開啟指標設定'
                                        onClick={() => openSettings(inst.id)}
                                    >
                                        {instanceLabel(inst)}
                                    </button>
                                    {offTf && (
                                        <span className={styles.legendNote}>
                                            此時框停用
                                        </span>
                                    )}
                                    {!dimmed && customErrors[inst.id] && (
                                        <span className={styles.legendError} title={customErrors[inst.id]}>
                                            <TriangleAlert aria-hidden className={icon.inline} />
                                            <span className={styles.legendErrorText}>{customErrors[inst.id]}</span>
                                        </span>
                                    )}
                                    {!dimmed && !customErrors[inst.id] && (
                                        <span className={styles.legendVals}>
                                            {vals.map((v, i) => (
                                                <span
                                                    key={i}
                                                    className={
                                                        styles.legendVal
                                                    }
                                                    style={{ color: v.color }}
                                                    title={v.label}
                                                >
                                                    {v.text}
                                                </span>
                                            ))}
                                        </span>
                                    )}
                                    <span className={styles.legendCtrls}>
                                        <button
                                            className={styles.legendCtrlBtn}
                                            title={
                                                inst.hidden ? '顯示' : '隱藏'
                                            }
                                            onClick={() =>
                                                patchInstance(inst.id, {
                                                    hidden: !inst.hidden,
                                                })
                                            }
                                        >
                                            {inst.hidden ? (
                                                <EyeOff size={11} />
                                            ) : (
                                                <Eye size={11} />
                                            )}
                                        </button>
                                        <button
                                            className={styles.legendCtrlBtn}
                                            title='設定'
                                            onClick={() =>
                                                openSettings(inst.id)
                                            }
                                        >
                                            <Settings2 size={11} />
                                        </button>
                                        <button
                                            className={styles.legendCtrlBtn}
                                            title='移除'
                                            onClick={() =>
                                                removeIndicator(inst.id)
                                            }
                                        >
                                            <X size={11} />
                                        </button>
                                        <button
                                            className={styles.legendCtrlBtn}
                                            title='更多'
                                            onClick={() =>
                                                setLegendMenuFor(
                                                    legendMenuFor === inst.id
                                                        ? null
                                                        : inst.id,
                                                )
                                            }
                                        >
                                            <MoreHorizontal size={11} />
                                        </button>
                                    </span>
                                    {legendMenuFor === inst.id && (
                                        <>
                                            <div
                                                className={
                                                    styles.legendMenuBackdrop
                                                }
                                                onClick={() =>
                                                    setLegendMenuFor(null)
                                                }
                                            />
                                            <div
                                                className={styles.legendMenu}
                                            >
                                                <button
                                                    className={
                                                        styles.legendMenuItem
                                                    }
                                                    onClick={() => {
                                                        toggleFavorite(
                                                            inst.type,
                                                        );
                                                        setLegendMenuFor(
                                                            null,
                                                        );
                                                    }}
                                                >
                                                    <Star size={11} />
                                                    加入 / 移除我的最愛
                                                </button>
                                                <button
                                                    className={
                                                        styles.legendMenuItem
                                                    }
                                                    onClick={() => {
                                                        duplicateIndicator(
                                                            inst.id,
                                                        );
                                                        setLegendMenuFor(
                                                            null,
                                                        );
                                                    }}
                                                >
                                                    <Copy size={11} />
                                                    複製指標
                                                </button>
                                                <button
                                                    className={
                                                        styles.legendMenuItem
                                                    }
                                                    disabled={idx === 0}
                                                    onClick={() =>
                                                        moveIndicator(
                                                            inst.id,
                                                            -1,
                                                        )
                                                    }
                                                >
                                                    <ArrowUp size={11} />
                                                    上移（視覺順序）
                                                </button>
                                                <button
                                                    className={
                                                        styles.legendMenuItem
                                                    }
                                                    disabled={
                                                        idx ===
                                                        instances.length - 1
                                                    }
                                                    onClick={() =>
                                                        moveIndicator(
                                                            inst.id,
                                                            1,
                                                        )
                                                    }
                                                >
                                                    <ArrowDown size={11} />
                                                    下移（視覺順序）
                                                </button>
                                                <button
                                                    className={
                                                        styles.legendMenuItem
                                                    }
                                                    onClick={() =>
                                                        openSettings(inst.id)
                                                    }
                                                >
                                                    <Settings2 size={11} />
                                                    設定…
                                                </button>
                                                <button
                                                    className={
                                                        styles.legendMenuItemDanger
                                                    }
                                                    onClick={() => {
                                                        removeIndicator(
                                                            inst.id,
                                                        );
                                                        setLegendMenuFor(
                                                            null,
                                                        );
                                                    }}
                                                >
                                                    <X size={11} />
                                                    移除
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </div>
        );
    };
    // 主圖堆疊只放：主圖疊加類、被隱藏/此時框停用、或 pane 尚未量到位置的
    const mainLegendInsts = instances.filter((inst) => {
        const def = DEF_BY_TYPE.get(inst.type);
        if (!def) return false;
        const offTf = !indicatorShownOnTf(inst, tf.minutes);
        return (
            def.category === 'overlay' ||
            !!inst.hidden ||
            offTf ||
            paneTops[inst.id] === undefined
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
    useChartShortcuts(hostRef, `.${styles.wrap}`, {
        interval: (n) => { const id = favoriteIntervals[n - 1]; if (id) pickInterval(id); },
        // 和工具列的按鈕一樣：沒有畫圖時不作用
        hideDrawings: () => { if (drawings.allHidden || drawings.drawings.length) drawings.setAllHidden(!drawings.allHidden); },
    });
    // 隱藏全部畫圖中（#406）：圖上寫明，免得以為畫圖不見了。各自隱藏的物件不算在內
    const hiddenDrawings = drawings.allHidden ? drawings.drawings.filter((d) => !d.hidden).length : 0;
    const fillTip = showFills && fillsEnabled && !fillListOpen && shownMode === 'observe' && !drawings.tool && fillView.hoveredFills.length > 0;
    // 換根或提示框消失時，停留夠久的那根才寫進 lastFillBarRef
    const tipTime = fillTip ? fillView.hoveredFills[0]!.time : null;
    if ((tipBarRef.current?.time ?? null) !== tipTime || (fillTip && tipBarRef.current?.scope !== fillView.scope)) {
        const tip = tipBarRef.current, now = performance.now();
        if (tip && now - tip.since >= FILL_DWELL_MS) lastFillBarRef.current = tip;
        tipBarRef.current = tipTime === null ? null : { scope: fillView.scope, time: tipTime, since: now };
    }
    return (
        <div className={styles.wrap}
            onPointerDownCapture={() => { if (panelService && panelId) panelService.focus(panelId); }}
            onFocusCapture={() => { if (panelService && panelId) panelService.focus(panelId); }}>
            <div className={styles.toolbar}>
                <ChartIntervalPicker value={interval} onChange={pickInterval} />
                {canDayOnly && !isUs && (
                    // 單一切換鈕 — 工具列寬度吃緊，不另開「全盤」鈕與分隔線，
                    // 窄面板才不會提早折行。台股期選：亮＝僅日盤
                    <button
                        className={styles.tfBtn[sessionBtn.active ? 'active' : 'normal']}
                        title={sessionBtn.title}
                        aria-pressed={sessionBtn.active}
                        onClick={() => pickSessionMode(sessionBtn.next)}
                    >
                        {sessionBtn.label}
                    </button>
                )}
                {isUs && !usIndex && (
                    // 美股盤別：同一個位置的一顆鈕，顯示目前盤別，點開選單五選一
                    // （與走勢圖的時段選單同一組選項）。一般盤以外亮起
                    <span className={styles.sessionMenuWrap}>
                        <button
                            className={styles.tfBtn[sessionBtn.active ? 'active' : 'normal']}
                            title={sessionBtn.title}
                            aria-haspopup='menu'
                            aria-expanded={usSessionMenuOpen}
                            data-testid='us-session-toggle'
                            onClick={() => setUsSessionMenuOpen((v) => !v)}
                        >
                            {sessionBtn.label}
                        </button>
                        {usSessionMenuOpen && (
                            <>
                                <span className={styles.legendMenuBackdrop} onClick={() => setUsSessionMenuOpen(false)} />
                                <span className={styles.sessionMenu} role='menu' aria-label='時段'>
                                    {US_CHART_SESSIONS.map((m) => (
                                        <button
                                            key={m.key}
                                            role='menuitemradio'
                                            aria-checked={usPick === m.key}
                                            className={styles.sessionMenuItem[usPick === m.key ? 'active' : 'normal']}
                                            title={m.title}
                                            onClick={() => {
                                                setUsSessionMenuOpen(false);
                                                pickSessionMode(usChartSessionValue(m.key));
                                            }}
                                        >
                                            {m.label}
                                        </button>
                                    ))}
                                </span>
                            </>
                        )}
                    </span>
                )}
                <button
                    className={styles.iconBtn}
                    onClick={resetView}
                    title='重設視圖（自動縮放）'
                    aria-label='重設視圖'
                >
                    <Maximize2 size={12} />
                </button>
                <button
                    className={styles.iconBtnToggle[showOhlc ? 'on' : 'off']}
                    onClick={toggleOhlc}
                    title={showOhlc ? 'K 棒讀值（開高低收）：顯示中 — 點擊隱藏' : 'K 棒讀值（開高低收）：已隱藏 — 點擊顯示'}
                    aria-label='K 棒讀值'
                    aria-pressed={showOhlc}
                >
                    <ChartCandlestick size={12} />
                </button>
                <button
                    className={styles.iconBtnToggle[showHighLow ? 'on' : 'off']}
                    onClick={toggleHighLow}
                    title={showHighLow ? '最高／最低標記（目前畫面範圍）：顯示中 — 點擊隱藏' : '最高／最低標記（目前畫面範圍）：已隱藏 — 點擊顯示'}
                    aria-label='最高最低標記'
                    aria-pressed={showHighLow}
                >
                    <ArrowUpDown size={12} />
                </button>
                {!isCombo && (
                    <button
                        className={styles.tfBtn[logScale ? 'active' : 'normal']}
                        onClick={toggleLogScale}
                        title={logScale
                            ? '價格座標：對數（同樣的漲跌幅同樣高）— 點擊切回線性'
                            : '價格座標：線性 — 點擊切換對數（同樣的漲跌幅同樣高，適合看長期走勢）'}
                        aria-label='對數座標'
                        aria-pressed={logScale}
                    >
                        對數
                    </button>
                )}
                {!isUs && (<>
                <span className={styles.toolbarDivider} />
                <button
                    type='button'
                    // 放在下單區塊開頭：委託線是下單互動，與點價買／賣同一組。
                    // 鎖定＝按下；未鎖定時只有圖上真的有拖得動的委託線才用強調色提醒
                    className={styles.orderLockBtn[orderLineLock ? 'locked' : workingOrders.some((t) => !isSharedOrder(t) && canUpdateOrderPrice(t.order)) ? 'live' : 'idle']}
                    onClick={() => setRiskSettings({ orderLineLock: !orderLineLock })}
                    title={orderLineLock
                        ? `委託線已鎖定（所有圖表）：按住線只會平移圖表，點價時點在線上不下單 — 點擊或按 ${orderLockShortcut} 解鎖`
                        : `委託線可拖曳改價 — 點擊或按 ${orderLockShortcut} 鎖定，避免誤拖（所有圖表，重開後保留）`}
                    aria-label='委託線鎖定'
                    aria-keyshortcuts='Control+L Meta+L'
                    aria-pressed={orderLineLock}
                >
                    {orderLineLock ? <Lock size={12} /> : <LockOpen size={12} />}
                </button>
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
                    const ruleBlocked = (m.key === 'stop' || m.key === 'take') ? warrantExitBlock : null;
                    const off = (!!blocked && creditApplies) || !!ruleBlocked;
                    return (
                    <button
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
                    </button>
                    );
                })}
                </>)}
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
                {fillsEnabled && <>
                    {showFills && <button className={styles.tfBtn[fillListOpen ? 'active' : 'normal']}
                        aria-label={`成交明細 ${fillCount}`} aria-expanded={fillListOpen} aria-controls={fillListOpen ? fillListId : undefined}
                        onPointerDownCapture={drawings.onInteraction} onKeyDownCapture={drawings.onInteraction}
                        onClick={() => {
                            // 打開時標示最近查看的那根（用過就忘；滑鼠還停在那根、已停夠久時就是那根，例如用鍵盤按「明細」）；關掉時一併取消
                            const tip = tipBarRef.current;
                            fillFocusRef.current(fillListOpen ? null : tip && performance.now() - tip.since >= FILL_DWELL_MS ? tip : lastFillBarRef.current);
                            lastFillBarRef.current = tipBarRef.current = null;
                            setFillListOpen(!fillListOpen);
                        }}
                        title={fillsOk ? '已載入 K 線範圍內的逐筆成交' : `${fillPendingNote}。${fillView.retained ? '確認前不列明細' : '確認前不顯示標記'}；${fillHint}。`}>
                        明細 {fillCount}
                    </button>}
                    {showFills && !fillsOk && fillScoped && <span className={fillStyles.pendingNote} role='status' title={fillHint}>{fillPendingNote}</span>}
                </>}
                <button
                    className={
                        styles.indicatorBtn[
                            instances.length > 0 ? 'active' : 'normal'
                        ]
                    }
                    onClick={() => setPickerOpen(true)}
                >
                    指標
                </button>
                {pickerOpen && (
                    <IndicatorDialog
                        instances={instances}
                        onAdd={addIndicator}
                        onClose={() => setPickerOpen(false)}
                        fills={fillsEnabled ? {
                            added: fills !== 'off', colors: fillColors,
                            // 和圖例列一樣，動到成交標記就先解除點價武裝（對話框關掉後點圖不會下單）
                            onOpen: () => {
                                drawings.onInteraction();
                                setPickerOpen(false);
                                setClickShield(true);
                                openFillSettings();
                            },
                            // 「移除」消失後整列按鈕移到游標下：遮罩接住雙擊的第二下，不會剛移除又加回來
                            onRemove: () => { drawings.onInteraction(); setClickShield(true); setFillsClosing('off'); },
                        } : undefined}
                        onSaveDefaults={panelService ? () => {
                            saveInstances(savedInstances);
                            notify({ kind: 'info', title: '已儲存指標預設', body: '新圖與回測圖表使用此設定；其他現有面板維持原設定。' });
                        } : undefined}
                    />
                )}
                {clickShield && createPortal(<div className={fillStyles.clickShield} data-click-shield='' aria-hidden />, document.body)}
                {settingsInst && (
                    <IndicatorSettingsModal
                        inst={settingsInst}
                        timeframes={indicatorTimeframes(favoriteIntervals, interval)}
                        onPatch={(patch) =>
                            patchInstance(settingsInst.id, patch)
                        }
                        onRemove={() => removeIndicator(settingsInst.id)}
                        onCommit={commitSettings}
                        onCancel={cancelSettings}
                    />
                )}
                <RefreshButton label="更新歷史" loading={loading} onClick={() => setHistorySeq(nextChartHistoryRevision())} />
            </div>
            <div className={styles.chartRow}>
            <ChartDrawingTools api={drawings} />
            <ContextMenu label='圖上下單' groups={menuGroups} disabled={menuOff || menuStale} onBeforeOpen={() => {
                // 解除點價：關掉選單的那一下不會變成下單
                if (menuAimedRef.current) drawings.onInteraction();
                return menuAimedRef.current;
            }}>
            <div ref={hostRef} className={styles.chartHost} data-panel-focus
                onContextMenuCapture={(e) => {
                    if (menuOff) return;
                    // 拖曳中按右鍵是取消，不開選單；不在主圖的價位上就留給瀏覽器自己的選單
                    const dragging = (e.buttons & 1) !== 0;
                    if (dragging) e.preventDefault();
                    if (dragging || !aimMenu(e, e.target)) e.stopPropagation();
                }}
                onTouchStartCapture={(e) => { if (!menuOff) aimMenu(e.touches[0]!, e.target); }}>
                {fillTip && <ChartFillDetails
                    fills={fillView.hoveredFills} bar={fillView.hoveredBar} accountId={orderAccountView.active?.account_id} allAccounts={!!fillAccounts}
                    privacy={privacy} up={fillColors.buy} down={fillColors.sell} decimalsFor={ohlcDecimals} tooltip compact={hostWidth > 0 && hostWidth < 380} dateless={hostWidth > 0 && hostWidth < 380 && tf.minutes < 1440}
                />}
                {loading && (
                    <div className={styles.emptyMsg}>
                        <AsyncStatus phase='loading' text={`載入 ${tf.minutes >= 1440 ? '日' : `${tf.minutes} 分`} K 線…`} className={panel.mono} />
                    </div>
                )}
                {empty && !loading && (
                    <div className={styles.emptyMsg}>
                        <AsyncStatus phase={historyError ? 'error' : 'empty'}
                            text={historyError ? historyQuota ?? 'K 線歷史無法取得，請更新歷史' : '無 K 線資料'}
                            className={panel.mono} />
                    </div>
                )}
                {(showOhlc ||
                    modeHintEl ||
                    historyNotice ||
                    hiddenDrawings > 0 ||
                    workingOrders.length > 0 ||
                    triggers.length > 0 ||
                    instances.length > 0 ||
                    (fillsEnabled && fills !== 'off')) && (
                    <div className={styles.triggerList}>
                        {showOhlc && (
                            <OhlcLegend
                                store={ohlcStore}
                                getBars={() => barsRef.current}
                                decimalsFor={ohlcDecimals}
                                width={hostWidth}
                                colors={colors}
                            />
                        )}
                        {/* 成交圖例列排在武裝提示之前：按它會解除武裝、提示收起，排在後面的話整列上移，
                            第一下落空、再按就按到移上來的委託列 CANCEL 或觸價 × */}
                        {fillsEnabled && fills !== 'off' && (
                            // 成交標記的圖例列（同指標）：名稱或齒輪開設定、眼睛暫時隱藏、× 從這張圖移除（從「指標」加回）。
                            // 操作前先解除點價武裝；控制鈕一直顯示，第一次用的人才看得到設定在哪
                            // 隱藏時整列不變淡（圖示會淡到找不到），只把名稱轉灰、眼睛換成劃掉的。
                            // data-drawing-overlay：這列在圖表區裡，按在上面的那一下屬於它，不能被委託線拖曳或畫圖工具接走
                            <div ref={setFillLegendEl} data-fills-legend data-drawing-overlay='' className={styles.legendItem.normal}
                                onPointerDownCapture={drawings.onInteraction} onKeyDownCapture={drawings.onInteraction}>
                                <button type='button' className={`${styles.legendLabel} ${fillStyles.legendFocus} ${showFills ? fillStyles.legendName : fillStyles.muted}`}
                                    aria-haspopup='dialog' aria-expanded={fillSettingsOpen} title='實際成交標記：點一下設定形狀、標籤與顏色'
                                    onClick={toggleFillSettings}>
                                    成交
                                </button>
                                {showFills && (
                                    // 只有形狀上色，「買」「賣」兩字用前景色：自選的淺色也讀得到
                                    <span className={styles.legendVals} aria-hidden>
                                        <span className={styles.legendVal}><FillShapeIcon shape={fillShape} side='buy' color={fillColors.buy} />買</span>
                                        <span className={styles.legendVal}><FillShapeIcon shape={fillShape} side='sell' color={fillColors.sell} />賣</span>
                                    </span>
                                )}
                                {showFills && <span className={fillStyles.muted}>{fillCount} 筆</span>}
                                <span className={fillStyles.legendCtrls}>
                                    <button type='button' className={fillCtrl} aria-label={showFills ? '隱藏成交標記' : '顯示成交標記'} title={showFills ? '隱藏' : '顯示'}
                                        onClick={() => setFillsClosing(showFills ? 'hidden' : 'on')}>
                                        {showFills ? <Eye aria-hidden className={icon.sm} /> : <EyeOff aria-hidden className={icon.sm} />}
                                    </button>
                                    <button type='button' className={fillCtrl} aria-label='成交標記設定' title='設定' aria-haspopup='dialog'
                                        aria-expanded={fillSettingsOpen} onClick={toggleFillSettings}>
                                        <Settings2 aria-hidden className={icon.sm} />
                                    </button>
                                    <button type='button' className={fillCtrl} aria-label='移除成交標記' title='移除（之後可從「指標」加回來）'
                                        onClick={() => { setClickShield(true); setFillsClosing('off'); }}>
                                        <X aria-hidden className={icon.sm} />
                                    </button>
                                </span>
                            </div>
                        )}
                        {fillSettingsOpen && fillsEnabled && showFills && fillLegendEl && (
                            <Popover anchor={fillLegendEl} label='成交標記設定' onClose={() => setFillSettingsOpen(false)} onInteraction={drawings.onInteraction}>
                                <ChartFillSettings shape={fillShape} style={fillStyle} color={fillColorMode} scope={fillScope} colors={fillColors}
                                    custom={{ buy: fillBuy, sell: fillSell }} account={chartAccountLabel(orderAccountView)} returnTo={fillLegendEl} />
                            </Popover>
                        )}
                        {modeHintEl}
                        {historyNotice && !empty && (
                            <div className={styles.hintSlot}>
                                <div className={styles.drawHint} style={hintMaxWidth} role='status'>
                                    <TriangleAlert aria-hidden className={icon.inline} /> {historyNotice}
                                </div>
                            </div>
                        )}
                        {/* 只有「恢復顯示」接滑鼠，其餘是文字：底下的圖表與委託線照常操作。按了整條消失，遮罩接住雙擊的第二下，不會點到圖上或刪單 */}
                        {hiddenDrawings > 0 && (
                            <div className={styles.hintSlot}>
                                <div className={styles.drawHint} style={hintMaxWidth} role='status'>
                                    <EyeOff aria-hidden className={icon.inline} /> 已隱藏 {hiddenDrawings} 個畫圖 ·{' '}
                                    <button type='button' className={styles.drawHintAction}
                                        onClick={() => { setClickShield(true); drawings.setAllHidden(false); }}>
                                        恢復顯示
                                    </button>
                                </div>
                            </div>
                        )}
                        {mainLegendInsts.map((inst) =>
                            renderLegendRow(inst),
                        )}
                        {workingOrders.map((t) => {
                            const price =
                                t.status.modified_price || t.order.price;
                            const remaining = remainingWorkingOrderQuantity(t);
                            return (
                                <div
                                    key={orderRowId(t)}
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
                                    {isSharedOrder(t) ? <SharedOrderLock /> : <button
                                        className={styles.orderCancel}
                                        title='刪單'
                                        onClick={() =>
                                            cancelOrder(t.order.id, { waitForUpdate: { onWaiting: () => notify(CANCEL_WAITING_NOTICE) } })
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
                                                    notify(cancelErrorNotice(e)),
                                                )
                                        }
                                    >
                                        CANCEL
                                    </button>}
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
                                    {pairedOf(t) && (
                                        <span title={`與${pairedOf(t)!.kind === 'stop' ? '停損' : '停利'} ${fmtPrice(pairedOf(t)!.price)} 配成二擇一：一邊成交後，另一邊自動扣掉成交的數量`}>
                                            {' '}OCO
                                        </span>
                                    )}
                                    {t.ocoLock && (
                                        <span title='另一邊已觸發，等它的成交結果再扣掉對應數量，這段期間不會觸發'>
                                            {' '}等另一邊成交
                                        </span>
                                    )}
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
                                <button
                                    className={styles.triggerRemove}
                                    onClick={() => removeTrigger(t.id)}
                                >
                                    <X size={10} />
                                </button>
                            </div>
                        ))}
                    </div>
                )}
                {/* 副圖指標的 legend 疊在自己的 pane 左上角，不混進主圖 */}
                {instances.map((inst) => {
                    const def = DEF_BY_TYPE.get(inst.type);
                    if (!def || def.category !== 'pane' || inst.hidden) {
                        return null;
                    }
                    if (!indicatorShownOnTf(inst, tf.minutes)) {
                        return null;
                    }
                    const top = paneTops[inst.id];
                    if (top === undefined) return null;
                    return (
                        <div
                            key={`pane-legend-${inst.id}`}
                            className={styles.paneLegend}
                            style={{ top: top + 4 }}
                        >
                            {renderLegendRow(inst)}
                        </div>
                    );
                })}
                <ChartDrawingOverlays api={drawings} />
            </div>
            </ContextMenu>
            <ChartObjectList api={drawings} />
            </div>
            {showFills && fillsEnabled && fillListOpen && <ChartFillDetails id={fillListId}
                fills={fillView.fills} unplaced={fillView.unplaced} accountId={orderAccountView.active?.account_id} allAccounts={!!fillAccounts} retained={fillView.retained}
                privacy={privacy} up={fillColors.buy} down={fillColors.sell} pending={!fillsOk} note={fillView.retained ? fillPendingNote : fillNote} hint={fillHint} barsLoading={fillBarsLoading}
                focus={fillView.focus} onClearFocus={fillView.clearFocus} decimalsFor={ohlcDecimals}
            />}
        </div>
    );
}

const DRAW_HINT: Record<string, string> = {
    horizontal: '點擊價位放置水平線',
    vertical: '點擊時間放置垂直線',
    trend: '點兩下決定起點與終點',
    ray: '點兩下決定起點與方向',
    extended: '點兩下決定斜率',
    channel: '點兩下畫基準線，第三下決定通道寬度',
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
