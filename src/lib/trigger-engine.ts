import { canTrade } from './account-tradable';
import { reconcileAfterUnknownOutcome } from './order-outcome';
import { createAccountQuery } from './account-query';
// src/lib/trigger-engine.ts — client-side stop-loss / take-profit triggers.
// 改觸價判斷或送單之前，先讀 docs/design/ux-guidelines.md〈交易安全〉。
//
// Execution model (#102):
// - ONLY the main window evaluates ticks and sends orders. Popouts, flash
//   tiles and the tray mirror a read-only snapshot and send add/remove
//   commands to the main window through an ACKed, id-deduplicated bus.
// - Stop/take triggers carry a FIXED environment (API base + server mode),
//   account and
//   tradable code captured at creation. A trigger without them (older
//   persisted data) is suspended rather than routed to whatever account is
//   selected when it fires.
// - OCO groups are atomic: the first trigger of a group that fires removes
//   its siblings synchronously and records the group as processed (also
//   persisted), so a sibling crossing on the same tick — or after a reload —
//   is never sent.
// - Exits reserve quantity per environment/account/product/side until their
//   reports show them filled or ended; bracket exits are capped by the known
//   position minus that reservation. Unknown outcomes keep their reservation
//   until the user acknowledges them and are never resent.
// - 試撮 (simtrade) ticks never fire a trigger.
// - Restore confirmation (#144): when the executor (re)starts — app launch,
//   main-window reload, executor handover — or protection returns to a
//   trigger's environment, or protection resumes after it could not evaluate
//   (stream down or server mode unknown) for more than 60 s in a row, or
//   after more than 90 s without any tick or heartbeat (silent stall, sleep),
//   the FIRST tick decides. An order-sending trigger
//   already past its price then (it crossed while nobody was watching) is
//   held as 待確認 instead of sent; the user sends, cancels or keeps it. A
//   kept trigger fires only after price is seen on the non-trigger side and
//   crosses again. A shorter reconnect keeps normal firing, and price alerts
//   (notify only) are never held.

import { useSyncExternalStore } from 'react';
import { getAccountState } from './account-store';
import {
    accountRefKey,
    applyExitFill,
    applyExitOrderReport,
    endExitParts,
    endReducedExit,
    exitLotsToSend,
    exitOrderIds,
    exitOrders,
    exitAccounted,
    exitCancelled,
    EXIT_HOLD_TEXT,
    heldForSplit,
    EXIT_WAIT_TEXT,
    POSITION_WAIT_TEXT,
    exitRowFinality,
    bindUnknownExit,
    settleExitPart,
    startExitPart,
    unknownExitOrder,
    unknownExitStands,
    updateExitOrder,
    fillsFromTrade,
    matchDeal,
    reportAccountMatches,
    reportCode,
    type AccountRef,
    type BracketExit,
    type BracketTimeExit,
} from './bracket-core';
import { reportBody } from './portfolio-projection';
import { onTrackedReport, recentReportsFor, refreshProtectionTrades } from './bracket-reports';
import { getPrivacyMode, maskAccountId, secretMoney } from './privacy';
import { ORDER_CONTRACT_WAIT_MS, readWithin } from './cancel-verification';
import { ensureContract, getCachedContract } from './contracts-cache';
import { flattenClose, flattenLastDay, lastDayTo1330, sameSession, sessionOver } from './conditional/session';
import { hasNightSession, supportsSessionSplit } from './intraday-session';
import { actionLabel, conditionLabel, contractLabel, endedReasonText, exitStyleLabel, kindLabel as pendingKindLabel } from './pending-trigger-view';
import { claimExecutor, createCommandBus, isExecutor, isMainWindow } from './main-window-commands';
import { closeSend, isRefusalReport, isResultUnknown, openSendsLike, ordersLike, sentOrderOf, unknownOrderId, type SentOrder } from './order-refusal';
import { onTradeResponse } from './trade-observations';
import type { OrderEventReport } from './order-report';
import {
    currentProtectionEnv,
    envBase,
    onProtectionEnvChange,
    refreshProtectionEnv,
    reportEnvMatches,
    watchProtectionEnv,
} from './protection-env';
import {
    backgroundOwnerForNew,
    backgroundSupported,
    createBackgroundTrigger,
    getBackgroundPrices,
    getBackgroundPrograms,
    getBackgroundSetting,
    pauseBackgroundProgram,
    refreshBackground,
    replaceBackgroundBracket,
    replaceBackgroundTrigger,
    resumeBackgroundProgram,
    removeBackgroundTrigger,
    resolveBackgroundTrigger,
    subscribeBackground,
} from './execution/background';
import {
    backgroundEligible,
    backgroundGroupEligible,
    backgroundRowId,
    backgroundResultOk,
    endedConditions,
    isBackgroundId,
    programForNewGroup,
    programForNewTrigger,
    tickTableOf,
    triggerRowsFromPrograms,
    type BackgroundTriggerOrder,
} from './execution/background-view';
import type { OrderProgram } from './execution/model';
import { retainQuote } from './quote-ownership';
import { panelBracketRequest, rememberPctProgram } from './execution/background-bracket';
import { marketOrderBlock, sameTradingDay } from './conditional/session';
import { exchangeNow, quoteTimeMs, type QuoteTime } from './exchange-clock';
import { CLOCK_SLACK_MS, futuresGap, FuturesGapError, triggerHeld } from './futures-gap';
import { trailStep, type TrailRules, type TrailState } from './conditional/trailing';
import { pctToTicks } from './pct-ticks';
import { PCT_PRICE_LOCKED } from './flash-trigger';
import { getConditionalSettings } from './conditional/settings';
import { sendPriceAlertSystemNotification } from './system-notification';
import { getApiBase } from './runtime';
import { fetchTrades } from './shioaji';
import { getStreamStatus, onAnyBidAsk, onAnyTick, onOddLotTick, onStreamEvent, subscribeStatusStore } from './stream';
import { notify, placeQuickOrder, type PlacedOrder } from './trade';
import { getTradingState, refreshTradingState } from './trading-state';
import { unshownFuturesDeals } from './position-ledger';
import { accountCoverRoom } from './flash-order-totals';
import { fmtPrice } from './utils/format';
import { beyondWidenedLimits } from './limit-state';
import { stepPrice } from './utils/ticksize';
import { contractMarket, isWarrantContract } from './contract-market';
import { WARRANT_TEXT, warrantTriggerProblem } from './warrant-rules';
import { entryLimitNotice, exitLimitNotice, stillOpenText, type LimitContract } from './taifex-order-limit';
import { BACKGROUND_NO_SPLIT, conditionProblem, getAutoSplit, mayNeedSplit, partsText, PLAN_CHANGED, priceTypeText, splitParts, splitStoppedText, STAYS_IN_WINDOW, stepLabel, type SendPlan, type SplitOrder, type SplitOutcome } from './order-split';
import { bandTickFor, ensureTickBands, prefetchTickBands } from './tick-bands';
import { isOddLot, ODD_LOT_MAX_SHARES, oddLotMarketablePrice, SHARES_PER_LOT, sharesToUnits, stockQtyUnit } from './odd-lot';
import type { ContractBase } from './types/contract';
import type { Account } from './types/portfolio';
import { ACTIVE_ORDER_STATUSES, type Action, type FuturesOCType, type StockOrderCond, type StockOrderLot, type Trade } from './types/order';
import { triggerCreditProblem, triggerCreditText } from './trigger-credit';
import { orderStatusLabel, orderStatusWithNumber } from './order-status-label';

/** Why protection resumed with a first-tick check (#144). */
/** `rearm`: a background trigger turned back on in a new session (#201). */
/** `resume`: the user resumed a paused trigger (#226). */
export type RestoreReason = 'restart' | 'disconnect' | 'env' | 'rearm' | 'resume';

export const RESTORE_REASON_TEXT: Record<RestoreReason, string> = {
    restart: 'App 關閉、重新載入或切換主視窗期間已穿價',
    disconnect: '行情連線中斷（或伺服器模式未確認）超過 1 分鐘期間已穿價',
    env: '先前不在此伺服器環境執行，切回時已穿價',
    rearm: '在新盤別重新啟用時價格已穿過觸發價',
    resume: '暫停期間價格已穿過觸發價',
};

/** #226 時間: 指定時間送單, or 收盤前平倉 (全平並取消 of this product /
 * account). Missed by more than TIME_GRACE_MS (App not running) → lapses. */
export type TimeSpec = { kind: 'send'; at: number } | { kind: 'flatten'; at: number; scope: 'code' | 'account' };
export const TIME_GRACE_MS = 60_000;

/** #226 括號單 placed by a trigger: tiers and rules for its protection. */
export interface BracketEntryPlan {
    tiers: { quantity: number; takeTicks: number | null }[];
    stopTicks: number;
    /** stepTicks 1＝每跳動點都調整；distancePct＝拉回 %（閃電下單選 % 時），本視窗引擎每次創新高重算 */
    trail: TrailRules | null;
    breakeven: { afterTier: number; offsetTicks: number } | null;
    /** 停損停利有用百分比，照送單那一刻的價換成檔數：觸價單的觸發價不能改（改了換算就不準） */
    fromPct?: boolean;
    /** 時間出場 (a time, or N minutes after the first fill): what is still held then leaves at market */
    timeExit?: BracketTimeExit | null;
}

/** #226 send style: 市價, 範圍市價 (futures), or 觸價後限價 at the trigger
 * price moved `ticks` price steps (signed; a sell usually − to fill). */
export type TriggerSend = { type: 'MKT' } | { type: 'MKP' } | { type: 'LMT'; ticks: number };

export interface TriggerValidity {
    type: 'session' | 'today' | 'date';
    until: number; // ms epoch
}

/** One line of a conditional order's history (#226 management panel). */
export interface HistoryEntry {
    at: number;
    text: string;
    tone?: 'ok' | 'warn' | 'err';
}

/** A trigger that left the engine today (fired, cancelled, removed by OCO). */
export interface EndedTrigger {
    id: string;
    trigger: TriggerOrder;
    reason: 'fired' | 'cancelled' | 'oco' | 'expired';
    at: number;
    detail?: string;
}

export const HISTORY_LIMIT = 30;

export interface TriggerOrder {
    id: string;
    code: string; // quote-stream code (matches quote-store code)
    condition: 'below' | 'above'; // fire when last <= / >= price
    price: number;
    action: Action;
    quantity: number;
    kind: 'stop' | 'take' | 'alert';
    group?: string; // OCO group — when one fires, siblings are cancelled
    // execution context, fixed at creation (required for stop/take)
    env?: string;
    account?: AccountRef;
    orderCode?: string; // tradable code (target_code || code)
    octype?: FuturesOCType; // futures exits from brackets use Cover
    // stocks: IntradayOdd → quantity in shares, sent as a LIMIT at the price
    // limit (零股沒有市價單, #204); absent = Common lots (張)
    orderLot?: StockOrderLot;
    /** #263 stocks: the credit condition of a trigger entry (融資／融券),
     * fixed at creation and sent with it (trigger-credit); absent = 現股 */
    orderCond?: StockOrderCond;
    /** #263 現股當沖先賣 (a cash sell entry), fixed at creation */
    daytradeShort?: boolean;
    bracketId?: string;
    /** A K 線圖 stop / take created against a held position: it only closes
     * (futures Cover), is capped by what is still held when it fires (as a
     * bracket exit), and pairs with the chart's other side as an OCO that
     * takes off what filled (addChartExit). Runs in this window's engine. */
    closeOnly?: true;
    suspended?: string; // reason this trigger will not execute
    createdAt?: number;
    requestId?: string; // sender-generated; a re-applied add returns the same trigger
    pending?: { price: number; at: number; reason?: RestoreReason }; // 待確認: already past when protection resumed (#144)
    awaitingRecross?: boolean; // kept after 待確認: arms once price is seen on the non-trigger side
    /** #226: 'entry' — a conditional order that opens a position (created in
     * the management panel): risk checks apply when it fires, and 全部暫停
     * pauses it. Absent: a protective stop / take (or an alert). */
    role?: 'entry';
    paused?: boolean; // #226: the user paused it; never evaluated until resumed
    /** #226 上穿／下穿: fires only on a crossing — the price must first be
     * seen on the other side (kept in `awaitingRecross` until then). */
    cross?: boolean;
    /** #226 price the condition watches: last trade (default) or the
     * opposite side of the book (sell → best bid, buy → best ask). */
    source?: 'last' | 'opposite';
    /** #226 how the order goes out when it fires (default market). */
    send?: TriggerSend;
    /** #226 the condition lapses at `until` (本盤／今日／指定日). */
    validity?: TriggerValidity;
    /** #226 OCO sibling handling: 'trigger' (default) removes the others
     * when one fires; 'fill' keeps them and takes away what actually filled. */
    ocoMode?: 'trigger' | 'fill';
    /** 'fill' OCO: the sibling exit this leg waits for (not evaluated meanwhile). */
    ocoLock?: string;
    /** 'fill' OCO: fills of that exit already taken off this leg. */
    ocoApplied?: { exit: string; filled: number };
    /** #226 移動停損 on a bracket stop: moves the price favourably only. */
    trail?: TrailState;
    /** #226 括號單 entry by trigger: the protection registered once the
     * entry order is accepted (see onEntryPlaced). */
    bracketPlan?: BracketEntryPlan;
    /** #226 時間條件: fires at `at` instead of on a price (price unused). */
    time?: TimeSpec;
    history?: HistoryEntry[]; // #226: newest last, capped at HISTORY_LIMIT
}

export interface ExitRecord extends BracketExit {
    id: string;
    triggerId: string;
    bracketId?: string;
    env: string;
    account: AccountRef;
    market: 'stock' | 'futures';
    orderCode: string;
    action: Action; // exit direction
    orderLot?: StockOrderLot; // IntradayOdd → quantities in shares
    reserveKey: string;
    requested: number;
    acknowledged?: boolean;
    /** Never sent, and its stop / take watch again (told to listeners only) */
    undone?: true;
    /** What was sent, while the answer had no order id. */
    sent?: SentOrder;
}

export type NewTrigger = Omit<TriggerOrder, 'id'>;

const STORAGE_KEY = 'sj-pro-triggers';
const GROUPS_KEY = 'sj-pro-trigger-groups';
const EXITS_KEY = 'sj-pro-trigger-exits';
const ENDED_KEY = 'sj-pro-trigger-ended';
const GROUP_TTL_MS = 3 * 24 * 3600 * 1000;
export const LEGACY_SUSPENDED = '舊版觸價單未綁定帳戶／伺服器，不會自動送單；請刪除後重新設定';

function readJson<T>(key: string, fallback: T): T {
    try {
        const raw = globalThis.localStorage?.getItem(key);
        return raw ? JSON.parse(raw) as T : fallback;
    } catch {
        return fallback;
    }
}

function writeJson(key: string, value: unknown) {
    try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* quota/private mode */ }
}

function hasContext(t: TriggerOrder): boolean {
    return t.kind === 'alert' || (!!t.env && !!t.orderCode && !!t.account?.broker_id && !!t.account?.account_id
        && (t.account.account_type === 'S' || t.account.account_type === 'F'));
}

function loadTriggers(): TriggerOrder[] {
    const arr = readJson<unknown>(STORAGE_KEY, []);
    if (!Array.isArray(arr)) return [];
    return (arr as TriggerOrder[]).filter(t => t && typeof t.id === 'string' && typeof t.code === 'string')
        .map(t => hasContext(t) || t.suspended ? t : { ...t, suspended: LEGACY_SUSPENDED });
}

/** 拆單送到一半 App 就關閉：正在送的那一筆結果不明，其餘沒有送、也不會再送。 */
function cutShort(e: ExitRecord): ExitRecord {
    const left = exitLotsToSend(e);
    const x = settleExitPart(e, { unknown: undefined }, e.at);
    return left > 0 || x !== e ? endExitParts(x, e.at, `拆單期間 App 重新載入${left > 0 ? `，${secretMoney(`${left} 口`)}沒有送出，不會自動補送` : '，最後一筆結果未知'}`) : e;
}

const main = isMainWindow();
// Shared persisted state is loaded (and written) ONLY by the executing
// window; every other window/tab is a mirror of its snapshot.
let triggers: TriggerOrder[] = [];
let processedGroups: Record<string, number> = {};
let exits: ExitRecord[] = [];
let ended: EndedTrigger[] = [];
function loadExecutorState() {
    triggers = loadTriggers();
    processedGroups = readJson<Record<string, number>>(GROUPS_KEY, {});
    // An exit still `sending` when the app went away has an unknown outcome.
    exits = readJson<ExitRecord[]>(EXITS_KEY, []).filter(e => e && typeof e.id === 'string')
        .map(e => e.parts ? cutShort(e) : e.status === 'sending' ? { ...e, status: 'unknown' as const, detail: '送單期間 App 重新載入，結果未知' } : e);
    dealt.clear();
    sizedOn.clear();
    opened.clear();
    exitWaits.clear();
    waitedOut.clear();
    flatWaits.clear();
    sentAt.clear();
    countedExits.clear();
    for (const e of exits) dealt.set(e.id, { keys: new Set(Object.keys(e.fills ?? {})), quantity: e.filled });
    const arr = readJson<unknown>(ENDED_KEY, []);
    ended = Array.isArray(arr) ? (arr as EndedTrigger[]).filter(e => e && typeof e.id === 'string' && e.trigger && typeof e.at === 'number') : [];
}
const listeners = new Set<() => void>();
const exitListeners = new Set<(exit: ExitRecord) => void>();

interface Snapshot {
    triggers: TriggerOrder[];
    exits: ExitRecord[];
    ended?: EndedTrigger[]; // #226: today's finished triggers (display)
    feedMissing: string[];
    executing: boolean;
    prices?: Record<string, number>; // latest tick of codes with a 待確認 trigger
    /** 待確認 triggers that 送出 would split. Only the executor reads positions, so mirrors show this. */
    plans?: Record<string, SendPlan>;
    sending?: string[]; // 待確認 triggers whose 送出 is in progress (e.g. confirm dialog open)
}
let executing = false; // this window holds the executor lock
const feedMissing = new Set<string>(); // trigger codes without a tick subscription
let snapshot: Snapshot = { triggers, exits, ended: [], feedMissing: [], executing: false, prices: {}, sending: [] };
// Executor only: triggers whose first tick after a (re)start decides between
// normal operation and 待確認; the latest tick per code since the stream /
// environment last changed; and the last stream activity (tick or heartbeat)
// seen while protection could evaluate — null until the first one after a
// start / environment switch (the restore window is open until then).
const restoreCheck = new Map<string, RestoreReason>();
let lastRestoreReason: RestoreReason = 'restart';
const lastPrices = new Map<string, number>();
const lastPriceAt = new Map<string, number>();

// 價格來源（#204）：盤中零股停損停利／觸價單以「零股成交價」判斷 — 零股
// 出場單送進零股市場撮合，零股與整股分開撮合、價格可能不同，觸發條件要看
// 實際成交的那個市場。整股單與價格警示仍看整股成交價。零股成交較稀疏，
// 觸發時點以零股實際成交為準。lastPrices／待確認價格以 priceKey 區分兩者。
// #226 對手價: a sell watches the best bid, a buy the best ask.
export type Feed = 'trade' | 'odd' | 'bid' | 'ask';
function feedKey(code: string, feed: Feed | boolean): string {
    const f: Feed = feed === true ? 'odd' : feed === false ? 'trade' : feed;
    return f === 'trade' ? code : `${code}#${f}`;
}
/** Key of the price feed a trigger is evaluated on (see usePendingPrices). */
export function priceKeyOf(t: Pick<TriggerOrder, 'code' | 'orderLot' | 'kind' | 'source' | 'action'>): string {
    return feedKey(t.code, feedOf(t));
}
export function feedOf(t: Pick<TriggerOrder, 'orderLot' | 'kind' | 'source' | 'action'>): Feed {
    if (t.kind === 'alert') return 'trade';
    if (t.orderLot === 'IntradayOdd') return 'odd';
    if (t.source === 'opposite') return t.action === 'Sell' ? 'bid' : 'ask';
    return 'trade';
}
function usesOddFeed(t: Pick<TriggerOrder, 'orderLot' | 'kind'>): boolean {
    return t.kind !== 'alert' && t.orderLot === 'IntradayOdd';
}


export type PendingChoice = 'send' | 'cancel' | 'keep';

type Command =
    | { op: 'add'; trigger: NewTrigger }
    | { op: 'remove'; id: string }
    | { op: 'ack-exit'; id: string }
    | { op: 'resolve-pending'; id: string; choice: PendingChoice; allowUnpast?: boolean; parts?: readonly number[] }
    | { op: 'publish-prices' }
    | { op: 'pause'; id: string }
    | { op: 'resume'; id: string }
    | { op: 'modify'; id: string; patch: TriggerPatch }
    | { op: 'add-group'; triggers: NewTrigger[] }
    // a chart stop / take: added and paired with the other side in one executor step
    | { op: 'add-chart-exit'; trigger: NewTrigger }
    // #226 二擇一: every leg in one executor step (no tick in between)
    | { op: 'group'; action: 'pause' | 'resume' | 'remove'; ids: string[] }
    | { op: 'modify-group'; patches: { id: string; patch: TriggerPatch }[] };

let decideRole!: () => void;
const roleDecided = new Promise<void>(resolve => { decideRole = resolve; });
if (!main) decideRole();

const bus = createCommandBus<Command, Snapshot>({
    channel: typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`sj-triggers:${getApiBase()}`) : null,
    main: () => executing,
    ready: roleDecided,
    handle: cmd => handleCommand(cmd),
    snapshot: () => snapshot,
    onState: state => {
        if (!state || !Array.isArray(state.triggers) || !Array.isArray(state.exits)) return;
        // keep unchanged parts by reference: a price-only update must not
        // re-render every useTriggers / useTriggerExits consumer
        snapshot = {
            ...state,
            triggers: same(state.triggers, snapshot.triggers),
            exits: same(state.exits, snapshot.exits),
            ended: same(state.ended, snapshot.ended),
            feedMissing: same(state.feedMissing, snapshot.feedMissing),
            prices: same(state.prices, snapshot.prices),
            sending: same(state.sending, snapshot.sending),
            plans: same(state.plans, snapshot.plans),
        };
        listeners.forEach(l => l());
    },
});

function same<T>(next: T, prev: T): T {
    return next === prev || JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
}

const isResolved = (e: ExitRecord) => e.status === 'filled' || e.status === 'incomplete'
    || e.status === 'not-sent' || (e.status === 'unknown' && !!e.acknowledged);
/** Late fills keep applying to an ended ('incomplete') exit. */
const acceptsFills = (e: ExitRecord) => !!e.orderId && e.status !== 'filled' && e.status !== 'not-sent';

function commit() {
    if (!executing) return; // mirrors never write shared state
    const now = Date.now();
    for (const [key, at] of Object.entries(processedGroups)) {
        if (now - at > GROUP_TTL_MS) delete processedGroups[key];
    }
    // resolved exits only stay for display; unresolved ones hold reservations
    const locked = new Set(triggers.map(t => t.ocoLock));
    const resolved = exits.filter(e => isResolved(e) && now - e.at < GROUP_TTL_MS).slice(-200);
    exits = exits.filter(e => locked.has(e.id) || !isResolved(e) || resolved.includes(e));
    writeJson(STORAGE_KEY, triggers);
    writeJson(GROUPS_KEY, processedGroups);
    writeJson(EXITS_KEY, exits);
    ended = ended.filter(e => sameTradingDay(e.at, now)).slice(-ENDED_LIMIT);
    writeJson(ENDED_KEY, ended);
    snapshot = { triggers, exits, ended, feedMissing: [...feedMissing], executing, prices: pendingPrices(), sending: [...userSending], plans: pendingPlans() };
    syncQuotes();
    listeners.forEach(l => l());
    bus.publish();
}

const groupKey = (env: string | undefined, group: string) => `${env ?? ''}|${group}`;

const ENDED_LIMIT = 100;

/** Append a history line (newest last, capped); same text twice in a row
 * is kept once. */
function withHistory(t: TriggerOrder, text: string, tone?: HistoryEntry['tone'], at = Date.now()): TriggerOrder {
    const prev = t.history ?? [];
    if (prev.length && prev[prev.length - 1]!.text === text) return t;
    return { ...t, history: [...prev, { at, text, ...(tone ? { tone } : {}) }].slice(-HISTORY_LIMIT) };
}

function noteHistory(ids: Set<string>, text: string, tone?: HistoryEntry['tone']) {
    let changed = false;
    triggers = triggers.map(t => {
        if (!ids.has(t.id)) return t;
        const next = withHistory(t, text, tone);
        if (next !== t) changed = true;
        return next;
    });
    return changed;
}

/** Remember a finished manual trigger for 已結束（今日）. Bracket legs are
 * shown with their bracket instead. */
function recordEnded(t: TriggerOrder, reason: EndedTrigger['reason'], detail?: string, at = Date.now()) {
    if (t.bracketId) return;
    const text = endedReasonText(t, reason);
    ended = [...ended.filter(e => e.id !== t.id), { id: t.id, trigger: withHistory(t, detail ? `${text}：${detail}` : text,
        reason !== 'fired' ? undefined : backgroundResultOk(detail) ? 'ok' : 'warn', at), reason, at, ...(detail ? { detail } : {}) }].slice(-ENDED_LIMIT);
}

/** Conditions the background engine is through with (觸價單、二擇一、指定時間):
 * remembered here like this window's own, before their program is dropped
 * from the engine. One whose order still works is updated as it goes. */
function recordBackgroundEnded() {
    const now = Date.now();
    const known = new Map(ended.map(x => [x.id, x]));
    const fresh = endedConditions(getBackgroundPrograms()).filter(e => {
        const was = known.get(e.trigger.id);
        return sameTradingDay(e.at, now) && (!was || was.reason !== e.reason || was.detail !== e.detail);
    });
    if (!fresh.length) return;
    for (const { trigger: t, reason, detail, at } of fresh) {
        // the time it went off stays while its order is followed
        recordEnded(withHistory(t, `建立 · ${describe(t)}`, undefined, t.createdAt), reason, detail, known.get(t.id)?.at ?? at);
    }
    commit();
}

function prepareAdd(n: NewTrigger): TriggerOrder {
    const created: TriggerOrder = { ...n, id: newId(), createdAt: Date.now() };
    delete created.suspended;
    delete created.pending;
    delete created.awaitingRecross;
    delete created.paused;
    delete created.history;
    delete created.ocoLock;
    delete created.ocoApplied;
    // 上穿／下穿: the price must first be seen on the other side
    if (created.cross) created.awaitingRecross = true;
    const t = withHistory(created, `建立 · ${describe(created)}`, undefined, created.createdAt);
    if (!hasContext(t)) throw new Error('觸價單缺少帳戶或伺服器資訊，未建立');
    if (t.bracketId) throw new Error('括號單保護只由主視窗建立');
    const oddProblem = oddLotTriggerProblem(t);
    if (oddProblem) throw new Error(oddProblem);
    const optionProblem = triggerOptionsProblem(t) ?? storedWarrantProblem(t) ?? storedCreditProblem(t);
    if (optionProblem) throw new Error(optionProblem);
    if (t.group && processedGroups[groupKey(t.env, t.group)]) throw new Error('此 OCO 群組已觸發過，不再建立');
    return t;
}

/** A warrant's rules on a stored trigger (create and every edit): whole
 * lots, a foreign underlying only at a limit, a limit trigger on the warrant
 * grid. The contract comes from the cache; before it is loaded a STK-labelled
 * warrant code still counts (as the engine reads it). */
export function storedWarrantProblem(t: Pick<TriggerOrder, 'code' | 'orderCode' | 'account' | 'kind' | 'orderLot' | 'send' | 'price' | 'bracketId'> & { time?: TimeSpec }): string | null {
    if (t.kind === 'alert' || t.bracketId || t.account?.account_type !== 'S') return null;
    const cached = getCachedContract(t.code);
    const contract = { security_type: cached?.security_type ?? 'STK', code: t.orderCode ?? cached?.code ?? t.code };
    return warrantTriggerProblem(contract, { orderLot: t.orderLot, send: t.send, ...(t.time ? {} : { price: t.price }) });
}

/** #263 the credit condition a stored trigger goes out with: the engines'
 * rules, and a warrant only in cash (contract from the cache, as above). */
export function storedCreditProblem(t: Pick<TriggerOrder, 'code' | 'orderCode' | 'kind' | 'action' | 'account' | 'orderLot' | 'bracketId'
    | 'bracketPlan' | 'role' | 'time' | 'orderCond' | 'daytradeShort'>): string | null {
    const problem = triggerCreditProblem(t);
    if (problem || ((!t.orderCond || t.orderCond === 'Cash') && !t.daytradeShort)) return problem;
    const cached = getCachedContract(t.code);
    return isWarrantContract({ security_type: cached?.security_type ?? 'STK', code: t.orderCode ?? cached?.code ?? t.code })
        ? WARRANT_TEXT.credit : null;
}

/** #226 options a market / product cannot take, refused when created. */
export function triggerOptionsProblem(t: Pick<TriggerOrder, 'send' | 'source' | 'validity' | 'orderLot' | 'account' | 'kind'> & { time?: TimeSpec; code?: string; orderCode?: string }, now = Date.now()): string | null {
    if (t.validity && (!Number.isFinite(t.validity.until) || t.validity.until <= now)) return '有效期已過，未建立';
    if (t.time && (!Number.isFinite(t.time.at) || t.time.at <= now)) return '指定時間已過，未建立';
    if (t.kind === 'alert') return null;
    const gap = timedGap(t);
    if (gap) return `這個時間不收單，${gap}；請改別的時間`;
    const odd = isOddLot(t.orderLot);
    if (odd && t.source === 'opposite') return '零股觸價單只支援成交價';
    if (odd && t.send && t.send.type !== 'MKT') return '零股以漲跌停價限價送出，不能另選送出方式';
    if (t.send?.type === 'MKP' && t.account?.account_type !== 'F') return '範圍市價只適用期貨選擇權';
    if (t.send?.type === 'LMT' && (!Number.isSafeInteger(t.send.ticks) || Math.abs(t.send.ticks) > 50)) return '限價檔數須為 −50～50 的整數';
    return null;
}

/** Lapse every manual trigger whose validity ended (true when any did). */
function expireDue(now = Date.now()): boolean {
    const due = triggers.filter(t => !t.bracketId && t.validity && t.validity.until <= now);
    if (!due.length) return false;
    triggers = triggers.filter(t => !due.includes(t));
    for (const t of due) {
        recordEnded(t, 'expired');
        restoreCheck.delete(t.id);
    }
    commit();
    for (const t of due) notify({ kind: 'info', title: '條件單已到期', body: `${describe(t)}：有效期已過，已移除，沒有送單` });
    return true;
}
export const EXPIRY_CHECK_MS = 5000;
export const TIME_CHECK_MS = 1000;

// #226 time orders: run in the executing main window
/** Runs a due 收盤前平倉. `begin` is called once it holds the one 全平並取消,
 * right before its first request: the order leaves the list and the market
 * close is returned (nothing is sent from then on), or null when it was
 * cancelled, paused or outlived meanwhile: do nothing. Without a `begin` it
 * keeps waiting and is tried again. */
type TimedFlatten = (t: TriggerOrder, begin: () => number | null) => Promise<void>;
let timedFlatten: TimedFlatten | null = null;
export function onTimedFlatten(handler: TimedFlatten): void {
    timedFlatten = handler;
}

/** The bracket's 時間出場 leg left without an exit (missed, or refused when due). */
type TimeExitGone = (bracketId: string, why: string) => void;
let timeExitGone: TimeExitGone | null = null;
export function onTimeExitGone(handler: TimeExitGone): void {
    timeExitGone = handler;
}

function timeExitBlock(t: Pick<TriggerOrder, 'account' | 'code'>, now = Date.now()): string | null {
    return marketOrderBlock(now, t.account?.account_type === 'S' ? 'stock' : 'futures',
        lastDayTo1330(getCachedContract(t.code)));
}

/** A 時間出場 still open this long after its last news (a market IOC ends
 * within moments): the reports or the cached reads were missed. */
export const TIME_EXIT_SETTLE_MS = 10_000;
/** A read without an answer for this long counts as failed: the stop / take
 * on hold would wait for it for good. */
export const TIME_EXIT_READ_MS = 15_000;
const timeExitReads = new Map<string, { tries: number; next: number }>(); // next: Infinity while reading
/** Its stop / take are on hold meanwhile, so it is read back from the broker
 * until it is settled (also after a reconnect or a reload), like
 * reconcileOcoExit; not known after three reads → the user is told. */
function settleTimeExits(env: string, now: number) {
    const open = exits.filter(rec => rec.timed && rec.status === 'working' && rec.env === env && triggers.some(t => t.ocoLock === rec.id));
    for (const id of timeExitReads.keys()) if (!open.some(rec => rec.id === id)) timeExitReads.delete(id);
    for (const rec of open) {
        const read = timeExitReads.get(rec.id) ?? { tries: 0, next: rec.at + TIME_EXIT_SETTLE_MS };
        if (now < read.next) continue;
        const tries = read.tries + 1;
        timeExitReads.set(rec.id, { tries, next: Infinity });
        void reconcileExit(rec, TIME_EXIT_READ_MS).catch(() => false).then(() => {
            if (exits.find(e => e.id === rec.id)?.status !== 'working') return;
            timeExitReads.set(rec.id, { tries, next: Date.now() + OCO_RECHECK_MS });
            if (tries === 3) timeExitUnresolved(rec.id);
        });
    }
}

/** 收盤前平倉 that are due and wait for another 全平並取消 (#571): still on the
 * list, so they can be cancelled. In memory only — after a reload they lapse. */
const flattenWaits = new Map<string, { at: number; since: number; closeAt: number; told: boolean }>();
let flattenTrying = false;
/** One still waiting after this long is told to the user (once). */
export const FLATTEN_WAIT_NOTICE_MS = 20_000;

function lapseTimed(t: TriggerOrder, title: string, why: string, kind: 'err' | 'warn' = 'err') {
    flattenWaits.delete(t.id);
    triggers = triggers.filter(x => x.id !== t.id);
    recordEnded(t, 'expired', why);
    commit();
    notify({ kind, title, body: `${describe(t)}：${why}` });
}

function dueFlatten(t: TriggerOrder, env: string | null, now: number) {
    let wait = flattenWaits.get(t.id);
    if (!wait) {
        if (t.env !== env) return; // waits (within the grace) for the stream / environment
        if (!timedFlatten) return lapseTimed(t, '收盤前平倉沒有執行', '主視窗尚未準備好，請手動處理');
        const { at } = t.time!;
        const market = t.account?.account_type === 'S' ? 'stock' : 'futures';
        const added = wait = { at, since: now, closeAt: flattenClose(at, market), told: false };
        flattenWaits.set(t.id, added);
        // one product on its last trading day may close at 13:30
        if (market === 'futures' && t.time!.kind === 'flatten' && t.time!.scope === 'code') {
            void ensureContract(t.orderCode ?? t.code).then(c => {
                added.closeAt = flattenClose(at, market, flattenLastDay(c));
            }).catch(() => undefined);
        }
    }
    if (now >= wait.closeAt) lapseTimed(t, '收盤前平倉沒有執行', '等待另一個全平並取消完成時已過收盤，沒有送出，請手動處理', 'warn');
    else if (env !== null && env !== t.env) lapseTimed(t, '收盤前平倉沒有執行', '等待時伺服器或模擬／正式模式已變更，沒有送出', 'warn');
    else if (!wait.told && now - wait.since >= FLATTEN_WAIT_NOTICE_MS) {
        wait.told = true;
        notify({ kind: 'warn', title: '收盤前平倉還沒開始', body: `${describe(t)}：正在等另一個全平並取消或它的平倉單結束，請核對委託；到收盤仍未結束就不會送出` });
    }
}

/** The first one due tries to run (one at a time; the next right after it). */
function tryFlatten() {
    if (flattenTrying || !timedFlatten || !flattenWaits.size || getStreamStatus() !== 'live') return;
    const next = triggers.filter(t => flattenWaits.has(t.id) && t.env === currentProtectionEnv())
        .sort((a, b) => a.time!.at - b.time!.at)[0];
    if (!next) return;
    let begun = false;
    const begin = () => {
        const t = triggers.find(x => x.id === next.id);
        const wait = flattenWaits.get(next.id);
        if (begun || !t || !wait || t.time?.at !== wait.at || t.paused || t.suspended || Date.now() >= wait.closeAt
            || getStreamStatus() !== 'live' || t.env !== currentProtectionEnv()) return null;
        begun = true;
        flattenWaits.delete(t.id);
        triggers = triggers.filter(x => x.id !== t.id);
        recordEnded(t, 'fired', '時間到，全平並取消');
        commit();
        return wait.closeAt;
    };
    flattenTrying = true;
    void timedFlatten(next, begin).catch(() => undefined).then(() => {
        flattenTrying = false;
        if (begun) checkTimed();
    });
}

/** 指定時間 inside the hours no order is taken: the reason. By the time that
 * was set, not the clock now (no allowance for a clock that is off). */
function timedGap(t: { time?: TimeSpec; code?: string; orderCode?: string; account?: TriggerOrder['account']; send?: TriggerSend }): string | null {
    return t.time && t.time.kind !== 'flatten' && t.code ? futuresGap(gapContract(t), t.time.at, 0, t.send?.type === 'MKP') : null;
}

/** Fire every time order that is due; lapse the ones missed. */
function checkTimed(now = Date.now()) {
    if (!executing) return;
    const env = getStreamStatus() === 'live' ? currentProtectionEnv() : null;
    // cancelled, paused or changed: it waits no more
    for (const [id, w] of flattenWaits) {
        if (!triggers.some(t => t.id === id && t.time?.at === w.at && !t.paused && !t.suspended)) flattenWaits.delete(id);
    }
    for (const t of triggers.slice()) {
        if (!t.time || t.paused || t.suspended || t.time.at > now) continue;
        if (!triggers.some(x => x.id === t.id)) continue;
        // a PC clock that is ahead: 14:50 is not yet 14:50 at the exchange
        const exchange = t.time.kind === 'flatten' ? now : Math.min(now, exchangeNow());
        if (exchange < t.time.at && t.env === env && futuresGap(gapContract(t), exchange)) continue;
        // missed: past the grace, or due before this window took over (the
        // App was closed / reloaded at the time) — never sent late
        if (!flattenWaits.has(t.id) && (exchange - t.time.at > TIME_GRACE_MS || t.time.at < executorSince)) {
            triggers = triggers.filter(x => x.id !== t.id);
            recordEnded(t, 'expired', '時間已過（App 當時沒有執行或連線中斷），沒有送出');
            commit();
            notify({ kind: 'err', title: t.bracketId ? '括號單時間出場沒有執行' : '時間條件單沒有執行',
                body: `${describe(t)}：時間已過，沒有送出${t.bracketId ? '；停損停利照常保護，請自行決定是否出場' : ''}` });
            if (t.bracketId) timeExitGone?.(t.bracketId, '時間出場沒有送出：時間到時 App 沒有執行或連線中斷；停損停利照常保護');
            continue;
        }
        if (t.time.kind === 'flatten') { dueFlatten(t, env, now); continue; }
        if (t.env !== env) continue; // waits (within the grace) for the stream / environment
        // 時間出場: checked again when due — a market order the exchange would
        // refuse never goes out; the stop / take stay
        const block = t.bracketId ? timeExitBlock(t, now) : null;
        const gap = block ? null : timedGap(t);
        if (gap) {
            triggers = triggers.filter(x => x.id !== t.id);
            recordEnded(t, 'expired', `這個時間不收單，沒有送出；${gap}`);
            commit();
            notify({ kind: 'err', title: '時間條件單沒有執行', body: `${describe(t)}：這筆沒有送出，${gap}` });
            continue;
        }
        if (block) {
            triggers = triggers.filter(x => x.id !== t.id);
            commit();
            notify({ kind: 'err', title: '括號單時間出場沒有執行', body: `${describe(t)}：${block}，沒有送出；停損停利照常保護，請自行決定是否出場` });
            timeExitGone?.(t.bracketId!, `時間出場沒有送出：${block}；停損停利照常保護`);
            continue;
        }
        fire(t, lastPrices.get(priceKeyOf(t)) ?? 0);
    }
    if (env) settleTimeExits(env, now);
    tryFlatten();
}

/** 'fill' OCO: once the exit a leg waits for is final, take what filled off
 * it (removed at zero) and let it watch again; later fills of that exit
 * keep being taken off. */
/** A final exit is trusted for unlocking only after this long: a Cancel
 * report can arrive before the last deal report of the same order. */
export const OCO_SETTLE_MS = 3000;
export const OCO_RECHECK_MS = 10_000;
// exits whose final fills were read back authoritatively (or decided by the user)
const ocoReconciled = new Set<string>();
const ocoReading = new Set<string>();
/** An ended exit (Cancel / IOC remainder) unlocks the other side only after
 * an authoritative read of that order (fills that arrive late are counted);
 * a failed read keeps it locked and tries again. */
async function reconcileOcoExit(id: string, attempt = 1) {
    const rec = exits.find(e => e.id === id);
    if (!rec || !executing || ocoReconciled.has(id) || !triggers.some(t => t.ocoLock === id)) { ocoReading.delete(id); return; }
    try {
        if (!await reconcileExit(rec)) throw new Error('成交明細尚不完整');
        ocoReconciled.add(id);
        ocoReading.delete(id);
        const cur = exits.find(e => e.id === id);
        if (cur) settleOco(cur);
    } catch {
        ocoReading.delete(id);
        if (attempt === 3 && noteHistory(new Set(triggers.filter(t => t.ocoLock === id).map(t => t.id)),
            '無法確認另一邊實際成交多少，仍暫停；請到委託核對後取消或保留', 'warn')) commit();
        if (attempt === 3 && rec.timed) timeExitUnresolved(id);
        ocoReading.add(id);
        setTimeout(() => void reconcileOcoExit(id, attempt + 1), OCO_RECHECK_MS);
    }
}
/** Order ids repeat on other days: what the row states must be this order's. */
function isExitRow(trade: Trade, rec: ExitRecord): boolean {
    const { account: a, action } = trade.order;
    const code = trade.contract?.target_code || trade.contract?.code;
    return (!a || (a.broker_id === rec.account.broker_id && a.account_id === rec.account.account_id))
        && (!code || code === rec.orderCode) && (!action || action === rec.action);
}

async function reconcileExit(rec: ExitRecord, readLimitMs?: number) {
    const orders = exitOrders(rec).filter(e => e.orderId);
    if (!orders.length || currentProtectionEnv() !== rec.env) return false;
    const rows = await refreshProtectionTrades(rec.env, rec.account, readLimitMs);
    if (currentProtectionEnv() !== rec.env) return false;
    // every order of the exit has to be known and final
    let final = exitLotsToSend(rec) === 0 && (!!rec.acknowledged || exitOrders(rec).every(e => e.orderId));
    for (const o of orders) {
        const matches = rows.filter(t => t.order.id === o.orderId);
        const trade = matches[0];
        if (!trade || matches.length !== 1 || !isExitRow(trade, rec)
            || (trade.order.quantity != null && trade.order.quantity !== o.quantity) || tooEarly(rec, trade)) { final = false; continue; }
        applyExitTrade(trade, { account: rec.account });
        const now = exits.find(e => e.id === rec.id);
        const current = now && exitOrders(now).find(e => e.orderId === o.orderId);
        const finality = current && !current.fillConflict ? exitRowFinality(current, trade) : null;
        if (finality !== 'filled' && finality !== 'ended') final = false;
    }
    return final;
}

function settleOco(rec: ExitRecord) {
    let final = rec.status === 'filled' || rec.status === 'incomplete' || rec.status === 'not-sent'
        || (rec.status === 'unknown' && !!rec.acknowledged);
    const userDecided = rec.status === 'unknown' && !!rec.acknowledged;
    if (final && rec.status !== 'filled' && rec.status !== 'not-sent' && !userDecided && !exitAccounted(rec) && !ocoReconciled.has(rec.id)
        && triggers.some(t => t.ocoLock === rec.id)) {
        if (!ocoReading.has(rec.id)) {
            ocoReading.add(rec.id);
            setTimeout(() => void reconcileOcoExit(rec.id), OCO_SETTLE_MS);
        }
        final = false;
    }
    let changed = false;
    let released: TriggerOrder | null = null;
    triggers = triggers.flatMap(t => {
        if (t.ocoLock === rec.id) {
            if (!final) return [t];
            changed = true;
            const rem = t.quantity - rec.filled;
            if (t.bracketId) {
                // 時間出場: the stop / take leave only once the exit closed
                // everything (or the user settled an unknown one); otherwise
                // they watch the rest at once — also when already crossed.
                // Later fills of that exit reach them through the bracket.
                if (rem <= 0 || userDecided) {
                    if (t.group) processedGroups[groupKey(t.env, t.group)] = Date.now();
                    return [];
                }
                released = t;
                return [withHistory({ ...t, quantity: rem, ocoLock: undefined },
                    rec.filled > 0 ? `時間出場只成交 ${rec.filled}，剩 ${rem} 恢復盯價` : '時間出場沒有成交，恢復盯價', 'warn')];
            }
            if (rem <= 0) { recordEnded(t, 'oco', `另一邊成交 ${rec.filled}`); return []; }
            if (t.cross) t = { ...t, awaitingRecross: true };
            else restoreCheck.set(t.id, 'resume');
            return [withHistory({ ...t, quantity: rem, ocoLock: undefined, ocoApplied: { exit: rec.id, filled: rec.filled } },
                rec.filled > 0 ? `另一邊成交 ${rec.filled}，剩 ${rem} 繼續盯價` : '另一邊沒有成交，繼續盯價')];
        }
        if (t.ocoApplied?.exit === rec.id && rec.filled > t.ocoApplied.filled) {
            changed = true;
            const delta = rec.filled - t.ocoApplied.filled;
            const rem = t.quantity - delta;
            if (rem <= 0) { recordEnded(t, 'oco', `另一邊成交 ${rec.filled}`); return []; }
            return [withHistory({ ...t, quantity: rem, ocoApplied: { exit: rec.id, filled: rec.filled } }, `另一邊又成交 ${delta}，剩 ${rem}`)];
        }
        return [t];
    });
    if (released) exits = exits.map(e => e.id === rec.id ? { ...e, released: true } : e);
    if (changed) commit();
    if (released) {
        const r: TriggerOrder = released;
        const left = r.quantity - rec.filled;
        notify({ kind: 'err', title: rec.filled > 0 ? '時間出場沒有全部成交' : '時間出場沒有成交',
            body: `${r.code} ${rec.detail ? `${rec.detail}；` : ''}停損停利恢復盯價，保護 ${secretMoney(`${left}`)}；不會再送時間出場，請自行決定是否出場` });
        emitExit(exits.find(e => e.id === rec.id) ?? { ...rec, released: true });
        // the price may have crossed while they were on hold
        const latest = lastPrices.get(priceKeyOf(r));
        if (latest !== undefined) evaluateFeed(r.code, latest, feedOf(r));
    }
}

/** A 時間出場 whose result is still not known: its stop / take stay on hold
 * (watching again could close twice), so the user is told. */
function timeExitUnresolved(id: string) {
    const rec = exits.find(e => e.id === id);
    const leg = triggers.find(t => t.ocoLock === id);
    if (!rec || !leg) return;
    notify({ kind: 'err', title: '時間出場結果待確認', body: `${leg.code} 還不能確認出場單成交多少，停損停利先暫停；請按「對帳」或到委託核對` });
}

/** What the panel may change on a manual trigger (#226). */
export interface TriggerPatch {
    price?: number;
    quantity?: number;
    send?: TriggerSend;
    validity?: TriggerValidity | null;
}

function applyModify(id: string, patch: TriggerPatch): TriggerOrder {
    const t = triggers.find(x => x.id === id);
    if (!t) throw new Error('找不到這張觸價單（可能已觸發或已刪除）');
    if (t.bracketId) throw new Error('括號單的停損停利請在括號單列修改');
    if (t.pending) throw new Error('待確認中的觸價單請先處理（送出、保留或取消）');
    exitWaits.delete(id); // edited: the next touch is a first one
    flatWaits.delete(id);
    const next: TriggerOrder = { ...t };
    const changes: string[] = [];
    if (patch.price !== undefined) {
        if (!Number.isFinite(patch.price) || patch.price <= 0) throw new Error('觸發價必須是正數');
        if (patch.price !== t.price && t.bracketPlan?.fromPct) throw new Error(PCT_PRICE_LOCKED);
        if (patch.price !== t.price) changes.push(`觸發價 ${fmtPrice(t.price)} → ${fmtPrice(patch.price)}`);
        next.price = patch.price;
    }
    if (patch.quantity !== undefined) {
        if (t.kind === 'alert') throw new Error('價格警示沒有數量');
        if (!Number.isSafeInteger(patch.quantity) || patch.quantity <= 0) throw new Error('數量必須是正整數');
        if (patch.quantity !== t.quantity) changes.push(`數量 ${t.quantity} → ${patch.quantity}`);
        next.quantity = patch.quantity;
        const odd = oddLotTriggerProblem(next);
        if (odd) throw new Error(odd);
    }
    if (patch.send !== undefined && JSON.stringify(patch.send) !== JSON.stringify(t.send ?? { type: 'MKT' })) {
        next.send = patch.send;
        changes.push(`送出方式改為${exitStyleLabel(next)}`);
    }
    if (patch.validity !== undefined && JSON.stringify(patch.validity) !== JSON.stringify(t.validity ?? null)) {
        if (patch.validity) next.validity = patch.validity;
        else delete next.validity;
        changes.push(patch.validity ? '修改有效期' : '有效期改為直到取消');
    }
    const optionProblem = triggerOptionsProblem(next) ?? storedWarrantProblem(next)
        ?? (patch.quantity !== undefined || patch.send !== undefined ? lotProblemOf(next, getCachedContract(next.code)) : null);
    if (optionProblem) throw new Error(optionProblem.replace('，未建立', ''));
    if (!changes.length) return t;
    // A new price may already be crossed: like a restore, the first tick
    // decides (past → 待確認, never sent by the edit itself). A crossing
    // trigger needs a fresh crossing instead.
    if (t.cross) next.awaitingRecross = true;
    else if (t.kind !== 'alert' && !t.paused) restoreCheck.set(id, 'resume');
    const done = withHistory(next, `修改${changes.join('、')}`);
    triggers = triggers.map(x => x.id === id ? done : x);
    commit();
    return done;
}

/** All legs or none: on any refusal the earlier legs are put back. */
function applyGroup(cmd: Extract<Command, { op: 'group' } | { op: 'modify-group' }>): boolean {
    const saved = triggers;
    const savedEnded = ended;
    try {
        if (cmd.op === 'modify-group') {
            for (const { id, patch } of cmd.patches) applyModify(id, patch);
        } else if (cmd.action === 'remove') {
            const gone = triggers.filter(t => cmd.ids.includes(t.id));
            if (gone.some(t => t.bracketId)) throw new Error('括號單保護請在括號單列移除');
            triggers = triggers.filter(t => !cmd.ids.includes(t.id));
            for (const t of gone) recordEnded(t, 'cancelled');
            commit();
        } else {
            for (const id of cmd.ids) pauseTrigger(id, cmd.action === 'pause');
        }
        return true;
    } catch (e) {
        triggers = saved;
        ended = savedEnded;
        commit();
        throw e;
    }
}

/** #226 二擇一: pause / resume / remove both legs together. */
export async function setTriggerGroup(ids: string[], action: 'pause' | 'resume' | 'remove'): Promise<void> {
    const programId = backgroundGroupOf(ids);
    if (programId === undefined) { await bus.send({ op: 'group', action, ids }); return; }
    // a background 二擇一 is one program: both legs go together by design
    if (action === 'remove') await removeBackgroundTrigger(programId);
    else await (action === 'pause' ? pauseBackgroundProgram(programId) : resumeBackgroundProgram(programId));
}

/** The background program of a 二擇一's rows (undefined: this window's). */
function backgroundGroupOf(ids: readonly string[]): string | undefined {
    if (!ids.length || !ids.every(isBackgroundId)) {
        if (ids.some(isBackgroundId)) throw new Error('二擇一的兩邊不在同一處執行');
        return undefined;
    }
    const rows = ids.map(backgroundRow);
    const programId = rows[0]?.background.programId;
    if (!programId || rows.some(r => r?.background.programId !== programId)) throw new Error('找不到這組二擇一');
    return programId;
}

/** #226 二擇一: change both legs together (all or none). A background one is
 * replaced in one engine step. */
export async function modifyTriggerGroup(patches: { id: string; patch: TriggerPatch }[]): Promise<void> {
    const programId = backgroundGroupOf(patches.map(p => p.id));
    if (programId === undefined) { await bus.send({ op: 'modify-group', patches }); return; }
    const original = getBackgroundPrograms().find(p => p.id === programId);
    const rows = backgroundRows().filter(r => r.background.programId === programId);
    if (!original || rows.length !== original.levels.length) throw new Error('二擇一已觸發或狀態已變，沒有修改');
    if (rows.some(r => r.pending || r.ocoLock)) throw new Error('二擇一有一邊待確認或已觸發，請先處理');
    const legs: TriggerOrder[] = rows.map(r => {
        const patch = patches.find(p => p.id === r.id)?.patch ?? {};
        const next: TriggerOrder = { ...r, ...(patch.price !== undefined ? { price: patch.price } : {}),
            ...(patch.quantity !== undefined ? { quantity: patch.quantity } : {}),
            ...(patch.send !== undefined ? { send: patch.send } : {}), id: newId(), createdAt: Date.now() };
        if (patch.validity !== undefined) { if (patch.validity) next.validity = patch.validity; else delete next.validity; }
        delete (next as Partial<BackgroundTriggerOrder>).background;
        delete next.awaitingRecross;
        delete next.paused;
        const problem = triggerOptionsProblem(next) ?? storedWarrantProblem(next);
        if (problem) throw new Error(problem.replace('，未建立', ''));
        return next;
    });
    const [up, down] = [legs.find(l => l.condition === 'above'), legs.find(l => l.condition === 'below')];
    if (up && down && up.price <= down.price) throw new Error('上方價格必須高於下方價格');
    const contract = await ensureContract(rows[0]!.code);
    if (legs.some((l, i) => growsIntoSplit(rows[i]!, l, contract))) throw new Error(BACKGROUND_NO_SPLIT);
    const table = await backgroundTickTable(contract);
    if (legs.some(l => l.send?.type === 'LMT' && l.send.ticks !== 0) && !table) throw new Error('背景執行：跳動點級距尚未取得，無法計算觸價後限價，請稍後再試');
    const group = `${legs[0]!.id}`;
    const built = programForNewGroup(legs.map(l => ({ ...l, group })), contract, table);
    if (!built) throw new Error('背景執行：這組二擇一無法修改，請取消後重新建立');
    // keep each leg's position effect (rows do not carry it)
    const made = { ...built, levels: built.levels.map((lv, i) => {
        const was = original.levels.find(o => o.id === rows[i]!.background.levelId);
        const octype = was?.entry.type === 'touch' ? was.entry.order.octype : undefined;
        return lv.entry.type === 'touch' && octype ? { ...lv, entry: { ...lv.entry, order: { ...lv.entry.order, octype } } } : lv;
    }) };
    const result = await replaceBackgroundTrigger(programId, made);
    if (result === 'replaced') return;
    throw new Error('refused' in result
        ? `修改未完成：${result.refused}`
        : `修改結果未確認：${result.unconfirmed}。請先看清單是否已是新的單，不要重複修改`);
}

function pauseTrigger(id: string, on: boolean): TriggerOrder {
    const t = triggers.find(x => x.id === id);
    if (!t) throw new Error('找不到這張觸價單（可能已觸發或已刪除）');
    if (t.bracketId) throw new Error('括號單的停損停利不能單獨暫停');
    if (on) {
        if (t.paused) return t;
        if (t.pending) throw new Error('待確認中的觸價單請先處理（送出、保留或取消）');
        restoreCheck.delete(id);
        exitWaits.delete(id);
        const next = withHistory({ ...t, paused: true }, '已暫停，不再盯價', 'warn');
        triggers = triggers.map(x => x.id === id ? next : x);
        commit();
        return next;
    }
    if (!t.paused) return t;
    // resumed: price may have crossed meanwhile — the first tick decides
    // (a crossing trigger waits for a fresh crossing)
    if (t.kind !== 'alert' && !t.cross) restoreCheck.set(id, 'resume');
    const next = withHistory({ ...t, paused: undefined, ...(t.cross ? { awaitingRecross: true } : {}) }, '恢復盯價', 'ok');
    triggers = triggers.map(x => x.id === id ? next : x);
    commit();
    return next;
}

function newId() {
    return `tg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/** 停損 / 停利, or 觸價單 for an entry (#226); a 時間條件 by its own name
 * (its `kind` says nothing: no price is watched). */
export function roleWord(t: Pick<TriggerOrder, 'kind' | 'role' | 'time'> & Partial<Pick<TriggerOrder, 'bracketId'>>): string {
    if (t.time) return t.bracketId ? '時間出場' : t.time.kind === 'flatten' ? '收盤前平倉' : '指定時間送單';
    return t.role === 'entry' ? '觸價單' : t.kind === 'stop' ? '停損' : '停利';
}

function kindLabel(t: Pick<TriggerOrder, 'kind' | 'role' | 'time'>) {
    if (t.time) return t.time.kind === 'flatten' ? '收盤前平倉已設' : '指定時間送單已設';
    return t.role === 'entry' ? '觸價單已設' : t.kind === 'stop' ? '停損單已掛' : t.kind === 'take' ? '停利單已掛' : '警示已設';
}

/** #263 「（現股當沖先賣）」: the credit condition a trigger goes out with; '' in cash. */
export function creditNote(t: Pick<TriggerOrder, 'orderCond' | 'daytradeShort'>): string {
    const c = triggerCreditText(t);
    return c ? `（${c}）` : '';
}

function qtyText(t: Pick<TriggerOrder, 'quantity' | 'orderLot'>, quantity = t.quantity): string {
    return isOddLot(t.orderLot) ? `${quantity} 股` : `${quantity}`;
}

function describe(t: TriggerOrder) {
    if (t.time) {
        const hhmm = new Date(t.time.at + 8 * 3600_000).toISOString().slice(11, 16);
        return t.time.kind === 'flatten'
            ? `${t.code} ${hhmm} 全平並取消（${t.time.scope === 'code' ? '此商品' : '此帳戶'}）`
            : `${t.code} ${hhmm} 送出 ${exitStyleLabel(t)}${t.action === 'Buy' ? '買' : '賣'} ${qtyText(t)}${creditNote(t)}`;
    }
    return t.kind === 'alert'
        ? `${t.code} 觸價 ${t.condition === 'below' ? '≤' : '≥'} ${t.price} 時通知`
        : `${t.code} ${t.source === 'opposite' ? '對手價' : '觸價'} ${t.cross ? (t.condition === 'below' ? '下穿' : '上穿') : t.condition === 'below' ? '≤' : '≥'} ${t.price} → ${exitStyleLabel(t)}${t.action === 'Buy' ? '買' : '賣'} ${qtyText(t)}${creditNote(t)}${t.group ? '（OCO）' : ''}`;
}

/** Odd-lot triggers: stocks only, 盤中零股 only, 1–999 shares. */
function oddLotTriggerProblem(t: Pick<TriggerOrder, 'kind' | 'orderLot' | 'quantity' | 'account'>): string | null {
    if (t.kind === 'alert' || !t.orderLot || t.orderLot === 'Common') return null;
    if (t.account?.account_type !== 'S') return '零股觸價單僅支援股票';
    if (t.orderLot !== 'IntradayOdd') return '觸價單僅支援整股與盤中零股；盤後零股為收盤後一次撮合，無法即時觸價';
    if (!Number.isSafeInteger(t.quantity) || t.quantity < 1 || t.quantity > ODD_LOT_MAX_SHARES) return `零股觸價單數量須為 1～${ODD_LOT_MAX_SHARES} 股`;
    return null;
}

function handleCommand(cmd: Command): unknown {
    if (cmd.op === 'add') {
        const again = cmd.trigger.requestId && triggers.find(x => x.requestId === cmd.trigger.requestId);
        if (again) return again; // resent after a main-window reload
        const t = prepareAdd(cmd.trigger);
        triggers = [...triggers, t];
        commit();
        if (getConditionalSettings().notify) notify({ kind: 'info', title: kindLabel(t), body: describe(t) });
        return t;
    }
    if (cmd.op === 'add-group') {
        // #226 二擇一: both legs are checked first, then added together
        const again = cmd.triggers[0]?.requestId && triggers.filter(x => x.requestId && cmd.triggers.some(n => n.requestId === x.requestId));
        if (again && again.length) return again;
        if (cmd.triggers.length < 2) throw new Error('二擇一需要兩邊條件');
        const group = cmd.triggers[0]!.group;
        if (!group || cmd.triggers.some(n => n.group !== group || n.env !== cmd.triggers[0]!.env)) throw new Error('二擇一兩邊必須同一組、同一環境');
        const made = cmd.triggers.map(prepareAdd);
        triggers = [...triggers, ...made];
        commit();
        if (getConditionalSettings().notify) notify({ kind: 'info', title: '二擇一已設', body: made.map(describe).join('；') });
        return made;
    }
    if (cmd.op === 'add-chart-exit') {
        const again = cmd.trigger.requestId && triggers.find(x => x.requestId === cmd.trigger.requestId);
        if (again) return again;
        // what this window (the executor) holds now decides, not the sender's copy
        const room = chartExitRoom(cmd.trigger);
        if (room !== null && room <= 0) throw new Error('目前的持倉已沒有可以平倉的部位，停損停利沒有建立');
        const t = prepareAdd({ ...cmd.trigger, closeOnly: true,
            ...(room !== null && cmd.trigger.quantity > room ? { quantity: room } : {}) });
        delete t.group;
        delete t.ocoMode;
        // the same side set again: the new one replaces the old one (and
        // takes its place in its 二擇一); never one that is firing
        const firing = chartExitBusy(t, triggers.filter(x => sameChartPosition(x, t)));
        if (firing) throw new Error(firing);
        const old = chartExitSame(t, triggers);
        const mates = old?.group ? triggers.filter(y => y.id !== old.id && y.group === old.group && y.env === old.env) : [];
        if (old) {
            const busy = chartExitReplaceProblem(old, mates);
            if (busy) throw new Error(busy);
        }
        const rest = old ? triggers.filter(x => x.id !== old.id) : triggers;
        const partner = mates.length === 1 ? mates[0] : chartExitPartner(t, rest);
        if (old) {
            restoreCheck.delete(old.id);
            recordEnded(old, 'cancelled', `由新的${exitWord(t)} ${t.price} 取代`);
        }
        if (!partner) {
            triggers = [...rest, t];
            commit();
            if (old) notify({ kind: 'info', title: `${exitWord(t)}已取代`, body: `${old.price} → ${describe(t)}` });
            else if (getConditionalSettings().notify) notify({ kind: 'info', title: kindLabel(t), body: describe(t) });
            return t;
        }
        // the other side joins: one OCO that takes off what actually filled
        const group = partner.group ?? `chart-${partner.id}`;
        const other = t.kind === 'stop' ? '停損' : '停利';
        const paired = withHistory({ ...t, group, ocoMode: 'fill' }, `與${t.kind === 'stop' ? '停利' : '停損'} ${partner.price} 配成二擇一`);
        triggers = [...rest.map(x => x.id === partner.id
            ? withHistory({ ...x, group, ocoMode: 'fill' as const }, `與${other} ${t.price} 配成二擇一`) : x), paired];
        commit();
        notify({ kind: 'info', title: old ? `${exitWord(t)}已取代，仍與另一邊二擇一` : '停損停利已配成二擇一',
            body: `${t.code} ${t.kind === 'stop' ? `停損 ${t.price}／停利 ${partner.price}` : `停損 ${partner.price}／停利 ${t.price}`}：一邊成交後，另一邊自動扣掉成交的數量` });
        return paired;
    }
    if (cmd.op === 'remove') {
        // A bracket's OCO pair belongs to its plan: removing one side here
        // would leave the plan believing it is protected (and could re-arm).
        if (triggers.some(t => t.id === cmd.id && t.bracketId)) throw new Error('括號單保護請在下單面板的括號單狀態中移除追蹤');
        const gone = triggers.find(t => t.id === cmd.id);
        triggers = triggers.filter(t => t.id !== cmd.id);
        if (gone) recordEnded(gone, 'cancelled');
        commit();
        return true;
    }
    if (cmd.op === 'pause' || cmd.op === 'resume') return pauseTrigger(cmd.id, cmd.op === 'pause');
    if (cmd.op === 'modify') return applyModify(cmd.id, cmd.patch);
    if (cmd.op === 'group' || cmd.op === 'modify-group') return applyGroup(cmd);
    if (cmd.op === 'ack-exit') {
        exits = exits.map(e => e.id === cmd.id && e.status === 'unknown' ? { ...e, acknowledged: true, at: Date.now() } : e);
        const rec = exits.find(e => e.id === cmd.id);
        commit();
        if (rec?.sent) closeSend(rec.sent);
        if (rec) { emitExit(rec); settleOco(rec); recheckWaits(); }
        return true;
    }
    if (cmd.op === 'resolve-pending') return resolvePending(cmd.id, cmd.choice, cmd.allowUnpast, cmd.parts);
    if (cmd.op === 'publish-prices') { publishPrices(); return true; }
    throw new Error('未知指令');
}

/** 期交所每筆口數上限：建立／修改時就知道一定會被退的條件單。收盤前平倉的口數到時才決定，不在此列。 */
function lotProblemOf(t: Pick<TriggerOrder, 'bracketPlan' | 'kind' | 'role' | 'quantity' | 'send' | 'validity' | 'time'>, contract: LimitContract | undefined): string | null {
    if (!contract || t.kind === 'alert' || t.time?.kind === 'flatten') return null;
    return conditionProblem(contract as ContractBase, { bracket: !!t.bracketPlan, entry: t.role === 'entry', quantity: t.quantity, market: (t.send?.type ?? 'MKT') === 'MKT',
        ...(t.validity ? { untilMs: t.validity.until } : {}), ...(t.time ? { atMs: t.time.at } : {}) });
}

/** 建立市價條件單時先說口數上限會怎麼處理（不擋）。 */
/** May this trigger's order (a bracket: its market exits) need several orders?
 * The background engine sends one only. */
const needsSplit = (t: NewTrigger, contract: ContractBase) => t.kind !== 'alert' && t.time?.kind !== 'flatten'
    && mayNeedSplit(contract, { quantity: t.quantity, market: !!t.bracketPlan || (t.send?.type ?? 'MKT') === 'MKT' });
/** Would a change make a background trigger need several orders? One that
 * already does may still change its price or get smaller. */
const growsIntoSplit = (was: NewTrigger, next: NewTrigger, contract: ContractBase) =>
    needsSplit(next, contract) && (next.quantity > was.quantity || !needsSplit(was, contract));

function noticeLotLimit(legs: readonly NewTrigger[], contract: ContractBase | undefined) {
    if (!contract) return;
    const texts = legs.filter(t => t.kind !== 'alert' && t.time?.kind !== 'flatten' && (t.send?.type ?? 'MKT') === 'MKT')
        .map(t => (t.role === 'entry' ? entryLimitNotice : exitLimitNotice)(contract, t.quantity, getAutoSplit() && !t.bracketPlan));
    const text = texts.find(x => x !== null);
    if (text) notify({ kind: 'info', title: '條件單口數上限', body: `${contract.code}：${text}${getBackgroundSetting() ? `。${STAYS_IN_WINDOW}` : ''}` });
}

/** Capture the fixed execution context for a manual stop/take trigger. */
/** `account`: a panel's own account (chart order settings, #204) instead of
 * the app-wide selection — it must still be a tradable account of the market. */
function withContext(t: NewTrigger, contract?: ContractBase, account?: Account): NewTrigger | string {
    if (t.kind === 'alert' || (t.env && t.account && t.orderCode)) return t;
    if (!contract) return '缺少商品資訊，無法固定下單帳戶';
    const market = contractMarket(contract.security_type);
    if (!market) return '此商品不支援觸價下單';
    const futures = market === 'F';
    if (futures && t.orderLot && t.orderLot !== 'Common') return '期貨選擇權沒有零股，觸價單未建立';
    // 權證：整張、外國標的觸價後只能限價、限價的觸發價在權證升降單位上
    const warrant = warrantTriggerProblem(contract, { orderLot: t.orderLot, send: t.send, ...(t.time ? {} : { price: t.price }) });
    if (warrant) return warrant;
    const lots = lotProblemOf(t, contract);
    if (lots) return `${lots}，觸價單未建立`;
    const s = getAccountState();
    const selected = account
        ? s.accounts.find(a => canTrade(a) && a.account_type === account.account_type
            && a.broker_id === account.broker_id && a.account_id === account.account_id)
        : futures ? s.selectedFutures : s.selectedStock;
    if (account && !selected) return '指定的下單帳戶已不可用，觸價單未建立';
    if (!selected || !canTrade(selected) || selected.account_type !== (futures ? 'F' : 'S')) return '沒有可用的下單帳戶，觸價單未建立';
    const env = currentProtectionEnv();
    if (!env) return '伺服器模式（模擬／正式）尚未確認，觸價單未建立';
    return { ...t, env,
        account: { account_type: futures ? 'F' : 'S', broker_id: selected.broker_id, account_id: selected.account_id },
        orderCode: contract.target_code || contract.code };
}

/** Add a trigger from any window. Stop/take bind the currently selected
 * account for the contract's market; the main window executes it. */
export async function addTrigger(t: NewTrigger, contract?: ContractBase, opts?: { account?: Account }): Promise<TriggerOrder | null> {
    const prepared = withContext(t, contract, opts?.account);
    if (typeof prepared === 'string') {
        notify({ kind: 'err', title: '觸價單未建立', body: prepared });
        return null;
    }
    noticeLotLimit([prepared], contract);
    // #201: with 「背景持續執行」 on, a new futures / options stop or take
    // runs in the background engine and never enters this engine (one owner)
    if (backgroundSupported() && backgroundEligible(prepared, contract)) {
        const owner = await backgroundOwnerForNew();
        if (owner === 'background') return addBackgroundTrigger(prepared, contract!);
        if (owner !== 'window') {
            // on (or unknown) but unusable: never a silent switch to this window
            notify({ kind: 'err', title: '觸價單未建立', body: owner.refused });
            return null;
        }
    }
    const requestId = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : newId();
    try {
        return await bus.send({ op: 'add', trigger: { ...prepared, requestId } }) as TriggerOrder;
    } catch (e) {
        notify({ kind: 'err', title: '觸價單未確認', body: e instanceof Error ? e.message : String(e) });
        return null;
    }
}

/** #226 二擇一: both legs (same `group`) are created together in this
 * window's engine, or neither. */
export async function addTriggerGroup(legs: NewTrigger[], contract: ContractBase, opts?: { account?: Account }): Promise<TriggerOrder[] | null> {
    const prepared: NewTrigger[] = [];
    for (const leg of legs) {
        const p = withContext(leg, contract, opts?.account);
        if (typeof p === 'string') {
            notify({ kind: 'err', title: '二擇一未建立', body: p });
            return null;
        }
        const requestId = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : newId();
        prepared.push({ ...p, requestId });
    }
    noticeLotLimit(prepared, contract);
    // #226: with 「背景持續執行」 on, both legs run as one background program (one owner)
    if (backgroundSupported() && backgroundGroupEligible(prepared, contract)) {
        const owner = await backgroundOwnerForNew();
        if (owner === 'background') return addBackgroundGroup(prepared, contract);
        if (owner !== 'window') {
            notify({ kind: 'err', title: '二擇一未建立', body: owner.refused });
            return null;
        }
    }
    try {
        return await bus.send({ op: 'add-group', triggers: prepared }) as TriggerOrder[];
    } catch (e) {
        notify({ kind: 'err', title: '二擇一未確認', body: e instanceof Error ? e.message : String(e) });
        return null;
    }
}

/** The chart's other side a new chart stop / take pairs with: the latest
 * armed chart exit of the same position (environment, account, product,
 * unit, exit side — a 近月 chart and its month's chart are one position) of
 * the other kind that is not paired with anything
 * (alone in its group at most) and is not waiting on a fired side. */
export function chartExitPartner(t: TriggerOrder, list: readonly TriggerOrder[]): TriggerOrder | undefined {
    const candidates = list.filter(x => sameChartPosition(x, t) && x.id !== t.id && x.kind !== t.kind
        && !x.pending && !x.paused && !x.ocoLock && !x.suspended
        && (!x.group || !list.some(y => y.id !== x.id && y.group === x.group && y.env === x.env)));
    return candidates.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
}

/** A chart exit of the same position (environment, account, product, unit,
 * exit side) as `t`. */
function sameChartPosition(x: TriggerOrder, t: Pick<TriggerOrder, 'env' | 'account' | 'orderCode' | 'action' | 'orderLot'>): boolean {
    const lot = (y: Pick<TriggerOrder, 'orderLot'>) => (isOddLot(y.orderLot) ? 'odd' : 'common');
    return !!x.closeOnly && (x.kind === 'stop' || x.kind === 'take') && !x.bracketId && x.role !== 'entry' && !x.time
        && x.env === t.env && x.orderCode === t.orderCode && !!x.account && !!t.account
        && accountRefKey(x.account) === accountRefKey(t.account) && x.action === t.action && lot(x) === lot(t);
}

/** The chart exit a new one of the same side replaces (the same position,
 * the same kind; the latest if several). */
export function chartExitSame(t: TriggerOrder, list: readonly TriggerOrder[]): TriggerOrder | undefined {
    return list.filter(x => sameChartPosition(x, t) && x.id !== t.id && x.kind === t.kind)
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
}

/** Why the chart exit `old` (and its 二擇一 `mates`) cannot be replaced now:
 * one of them is firing (待確認, or waiting on the other side's order). */
export function chartExitReplaceProblem(old: TriggerOrder, mates: readonly TriggerOrder[]): string | null {
    const word = exitWord(old);
    if (old.pending) return `原本的${word} ${old.price} 待確認中，沒有取代；請先處理待確認`;
    if (old.ocoLock || mates.some(y => y.pending || y.ocoLock)) {
        return `原本的${word} ${old.price} 所在的二擇一有一邊已觸發，正在等成交結果，沒有取代；請等它處理完再設定`;
    }
    return null;
}

/** Why no chart exit of this position is set now: one of them is firing
 * (待確認, or waiting on the fired side's fills — the fired side itself is
 * not listed any more, so a click on it again must not make a new one). */
export function chartExitBusy(t: Pick<TriggerOrder, 'kind'>, samePosition: readonly TriggerOrder[]): string | null {
    const firing = samePosition.find(x => x.pending || x.ocoLock);
    if (!firing) return null;
    return firing.kind === t.kind
        ? chartExitReplaceProblem(firing, [])
        : `${exitWord(firing)} ${firing.price} ${firing.pending ? '待確認中' : '在等另一邊的成交結果'}，這個部位的${exitWord(t)}現在不能設定；請等它處理完再設定`;
}

function exitWord(t: Pick<TriggerOrder, 'kind'>) { return t.kind === 'stop' ? '停損' : '停利'; }

/** What a chart exit may close now, in its order unit (null: unknown) —
 * the confirmed position it reduces (futures, a stock sell) or today's
 * 當沖先賣 still to cover (a stock buy), less nothing reserved. */
function chartExitRoom(t: Pick<TriggerOrder, 'account' | 'orderCode' | 'action' | 'orderLot'>): number | null {
    if (!t.account || !t.orderCode) return null;
    if (t.account.account_type === 'S' && t.action === 'Buy') {
        const state = getTradingState();
        const q = state.queries?.orders;
        if (!q || q.updatedAt === null || q.needsReconcile) return null;
        return accountCoverRoom(state.trades, t.account, t.orderCode, isOddLot(t.orderLot));
    }
    const held = closablePosition(t.account, t.orderCode, t.action);
    if (held === null) return null;
    return t.account.account_type === 'S' ? sharesToUnits(held, t.orderLot) : held;
}

/** A K 線圖 stop / take (see chart-exit), paired with the chart's other side
 * of the same position as an OCO (二擇一, 成交後刪對應數量); a new one of the
 * same side replaces the old one. The position's chart exits have one
 * owner: where they already run (this window's engine, or the background
 * engine), else the 「背景持續執行」 setting decides as for any trigger. */
export async function addChartExit(t: NewTrigger, contract: ContractBase, opts?: { account?: Account }): Promise<TriggerOrder | null> {
    const prepared = withContext({ ...t, closeOnly: true }, contract, opts?.account);
    if (typeof prepared === 'string') {
        notify({ kind: 'err', title: '觸價單未建立', body: prepared });
        return null;
    }
    const position = prepared as TriggerOrder;
    const inWindow = snapshot.triggers.some(x => sameChartPosition(x, position));
    const inBackground = backgroundRows().some(x => sameChartPosition(x, position));
    // 自動拆單: the pair is in the background and stays whole; an exit that
    // may need several orders cannot join or replace it there
    if (!inWindow && inBackground && needsSplit(prepared, contract)) {
        notify({ kind: 'err', title: `${exitWord(prepared)}未建立`, body: BACKGROUND_NO_SPLIT });
        return null;
    }
    noticeLotLimit([prepared], contract);
    if (backgroundSupported() && !inWindow && (inBackground || backgroundEligible(prepared, contract))) {
        const owner = await backgroundOwnerForNew();
        if (owner === 'background') return addBackgroundChartExit(prepared, contract);
        if (owner !== 'window' || inBackground) {
            // the pair runs in the background: never split it into this window
            notify({ kind: 'err', title: `${exitWord(prepared)}未建立`,
                body: owner === 'window' ? '這個部位的停損停利在背景執行，背景持續執行已關閉；請先在清單取消原本的停損停利再設定' : owner.refused });
            return null;
        }
    }
    const requestId = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : newId();
    try {
        return await bus.send({ op: 'add-chart-exit', trigger: { ...prepared, requestId } }) as TriggerOrder;
    } catch (e) {
        notify({ kind: 'err', title: '觸價單未確認', body: e instanceof Error ? e.message : String(e) });
        return null;
    }
}

/** A K 線圖 stop / take in the background engine, as this window's
 * add-chart-exit does it, each in one engine step (`execution_replace`):
 * - the same side again: its program is replaced — by the new side alone,
 *   or, when it was paired, by the pair of the other side and the new one;
 * - else the other side alone in its own program becomes the pair;
 * - else a program of its own. */
// one chart exit at a time from this window: two quick clicks never both
// see no other side and create two programs that are not a pair
let chartExitQueue: Promise<unknown> = Promise.resolve();
function addBackgroundChartExit(prepared: NewTrigger, contract: ContractBase): Promise<TriggerOrder | null> {
    const run = chartExitQueue.then(() => addBackgroundChartExitNow(prepared, contract));
    chartExitQueue = run.catch(() => undefined);
    return run;
}

async function addBackgroundChartExitNow(prepared: NewTrigger, contract: ContractBase): Promise<TriggerOrder | null> {
    const word = exitWord(prepared);
    const fail = (body: string) => { notify({ kind: 'err', title: `${word}未建立`, body }); return null; };
    const t: TriggerOrder = { ...prepared, closeOnly: true, id: newId(), createdAt: Date.now() };
    delete t.requestId;
    delete t.group;
    delete t.ocoMode;
    const problem = oddLotTriggerProblem(t) ?? triggerOptionsProblem(t) ?? storedCreditProblem(t);
    if (problem) return fail(problem);
    await refreshBackground();
    const programs = getBackgroundPrograms();
    const rows = backgroundRows().filter(r => sameChartPosition(r, t));
    const busy = chartExitBusy(t, rows);
    if (busy) return fail(busy);
    const old = chartExitSame(t, rows) as BackgroundTriggerOrder | undefined;
    const programOf = (r: BackgroundTriggerOrder) => programs.find(p => p.id === r.background.programId);
    const mates = old ? rows.filter(r => r.id !== old.id && r.background.programId === old.background.programId) : [];
    // a program whose other leg already ended (filled) keeps that leg: it is
    // not replaced by a single one (never both armed, never unarmed) — the
    // user cancels it and sets it again
    const ended = (r: BackgroundTriggerOrder) => (programOf(r)?.levels.length ?? 0) > rows.filter(x => x.background.programId === r.background.programId).length;
    if (old && ended(old)) return fail(`原本的${word} ${old.price} 所在的二擇一另一邊已結束，無法直接取代；請先在清單取消原本的${word}再設定`);
    const other = rows.find(r => r.kind !== t.kind && ended(r));
    if (!old && other) return fail(`${exitWord(other)} ${other.price} 所在的二擇一另一邊已結束，無法再配對；請先在清單取消它，再重新設定停損與停利`);
    // a partner of its own (one leg, one program): the pair replaces it in one step
    const single = (r: BackgroundTriggerOrder) => programOf(r)?.levels.length === 1;
    const partner = (old ? mates.length === 1 ? mates[0] : undefined
        : chartExitPartner(t, rows.filter(single))) as BackgroundTriggerOrder | undefined;
    // the program keeps the chart it was made on (a 近月 and its month chart are one position)
    if (old && !partner) t.code = old.code;
    const table = await backgroundTickTable(contract);
    let program: OrderProgram | null;
    if (partner) {
        const group = newId();
        const other: TriggerOrder = { ...partner, id: newId(), group, ocoMode: 'fill' };
        delete (other as Partial<BackgroundTriggerOrder>).background;
        delete other.awaitingRecross;
        delete other.paused;
        program = programForNewGroup([other, { ...t, group, ocoMode: 'fill' }], contract, table);
    } else {
        const made = await backgroundProgram(t, contract);
        if (typeof made === 'string') return fail(made);
        program = made;
    }
    if (!program) return fail('背景執行：停損停利缺少帳戶或伺服器資訊');
    const replaces = old ?? partner;
    const result = replaces ? await replaceBackgroundTrigger(replaces.background.programId, program) : await createBackgroundTrigger(program);
    if (result !== 'created' && result !== 'replaced') {
        if ('refused' in result) return fail(`背景執行：${result.refused}`);
        notify({ kind: 'err', title: `${word}建立結果未確認`, body: `背景執行：${result.unconfirmed}；請先看觸價單清單是否已有這張，不要直接重掛` });
        return null;
    }
    const made = backgroundRows().filter(r => r.background.programId === program.id);
    if (old) notify({ kind: 'info', title: partner ? `${word}已取代，仍與另一邊二擇一（背景執行）` : `${word}已取代（背景執行）`, body: `${old.price} → ${describe(t)}` });
    else if (partner) notify({ kind: 'info', title: '停損停利已配成二擇一（背景執行）',
        body: `${t.code} ${t.kind === 'stop' ? `停損 ${t.price}／停利 ${partner.price}` : `停損 ${partner.price}／停利 ${t.price}`}：一邊成交後，另一邊自動扣掉成交的數量` });
    else notify({ kind: 'info', title: `${kindLabel(t)}（背景執行）`, body: describe(t) });
    return made.find(r => r.kind === t.kind) ?? { ...t, id: backgroundRowId(program.id, t.id) };
}

/** The contract's tick table for the engine (bands loaded if needed). */
async function backgroundTickTable(contract: ContractBase) {
    const c = contract as ContractBase & { tick_rule?: string; tick?: number };
    const rule = c.tick_rule;
    const bands = rule && (c.security_type === 'FUT' || c.security_type === 'OPT')
        ? await ensureTickBands(rule, c.security_type) : undefined;
    return tickTableOf(c, bands);
}

/** The program a trigger becomes in the background engine, or why not. */
async function backgroundProgram(t: TriggerOrder, contract: ContractBase) {
    const limitTicks = t.send?.type === 'LMT' ? t.send.ticks : 0;
    const table = await backgroundTickTable(contract);
    if (limitTicks !== 0 && !table) return '背景執行：跳動點級距尚未取得，無法計算觸價後限價，請稍後再試';
    return programForNewTrigger(t, contract, table) ?? '背景執行：觸價單缺少帳戶或伺服器資訊';
}

async function addBackgroundGroup(prepared: NewTrigger[], contract: ContractBase): Promise<TriggerOrder[] | null> {
    const now = Date.now();
    const legs: TriggerOrder[] = prepared.map(n => {
        const t: TriggerOrder = { ...n, id: newId(), createdAt: now };
        delete t.requestId;
        return t;
    });
    const problem = legs.map(t => oddLotTriggerProblem(t) ?? triggerOptionsProblem(t) ?? storedCreditProblem(t)).find(Boolean);
    if (problem) {
        notify({ kind: 'err', title: '二擇一未建立', body: problem });
        return null;
    }
    const table = await backgroundTickTable(contract);
    if (legs.some(l => l.send?.type === 'LMT' && l.send.ticks !== 0) && !table) {
        notify({ kind: 'err', title: '二擇一未建立', body: '背景執行：跳動點級距尚未取得，無法計算觸價後限價，請稍後再試' });
        return null;
    }
    const program = programForNewGroup(legs, contract, table);
    if (!program) {
        notify({ kind: 'err', title: '二擇一未建立', body: '背景執行：二擇一缺少帳戶或伺服器資訊' });
        return null;
    }
    const result = await createBackgroundTrigger(program);
    if (result !== 'created') {
        if ('refused' in result) notify({ kind: 'err', title: '二擇一未建立', body: `背景執行：${result.refused}` });
        else notify({ kind: 'err', title: '二擇一建立結果未確認', body: `背景執行：${result.unconfirmed}；請先看清單是否已有這組，不要直接重掛` });
        return null;
    }
    if (getConditionalSettings().notify) notify({ kind: 'info', title: '二擇一已設（背景執行）', body: legs.map(describe).join('；') });
    return backgroundRows().filter(r => r.background.programId === program.id);
}

async function addBackgroundTrigger(prepared: NewTrigger, contract: ContractBase): Promise<TriggerOrder | null> {
    const t: TriggerOrder = { ...prepared, id: newId(), createdAt: Date.now() };
    delete t.requestId;
    // the same checks as a trigger of this window
    const problem = oddLotTriggerProblem(t) ?? triggerOptionsProblem(t) ?? storedCreditProblem(t);
    if (problem) {
        notify({ kind: 'err', title: '觸價單未建立', body: problem });
        return null;
    }
    const program = await backgroundProgram(t, contract);
    if (typeof program === 'string') {
        notify({ kind: 'err', title: '觸價單未建立', body: program });
        return null;
    }
    const result = await createBackgroundTrigger(program);
    if (result !== 'created') {
        if ('refused' in result) notify({ kind: 'err', title: '觸價單未建立', body: `背景執行：${result.refused}` });
        // never "not created": a retry could make a second trigger that also sends
        else notify({ kind: 'err', title: '觸價單建立結果未確認', body: `背景執行：${result.unconfirmed}；請先看觸價單清單是否已有這張，不要直接重掛` });
        return null;
    }
    notify({ kind: 'info', title: `${kindLabel(t)}（背景執行）`, body: describe(t) });
    return backgroundRows().find(r => r.background.programId === program.id) ?? { ...t, id: backgroundRowId(program.id, t.id) };
}

function backgroundRow(id: string): BackgroundTriggerOrder | undefined {
    return backgroundRows().find(r => r.id === id);
}

export async function removeTrigger(id: string): Promise<void> {
    if (isBackgroundId(id)) {
        try {
            const row = backgroundRow(id);
            if (row) await removeBackgroundTrigger(row.background.programId);
        } catch (e) {
            notify({ kind: 'err', title: '觸價單移除未確認', body: e instanceof Error ? e.message : String(e) });
        }
        return;
    }
    try {
        await bus.send({ op: 'remove', id });
    } catch (e) {
        notify({ kind: 'err', title: '觸價單移除未確認', body: e instanceof Error ? e.message : String(e) });
    }
}

/** Pause / resume a trigger (#226). A resumed trigger's first tick decides:
 * already past → 待確認, never sent by the resume itself. */
export async function setTriggerPaused(id: string, paused: boolean): Promise<void> {
    if (isBackgroundId(id)) {
        const row = backgroundRow(id);
        if (!row) throw new Error('找不到這張觸價單');
        await (paused ? pauseBackgroundProgram(row.background.programId) : resumeBackgroundProgram(row.background.programId));
        return;
    }
    await bus.send({ op: paused ? 'pause' : 'resume', id });
}

/** Change a manual trigger's price / quantity / send style / validity
 * (#226). Nothing is sent by the edit: when the new price is already
 * crossed, the next tick holds it as 待確認. A background trigger is
 * replaced in one engine step (`execution_replace`), so it is never armed
 * twice, and never left unarmed by a half-done edit. */
export async function modifyTrigger(id: string, patch: TriggerPatch): Promise<void> {
    if (!isBackgroundId(id)) {
        await bus.send({ op: 'modify', id, patch });
        return;
    }
    const row = backgroundRow(id);
    if (!row) throw new Error('找不到這張觸價單');
    if (row.pending) throw new Error('待確認中的觸價單請先處理（送出、保留或取消）');
    const contract = await ensureContract(row.code);
    const programId = row.background.programId;
    const original = getBackgroundPrograms().find(p => p.id === programId);
    const level = original?.levels.find(lv => lv.id === row.background.levelId);
    if (!original || !level || level.entry.type !== 'touch') throw new Error('找不到這張觸價單');
    const next: TriggerOrder = { ...row, ...(patch.price !== undefined ? { price: patch.price } : {}),
        ...(patch.quantity !== undefined ? { quantity: patch.quantity } : {}),
        ...(patch.send !== undefined ? { send: patch.send } : {}), id: newId(), createdAt: Date.now() };
    if (patch.validity !== undefined) {
        if (patch.validity) next.validity = patch.validity;
        else delete next.validity;
    }
    delete (next as Partial<BackgroundTriggerOrder>).background;
    delete next.awaitingRecross;
    delete next.paused;
    if (patch.price !== undefined && (!Number.isFinite(patch.price) || patch.price <= 0)) throw new Error('觸發價必須是正數');
    if (patch.price !== undefined && patch.price !== row.price && row.bracketPlan?.fromPct) throw new Error(PCT_PRICE_LOCKED);
    if (patch.quantity !== undefined && (!Number.isSafeInteger(patch.quantity) || patch.quantity <= 0)) throw new Error('數量必須是正整數');
    const problem = triggerOptionsProblem(next) ?? lotProblemOf(next, contract)
        ?? (next.kind === 'alert' ? null : warrantTriggerProblem(contract, { orderLot: next.orderLot, send: next.send, ...(next.time ? {} : { price: next.price }) }));
    if (problem) throw new Error(problem.replace('，未建立', ''));
    if (growsIntoSplit(row, next, contract)) throw new Error(BACKGROUND_NO_SPLIT);
    // never armed already crossed: refused here (a crossing one waits for a
    // new crossing anyway), and the engine's first tick decides like a
    // restore (already past → 待確認)
    // the price this condition watches (a trade, or 零股 trades; 對手價 is left to the engine)
    const key = priceKeyOf(next);
    const latest = next.source === 'opposite' ? undefined : getBackgroundPrices()[key] ?? lastPrices.get(key);
    if (!next.cross && latest !== undefined && isPast(next, latest)) throw new Error(`新的觸發價已穿過目前價格（${latest}），沒有修改`);
    if (original.kind === 'bracket') {
        // a panel bracket whose 觸價 entry did not fire: the engine builds the new one
        const table = await backgroundTickTable(contract);
        const plan = row.bracketPlan;
        if (!table || !plan) throw new Error('背景執行：跳動點級距尚未取得，無法修改括號單，請稍後再試');
        const request = panelBracketRequest({ env: row.env!, account: row.account!, quoteCode: row.code, orderCode: row.orderCode!,
            securityType: contract.security_type === 'OPT' ? 'OPT' : contract.security_type === 'WRT' ? 'WRT' : contract.security_type === 'STK' ? 'STK' : 'FUT', action: row.action,
            plan: { ...plan, tiers: patch.quantity !== undefined ? scaleTiers(plan.tiers, patch.quantity) : plan.tiers },
            tickTable: table, entry: { trigger: { condition: next.condition, price: next.price, send: next.send ?? { type: 'MKT' },
                ...(next.validity ? { validity: next.validity } : {}),
                // keep a 新倉 entry new (#216)
                ...(level.entry.order.octype === 'New' ? { octype: 'New' as const } : {}) } } });
        if (!request) throw new Error('背景執行：這張括號單無法修改，請取消後重新建立');
        if (plan.fromPct) rememberPctProgram(request.id); // 換新的那張也記著
        const replaced = await replaceBackgroundBracket(programId, request);
        if (replaced === 'replaced') return;
        throw new Error('refused' in replaced ? `修改未完成：${replaced.refused}`
            : `修改結果未確認：${replaced.unconfirmed}。請先看清單是否已是新的單，不要重複修改`);
    }
    const made = await backgroundProgram(next, contract);
    if (typeof made === 'string') throw new Error(made);
    // keep the original position effect (e.g. a closing-only Cover stays Cover)
    const octype = level.entry.order.octype;
    const program = { ...made, levels: made.levels.map(lv => lv.entry.type === 'touch'
        ? { ...lv, entry: { ...lv.entry, order: { ...lv.entry.order, ...(octype ? { octype } : {}) } } } : lv) };
    // one engine step: the old one is gone and the new one armed, or nothing changed
    const result = await replaceBackgroundTrigger(programId, program);
    if (result === 'replaced') return;
    throw new Error('refused' in result
        ? `修改未完成：${result.refused}`
        : `修改結果未確認：${result.unconfirmed}。請先看清單是否已是新的單，不要重複修改`);
}

/** A bracket's tiers for a new total: only a single tier can change size
 * (several tiers keep their split — change them by re-creating). */
function scaleTiers(tiers: { quantity: number; takeTicks: number | null }[], total: number) {
    if (tiers.length === 1) return [{ ...tiers[0]!, quantity: total }];
    if (tiers.reduce((n, t) => n + t.quantity, 0) !== total) throw new Error('分批停利的括號單請取消後重新建立以改數量');
    return tiers;
}

/** Remove a trigger and throw when that is not confirmed (全平並取消). */
export async function removeTriggerStrict(id: string): Promise<void> {
    if (isBackgroundId(id)) {
        const row = backgroundRow(id);
        if (row) await removeBackgroundTrigger(row.background.programId);
        return;
    }
    await bus.send({ op: 'remove', id });
}

/** User confirms an unknown-outcome exit was reconciled by hand; releases
 * its reservation. Never resends anything. */
export function acknowledgeExit(id: string): Promise<unknown> {
    return bus.send({ op: 'ack-exit', id });
}

/** Decide a 待確認 trigger (#144). `send` fires it once as configured after
 * re-checking stream, environment, account and that a tick arrived since the
 * last (re)connect. `cancel` removes it (bracket protection is removed from
 * its bracket status instead). `keep` re-arms it for a fresh crossing only. */
export function resolvePendingTrigger(id: string, choice: PendingChoice, opts: { allowUnpast?: boolean; parts?: readonly number[] } = {}): Promise<unknown> {
    if (isBackgroundId(id)) {
        const row = backgroundRow(id);
        if (!row) return Promise.reject(new Error('找不到這張觸價單'));
        return resolveBackgroundTrigger(row.background.programId, row.background.levelId, choice, !!opts.allowUnpast);
    }
    return bus.send({ op: 'resolve-pending', id, choice, allowUnpast: opts.allowUnpast, parts: opts.parts });
}

/** Price is back on the non-trigger side: 送出 needs an extra confirmation. */
export function isPendingUnpast(t: Pick<TriggerOrder, 'condition' | 'price'>, price: number): boolean {
    return !isPast(t, price);
}

/** Ask the executor to publish the latest prices of 待確認 codes now. */
export function requestPendingPrices(): Promise<unknown> {
    void refreshBackground();
    return bus.send({ op: 'publish-prices' });
}

export function getTriggers(): TriggerOrder[] {
    return snapshot.triggers;
}

export function getExits(): ExitRecord[] {
    return snapshot.exits;
}

const NO_ENDED: EndedTrigger[] = [];
/** Today's finished manual triggers (newest last). */
export function getEndedTriggers(): EndedTrigger[] {
    return snapshot.ended ?? NO_ENDED;
}
export function useEndedTriggers(): EndedTrigger[] {
    return useSyncExternalStore(subscribe, getEndedTriggers);
}

function subscribe(l: () => void) {
    listeners.add(l);
    return () => { listeners.delete(l); };
}

// ---- background triggers as rows (#201) ----
// Display and commands only: this engine never sees them (they are not in
// `triggers`) and never evaluates or sends them.

let bgCache: { programs: unknown; rows: BackgroundTriggerOrder[] } = { programs: null, rows: [] };
function backgroundRows(): BackgroundTriggerOrder[] {
    const programs = getBackgroundPrograms();
    if (bgCache.programs !== programs) bgCache = { programs, rows: triggerRowsFromPrograms(programs) };
    return bgCache.rows;
}

let mergedCache: { ts: TriggerOrder[]; bg: BackgroundTriggerOrder[]; all: TriggerOrder[] } = { ts: [], bg: [], all: [] };
/** This engine's triggers, then the background ones (none: the same array). */
export function getDisplayTriggers(): TriggerOrder[] {
    const ts = snapshot.triggers;
    const bg = backgroundRows();
    if (mergedCache.ts !== ts || mergedCache.bg !== bg) mergedCache = { ts, bg, all: bg.length ? [...ts, ...bg] : ts };
    return mergedCache.all;
}

function subscribeAll(l: () => void) {
    const a = subscribe(l);
    const b = subscribeBackground(l);
    return () => { a(); b(); };
}

export function useTriggers(): TriggerOrder[] {
    return useSyncExternalStore(subscribeAll, getDisplayTriggers);
}

const NO_SENDING: string[] = [];
/** Ids of 待確認 triggers whose 送出 is still in progress. */
export function useSendingTriggers(): string[] {
    return useSyncExternalStore(subscribe, () => snapshot.sending ?? NO_SENDING);
}

/** 同 [`pendingSendPlan`]，主視窗送來新的內容時會更新畫面。 */
export function usePendingSendPlan(t: TriggerOrder): SendPlan | null | undefined {
    useSyncExternalStore(subscribe, () => snapshot.plans);
    return pendingSendPlan(t);
}

const NO_PRICES: Record<string, number> = {};
/** Latest tick price of every code that has a 待確認 trigger. */
let pricesCache: { ts: unknown; bg: unknown; rows: unknown; all: Record<string, number> } = { ts: null, bg: null, rows: null, all: NO_PRICES };
function pendingPricesNow(): Record<string, number> {
    const ts = snapshot.prices ?? NO_PRICES;
    const bg = getBackgroundPrices();
    const rows = backgroundRows();
    if (pricesCache.ts !== ts || pricesCache.bg !== bg || pricesCache.rows !== rows) {
        const extra: Record<string, number> = {};
        for (const r of rows) {
            const key = priceKeyOf(r); // 對手價 rows read their side of the book
            if (r.pending && bg[key] !== undefined) extra[key] = bg[key]!;
        }
        pricesCache = { ts, bg, rows, all: Object.keys(extra).length ? { ...ts, ...extra } : ts };
    }
    return pricesCache.all;
}
export function usePendingPrices(): Record<string, number> {
    return useSyncExternalStore(subscribeAll, pendingPricesNow);
}

export function useTriggerExits(): ExitRecord[] {
    return useSyncExternalStore(subscribe, () => snapshot.exits);
}

export function onExitUpdate(listener: (exit: ExitRecord) => void): () => void {
    exitListeners.add(listener);
    return () => { exitListeners.delete(listener); };
}

function emitExit(rec: ExitRecord) {
    for (const l of exitListeners) {
        try { l(rec); } catch { /* display consumer */ }
    }
}

// ---- main-window-only API used by the bracket runtime ----

export function isGroupProcessed(env: string, group: string): boolean {
    return !!processedGroups[groupKey(env, group)];
}

export interface BracketArm {
    group: string;
    bracketId: string;
    env: string;
    account: AccountRef;
    code: string;
    orderCode: string;
    entryAction: Action;
    octype?: FuturesOCType;
    orderLot?: StockOrderLot; // IntradayOdd → quantity in shares
    stopPrice: number | null;
    takePrice: number | null;
    quantity: number;
    restore?: boolean; // armed from fills recovered after a (re)start
    /** #226: the user changed the prices — the first tick decides (already
     * past → 待確認), like a restore. */
    edited?: boolean;
    /** #226 移動停損 for the stop leg (state kept across resizes). */
    trail?: TrailState;
    /** 時間出場: at this time (ms), whatever is still held leaves the way the stop does (same OCO group) */
    timeAt?: number;
}

/** Create or resize the OCO pair of a bracket. Returns false when the group
 * already fired (no re-arm) or when called outside the main window. */
export function armBracketGroup(arm: BracketArm): boolean {
    if (!main || arm.quantity <= 0) return false;
    if (processedGroups[groupKey(arm.env, arm.group)]) return false;
    const existing = triggers.filter(t => t.group === arm.group && t.env === arm.env);
    const exit: Action = arm.entryAction === 'Buy' ? 'Sell' : 'Buy';
    if (existing.length) {
        if (existing.every(t => t.quantity === arm.quantity)) return true;
        triggers = triggers.map(t => existing.includes(t) ? { ...t, quantity: arm.quantity } : t);
        commit();
        return true;
    }
    const base = { code: arm.code, action: exit, quantity: arm.quantity, group: arm.group, env: arm.env,
        account: arm.account, orderCode: arm.orderCode, octype: arm.octype, bracketId: arm.bracketId, createdAt: Date.now(),
        ...(arm.orderLot && isOddLot(arm.orderLot) ? { orderLot: arm.orderLot } : {}) };
    const added: TriggerOrder[] = [];
    if (arm.stopPrice !== null) {
        added.push({ ...base, id: newId(), kind: 'stop', price: arm.stopPrice,
            condition: arm.entryAction === 'Buy' ? 'below' : 'above', ...(arm.trail ? { trail: arm.trail } : {}) });
    }
    if (arm.takePrice !== null) {
        added.push({ ...base, id: newId(), kind: 'take', price: arm.takePrice,
            condition: arm.entryAction === 'Buy' ? 'above' : 'below' });
    }
    if (!added.length) return false;
    // Armed from a fill recovered after a (re)start (cache lookup, buffered
    // reports) or while the restore window is open: the first tick decides
    // (#144). Exits armed from live fills fire as usual.
    if (arm.edited) {
        for (const t of added) restoreCheck.set(t.id, 'resume');
    } else if (arm.restore || restoreWindowOpen()) {
        const reason: RestoreReason = arm.restore ? lastRestoreReason : startRestore ? 'restart' : 'disconnect';
        for (const t of added) restoreCheck.set(t.id, reason);
    }
    // 時間出場: a third leg of the group that never watches a price; at its
    // time it goes out like the stop (market) and the OCO removes stop / take.
    // Until that exit has closed everything they stay (on hold), so a refused
    // one never leaves the position without them ('fill').
    // Already past: not armed (never sent late) — stop / take still protect.
    if (arm.timeAt !== undefined && arm.timeAt > Date.now()) {
        added.push({ ...base, id: newId(), kind: 'stop', price: 0,
            condition: arm.entryAction === 'Buy' ? 'below' : 'above', time: { kind: 'send', at: arm.timeAt }, ocoMode: 'fill' });
    }
    triggers = [...triggers, ...added];
    commit();
    return true;
}

/** Remove every trigger of a bracket whose plan no longer exists (#144:
 * a 待確認 exit must stay removable). Main window only. */
export function dropBracketTriggers(bracketId: string) {
    if (!main) return;
    const before = triggers.length;
    triggers = triggers.filter(t => t.bracketId !== bracketId);
    if (triggers.length !== before) commit();
}

/** Remove a bracket's pending triggers without marking the group fired. */
export function disarmBracketGroup(env: string, group: string) {
    if (!main) return;
    const before = triggers.length;
    triggers = triggers.filter(t => !(t.group === group && t.env === env));
    if (triggers.length !== before) commit();
}

// ---- reservation ----

/** 融資／融券 and 當沖先賣 orders do not draw on the 現股 holding: their own key. */
const reserveKeyFor = (t: Pick<TriggerOrder, 'env' | 'account' | 'orderCode' | 'action' | 'orderCond' | 'daytradeShort'>) =>
    `${t.env!}|${accountRefKey(t.account!)}|${t.orderCode!}|${t.action}`
        + (t.orderCond && t.orderCond !== 'Cash' ? `|${t.orderCond}` : t.daytradeShort ? '|DaytradeShort' : '');

/** Whether the futures product's day session runs to 16:15. */
function isLongDay(orderCode: string, code = orderCode): boolean {
    const contract = getCachedContract(code) ?? getCachedContract(orderCode) ?? { security_type: 'FUT' as const, root: orderCode.slice(0, 3) };
    return hasNightSession(contract.security_type) && !supportsSessionSplit(contract);
}

/** An unresolved exit reserves its lots only in the session it was sent in:
 * every exit is IOC or a day order, so none is still working after it, also
 * when its end was never reported. (`at` is never before the sending.) */
const holdsLots = (e: ExitRecord) => !isResolved(e)
    && !sessionOver(e.at, Date.now(), e.market, e.market === 'futures' && isLongDay(e.orderCode));

/** A futures exit placed as 平倉 (a flash panel stop / take, or one put back
 * after an unfilled 平倉): a Cover never opens a position, so it is sized
 * like a chart exit. Not `closeOnly`: that also makes it the chart's stop
 * (replaced by, and paired with, the chart's next one). */
const isCoverExit = (t: Partial<Pick<TriggerOrder, 'account' | 'octype' | 'role' | 'bracketId' | 'closeOnly' | 'time' | 'kind'>>) =>
    t.account?.account_type === 'F' && t.octype === 'Cover' && t.role !== 'entry' && !t.bracketId && !t.closeOnly && !t.time && t.kind !== 'alert';

/** An exit resting in the book as a limit order (觸價後限價): it may never
 * fill, so it does not hold back a 平倉 stop. */
function restsAsLimit(rec: ExitRecord): boolean {
    return exitLotsToSend(rec) === 0 && exitOrders(rec).filter(e => e.status !== 'filled').every(orderRests);
}
function orderRests(e: ExitRecord): boolean {
    const row = e.status === 'working' && e.orderId ? getTradingState().trades?.find(t => t.order.id === e.orderId && isExitRow(t, e)) : undefined;
    return row?.order.price_type === 'LMT' && row.order.order_type === 'ROD';
}

export function reservedQuantity(key: string): number {
    return exits.filter(e => e.reserveKey === key && holdsLots(e))
        .reduce((s, e) => s + Math.max(0, e.quantity - e.filled), 0);
}

/** Stock reservations in SHARES: whole-lot and odd-lot exits of the same
 * stock and side draw on the same holding (#204). */
function reservedShares(key: string): number {
    return exits.filter(e => e.reserveKey === key && holdsLots(e))
        .reduce((s, e) => s + Math.max(0, e.quantity - e.filled) * (isOddLot(e.orderLot) ? 1 : SHARES_PER_LOT), 0);
}

/** Known position that `action` would close — shares for stocks, contracts
 * for futures — or null when the shared position view is not a confirmed
 * snapshot. */
function closablePosition(account: AccountRef, orderCode: string, action: Action): number | null {
    const state = getTradingState();
    const q = state.queries?.positions;
    if (!q || q.updatedAt === null) return null;
    // cost-estimate: the close is already taken off the quantity, only the
    // cost of what is left is estimated. Any other reason: quantity unknown.
    if (q.needsReconcile && !(q.reasons?.length && q.reasons.every(reason => reason === 'cost-estimate'))) return null;
    // a confirmed snapshot can still be older than a deal the broker reported
    const left = account.account_type === 'F' ? futuresLeft(account, orderCode, action) : null;
    return left?.unshown ? left.quantity : shownPosition(account, orderCode, action);
}

/** The quantity of the rows `action` would close, confirmed or not. */
function shownPosition(account: AccountRef, orderCode: string, action: Action): number {
    const state = getTradingState();
    const direction = action === 'Sell' ? 'Buy' : 'Sell';
    const rows = state.positions.filter(p => p.account && p.account.account_type === account.account_type
        && p.account.broker_id === account.broker_id && p.account.account_id === account.account_id
        && p.code === orderCode && p.direction === direction
        // bracket stock exits are Cash sells: margin/short rows are not closable by them
        && (account.account_type !== 'S' || !('cond' in p) || !p.cond || p.cond === 'Cash'));
    // stock positions are held in shares
    return rows.reduce((s, p) => s + p.quantity, 0);
}

/** Position reasons under which the last snapshot and the deals since still tell what is held. */
const COUNTABLE: readonly string[] = ['metadata-missing', 'snapshot-boundary', 'query-failed', 'cost-estimate'];
interface Left { quantity: number; most: number; unsure: boolean; unshown: boolean; none: boolean; at: number }
/** What `action` would close by the rows and the deals they do not count yet.
 * Such a deal closes the other side first, unless its order says 新倉.
 * `quantity`, what may go out: only what is certainly left. `most`: what may
 * be left when the closes that are not certain (no order report yet, or the
 * rows may count them already) closed nothing and the opens the rows may miss
 * are added. `unsure`: a deal has no order report yet, or may belong to an
 * exit still being sent (its lots are reserved already). `none`: the rows
 * count every deal and show nothing. `at`: the last of these deals. Null:
 * nothing to count from. */
function futuresLeft(account: AccountRef, orderCode: string, action: Action): Left | null {
    const deals = unshownFuturesDeals(account, orderCode);
    if (!deals) return null;
    const effect = (id: string, side: string): { octype?: string; quantity?: number } | undefined => {
        const report = recentReportsFor(getApiBase(), id).flatMap(r => r.kind === 'order' && r.ocType && r.action === side
            && reportAccountMatches(r, account) !== false ? [r] : [])[0];
        if (report) return { octype: report.ocType, quantity: report.quantity };
        const row = getTradingState().trades?.find(t => t.order.id === id && t.order.action === side
            && (!t.account || accountRefKey(t.account as AccountRef) === accountRefKey(account)));
        return row?.order.octype ? { octype: row.order.octype, quantity: row.order.quantity } : undefined;
    };
    const sending = exits.filter(e => e.market === 'futures' && e.orderCode === orderCode && e.action === action
        && accountRefKey(e.account) === accountRefKey(account)).flatMap(e => exitOrders(e)).filter(e => e.status === 'sending');
    let held = shownPosition(account, orderCode, action);
    let other = shownPosition(account, orderCode, action === 'Buy' ? 'Sell' : 'Buy');
    let unsure = false;
    let unreported = 0;
    for (const d of deals.missing) {
        const order = effect(d.tradeId, d.action);
        if (d.action === action) {
            if (order?.octype === 'New') { other += d.quantity; continue; }
            if (!order || sending.some(e => d.at >= (sentAt.get(e.id) ?? 0) && order.quantity === e.quantity)) unsure = true;
            const closed = Math.min(held, d.quantity);
            held -= closed;
            if (!order) unreported += closed;
            if (order?.octype !== 'Cover') other += d.quantity - closed;
        } else {
            const closed = order?.octype === 'New' ? 0 : Math.min(other, d.quantity);
            other -= closed;
            if (order?.octype !== 'Cover') held += d.quantity - closed;
        }
    }
    const unshown = deals.missing.length + deals.maybe.length > 0;
    let around = 0;
    let added = 0;
    for (const d of deals.maybe) {
        const octype = effect(d.tradeId, d.action)?.octype;
        if (d.action === action) around += octype === 'New' ? 0 : d.quantity;
        else if (octype !== 'Cover') added += d.quantity;
    }
    return { quantity: Math.max(0, held - around), most: held + unreported + added, unsure, unshown,
        none: held === 0 && !unshown,
        at: Math.max(0, ...[...deals.missing, ...deals.maybe].map(d => d.at)) };
}

/** The same while the position is not confirmed, for reasons that leave the
 * count intact. Null: the quantity is unknown. */
function closableAtMost(account: AccountRef, orderCode: string, action: Action): Left | null {
    const q = getTradingState().queries?.positions;
    return account.account_type === 'F' && q && q.updatedAt !== null && q.needsReconcile
        && q.reasons?.length && q.reasons.every(reason => COUNTABLE.includes(reason)) ? futuresLeft(account, orderCode, action) : null;
}

/** The count a stop / take has to wait for, or null when it is unknown;
 * undefined: the position is confirmed and counts every deal. */
function unsettledCount(t: TriggerOrder): Left | null | undefined {
    const confirmed = closablePosition(t.account!, t.orderCode!, t.action);
    if (confirmed === null) return closableAtMost(t.account!, t.orderCode!, t.action);
    if (t.account!.account_type !== 'F' || shownPosition(t.account!, t.orderCode!, t.action) === 0) return undefined;
    const left = futuresLeft(t.account!, t.orderCode!, t.action);
    return left?.unshown ? left : undefined;
}

/** A stop / take that finds nothing left by that count, or is unsure of it,
 * waits this long for the position; still nothing or unknown then: 待確認.
 * The touch is kept: it goes out then wherever the price is, as it would have
 * without the wait. */
export const FLAT_WAIT_MS = 2000;
const FLAT_LOOK_MS = 50;
/** The broker still answers the old position for up to about this long after a deal. */
const DEAL_SHOWN_MS = 500;
const flatWaits = new Map<string, { until: number; price: number }>();
function waitsForPosition(t: TriggerOrder, lastPrice: number): boolean {
    if (!(t.closeOnly || isCoverExit(t)) || t.bracketId || t.kind === 'alert' || t.time) return false;
    const wait = flatWaits.get(t.id);
    const left = unsettledCount(t);
    // fewer than wanted are certain, more may be left: the position will tell
    const unsure = left && (left.unsure || left.quantity < Math.min(t.quantity, left.most));
    if (left === undefined || (left === null && !wait) || (left && left.quantity > 0 && !unsure)) {
        flatWaits.delete(t.id);
        return false;
    }
    if (!wait) {
        const started = { until: Date.now() + FLAT_WAIT_MS, price: lastPrice };
        flatWaits.set(t.id, started);
        // kept over a reload: the history says that it was touched
        triggers = triggers.map(x => x.id === t.id ? withHistory(x, POSITION_WAIT_TEXT, 'warn') : x);
        commit();
        setTimeout(() => lookAgain(t.id, started), FLAT_LOOK_MS);
        // joins a read under way, and asks again when that did not tell
        const ask = () => {
            if (flatWaits.get(t.id) !== started) return;
            void refreshTradingState('positions').catch(() => undefined).then(() => setTimeout(ask, 250));
        };
        setTimeout(ask, Math.max(0, left!.at + DEAL_SHOWN_MS - Date.now()));
        return true;
    }
    if (left && Date.now() < wait.until) return true;
    flatWaits.delete(t.id);
    if (left && (left.quantity > 0 || left.none)) return false; // only what is certainly left goes out; none held: it ends and says so
    holdPending([{ t, reason: 'resume', text: EXIT_HOLD_TEXT.unsettled }], lastPrice);
    return true;
}
/** The position may be confirmed without a new tick. */
function lookAgain(id: string, wait: { until: number; price: number }) {
    if (flatWaits.get(id) !== wait) return;
    const t = triggers.find(x => x.id === id);
    if (!executing || !t || t.pending || t.paused || t.suspended || t.ocoLock || t.awaitingRecross) { flatWaits.delete(id); return; }
    if (!evaluating || t.env !== currentProtectionEnv() || restoreCheck.has(id)) {
        flatWaits.delete(id);
        restoreCheck.delete(id);
        holdPending([{ t, reason: 'resume', text: EXIT_HOLD_TEXT.touched }], wait.price);
        return;
    }
    // the session closed meanwhile: the first price of the next one decides. No
    // slack: this wait is over long before the slack is
    const c = gapContract(t);
    if (c && triggerHeld(c, exchangeNow(), 0)) {
        flatWaits.delete(id);
        triggers = triggers.map(x => x.id === id ? withHistory(x, '已收盤，沒有送出，繼續盯價', 'warn') : x);
        commit();
        return;
    }
    fire(t, wait.price);
    if (flatWaits.get(id) === wait) setTimeout(() => lookAgain(id, wait), FLAT_LOOK_MS);
}
/** The last price, while it is beyond the trigger's and the trigger may fire on it. */
function touchedPrice(t: TriggerOrder): number | undefined {
    const env = currentProtectionEnv();
    const price = lastPrices.get(priceKeyOf(t));
    return !evaluating || !env || t.env !== env || price === undefined || !isPast(t, price)
        || t.pending || t.paused || t.suspended || t.ocoLock || t.awaitingRecross || restoreCheck.has(t.id)
        || (t.validity && Date.now() >= t.validity.until) ? undefined : price;
}

// ---- fills the position view does not show yet (#568) ----
//
// An exit's Cancel report can arrive before the deals of the lots it did
// fill, and a listing before their deal reports. Those lots are gone, though
// the position still counts them: they are taken off when the next exit is
// sized. Nothing waits for them. Whatever is not certain (no returned
// quantity, position unknown) is sized as if this did not exist.

/** Fills of each exit the position view was told of (deal reports; the ones
 * known at load are in the positions read since). */
const dealt = new Map<string, { keys: Set<string>; quantity: number }>();
/** The position each exit was sized on; `learned`: when fills beyond the deal
 * reports became known. None after a reload or a stream drop: fills may have
 * been missed and be in the position already. */
const sizedOn = new Map<string, { updatedAt: number | null; closable: number; dealt: number; opened: number; learned?: number }>();
/** Past this a missing deal report no longer reduces an exit. */
const UNSHOWN_MS = 60_000;

const dealtOf = (e: ExitRecord) => dealt.get(e.id)?.quantity ?? 0;
/** Shares for stocks, contracts for futures (as closablePosition). */
const exitUnit = (e: ExitRecord) => e.market === 'stock' && !isOddLot(e.orderLot) ? SHARES_PER_LOT : 1;
const dealtUnder = (key: string) => exits.filter(e => e.reserveKey === key).reduce((s, e) => s + dealtOf(e) * exitUnit(e), 0);

function noteDealt(rec: ExitRecord, report: OrderEventReport) {
    if (report.kind !== 'deal') return;
    const m = matchDeal(report, report.tradeId, rec.account, rec.market, rec.orderCode, rec.action);
    if (m.kind !== 'fill') return;
    const seen = dealt.get(rec.id) ?? { keys: new Set<string>(), quantity: 0 };
    if (seen.keys.has(m.fill.key)) return;
    seen.keys.add(m.fill.key);
    seen.quantity += m.fill.quantity;
    dealt.set(rec.id, seen);
}

/** Lots added to the position each exit draws on since the engine started
 * (deals of the opposite side), in the units of closablePosition. */
const opened = new Map<string, { keys: Set<string>; quantity: number }>();

function noteOpened(report: OrderEventReport, base: string) {
    if (report.kind !== 'deal' || !Number.isSafeInteger(report.quantity) || report.quantity <= 0) return;
    const body = reportBody(report);
    if (typeof body?.order_cond === 'string' && body.order_cond && body.order_cond !== 'Cash') return;
    const deal = `${report.tradeId}:${body?.exchange_seq || report.eventId}`;
    for (const key of new Set(exits.filter(e => sizedOn.has(e.id) && e.market === report.market && reportEnvMatches(e.env, base)
        && reportCode(report) === e.orderCode && report.action === (e.action === 'Buy' ? 'Sell' : 'Buy')
        && reportAccountMatches(report, e.account)).map(e => e.reserveKey))) {
        const seen = opened.get(key) ?? { keys: new Set<string>(), quantity: 0 };
        if (seen.keys.has(deal)) continue;
        seen.keys.add(deal);
        seen.quantity += report.quantity * (report.market === 'stock' && !isOddLot(report.orderLot as StockOrderLot) ? SHARES_PER_LOT : 1);
        opened.set(key, seen);
    }
}

/** Lots of an exit that filled for certain: its counted fills, and once it
 * ended whatever was not returned. A Cancel report states that operation
 * only; lots taken off earlier are in the order row and its reports. */
const knownFilled = (rec: ExitRecord) => exitOrders(rec).reduce((s, e) => s + orderKnownFilled(e), 0);
function orderKnownFilled(e: ExitRecord): number {
    const returned = exitCancelled(e);
    if (e.status !== 'incomplete' || returned <= 0 || e.fillConflict) return e.filled;
    const row = getTradingState().trades?.find(t => t.order.id === e.orderId && isExitRow(t, e));
    if (!row) return e.filled;
    const listed = Number(row.status.cancel_quantity) || 0;
    // a row that has not taken the Cancel yet holds only the earlier ones
    const total = ['Cancelled', 'Filled'].includes(row.status.status) ? listed : listed + returned;
    const reported = recentReportsFor(envBase(e.env), e.orderId!).reduce((s, r) => s
        + (r.kind === 'order' && !r.failed && (r.opType === 'UpdateQty' || r.opType === 'Cancel') ? r.cancelQuantity : 0), 0);
    return Math.max(e.filled, e.quantity - Math.max(returned, total, reported));
}

const positionsUpdatedAt = () => getTradingState().queries?.positions?.updatedAt ?? null;

function noteUnshown(e: ExitRecord) {
    const base = sizedOn.get(e.id);
    if (!base) return;
    if (knownFilled(e) <= dealtOf(e)) base.learned = undefined;
    else base.learned ??= performance.now();
}

/** What the position still counts although it is gone: only while it moved
 * by nothing but the deal reports since the exit was sized. Read again, or
 * changed by anything else, it may show those fills already. */
function unshownUnder(key: string, closable: number): number {
    const updatedAt = positionsUpdatedAt();
    const reported = dealtUnder(key);
    return exits.reduce((sum, e) => {
        const base = e.reserveKey === key ? sizedOn.get(e.id) : undefined;
        if (base?.learned === undefined || performance.now() - base.learned >= UNSHOWN_MS
            || base.updatedAt !== updatedAt || closable !== base.closable - (reported - base.dealt)) return sum;
        return sum + Math.max(0, knownFilled(e) - dealtOf(e)) * exitUnit(e);
    }, 0);
}

// ---- a stop whose lots are all reserved by other exits ----
//
// It stays armed instead of ending unsent, and is sized again when those
// exits end (or on a later tick). Unlike a first touch it goes out only on
// certain numbers: right after an exit ended is when its fills may still be
// missing. A wait is bounded (WAIT_LIMIT_MS): the orders it waits for are read
// back meanwhile, and when that settles nothing — still working, no answer,
// unknown result, uncertain fills — it is held as 待確認 and the user decides.
// So it is when the market is not being watched (silent stream, session
// over). It is an ordinary trigger otherwise: pause, edit, cancel, validity
// and the restore check (reload, long disconnect) apply as usual.

/** Waiting triggers of this run: the exits each one waited for, since when,
 * and how many reads did not settle it. */
interface ExitWait { exits: Set<string>; since: number; checks: number; told?: boolean }
const exitWaits = new Map<string, ExitWait>();
/** When each exit went out in this run (none after a reload). */
const sentAt = new Map<string, number>();
export const WAIT_SETTLE_MS = 3000;
export const WAIT_RECHECK_MS = 10_000;
export const WAIT_CHECKS = 3;
/** The longest a touched trigger waits. A market exit normally ends within
 * seconds (its own cache checks are at 3 s and 8 s); three reads fit in. */
export const WAIT_LIMIT_MS = 30_000;
const waitOver = (w: ExitWait) => w.checks >= WAIT_CHECKS || Date.now() - w.since >= WAIT_LIMIT_MS;
/** A read without an answer for this long counts as failed; a later answer
 * still updates the exit, and sends nothing once the trigger is 待確認. */
export const WAIT_READ_MS = 10_000;
/** Ended exits whose fills are all counted: refused, or a final listing row. */
const countedExits = new Set<string>();
/** 拆單: counted order by order. */
const countedKey = (rec: ExitRecord, orderId: string) => rec.parts ? `${rec.id}|${orderId}` : rec.id;

/** The unresolved exits whose lots `t` cannot use. */
function reservingExits(t: TriggerOrder): ExitRecord[] {
    const key = reserveKeyFor(t);
    return exits.filter(e => e.reserveKey === key && holdsLots(e) && e.quantity > e.filled && !(isCoverExit(t) && restsAsLimit(e)));
}

function fillsCertain(id: string): boolean {
    const e = exits.find(x => x.id === id);
    if (!e || e.status !== 'incomplete') return true;
    return exitOrders(e).every(orderFillsCertain);
}

function orderFillsCertain(e: ExitRecord): boolean {
    if (e.status === 'filled') return true;
    return !e.fillConflict && (countedExits.has(e.id) || countedExits.has(`${e.id}|${e.orderId}`) || exitAccounted(e)
        || (exitCancelled(e) > 0 && !!getTradingState().trades?.some(t => t.order.id === e.orderId && isExitRow(t, e))));
}

const isCover = (t: TriggerOrder) => t.account?.account_type === 'S' && t.action === 'Buy' && !t.bracketId;

/** The view the quantity is capped by is confirmed. */
function sizeKnown(t: TriggerOrder): boolean {
    if (!isCover(t)) return closablePosition(t.account!, t.orderCode!, t.action) !== null;
    const q = getTradingState().queries?.orders;
    return !!q && q.updatedAt !== null && !q.needsReconcile;
}

/** The most a waiting trigger may close: what those exits were sized on, less
 * what they filled (the position may not have taken it yet), plus what was
 * opened since — counted once nothing it waits for is working, so that the
 * trigger is not used up on those lots alone. `unsure`: nothing by that count,
 * yet the position shows lots it cannot explain (late fills, or lots opened
 * elsewhere). */
function waitedLimit(t: TriggerOrder, waited: ReadonlySet<string>): { quantity: number; unsure: boolean } {
    const none = { quantity: Number.POSITIVE_INFINITY, unsure: false };
    if (isCover(t)) return none; // sized by the order view
    const key = reserveKeyFor(t);
    const updatedAt = positionsUpdatedAt();
    const list = exits.filter(e => waited.has(e.id));
    const unreported = list.reduce((s, e) => s + Math.max(0, knownFilled(e) - dealtOf(e)) * exitUnit(e), 0);
    const reserved = reservingExits(t).reduce((s, e) => s + (e.quantity - e.filled) * exitUnit(e), 0);
    const added = reserved > 0 ? null : opened.get(key)?.quantity ?? 0;
    let expected = Number.POSITIVE_INFINITY;
    for (const e of list) {
        const base = sizedOn.get(e.id);
        if (base && base.updatedAt === updatedAt) {
            expected = Math.min(expected, base.closable - (dealtUnder(key) - base.dealt) + (added === null ? 0 : added - base.opened));
        }
    }
    if (expected === Number.POSITIVE_INFINITY) return none;
    const limit = Math.max(0, expected - unreported - reserved);
    const closable = closablePosition(t.account!, t.orderCode!, t.action) ?? 0;
    return { quantity: t.account?.account_type === 'S' ? sharesToUnits(limit, t.orderLot) : limit,
        unsure: limit <= 0 && closable > Math.max(0, expected) };
}

/** The exits a waiting trigger still needs a final count of. */
const uncertainExits = (wait: { exits: ReadonlySet<string> }) => [...wait.exits].filter(id => !fillsCertain(id));

/** What keeps a waiting trigger from being sized although nothing it waits
 * for is working any more (or null). */
function waitProblem(t: TriggerOrder, wait: { exits: ReadonlySet<string> }): string | null {
    const working = reservingExits(t).length > 0;
    if (!working && !isCover(t) && closablePosition(t.account!, t.orderCode!, t.action) === 0) return null; // nothing held
    if (uncertainExits(wait).length) return EXIT_HOLD_TEXT.fills;
    if (working) return null;
    if (!sizeKnown(t) || waitedLimit(t, wait.exits).unsure) return EXIT_HOLD_TEXT.position;
    return null;
}

/** Between ticks the last price may no longer be the market: the stream went
 * silent, or the session of that price is over. */
function stalePrice(t: TriggerOrder): { reason: RestoreReason; text: string } | null {
    const now = Date.now();
    if (lastActivityAt === null || now - lastActivityAt > SILENT_STALL_MS) return { reason: 'disconnect', text: EXIT_HOLD_TEXT.silent };
    const market = t.account?.account_type === 'S' ? 'stock' : 'futures';
    const longDay = market === 'futures' && isLongDay(t.orderCode!, t.code);
    const at = lastPriceAt.get(priceKeyOf(t));
    if (at === undefined || !sameSession(at, now, market, longDay)) return { reason: 'resume', text: EXIT_HOLD_TEXT.closed };
    return null;
}

/** An exit as the user finds it in the order list. */
function exitName(e: ExitRecord): string {
    const ordno = exitOrderIds(e).flatMap(id => getTradingState().trades?.find(t => t.order.id === id && isExitRow(t, e))?.order.ordno ?? []).join('、');
    return `${e.kind === 'take' ? '停利' : '停損'}${e.action === 'Buy' ? '買' : '賣'} ${e.quantity} ${e.market === 'stock' ? stockQtyUnit(e.orderLot) : '口'}，`
        + (ordno ? `委託書號 ${ordno}` : e.orderId ? '已送出' : e.status === 'unknown' ? '送出結果不明' : '送出中、還沒有回應');
}

/** End the exits of this position whose row in the order view is final: the
 * report that ended them may have been missed (or came before a reload). */
function settleFromView(t: TriggerOrder) {
    if (!t.account || !t.orderCode || t.kind === 'alert') return;
    for (const e of reservingExits(t).flatMap(exitOrders)) {
        const row = e.orderId ? getTradingState().trades?.find(x => x.order.id === e.orderId && isExitRow(x, e)) : undefined;
        if (!row || !FINAL.includes(row.status.status)) continue;
        const counted = fillsFromTrade(row).reduce((x, fill) => applyExitFill(x, fill, e.at), e);
        const finality = exitRowFinality(counted, row);
        if (finality === 'ended' || finality === 'filled') applyExitTrade(row, { account: e.account });
    }
}

/** A 觸價後限價 exit in the book may never fill: no use waiting for it. (An
 * odd-lot exit is always a limit order, priced to fill at the next match.) */
const blocksForLong = (e: ExitRecord) => restsAsLimit(e) && !isOddLot(e.orderLot)
    && Date.now() - (sentAt.get(e.id) ?? 0) >= WAIT_SETTLE_MS; // just sent: it may be filling

/** Take care of a touched trigger whose lots other exits reserve. False: it
 * is not one, fire it as usual. `fromReport`: no tick, the last price is used. */
function waitForExits(t: TriggerOrder, lastPrice: number, fromReport = false): boolean {
    if (!(t.bracketId || t.closeOnly || isCoverExit(t)) || t.kind === 'alert' || t.time) return false;
    const reserving = reservingExits(t);
    const wait = exitWaits.get(t.id);
    const free = planFor(t).quantity;
    if (!wait) {
        if (free > 0 || !reserving.length) return false;
        if (!isCover(t) && closablePosition(t.account!, t.orderCode!, t.action) === 0) return false;
        if (reserving.every(blocksForLong)) {
            holdPending([{ t, reason: 'resume', text: EXIT_HOLD_TEXT.resting, orders: reserving.map(exitName).join('、') }], lastPrice);
            return true;
        }
        exitWaits.set(t.id, { exits: new Set(reserving.map(e => e.id)), since: Date.now(), checks: 0 });
        triggers = triggers.map(x => x.id === t.id ? withHistory(t, EXIT_WAIT_TEXT, 'warn') : x);
        commit();
        notify({ kind: 'warn', title: `${roleWord(t)}等待中`,
            body: `${t.code} 可平倉的數量已被其他出場委託保留（${reserving.map(exitName).join('、')}），這張先不送出。該委託結束後（包括你自己刪單）若仍穿價，會立即依剩餘部位送出；${WAIT_LIMIT_MS / 1000} 秒內沒有結果會列為待確認，由你決定。想自己平倉，請先取消這張${roleWord(t)}` });
        scheduleWaitCheck();
        return true;
    }
    for (const e of reserving) {
        if (wait.exits.has(e.id)) continue;
        wait.exits.add(e.id); // another one went out since: its own time to settle
        wait.since = Date.now();
        wait.checks = 0;
        wait.told = false;
    }
    const hold = (reason: RestoreReason, text: string) => {
        const open = exits.filter(e => wait.exits.has(e.id) && (reserving.includes(e) || !fillsCertain(e.id)));
        exitWaits.delete(t.id);
        waitedOut.set(t.id, new Set(wait.exits));
        holdPending([{ t, reason, text, ...(open.length ? { orders: open.map(exitName).join('、') } : {}) }], lastPrice);
        return true;
    };
    const problem = waitProblem(t, wait);
    const quantity = problem || !sizeKnown(t) ? 0 : Math.min(free, waitedLimit(t, wait.exits).quantity);
    if (problem || (quantity <= 0 && reserving.length)) {
        if (!problem && reserving.every(blocksForLong)) return hold('resume', EXIT_HOLD_TEXT.resting);
        if (waitOver(wait)) return hold('resume', problem ?? EXIT_HOLD_TEXT.working);
        scheduleWaitCheck();
        return true;
    }
    if (quantity <= 0 && !t.bracketId) {
        exitWaits.delete(t.id);
        triggers = triggers.filter(x => x.id !== t.id);
        recordEnded(t, 'fired', '其他出場委託已平倉，沒有剩餘部位');
        commit();
        notify({ kind: 'info', title: `${roleWord(t)}已結束`, body: `${t.code} 其他出場委託已平倉，沒有剩餘部位，不需送出` });
        return true;
    }
    const stale = fromReport && quantity > 0 ? stalePrice(t) : null;
    if (stale) return hold(stale.reason, stale.text);
    exitWaits.delete(t.id);
    if (holdForSplit(t, lastPrice)) return true;
    const r = reserve(t, lastPrice, quantity);
    if (r) void dispatch(t, r, lastPrice);
    return true;
}

let waitTimer: ReturnType<typeof setTimeout> | null = null;
/** Read the exits back that keep a trigger waiting, until its time is over. */
function scheduleWaitCheck() {
    if (waitTimer) return;
    const waiting = () => triggers.flatMap(t => {
        const wait = exitWaits.get(t.id);
        if (!wait || waitOver(wait)) return [];
        const working = reservingExits(t);
        return working.length || waitProblem(t, wait) ? [{ wait, ids: [...working.map(e => e.id), ...uncertainExits(wait)] }] : [];
    });
    const left = (list: ReturnType<typeof waiting>) => Math.max(0, Math.min(...list.map(w => w.wait.since + WAIT_LIMIT_MS - Date.now())));
    const open = waiting();
    if (!open.length) return;
    waitTimer = setTimeout(() => {
        const now = waiting();
        const ids = new Set(now.flatMap(w => w.ids));
        const reads = Promise.allSettled(exits.filter(e => ids.has(e.id)).map(e => reconcileExit(e)));
        let limit: ReturnType<typeof setTimeout> | undefined;
        void Promise.race([reads, new Promise<void>(done => { limit = setTimeout(done, now.length ? Math.min(WAIT_READ_MS, left(now)) : 0); })]).then(() => {
            clearTimeout(limit);
            waitTimer = null;
            for (const w of now) w.wait.checks++;
            recheckWaits();
        });
    }, Math.min(open.some(w => w.wait.checks === 0) ? WAIT_SETTLE_MS : WAIT_RECHECK_MS, left(open)));
}

/** The time is over but the price is back on the other side: nothing to
 * decide now, the user is still told that the other exit has no result. */
function tellWaitOver(t: TriggerOrder, wait: ExitWait) {
    const price = lastPrices.get(priceKeyOf(t));
    if (wait.told || !waitOver(wait) || price === undefined || isPast(t, price) || t.pending || t.env !== currentProtectionEnv()) return;
    const open = exits.filter(e => wait.exits.has(e.id) && (reservingExits(t).includes(e) || !fillsCertain(e.id)));
    if (!open.length) return;
    wait.told = true;
    notify({ kind: 'warn', title: `${roleWord(t)}等待的委託沒有結果`,
        body: `${t.code} 另一張出場委託一直沒有結果（${open.map(exitName).join('、')}）。價格已回到另一側，這張${roleWord(t)}繼續盯價；若那張委託仍沒有結果，再次觸價時會列為待確認。請到委託核對` });
}

let waitCheck = false;
/** Size the waiting triggers again, after every listener of the current
 * report (the position view among them) has taken it. */
function recheckWaits() {
    if (waitCheck || !exitWaits.size) return;
    waitCheck = true;
    queueMicrotask(() => {
        waitCheck = false;
        for (const [id, wait] of [...exitWaits]) {
            const t = triggers.find(x => x.id === id);
            if (!t) { exitWaits.delete(id); continue; }
            const price = touchedPrice(t);
            if (price === undefined) { tellWaitOver(t, wait); continue; }
            settleFromView(t);
            waitForExits(t, price, true);
        }
        scheduleWaitCheck();
    });
}

/** Decide the exit quantity for a firing trigger.
 * - manual triggers keep their own sizing (they may be entries); a chart
 *   stop / take (closeOnly) or a futures 平倉 one (isCoverExit) is sized
 *   by what is held;
 * - futures bracket exits are Cover orders: the broker rejects closing more
 *   than the open position, and a lagging position snapshot must not block
 *   a stop — so they are never reduced here, only annotated;
 * - stock bracket exits are Cash sells that could otherwise open a day-trade
 *   short: capped by the confirmed Cash position minus reserved exits, and
 *   refused while the position is unknown and another exit is unresolved. */
export function planExitQuantity(t: Pick<TriggerOrder, 'quantity' | 'bracketId' | 'closeOnly' | 'account' | 'orderLot'> & Partial<Pick<TriggerOrder, 'octype' | 'role' | 'time' | 'kind'>>, reserved: number,
    closable: number | null): { quantity: number; detail?: string } {
    if (!t.bracketId && !t.closeOnly && !isCoverExit(t)) return { quantity: t.quantity };
    if (t.account?.account_type === 'F' && !t.bracketId && closable !== null) {
        // a chart stop / take closes only what is held now (a Cover beyond
        // the open position would be rejected as a whole)
        const free = Math.max(0, closable - reserved);
        if (free <= 0) return { quantity: 0, detail: '已沒有可平倉的部位（或已被其他出場委託保留），未送出' };
        if (free < t.quantity) return { quantity: free, detail: `持倉只剩 ${secretMoney(`${free} 口`)}可平倉，其餘 ${secretMoney(`${t.quantity - free} 口`)}未送出` };
        return { quantity: t.quantity };
    }
    if (t.account?.account_type === 'F') {
        return closable !== null && closable - reserved < t.quantity
            ? { quantity: t.quantity, detail: `持倉顯示可平倉 ${secretMoney(Math.max(0, closable - reserved))}，仍以平倉（Cover）送出由券商檢核` }
            : { quantity: t.quantity };
    }
    if (closable !== null) {
        const free = Math.max(0, closable - reserved);
        if (free <= 0) return { quantity: 0, detail: '現股持倉已被其他出場委託保留或已無部位，未送出' };
        if (free < t.quantity) {
            const unit = stockQtyUnit(t.orderLot);
            return { quantity: free, detail: `可賣出現股僅 ${secretMoney(`${free} ${unit}`)}，其餘 ${secretMoney(`${t.quantity - free} ${unit}`)}未保護` };
        }
        return { quantity: t.quantity };
    }
    if (reserved > 0) return { quantity: 0, detail: '持倉未確認且另有出場委託未完成；為避免超賣未送出' };
    return { quantity: t.quantity, detail: '持倉未確認，依保護量送出' };
}

// ---- firing ----

interface Reserved { rec: ExitRecord; siblings: TriggerOrder[]; gk: string | null }

/** The synchronous part of firing: OCO siblings removed, group recorded,
 * exit reserved and shown. Nothing interleaves between the OCO check and the
 * reservation. Returns the exit to send, or null when nothing is sent.
 * `limit`: at most this many (a trigger that waited for other exits). */
function reserve(t: TriggerOrder, lastPrice: number, limit = Number.POSITIVE_INFINITY, user = false): Reserved | null {
    const gk = t.group ? groupKey(t.env, t.group) : null;
    if (gk && processedGroups[gk]) {
        triggers = triggers.filter(x => !(x.group === t.group && x.env === t.env));
        commit();
        return null;
    }
    // 'fill' OCO (#226): the other side stays (locked) and later loses what fills
    const fillMode = !!t.group && t.ocoMode === 'fill';
    const siblings = t.group && !fillMode ? triggers.filter(x => x.group === t.group && x.env === t.env && x.id !== t.id) : [];
    triggers = triggers.filter(x => x.id !== t.id && !siblings.includes(x));
    if (gk && !fillMode) processedGroups[gk] = Date.now();
    recordEnded(t, 'fired', t.time ? '時間到' : `現價 ${fmtPrice(lastPrice)}`);
    for (const x of siblings) recordEnded(x, 'oco');
    if (t.kind === 'alert') {
        commit();
        notify({ kind: 'info', title: '到價警示',
            body: `${t.code} 現價 ${lastPrice} 已${t.condition === 'below' ? '跌破' : '突破'} ${t.price}` });
        void sendPriceAlertSystemNotification({ code: t.code, condition: t.condition, price: t.price, lastPrice, at: Date.now() });
        return null;
    }
    const account = t.account!;
    const env = t.env!;
    const orderCode = t.orderCode!;
    const reserveKey = reserveKeyFor(t);
    const planned = planFor(t, user);
    const others = reservingExits(t);
    const plan = { ...planned, quantity: Math.min(planned.quantity, limit) };
    const rec: ExitRecord = {
        id: `ex-${t.id}`, triggerId: t.id, bracketId: t.bracketId, env, account,
        market: account.account_type === 'S' ? 'stock' : 'futures', orderCode, action: t.action,
        reserveKey, requested: t.quantity, kind: t.kind, quantity: plan.quantity,
        ...(isOddLot(t.orderLot) ? { orderLot: t.orderLot } : {}),
        ...(t.time && t.bracketId ? { timed: true, ...(plan.quantity > 0 ? {} : { released: true }) } : {}),
        status: plan.quantity > 0 ? 'sending' : 'not-sent', filled: 0, fills: {}, detail: plan.detail, at: Date.now(),
    };
    const closable = closablePosition(account, orderCode, t.action);
    if (closable !== null) sizedOn.set(rec.id, { updatedAt: positionsUpdatedAt(), closable, dealt: dealtUnder(reserveKey), opened: opened.get(reserveKey)?.quantity ?? 0 });
    sentAt.set(rec.id, Date.now());
    waitedOut.delete(t.id);
    exits = [...exits, rec];
    if (fillMode && plan.quantity > 0) {
        triggers = triggers.map(x => x.group === t.group && x.env === t.env
            ? withHistory({ ...x, ocoLock: rec.id }, '另一邊已觸發，等它成交後扣掉對應口數', 'warn') : x);
    }
    commit();
    if (siblings.length) {
        notify({ kind: 'info', title: 'OCO 互斥撤銷', body: `${t.code} 另一邊觸價單已自動移除` });
    }
    emitExit(rec);
    if (plan.quantity <= 0) {
        notify({ kind: 'err', title: `${roleWord(t)}未送出`, body: `${t.code} ${plan.detail ?? ''}` });
        return null;
    }
    if (plan.quantity < t.quantity) {
        const lots = (n: number) => `${n} ${account.account_type === 'S' ? stockQtyUnit(t.orderLot) : '口'}`;
        notify({ kind: 'warn', title: `${roleWord(t)}只送出部分`,
            body: `${t.code} 設定 ${lots(t.quantity)}，只送出 ${lots(plan.quantity)}；其餘 ${lots(t.quantity - plan.quantity)}沒有送出，這張${roleWord(t)}已結束。`
                + (others.length ? `另一張出場委託處理中（${others.map(exitName).join('、')}），若它沒有成交，那些數量就沒有${roleWord(t)}保護，請自行處理`
                    : `目前只確認還有 ${lots(plan.quantity)}可平；若實際持有更多，多的數量沒有${roleWord(t)}保護，請核對持倉`) });
    }
    return { rec, siblings, gk };
}

/** #403 A plain stock exit (a flash 回補 buy or a sell of shares held, a
 * chart stop / take, a 條件單 panel 觸價單／二擇一 leg／指定時間送單 that
 * closes what is held — no bracket, not an entry, not 收盤前平倉) that, when it fires, is
 * KNOWN not to reduce anything any more: what it reduces now (a sell: the
 * confirmed cash shares held; a buy: today's 當沖先賣 still to cover, from the
 * order reports) less the unresolved exits of the same side admitted before it is short of
 * it. It then goes out with the risk checks of an entry (it would open a
 * position). Unknown (no confirmed positions / orders): kept as created. */
export function stockExitOpens(t: Pick<TriggerOrder, 'role' | 'bracketId' | 'time' | 'account' | 'orderCode' | 'orderLot' | 'action'>,
    rec: Pick<ExitRecord, 'id' | 'quantity' | 'reserveKey'>, nowMs = Date.now()): boolean {
    if (t.role === 'entry' || t.bracketId || t.time?.kind === 'flatten' || t.account?.account_type !== 'S' || !t.orderCode) return false;
    const odd = isOddLot(t.orderLot);
    const own = rec.quantity * (odd ? 1 : SHARES_PER_LOT);
    // Exits of the same side share the room in admission order: only the
    // ones admitted before this one count against it (two exits reserved on
    // the same tick must not each push the other out of the room).
    const at = exits.findIndex(e => e.id === rec.id);
    const earlier = (at < 0 ? exits : exits.slice(0, at))
        .filter(e => e.reserveKey === rec.reserveKey && e.id !== rec.id && holdsLots(e));
    const shares = (list: readonly ExitRecord[]) => list
        .reduce((s, e) => s + Math.max(0, e.quantity - e.filled) * (isOddLot(e.orderLot) ? 1 : SHARES_PER_LOT), 0);
    if (t.action === 'Sell') {
        // open reasons, an estimated cost included: never refused as an entry
        if (getTradingState().queries?.positions?.needsReconcile) return false;
        const held = closablePosition(t.account, t.orderCode, 'Sell');
        return held !== null && held - shares(earlier) < own;
    }
    const state = getTradingState();
    const q = state.queries?.orders;
    if (!q || q.updatedAt === null || q.needsReconcile) return false;
    const room = accountCoverRoom(state.trades, t.account, t.orderCode, odd, nowMs) * (odd ? 1 : SHARES_PER_LOT);
    // the cover room already takes off working buys and filled covers: an
    // exit whose order is in the order list is counted there, not again here
    const listed = new Set(state.trades.map(x => x.order.id));
    const others = shares(earlier.filter(e => !(e.orderId && listed.has(e.orderId))));
    return room - others < own;
}

const atMost = (t: TriggerOrder) => {
    const left = closableAtMost(t.account!, t.orderCode!, t.action);
    if (t.time) return left?.most || null; // a timed order cannot wait for the position
    return left ? left.quantity : null;
};

/** The exits a trigger became 待確認 for: it waited for them, they no longer
 * hold back the user's send. */
const waitedOut = new Map<string, ReadonlySet<string>>();
const freshText = (list: ExitRecord[]) => {
    const left = Math.max(...list.map(e => (sentAt.get(e.id) ?? 0) + WAIT_LIMIT_MS - Date.now()));
    return `另一張出場委託剛送出，還在等結果（${list.map(exitName).join('、')}），現在送出可能重複平倉；等它有結果，或約 ${Math.max(1, Math.ceil(left / 1000))} 秒後再送出`;
};

/** Exits that went out so recently that their result may still come. */
const freshExits = (t: TriggerOrder) => reservingExits(t).filter(e => !restsAsLimit(e) && !waitedOut.get(t.id)?.has(e.id) && Date.now() - (sentAt.get(e.id) ?? 0) < WAIT_LIMIT_MS);

/** `user`: the user sends a 待確認 trigger. Exits that had their time to end
 * no longer hold it back (the confirmation names them); what is held does. */
function planFor(t: TriggerOrder, user = false) {
    // a chart 回補 (cash buy covering today's 當沖先賣) is not a position row:
    // capped by what is still to cover from the order reports
    if (t.closeOnly && !t.bracketId && t.account?.account_type === 'S' && t.action === 'Buy') return chartCoverPlan(t, user);
    const reserveKey = reserveKeyFor(t);
    const position = t.bracketId || t.closeOnly || isCoverExit(t) ? closablePosition(t.account!, t.orderCode!, t.action)
        ?? (t.bracketId ? null : atMost(t)) : null;
    const closable = position === null ? null : Math.max(0, position - unshownUnder(reserveKey, position));
    if (t.account?.account_type !== 'S') return planExitQuantity(t, user ? 0 : isCoverExit(t) ? reservingExits(t).reduce((s, e) => s + e.quantity - e.filled, 0) : reservedQuantity(reserveKey), closable);
    // Stocks: holdings and reservations are compared in shares, then expressed
    // in this exit's unit (whole lots for 整股, shares for 零股).
    const resShares = user ? 0 : reservedShares(reserveKey);
    const reserved = isOddLot(t.orderLot) ? resShares : Math.ceil(resShares / SHARES_PER_LOT);
    return planExitQuantity(t, reserved,
        closable === null ? null : reserved + sharesToUnits(Math.max(0, closable - resShares), t.orderLot));
}

/** A chart 回補 when it fires: today's 當沖先賣 still to cover (the order
 * reports; working and filled covers already taken off) less the
 * unresolved exits of the same side whose orders are not listed yet. */
function chartCoverPlan(t: TriggerOrder, user = false): { quantity: number; detail?: string } {
    const state = getTradingState();
    const q = state.queries?.orders;
    if (!q || q.updatedAt === null || q.needsReconcile) return { quantity: t.quantity, detail: '委託未確認，依保護量送出' };
    const odd = isOddLot(t.orderLot);
    const unit = odd ? 1 : SHARES_PER_LOT;
    const key = reserveKeyFor(t);
    const listed = new Set(state.trades.map(x => x.order.id));
    const others = exits.filter(e => !user && e.reserveKey === key && holdsLots(e) && !(e.orderId && listed.has(e.orderId)))
        .reduce((s, e) => s + Math.max(0, e.quantity - e.filled) * (isOddLot(e.orderLot) ? 1 : SHARES_PER_LOT), 0);
    const free = Math.floor(Math.max(0, accountCoverRoom(state.trades, t.account!, t.orderCode!, odd) * unit - others) / unit);
    const u = stockQtyUnit(t.orderLot);
    if (free <= 0) return { quantity: 0, detail: '今天已沒有待回補的當沖先賣，未送出' };
    if (free < t.quantity) return { quantity: free, detail: `待回補只剩 ${secretMoney(`${free} ${u}`)}，其餘 ${secretMoney(`${t.quantity - free} ${u}`)}未送出` };
    return { quantity: t.quantity };
}

/** How a firing trigger's order goes out: price (null = market), MKP and
 * the time in force. A string: refused, nothing is sent. */
export interface OrderPlan {
    price: number | null;
    futuresPriceType?: 'MKP';
    orderType?: 'ROD' | 'IOC';
}
/** 這張單對期交所口數上限來說的樣子（自動拆單）。 */
function splitOrderOf(t: Pick<TriggerOrder, 'role'>, op: OrderPlan, quantity: number): SplitOrder {
    return { price_type: op.futuresPriceType ?? (op.price === null ? 'MKT' : 'LMT'), order_type: op.price === null ? 'IOC' : (op.orderType ?? 'ROD'),
        quantity, entry: t.role === 'entry' };
}
/** 觸發時送不出去的原因（口數上限、不能拆單）。平倉用途寫明部位還在、還有幾口。
 * 附停損停利的進場單第一版不拆：保護只跟得住一筆進場委託。 */
function overLotLimit(t: Pick<TriggerOrder, 'role' | 'bracketPlan'>, contract: ContractBase, op: OrderPlan, quantity: number, force = false): string | null {
    const how = splitParts(contract, splitOrderOf(t, op, quantity), force ? { auto: true } : {});
    if ('problem' in how) return t.role === 'entry' ? how.problem : `${how.problem}；${stillOpenText(secretMoney(`${quantity} 口`))}`;
    return how.parts.length > 1 && t.bracketPlan ? `超過期交所每筆口數上限（要拆成 ${how.parts.length} 筆），附停損停利的進場單還不能拆單，沒有送出` : null;
}

/** 待確認這張按「送出」會拆成幾筆：畫面先列出來，送出時把 `parts` 帶回來核對。不必拆回 null。
 * 其他視窗沒有主視窗的持倉紀錄，自己算會不同：用主視窗算好的；還沒收到回 undefined。 */
export function pendingSendPlan(t: TriggerOrder): SendPlan | null | undefined {
    if (!t.pending || t.bracketPlan || isBackgroundId(t.id) || t.account?.account_type !== 'F') return null;
    if (!executing) return snapshot.plans && (snapshot.plans[t.id] ?? null);
    const contract = getCachedContract(t.code);
    const op = contract && orderPlanFor(t, contract);
    if (!contract || !op || typeof op === 'string') return null;
    const order = splitOrderOf(t, op, planFor(t, true).quantity);
    const how = splitParts(contract, order, heldForSplit(t) ? { auto: true } : {});
    if (!('parts' in how) || how.parts.length < 2) return null;
    return { steps: [{ label: stepLabel(t.action, t.role === 'entry' ? 'New' : t.octype), parts: how.parts }],
        type: priceTypeText(order.price_type, order.price_type === 'LMT' ? order.order_type : undefined) };
}

/** 自動拆單關閉、這張停損停利觸發時超過上限：不送、部位保留，列為待確認由使用者決定。
 * 開倉用途與時間出場沒有待確認，照舊不送並說明。 */
function holdForSplit(t: TriggerOrder, lastPrice: number): boolean {
    if (getAutoSplit() || t.kind === 'alert' || t.role === 'entry' || t.time || t.account?.account_type !== 'F') return false;
    const contract = getCachedContract(t.code);
    const op = contract && orderPlanFor(t, contract);
    if (!contract || !op || typeof op === 'string') return false;
    const order = splitOrderOf(t, op, planFor(t).quantity);
    const how = splitParts(contract, order, { auto: true });
    if (!('parts' in how) || how.parts.length < 2) return false;
    holdPending([{ t, reason: 'resume', text: `${EXIT_HOLD_TEXT.split}（${secretMoney(`${order.quantity} 口`)}要拆成 ${partsText(how.parts)}）` }], lastPrice);
    return true;
}
export function orderPlanFor(t: Pick<TriggerOrder, 'orderLot' | 'action' | 'price' | 'send' | 'ocoMode' | 'group'>,
    contract: ContractBase & { limit_up?: number; limit_down?: number }): OrderPlan | string {
    if (isOddLot(t.orderLot)) {
        const p = oddLotMarketablePrice(contract, t.action);
        return p === null || p === undefined ? ODD_PRICE_MISSING : { price: p };
    }
    const send = t.send ?? { type: 'MKT' as const };
    if (send.type === 'MKT') return { price: null };
    if (send.type === 'MKP') {
        if (contract.security_type !== 'FUT' && contract.security_type !== 'OPT') return '範圍市價只適用期貨選擇權，未送出';
        return { price: null, futuresPriceType: 'MKP' };
    }
    // 觸價後限價: the trigger price moved `ticks` legal price steps — on the
    // exchange's band table when the product has one (never a guessed tick)
    const rule = (contract as { tick_rule?: string }).tick_rule;
    if (rule && send.ticks !== 0 && bandTickFor(rule, t.price) === undefined) {
        if (contract.security_type === 'FUT' || contract.security_type === 'OPT') prefetchTickBands(rule, contract.security_type);
        return '跳動點級距尚未載入，限價未送出';
    }
    const price = send.ticks === 0 ? t.price : stepPrice(contract, t.price, send.ticks);
    if (!Number.isFinite(price) || price <= 0) return '限價計算結果無效，未送出';
    const up = Number(contract.limit_up);
    const down = Number(contract.limit_down);
    if (contract.security_type === 'FUT' || contract.security_type === 'OPT') {
        // their limits widen intraday and the contract states the first stage
        // only: a stop in a fast market must still go out
        if (beyondWidenedLimits(contract, price, Date.now())) return `限價 ${price} 離參考價太遠，未送出`;
    } else if ((up > 0 && price > up) || (down > 0 && price < down)) return `限價 ${price} 超出漲跌停（${down}～${up}），未送出`;
    // a 'fill' OCO takes off what filled: the order must end (IOC), not rest
    return { price, orderType: t.group && t.ocoMode === 'fill' ? 'IOC' : 'ROD' };
}
const ODD_PRICE_MISSING = '零股需要有效漲跌停價作為限價，未送出';

/** Its contract, for the hours its orders are taken in. */
const gapContract = (t: Partial<Pick<TriggerOrder, 'account' | 'code' | 'orderCode'>>) => t.account?.account_type !== 'F' ? null
    : getCachedContract(t.orderCode ?? t.code!) ?? getCachedContract(t.code!) ?? { security_type: 'FUT' as const, code: t.orderCode ?? t.code };

/** After the day close no order is taken until the night session: a trigger
 * touched by a late price would be used up by an order the broker refuses.
 * It stays armed and the first price of the next session decides. */
const heldByGap = (t: TriggerOrder, quote?: QuoteTime) => {
    if (t.kind === 'alert' || t.time) return false;
    const c = gapContract(t);
    if (!c) return false;
    // the time on the price itself decides, not the PC clock; and while an
    // order would be refused now, nothing fires on a price that came late
    const at = quoteTimeMs(quote);
    return (at === null ? triggerHeld(c) : triggerHeld(c, at, 0)) || !!futuresGap(c);
};

function fire(t: TriggerOrder, lastPrice: number) {
    settleFromView(t);
    if (!exitWaits.has(t.id) && waitsForPosition(t, lastPrice)) return;
    if (waitForExits(t, lastPrice)) return;
    if (holdForSplit(t, lastPrice)) return;
    const r = reserve(t, lastPrice);
    if (r) void dispatch(t, r, lastPrice);
}

function updateExit(id: string, patch: (e: ExitRecord) => ExitRecord) {
    let changed: ExitRecord | undefined;
    exits = exits.map(e => {
        if (e.id !== id) return e;
        const next = patch(e);
        if (next !== e) changed = next;
        return next;
    });
    if (changed) {
        noteUnshown(changed);
        commit();
        emitExit(changed);
        settleOco(changed);
        if (isResolved(changed)) recheckWaits();
    }
    return changed;
}

/** Contract, environment and account of a trigger, re-checked before sending. */
async function sendContext(t: TriggerOrder, env: string): Promise<{ contract: ContractBase; account: Account } | string> {
    let contract: ContractBase;
    try {
        contract = await readWithin(ensureContract(t.code), ORDER_CONTRACT_WAIT_MS);
    } catch {
        return '商品資料取得失敗';
    }
    if (currentProtectionEnv() !== env) return '伺服器或模擬／正式模式已切換';
    if ((contract.target_code || contract.code) !== t.orderCode) {
        return `商品已換為 ${contract.target_code || contract.code}，與建立時 ${t.orderCode} 不同`;
    }
    const account = getAccountState().accounts.find(a => canTrade(a) && a.account_type === t.account?.account_type
        && a.broker_id === t.account?.broker_id && a.account_id === t.account?.account_id);
    if (!account) return '建立時的帳戶已不可用';
    return { contract, account };
}

const notSentExit = (t: TriggerOrder, rec: ExitRecord, detail: string) => {
    // 時間出場: its stop / take watch again, said in that one notice
    const resumes = triggers.some(x => x.bracketId && x.ocoLock === rec.id);
    updateExit(rec.id, e => ({ ...e, parts: undefined, status: 'not-sent', detail, at: Date.now() }));
    if (!resumes) notify({ kind: 'err', title: `${t.time ? roleWord(t) : '觸價單'}未送出`, body: `${t.code} ${detail}（不會自動重送）` });
};

function exitSent(t: TriggerOrder, rec: ExitRecord, trade: Trade, lastPrice: number, op?: OrderPlan) {
    const split = (trade as PlacedOrder).split;
    if (split) { splitSent(t, rec, split, lastPrice); return; }
    const orderId = trade.order.id;
    const odd = isOddLot(t.orderLot);
    const resting = !odd && op?.price !== null && op?.price !== undefined && op.orderType === 'ROD';
    updateExit(rec.id, e => ({ ...e, status: e.filled >= e.quantity ? 'filled' : 'working', orderId, at: Date.now(),
        // odd-lot exits are ROD limits at the price limit: the rest keeps
        // working until filled or cancelled (reports / 對帳), no IOC settle
        ...(odd && e.filled < e.quantity ? { detail: `${e.detail ? `${e.detail}；` : ''}零股以漲跌停價限價 ROD 送出，依成交回報更新` } : {}) }));
    for (const report of recentReportsFor(envBase(rec.env), orderId)) applyExitReport(report, envBase(rec.env));
    // a resting 觸價後限價 (ROD) settles by its reports / 對帳, not the IOC check
    if (!odd && !resting) scheduleIocCheck(rec.id, orderId);
    if (t.bracketPlan) {
        try { entryPlaced?.(t, trade); } catch (e) {
            notify({ kind: 'err', title: '括號單保護未登記', body: `${t.code} 進場單已送出；${e instanceof Error ? e.message : String(e)}。請到委託／持倉確認後自行處理出場` });
        }
    }
    if (getConditionalSettings().notify) notify({ kind: 'ok', title: `${roleWord(t)}${t.time ? '已送出' : '觸發'}`,
        body: `${t.code} ${t.time ? '時間到' : `@${lastPrice}`} → ${exitStyleLabel(t)}${t.action === 'Buy' ? '買' : '賣'} ${qtyText(t, rec.quantity)}${creditNote(t)}（${orderStatusWithNumber(trade)}）` });
}

/** 拆單的各筆記在同一張出場單上：送出前、被接受後各記一次。 */
function splitHooks(rec: () => ExitRecord | undefined, op: OrderPlan) {
    return {
        onPart: (quantity: number) => { const r = rec(); if (r) updateExit(r.id, e => startExitPart(e, quantity, Date.now())); },
        onPartSent: (trade: Trade) => {
            const r = rec();
            if (!r) return;
            const orderId = trade.order.id;
            updateExit(r.id, e => settleExitPart(e, { orderId }, Date.now()));
            for (const report of recentReportsFor(envBase(r.env), orderId)) applyExitReport(report, envBase(r.env));
            if (!(op.price !== null && op.orderType === 'ROD')) scheduleIocCheck(r.id, orderId);
        },
        quiet: true,
    };
}

function splitSent(t: TriggerOrder, rec: ExitRecord, split: SplitOutcome, lastPrice: number) {
    const why = splitStoppedText(split, secretMoney);
    const orderId = unknownOrderId(split.unknownError);
    const sent = sentOrderOf(split.unknownError);
    updateExit(rec.id, e => ({ ...endExitParts(settleExitPart(e, split.unknown > 0 ? { unknown: orderId } : 'not-sent', Date.now()), Date.now(), why ?? undefined),
        ...(sent ? { sent } : {}) }));
    if (why) {
        notify({ kind: 'err', title: `${roleWord(t)}只送出部分`, body: `${t.code} ${why}${t.role === 'entry' ? '' : '。沒有平掉的部位沒有保護，請自行處理'}` });
        if (split.unknown > 0) { reconcileAfterUnknownOutcome(); settleLater(rec, orderId, sent); }
        return;
    }
    if (getConditionalSettings().notify) notify({ kind: 'ok', title: `${roleWord(t)}${t.time ? '已送出' : '觸發'}`,
        body: `${t.code} ${t.time ? '時間到' : `@${lastPrice}`} → ${exitStyleLabel(t)}${t.action === 'Buy' ? '買' : '賣'} ${qtyText(t, rec.quantity)}（拆成 ${split.parts} 筆，都已送出）` });
}

function exitUnknown(t: TriggerOrder, rec: ExitRecord, message: string, e: unknown) {
    const orderId = unknownOrderId(e);
    const sent = sentOrderOf(e);
    const detail = `送單結果未知：${message}`;
    updateExit(rec.id, x => ({ ...(x.parts ? endExitParts(settleExitPart(x, { unknown: orderId }, Date.now()), Date.now(), detail)
        : { ...x, status: 'unknown' as const, detail, at: Date.now(), ...(orderId ? { orderId } : {}) }), ...(sent ? { sent } : {}) }));
    notify({ kind: 'err', title: `${t.time ? roleWord(t) : '觸價單'}結果未知`,
        body: `${t.code} ${message} — 請至委託／持倉手動對帳；系統不會自動重送${triggers.some(x => x.bracketId && x.ocoLock === rec.id) ? '。停損停利先暫停' : ''}` });
    reconcileAfterUnknownOutcome();
    settleLater(rec, orderId, sent);
}
/** Its reports may have come before the answer; else look it up. */
function settleLater(rec: ExitRecord, orderId: string | undefined, sent: SentOrder | undefined) {
    if (orderId) for (const report of recentReportsFor(envBase(rec.env), orderId)) applyExitReport(report, envBase(rec.env));
    if (orderId || sent) lookUpUnknown(rec.id); // otherwise the user settles it: 我已核對
}

/** Look an unknown send up until it is settled: by its order id, else by what
 * was sent. Its reports settle it too, and the user can at any time. */
export const UNKNOWN_LOOKUP_MS = [2000, 5000, 15_000, 60_000];
function lookUpUnknown(id: string, n = 0) {
    const wait = UNKNOWN_LOOKUP_MS[n];
    if (wait === undefined) return;
    setTimeout(() => {
        const rec = exits.find(e => e.id === id);
        if (!rec || !executing || !(isUnsettled(rec) || rec.status === 'working')) return;
        void (awaitsOrderId(rec) ? findSent(rec) : reconcileExit(rec)).catch(() => false).then(done => { if (!done) lookUpUnknown(id, n + 1); });
    }, wait);
}
/** An unknown send listed as Failed without a reason or a number: the list may
 * not have caught up. It is a refusal only at the last lookup. */
const tooEarly = (rec: ExitRecord, trade: Trade) => isUnsettled(rec) && unknownExitOrder(rec)?.orderId === trade.order.id
    && trade.status.status === 'Failed' && isResultUnknown(trade, true) && !lastLookup(rec);
/** When the unknown answer came (of a split exit: of that order). */
const unknownAt = (rec: ExitRecord) => unknownExitOrder(rec)?.at ?? rec.at;
const lastLookup = (rec: ExitRecord) => Date.now() - unknownAt(rec) >= UNKNOWN_LOOKUP_MS.reduce((a, b) => a + b, 0) - 1000;
const isUnsettled = (e: ExitRecord) => e.status === 'unknown' && !e.acknowledged;
/** … and the answer had no order id (of a split exit: of that order). */
const awaitsOrderId = (e: ExitRecord) => isUnsettled(e) && !unknownExitOrder(e)?.orderId;

/** Order ids this app got as the answer of a send: never someone else's. */
const answered = new Set<string>();
/** The answer had no order id: bind the one listed order that has the same
 * content and came after the send. None, several, or another such send without
 * its answer yet: look again later, at last the user settles it (我已核對).
 * One that ended unfilled frees the other side, and may be the user's own
 * while this send's order is not listed yet: only at the last lookup. */
const ANSWER_LAG_MS = 10_000; // an order placed later than this after the answer is another one
async function findSent({ id, env, account }: ExitRecord): Promise<boolean> {
    const rows = await refreshProtectionTrades(env, account);
    const rec = exits.find(e => e.id === id);
    if (!rec?.sent || !awaitsOrderId(rec) || currentProtectionEnv() !== env || openSendsLike(rec.sent, rows) !== 1) return false;
    const found = ordersLike(rec.sent, rows).filter(t => isExitRow(t, rec) && !answered.has(t.order.id) && !exits.some(e => exitOrderIds(e).includes(t.order.id))
        && (t.status.order_ts ?? 0) * 1000 <= unknownAt(rec) + ANSWER_LAG_MS);
    const row = found[0];
    if (!row || found.length !== 1) return false;
    if ((row.status.cancel_quantity > 0 || ['Cancelled', 'Failed'].includes(row.status.status)) && !lastLookup(rec)) return false;
    const orderId = row.order.id;
    closeSend(rec.sent);
    updateExit(id, x => bindUnknownExit(x, orderId, Date.now()));
    for (const report of recentReportsFor(envBase(env), orderId)) applyExitReport(report, envBase(env));
    return reconcileExit(exits.find(e => e.id === id)!);
}

/** A new order was reported: it may be an unknown send, answered late. Wait
 * for the answer of any other send it could belong to. */
export const LATE_ORDER_MS = 1500;
function lateOrderReported(report: OrderEventReport) {
    if (report.kind !== 'order' || report.opType !== 'New' || report.failed) return;
    for (const rec of exits) {
        if (rec.sent && awaitsOrderId(rec) && report.action === rec.action && report.quantity === rec.sent.quantity)
            setTimeout(() => { if (executing) void findSent(rec).catch(() => undefined); }, LATE_ORDER_MS);
    }
}

/** #263 placeQuickOrder's credit options of a stored trigger (it re-checks
 * them with the ticket's rules before sending). */
const creditOpts = (t: TriggerOrder) => ({
    ...(t.orderCond && t.orderCond !== 'Cash' ? { orderCond: t.orderCond } : {}),
    ...(t.daytradeShort ? { daytradeShort: true } : {}),
});

/** Fired, but nothing was sent: the trigger and the OCO siblings it removed
 * watch again as if it had not fired. */
function putBack(t: TriggerOrder, { rec, siblings, gk }: Reserved) {
    exits = exits.filter(x => x.id !== rec.id);
    sizedOn.delete(rec.id);
    sentAt.delete(rec.id);
    if (gk) delete processedGroups[gk];
    // a 'fill' OCO sibling locked on this (never sent) order watches again
    triggers = triggers.map(x => {
        if (x.ocoLock !== rec.id) return x;
        // the user had 送出 open for a while: a price past by now asks first
        if (t.pending && !x.cross) restoreCheck.set(x.id, 'resume');
        return { ...x, ocoLock: undefined, ...(x.cross ? { awaitingRecross: true } : {}) };
    });
    const back = [t, ...siblings].filter(x => !triggers.some(y => y.id === x.id));
    triggers = [...triggers, ...back];
    ended = ended.filter(e => !back.some(x => x.id === e.id));
    commit();
    if (t.bracketId) emitExit({ ...rec, undone: true });
}

const notStarted = (e: unknown) => !!(e as { mutationNotStarted?: boolean })?.mutationNotStarted;

async function dispatch(t: TriggerOrder, fired: Reserved, lastPrice: number) {
    const { rec } = fired;
    const ctx = await sendContext(t, rec.env);
    if (typeof ctx === 'string') { notSentExit(t, rec, ctx); return; }
    const op = orderPlanFor(t, ctx.contract);
    if (typeof op === 'string') { notSentExit(t, rec, op); return; }
    const over = overLotLimit(t, ctx.contract, op, rec.quantity);
    if (over) { notSentExit(t, rec, over); return; }
    // the condition may have lapsed while the contract was being checked
    if (t.validity && Date.now() >= t.validity.until) { notSentExit(t, rec, '有效期已過，未送出'); return; }
    // #403 a stock exit with nothing left to reduce would open a position:
    // the entry's risk checks apply to it
    const opens = stockExitOpens(t, rec);
    // a chart stop / take only closes: never sent as a new position
    if (opens && t.closeOnly) { notSentExit(t, rec, '觸發時已沒有對應的持股或待回補，圖表停損停利只平倉，未送出'); return; }
    if (opens) updateExit(rec.id, e => ({ ...e, detail: `${e.detail ? `${e.detail}；` : ''}觸發時已無對應的持股或待回補，依進場單套用風控` }));
    try {
        const trade = await placeQuickOrder(ctx.contract, t.action, op.price, rec.quantity, {
            // protective exit — never blocked by kill switch; an entry is a
            // new position: kill switch and loss limits apply
            bypassRisk: t.role !== 'entry' && !opens,
            // #478 the engine already decided: an entry stays an entry for the risk checks
            riskRole: 'entry',
            source: 'auto', // 使用者可能不在場，不彈確認
            account: ctx.account,
            ocType: t.octype,
            orderLot: isOddLot(t.orderLot) ? t.orderLot : undefined,
            // #263 the credit condition it was created with (never the panel's now)
            ...creditOpts(t),
            ...(op.futuresPriceType ? { futuresPriceType: op.futuresPriceType } : {}),
            ...(op.orderType && op.price !== null ? { orderType: op.orderType } : {}),
            ...(t.bracketPlan ? {} : { split: { entry: t.role === 'entry', unchecked: !!t.bracketId, ...splitHooks(() => rec, op) } }),
            beforeSend: part => {
                if (part > 0) return; // 拆單的後面幾筆：已經觸發，不因有效期或出場時間停在一半
                if (t.validity && Date.now() >= t.validity.until) throw new Error('有效期已過，未送出');
                const block = t.time && t.bracketId ? timeExitBlock(t) : null;
                if (block) throw new Error(`${block}，未送出`);
            },
        });
        exitSent(t, rec, trade, lastPrice, op);
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        // the day session closed between the price and the send: not used up
        if (e instanceof FuturesGapError && !t.time) {
            putBack(withHistory(t, '已收盤，沒有送出，繼續盯價', 'warn'), fired);
            notify({ kind: 'warn', title: `${roleWord(t)}繼續盯價`, body: `${t.code} ${message}。開盤後第一筆行情再判斷` });
        } else if (notStarted(e)) notSentExit(t, rec, message);
        else exitUnknown(t, rec, message, e);
    }
}

// ---- user 送出 of a 待確認 trigger (#144) ----

const userSending = new Set<string>();

/** Everything that can refuse — contract, environment, account, the manual
 * order confirmation, kill switch and risk checks — runs BEFORE the trigger
 * fires: meanwhile it stays 待確認 and its OCO siblings stay armed. The
 * firing (OCO, reservation) happens synchronously right before sending, and
 * only if the trigger is still 待確認 then. */
async function userSend(id: string, allowUnpast: boolean, shown?: readonly number[]) {
    try {
        await sendPending(id, allowUnpast, shown);
    } finally {
        userSending.delete(id);
        publishPrices();
    }
}

async function sendPending(id: string, allowUnpast: boolean, shown?: readonly number[]) {
    const first = triggers.find(x => x.id === id);
    if (!first?.pending) return;
    const refused = (reason: string) => {
        const still = triggers.some(x => x.id === id && x.pending);
        notify({ kind: 'err', title: still ? '觸價單未送出（仍待確認）' : '觸價單未送出', body: `${first.code} ${reason}` });
    };
    const gap = futuresGap(gapContract(first), exchangeNow(), CLOCK_SLACK_MS, first.send?.type === 'MKP');
    if (gap) { refused(gap); return; }
    const ctx = await sendContext(first, first.env!);
    if (typeof ctx === 'string') { refused(ctx); return; }
    settleFromView(first);
    const capped = !!(first.bracketId || first.closeOnly) || isCoverExit(first);
    const names = capped ? reservingExits(first).map(exitName).join('、') : '';
    const fresh = capped ? freshExits(first) : [];
    if (fresh.length) { refused(freshText(fresh)); return; }
    const planned = planFor(first, true);
    const unsettled = isCoverExit(first) || first.closeOnly ? unsettledCount(first) : undefined;
    if (planned.quantity <= 0) { refused(`${planned.detail ?? '沒有可送出的數量'}${unsettled ? '；持倉畫面還沒算進剛才的成交，請先更新持倉再送出' : ''}${names ? `；另一張出場委託還沒有結束（${names}），請先到委託核對或刪單` : ''}`); return; }
    const op = orderPlanFor(first, ctx.contract);
    if (typeof op === 'string') { refused(op); return; }
    const force = heldForSplit(first);
    const over = overLotLimit(first, ctx.contract, op, planned.quantity, force);
    if (over) { refused(over); return; }
    // 按下「送出」前列給使用者看的各筆，和現在要送的必須相同
    const how = splitParts(ctx.contract, splitOrderOf(first, op, planned.quantity), force ? { auto: true } : {});
    const parts = 'parts' in how ? how.parts : [];
    if (shown && (shown.length > 1 || parts.length > 1) && String(shown) !== String(parts)) { refused(PLAN_CHANGED); return; }
    // A manual trigger may be an entry: it is a user order (risk checks,
    // manual confirm). Bracket exits stay protective.
    const userOrder = !first.bracketId;
    const box: { fired: (Reserved & { t: TriggerOrder; price: number }) | null } = { fired: null };
    try {
        const trade = await placeQuickOrder(ctx.contract, first.action, op.price, planned.quantity, {
            bypassRisk: !userOrder,
            // #478 an entry trigger stays an entry; a pending exit passes the
            // daily-loss limit only while it closes what is held
            ...(first.role === 'entry' ? { riskRole: 'entry' as const } : {}),
            source: userOrder ? 'manual' : 'auto',
            account: ctx.account,
            ocType: first.octype,
            orderLot: isOddLot(first.orderLot) ? first.orderLot : undefined,
            ...creditOpts(first),
            ...(op.futuresPriceType ? { futuresPriceType: op.futuresPriceType } : {}),
            ...(op.orderType && op.price !== null ? { orderType: op.orderType } : {}),
            confirmLivePriceCode: userOrder ? priceKeyOf(first) : undefined,
            ...(names ? { confirmNote: `另一張出場委託還沒有結束（${names}），若它之後成交，可能平掉超過持倉的數量` } : {}),
            ...(first.bracketPlan ? {} : { split: { force, parts, entry: first.role === 'entry', unchecked: !!first.bracketId, ...splitHooks(() => box.fired?.rec, op) } }),
            beforeSend: part => {
                if (part > 0) return; // 拆單的後面幾筆：第一筆已經觸發
                const cur = triggers.find(x => x.id === id);
                if (!cur?.pending) throw new Error('已不在待確認（OCO 另一邊可能已觸發或已被處理），未送出');
                if (currentProtectionEnv() !== cur.env) throw new Error('伺服器或模擬／正式模式已切換，未送出');
                if (cur.group && processedGroups[groupKey(cur.env, cur.group)]) throw new Error('此 OCO 群組已觸發，未送出');
                if (cur.ocoLock) throw new Error('二擇一另一邊的委託還在處理，未送出');
                if (cur.validity && Date.now() >= cur.validity.until) throw new Error('有效期已過，未送出');
                const price = lastPrices.get(priceKeyOf(cur));
                if (getStreamStatus() !== 'live' || price === undefined) throw new Error('行情中斷，未送出');
                // The manual order dialog can stay open while the price crosses
                // back. An earlier confirmation of a crossed price does not
                // authorize sending after it is no longer crossed.
                if (!isPast(cur, price) && !allowUnpast) {
                    throw new Error(`目前已未穿價（目前價 ${price}），未送出；如仍要送出請再確認`);
                }
                const next = { ...cur, pending: undefined };
                const fresh = capped ? freshExits(next) : [];
                if (fresh.length) throw new Error(freshText(fresh));
                if (planFor(next, true).quantity !== planned.quantity) throw new Error('可送出數量已變動，請重新確認');
                triggers = triggers.map(x => x.id === id ? next : x);
                const r = reserve(next, price, undefined, true);
                if (!r) throw new Error('未送出');
                box.fired = { t: next, ...r, price };
            },
        });
        if (box.fired) exitSent(box.fired.t, box.fired.rec, trade, box.fired.price, op);
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const f = box.fired;
        if (!f) { refused(message); return; } // nothing fired: still 待確認 (if it was)
        if (!notStarted(e)) { exitUnknown(f.t, f.rec, message, e); return; }
        if (f.t.bracketId) { notSentExit(f.t, f.rec, message); return; }
        // refused after firing, nothing sent: back to 待確認; the siblings are
        // re-armed and re-evaluated against the latest price
        putBack({ ...f.t, pending: first.pending }, f);
        notify({ kind: 'err', title: '觸價單未送出（仍待確認）', body: `${f.t.code} ${message}` });
        const latest = lastPrices.get(priceKeyOf(f.t));
        if (latest !== undefined) evaluateFeed(f.t.code, latest, feedOf(f.t));
    }
}

/** Exits are market IOC. Their unfilled remainder may never produce a Cancel
 * report, so the exit order is read from the cache only (refresh:false) at
 * most TWICE: a final status (Cancelled/Failed/Filled) settles it at
 * once; PartFilled settles only when a second, later read shows the same
 * fills/cancels. Otherwise the remainder stays 待確認 for an explicit 對帳.
 * A row missing from the cache changes nothing (never filled/cancelled).
 * Late fills still apply after settling and shrink the unprotected rest. */
export const IOC_CHECK_MS = 3000;
export const IOC_RECHECK_MS = 5000;
// Inactive is not final: the SDK's placeholder before the broker answered (#177)
const FINAL = ['Cancelled', 'Failed', 'Filled'];
const rowSignature = (t: Trade) => `${t.status.status}|${t.status.deal_quantity}|${t.status.cancel_quantity}|${t.status.deals?.length ?? 0}`;
function scheduleIocCheck(id: string, orderId: string, previous?: string) {
    setTimeout(() => {
        const whole = exits.find(e => e.id === id);
        const rec = whole && exitOrders(whole).find(e => e.orderId === orderId);
        if (!rec || rec.status !== 'working' || !rec.orderId || !executing) return;
        if (currentProtectionEnv() !== rec.env) return;
        const query = createAccountQuery();
        void query.read(rec.account.account_type, rec.account, current => fetchTrades(rec.account.account_type, current, { refresh: false })).then(rows => {
            query.assertCurrent();
            const trade = rows.find(t => t.order.id === rec.orderId);
            if (!trade) {
                if (previous === undefined) scheduleIocCheck(id, orderId, ''); // second (last) read
                return;
            }
            const final = FINAL.includes(trade.status.status);
            const stable = trade.status.status === 'PartFilled' && previous === rowSignature(trade);
            applyExitTrade(trade, { settle: final || stable, account: rec.account });
            if (!final && !stable) {
                if (previous === undefined) scheduleIocCheck(id, orderId, rowSignature(trade));
                else updateExit(id, e => e.status === 'working' && exitLotsToSend(e) === 0
                    ? { ...e, detail: '出場剩餘量待確認；請按「對帳」確認實際成交', at: Date.now() } : e);
            }
        }).catch(() => undefined);
    }, previous === undefined ? IOC_CHECK_MS : IOC_RECHECK_MS);
}

function applyExitReport(report: OrderEventReport, base: string) {
    const orderId = report.kind === 'deal' ? report.tradeId : report.id;
    for (const rec of exits.slice()) {
        if (!exitOrderIds(rec).includes(orderId) || !reportEnvMatches(rec.env, base)) continue;
        if (report.kind === 'deal') noteDealt(rec, report);
        else if (isRefusalReport(report)) countedExits.add(countedKey(rec, orderId));
        if (!acceptsFills(rec)) continue;
        // lots taken off by 減量, each report stating its own
        const reduced = recentReportsFor(base, orderId).reduce((s, x) => s + (x.kind === 'order' && x.opType === 'UpdateQty' && !x.failed
            && reportAccountMatches(x, rec.account) !== false ? x.cancelQuantity : 0), 0);
        const changed = updateExit(rec.id, e => {
            const now = Date.now();
            if (report.kind === 'order') {
                if (report.opType === 'New' && !report.failed && isUnsettled(e) && reportAccountMatches(report, e.account) !== false)
                    e = unknownExitStands(e, orderId, now);
                return updateExitOrder(e, orderId, now, x => endReducedExit(applyExitOrderReport(x, report, e.account, now), reduced, now));
            }
            const m = matchDeal(report, orderId, e.account, e.market, e.orderCode, e.action);
            return m.kind === 'fill' ? updateExitOrder(e, orderId, now, x => endReducedExit(applyExitFill(x, m.fill, now), reduced, now)) : e;
        });
        if (changed?.status === 'incomplete' && report.kind === 'order' && !report.failed
            && !exitAccounted(changed) && !ocoReading.has(rec.id)) {
            void reconcileExit(changed).catch(() => undefined);
        }
    }
}

/** Apply a Trade row (explicit refresh:true, or the bounded IOC cache check)
 * to an exit order. Fills always apply, also after the exit ended. With
 * `settle`, a PartFilled IOC row ends the exit too (caller proved it stable). */
export function applyExitTrade(trade: Trade, opts: { settle?: boolean; account?: AccountRef } = {}) {
    if (!main) return;
    for (const rec of exits.slice()) {
        if (!exitOrderIds(rec).includes(trade.order.id) || !acceptsFills(rec)) continue;
        if (opts.account && (rec.env !== currentProtectionEnv() || accountRefKey(opts.account) !== accountRefKey(rec.account))) continue;
        if (!isExitRow(trade, rec) || tooEarly(rec, trade)) continue;
        updateExit(rec.id, before => {
            // an unknown send is listed: it stands
            const unsettled = isUnsettled(before) && unknownExitOrder(before)?.orderId === trade.order.id;
            const whole = unsettled && ACTIVE_ORDER_STATUSES.has(trade.status.status) ? unknownExitStands(before, trade.order.id, Date.now())
                : unsettled && before.parts && FINAL.includes(trade.status.status) ? { ...before, detail: undefined } : before;
            return updateExitOrder(whole, trade.order.id, Date.now(), e => {
            let next = e;
            for (const fill of fillsFromTrade(trade)) next = applyExitFill(next, fill, Date.now());
            const finality = exitRowFinality(next, trade);
            if (finality === 'ended' || finality === 'filled') { countedExits.add(countedKey(rec, trade.order.id)); recheckWaits(); }
            const ended = FINAL.includes(trade.status.status)
                || (opts.settle && trade.status.status === 'PartFilled');
            if ((next.status === 'working' || (unsettled && next.status === 'unknown')) && ended) {
                next = { ...next, status: 'incomplete', at: Date.now(),
                    detail: `出場委託${orderStatusLabel(trade.status.status, trade.order.ordno)}，剩餘 ${next.quantity - next.filled} 待確認；請按「對帳」確認` };
            }
            return next;
            });
        });
    }
}

/** A stop with 移動停損 after one price: the moved trigger, or null when
 * nothing changed. The state (extreme / anchor) is kept even when the stop
 * does not move. */
function trailed(t: TriggerOrder, price: number): TriggerOrder | null {
    const contract = getCachedContract(t.code);
    if (!contract || !t.trail) return null;
    // no move on a guessed tick: wait for the exchange band table
    const rule = (contract as { tick_rule?: string }).tick_rule;
    if (rule && bandTickFor(rule, price) === undefined) return null;
    const long = t.condition === 'below'; // a long position's stop sells below
    // 拉回 %：每次用最高（低）價換成最接近的合法跳動點
    const r = trailStep(long, t.price, t.trail, price, (p, n) => stepPrice(contract, p, n), (p, pct, d) => pctToTicks(contract, p, pct, d));
    if (r.stop === t.price && JSON.stringify(r.state) === JSON.stringify(t.trail)) return null;
    const next: TriggerOrder = { ...t, trail: r.state };
    if (r.stop === t.price) return next;
    // never against the position
    if (long ? r.stop < t.price : r.stop > t.price) return next;
    next.price = r.stop;
    return withHistory(next, `移動停損${long ? '上移' : '下移'}至 ${fmtPrice(r.stop)}${!t.trail.active ? '（已啟動）' : ''}`, 'ok');
}

/** 保本 and other one-way moves of a bracket's stop (main window only):
 * applied only when it is in the position's favour. */
export function tightenBracketStop(env: string, group: string, price: number, why: string): boolean {
    if (!main || !Number.isFinite(price) || price <= 0) return false;
    const stop = triggers.find(t => t.group === group && t.env === env && t.kind === 'stop' && !t.time && t.bracketId);
    if (!stop) return false;
    const long = stop.condition === 'below';
    if (long ? price <= stop.price : price >= stop.price) return false;
    const next = withHistory({ ...stop, price }, `${why}：停損 ${fmtPrice(stop.price)} → ${fmtPrice(price)}`, 'ok');
    triggers = triggers.map(t => t.id === stop.id ? next : t);
    // the new stop may already be crossed: the first tick decides
    restoreCheck.set(stop.id, 'resume');
    commit();
    return true;
}

// #226: a trigger-placed 括號單 entry registers its protection here
type EntryPlaced = (t: TriggerOrder, trade: Trade) => void;
let entryPlaced: EntryPlaced | null = null;
export function onEntryPlaced(handler: EntryPlaced): void {
    entryPlaced = handler;
}

const isPast = (t: Pick<TriggerOrder, 'condition' | 'price'>, price: number) =>
    (t.condition === 'below' && price <= t.price) || (t.condition === 'above' && price >= t.price);

/** `oddLot`: a 盤中零股 trade — evaluates only odd-lot triggers of `code`;
 * a regular-lot trade evaluates everything else (#204). */
export function evaluateTick(code: string, price: number, oddLot = false, quote?: QuoteTime) {
    evaluateFeed(code, price, oddLot ? 'odd' : 'trade', quote);
}

/** #226: one price of one feed (trade, odd-lot trade, best bid / ask).
 * `quote`: what it came with, for its exchange time. */
export function evaluateFeed(code: string, price: number, feed: Feed, quote?: QuoteTime) {
    if (!main || !executing || !Number.isFinite(price) || price <= 0) return;
    expireDue();
    const key = feedKey(code, feed);
    const previous = lastPrices.get(key);
    lastPrices.set(key, price);
    lastPriceAt.set(key, Date.now());
    if (triggers.length === 0) return;
    const env = currentProtectionEnv(); // null → only alerts may fire
    let rearmed = false;
    const held: { t: TriggerOrder; reason: RestoreReason }[] = [];
    for (let t of triggers.slice()) {
        if (t.code !== code || feedOf(t) !== feed || t.suspended || t.pending || t.paused || t.ocoLock || t.time) continue;
        if (t.kind !== 'alert' && t.env !== env) continue;
        if (heldByGap(t, quote)) continue;
        const past = isPast(t, price);
        if (t.awaitingRecross) {
            // kept after 待確認: seeing the non-trigger side arms it again
            if (!past) {
                triggers = triggers.map(x => x.id === t.id ? withHistory({ ...x, awaitingRecross: undefined }, '價格回到另一側，恢復盯價', 'ok') : x);
                rearmed = true;
            }
            continue;
        }
        const reason = restoreCheck.get(t.id);
        // touched before the reload or gap, while it waited for the position
        if (reason && t.history?.at(-1)?.text === POSITION_WAIT_TEXT) {
            restoreCheck.delete(t.id);
            flatWaits.delete(t.id);
            holdPending([{ t, reason, text: EXIT_HOLD_TEXT.touched }], past ? price : t.price);
            continue;
        }
        if (reason && restoreCheck.delete(t.id) && past && t.kind !== 'alert') {
            held.push({ t, reason });
            continue;
        }
        if (!past) {
            // away from its price with nothing left to wait for: the next touch is a first one
            const waited = exitWaits.get(t.id);
            if (waited && !reservingExits(t).length && !uncertainExits(waited).length) exitWaits.delete(t.id);
            if (!exitWaits.has(t.id) && t.history?.at(-1)?.text === EXIT_WAIT_TEXT) {
                t = withHistory(t, '不需再等其他出場委託，繼續盯價', 'ok');
                triggers = triggers.map(x => x.id === t.id ? t : x);
                rearmed = true;
            }
            // 移動停損: only after the existing stop was checked; then the new
            // stop is checked against the same price (at most one send)
            const moved = t.trail ? trailed(t, price) : null;
            if (!moved) continue;
            triggers = triggers.map(x => x.id === t.id ? moved : x);
            rearmed = true;
            if (!isPast(moved, price)) continue;
            fire(moved, price);
            continue;
        }
        // an earlier trigger on this tick may have removed it (OCO)
        if (!triggers.some(x => x.id === t.id)) continue;
        fire(t, price);
    }
    // an OCO sibling fired on this same tick may have removed a held one
    const stillHeld = held.filter(h => triggers.some(x => x.id === h.t.id));
    if (stillHeld.length) holdPending(stillHeld, price);
    else if (rearmed) commit();
    else if (previous !== price && triggers.some(t => t.pending && priceKeyOf(t) === key)) schedulePricePublish();
}

// ---- restore confirmation (#144) ----

// Protection "can evaluate" while this window executes, the stream is live
// and the server mode is known. Resuming is a restore (first tick decides)
// when it is the first time since start, the environment differs from the
// one last evaluated, protection could not evaluate for more than
// LONG_DISCONNECT_MS in a row, or the stream was silent (no tick nor
// heartbeat) for more than SILENT_STALL_MS. While evaluating, a silence over
// SILENT_STALL_MS (stall or sleep with the status still live) is one too.
let evaluating = false;
let startRestore = true;
let lastEvalEnv: string | null = null;
let notEvaluatingSince: number | null = null;
let lastActivityAt: number | null = null;
let lastResumeWasRestore = false;

/** Idempotent state update; any caller (engine or bracket listeners, in any
 * order) sees the same resume decision. Returns whether it can evaluate. */
function refreshEvaluation(): boolean {
    if (!executing) return false;
    const now = Date.now();
    const env = getStreamStatus() === 'live' ? currentProtectionEnv() : null;
    if (!env) {
        if (evaluating) { evaluating = false; notEvaluatingSince = now; dropPrices(); }
        return false;
    }
    if (evaluating && env === lastEvalEnv) return true;
    const reason: RestoreReason | null = startRestore ? 'restart' : env !== lastEvalEnv ? 'env'
        : (notEvaluatingSince !== null && now - notEvaluatingSince > LONG_DISCONNECT_MS)
            || (lastActivityAt !== null && now - lastActivityAt > SILENT_STALL_MS) ? 'disconnect' : null;
    const restore = reason !== null;
    if (evaluating) dropPrices(); // switched environment while live
    evaluating = true;
    startRestore = false;
    lastEvalEnv = env;
    notEvaluatingSince = null;
    lastActivityAt = now; // resuming counts as activity
    lastResumeWasRestore = restore;
    if (reason) { lastRestoreReason = reason; markRestore(reason, env); }
    return true;
}

/** Bracket exits armed now are restore-checked: before protection resumes
 * after a start / environment switch / long gap, or during a silent stall. */
export function restoreWindowOpen(): boolean {
    const now = Date.now();
    if (refreshEvaluation()) return lastActivityAt !== null && now - lastActivityAt > SILENT_STALL_MS;
    return startRestore || (notEvaluatingSince !== null && now - notEvaluatingSince > LONG_DISCONNECT_MS);
}

/** Whether the latest resume of protection was a restore (latched). Bracket
 * lookups / replays started when protection resumes use it. */
export function resumeWasRestore(): boolean {
    return refreshEvaluation() ? lastResumeWasRestore : restoreWindowOpen();
}

/** Stream activity (any tick incl. 試撮, heartbeat). Runs before the tick is
 * evaluated, so after a silent stall this tick is the first one. */
function noteActivity() {
    if (!refreshEvaluation()) return;
    const now = Date.now();
    if (lastActivityAt !== null && now - lastActivityAt > SILENT_STALL_MS) {
        lastRestoreReason = 'disconnect';
        markRestore('disconnect', lastEvalEnv ?? undefined);
        lastResumeWasRestore = true;
    }
    lastActivityAt = now;
}

function pendingPrices(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of triggers) {
        const key = priceKeyOf(t);
        const p = t.pending ? lastPrices.get(key) : undefined;
        if (p !== undefined) out[key] = p;
    }
    return out;
}

function pendingPlans(): Record<string, SendPlan> {
    const out: Record<string, SendPlan> = {};
    for (const t of triggers) {
        const plan = pendingSendPlan(t);
        if (plan) out[t.id] = plan;
    }
    return out;
}

function publishPrices() {
    if (!executing) return;
    snapshot = { ...snapshot, prices: pendingPrices(), sending: [...userSending], plans: pendingPlans() };
    listeners.forEach(l => l());
    bus.publish();
}

// Prices of 待確認 codes reach mirrors at most once a second.
let priceTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePricePublish() {
    if (priceTimer) return;
    priceTimer = setTimeout(() => {
        priceTimer = null;
        publishPrices();
    }, 1000);
}

/** Stream down or environment change: earlier prices no longer prove what
 * the market is now; 送出 waits for a fresh tick. */
function dropPrices() {
    if (lastPrices.size === 0) return;
    lastPrices.clear();
    lastPriceAt.clear();
    publishPrices();
}

const fmtDiff = (d: number) => `${d > 0 ? '+' : ''}${Number(d.toFixed(4))}`;

/** One line for notices and the 待確認 list; the account follows privacy mode. */
export function describePending(t: TriggerOrder, price: number | undefined, priv: boolean): string {
    const acct = t.account ? `${t.account.account_type === 'F' ? '[期]' : '[證]'}${maskAccountId(t.account.account_id, priv)} ` : '';
    const now = price === undefined ? '目前價未知' : `目前 ${price}（差 ${fmtDiff(price - t.price)}）`;
    return `${t.code} ${acct}${roleWord(t)} ${exitStyleLabel(t)}${t.action === 'Buy' ? '買' : '賣'} ${qtyText(t)}${creditNote(t)}`
        + ` 觸價 ${t.condition === 'below' ? '≤' : '≥'} ${t.price} · ${now}`;
}

function pendingName(t: TriggerOrder): string {
    return contractLabel(t.code, getCachedContract(t.code));
}

/** `text`: why, when it is not the restore itself (a stop that waited). */
function holdPending(held: { t: TriggerOrder; reason: RestoreReason; text?: string; orders?: string }[], price: number) {
    const at = Date.now();
    const why = new Map(held.map(h => [h.t.id, h]));
    triggers = triggers.map(t => why.has(t.id)
        ? withHistory({ ...t, pending: { price, at, reason: why.get(t.id)!.reason } }, `${why.get(t.id)!.text ?? RESTORE_REASON_TEXT[why.get(t.id)!.reason]}，未自動送出`, 'err', at)
        : t);
    commit();
    for (const { t, text, orders } of held) {
        notify({ kind: 'err', title: '觸價單待確認（未自動送出）',
            body: `${pendingName(t)}　${pendingKindLabel(t)}・${exitStyleLabel(t)}${actionLabel(t)}${creditNote(t)}。`
                + `價格已${conditionLabel(t)}（偵測時 ${fmtPrice(price)}）${text ? `；${text}` : ''}${orders ? `（${orders}）` : ''}，沒有自動送單，請${text ? '核對委託與持倉後，' : ''}到畫面下方的待確認面板處理。` });
    }
}

/** Every order-sending trigger of `env` (all envs when omitted) decides on
 * its next tick whether it is 待確認. */
function markRestore(reason: RestoreReason, env?: string) {
    // a crossing trigger is never held: it needs a fresh crossing after a gap
    triggers = triggers.map(t => t.cross && !t.awaitingRecross && !t.pending && (env === undefined || t.env === env)
        ? { ...t, awaitingRecross: true } : t);
    for (const t of triggers) {
        if (t.kind === 'alert' || t.suspended || t.pending || t.awaitingRecross || t.paused || t.time) continue;
        if (env === undefined || t.env === env) restoreCheck.set(t.id, reason);
    }
}

function resolvePending(id: string, choice: PendingChoice, allowUnpast = false, shown?: readonly number[]): unknown {
    const t = triggers.find(x => x.id === id);
    if (!t?.pending) throw new Error('此觸價單已不在待確認狀態');
    if (choice === 'keep') {
        triggers = triggers.map(x => x.id === id ? withHistory({ ...x, pending: undefined, awaitingRecross: true }, '保留，等價格回到另一側再次穿過') : x);
        commit();
        notify({ kind: 'info', title: '觸價單保留', body: `${pendingName(t)} ${pendingKindLabel(t)}：價格回到觸發價另一側、再次穿過時才會觸發` });
        return true;
    }
    if (choice === 'cancel') {
        // Same rule as remove: a bracket's pair belongs to its plan.
        if (t.bracketId) throw new Error('括號單保護請在下單面板的括號單狀態中移除追蹤');
        triggers = triggers.filter(x => x.id !== id);
        recordEnded(t, 'cancelled', '待確認時取消，沒有送單');
        commit();
        notify({ kind: 'info', title: '觸價單已取消', body: `${pendingName(t)} ${pendingKindLabel(t)} 已刪除，沒有送單` });
        return true;
    }
    if (choice !== 'send') throw new Error('未知選項');
    if (t.validity && Date.now() >= t.validity.until) throw new Error('有效期已過，未送出');
    if (currentProtectionEnv() !== t.env) throw new Error('伺服器或模擬／正式模式與建立時不同，未送出');
    const account = t.account && getAccountState().accounts.find(a => canTrade(a) && a.account_type === t.account!.account_type
        && a.broker_id === t.account!.broker_id && a.account_id === t.account!.account_id);
    if (!account) throw new Error('建立時的帳戶已不可用，未送出');
    const latest = lastPrices.get(priceKeyOf(t));
    if (getStreamStatus() !== 'live' || latest === undefined) throw new Error('行情未連線或連線後尚未收到新成交價，未送出');
    if (!isPast(t, latest) && !allowUnpast) throw new Error(`目前已未穿價（目前價 ${latest}），未送出；如仍要送出請再確認`);
    if (userSending.has(id)) throw new Error('送出處理中');
    userSending.add(id);
    publishPrices(); // mirrors show 送出處理中
    void userSend(id, allowUnpast, shown); // OCO siblings, reservation and unknown-outcome rules apply as usual
    return true;
}

// Main window keeps the tick feed of every active trigger subscribed; closing
// the viewing panel must not silently stop protection. A failed contract
// lookup is retried (stream live / server info change / backoff) and the
// code is reported as missing its feed meanwhile.
const quoteHolds = new Map<string, { release?: () => void }>();
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 5000;
function syncQuotes() {
    if (!main || !executing) return;
    const env = currentProtectionEnv();
    const base = getApiBase();
    // one hold per price feed: 整股 Tick, and 盤中零股 Tick for odd-lot triggers
    const feeds = new Map<string, { code: string; feed: Feed }>();
    for (const t of triggers) {
        if (t.suspended || !(t.kind === 'alert' || t.env === env || (!env && t.env?.startsWith(`${base}|`)))) continue;
        feeds.set(priceKeyOf(t), { code: t.code, feed: feedOf(t) });
    }
    const codes = new Set([...feeds.values()].map(f => f.code));
    for (const [key, hold] of quoteHolds) {
        if (!feeds.has(key)) { hold.release?.(); quoteHolds.delete(key); }
    }
    let changed = false;
    for (const code of [...feedMissing]) if (!codes.has(code)) { feedMissing.delete(code); changed = true; }
    for (const [key, { code, feed }] of feeds) {
        if (quoteHolds.has(key)) continue;
        const hold: { release?: () => void } = {};
        quoteHolds.set(key, hold);
        void ensureContract(code).then(contract => {
            if (quoteHolds.get(key) !== hold) return;
            hold.release = feed === 'odd' ? retainQuote(contract, 'Tick', { oddLot: true })
                : feed === 'bid' || feed === 'ask' ? retainQuote(contract, 'BidAsk') : retainQuote(contract, 'Tick');
            retryDelay = 5000;
            if (feedMissing.delete(code)) publishFeed();
        }).catch(() => {
            if (quoteHolds.get(key) !== hold) return;
            quoteHolds.delete(key);
            if (!feedMissing.has(code)) {
                feedMissing.add(code);
                publishFeed();
                notify({ kind: 'err', title: '觸價單行情未訂閱', body: `${code} 商品資料取得失敗，保護單暫時收不到成交價；將自動重試` });
            }
            if (!retryTimer) {
                retryTimer = setTimeout(() => { retryTimer = null; syncQuotes(); }, retryDelay);
                retryDelay = Math.min(retryDelay * 2, 60000);
            }
        });
    }
    if (changed) publishFeed();
}

function publishFeed() {
    snapshot = { ...snapshot, feedMissing: [...feedMissing], executing };
    listeners.forEach(l => l());
    bus.publish();
}

export function useTriggerFeed(): { feedMissing: string[]; executing: boolean } {
    return useSyncExternalStore(subscribe, () => snapshot);
}

export const EXECUTOR_LOCK = 'sj-protection-executor';
/** Protection unable to evaluate (stream not live or server mode unknown)
 * for longer than this in a row is treated as a restart (#144). */
export const LONG_DISCONNECT_MS = 60_000;
/** No tick nor heartbeat for this long (three heartbeat periods) while
 * nominally live — a silent stall or sleep — is treated as a restart too. */
export const SILENT_STALL_MS = 90_000;
let engineStarted = false;
export function startTriggerEngine() {
    if (engineStarted || !main) return;
    engineStarted = true;
    const claim = claimExecutor(EXECUTOR_LOCK);
    void claim.settled.then(() => {
        if (isExecutor()) return;
        decideRole(); // standby: act as a mirror until the executor leaves
        bus.hello();
        notify({ kind: 'info', title: '觸價單由其他主視窗執行', body: '另一個主視窗／分頁正在執行停損停利；此頁僅顯示，對方關閉後自動接手' });
    });
    void claim.acquired.then(becomeExecutor);
}

let executorSince = Number.POSITIVE_INFINITY;
function becomeExecutor() {
    executorSince = Date.now();
    loadExecutorState();
    executing = true;
    decideRole();
    // 'fill' OCO legs locked before a reload: settle them again (an exit that
    // no longer exists sent nothing: the leg watches again, first tick decides)
    triggers = triggers.map(t => {
        if (!t.ocoLock || exits.some(e => e.id === t.ocoLock)) return t;
        restoreCheck.set(t.id, 'resume');
        return { ...t, ocoLock: undefined };
    });
    for (const rec of exits) if (triggers.some(t => t.ocoLock === rec.id)) setTimeout(() => settleOco(rec), 0);
    const suspended = triggers.filter(t => t.suspended === LEGACY_SUSPENDED).length;
    if (suspended) {
        notify({ kind: 'err', title: '舊版觸價單已暫停',
            body: `${suspended} 筆停損／停利未綁定帳戶，不會自動送單；請在圖表刪除後重新設定` });
    }
    onAnyTick(tick => {
        noteActivity();
        if (!tick.simtrade) evaluateTick(tick.code, Number(tick.close), false, tick);
    });
    onOddLotTick(tick => {
        noteActivity();
        if (!tick.simtrade) evaluateTick(tick.code, Number(tick.close), true, tick);
    });
    // #226 對手價 triggers: best bid / ask (a missing or zero side is skipped)
    onAnyBidAsk(ba => {
        if (ba.intraday_odd) return;
        noteActivity(); // a stall / sleep is noticed before this update is evaluated
        if (ba.simtrade) return;
        if (!triggers.some(t => t.code === ba.code && (feedOf(t) === 'bid' || feedOf(t) === 'ask'))) return;
        const bid = Number(ba.bid_price?.[0]);
        const ask = Number(ba.ask_price?.[0]);
        if (bid > 0) evaluateFeed(ba.code, bid, 'bid', ba);
        if (ask > 0) evaluateFeed(ba.code, ask, 'ask', ba);
    });
    setInterval(() => { if (expireDue()) commit(); }, EXPIRY_CHECK_MS);
    setInterval(() => checkTimed(), TIME_CHECK_MS);
    onStreamEvent('heartbeat', () => noteActivity());
    onTrackedReport((report, _info, base) => { noteOpened(report, base); applyExitReport(report, base); lateOrderReported(report); });
    onTradeResponse(({ trade }) => { if (trade.order?.id) answered.add(trade.order.id); });
    markRestore('restart');
    let prevEnv = currentProtectionEnv();
    onProtectionEnvChange(() => {
        const env = currentProtectionEnv();
        if (env !== prevEnv) { prevEnv = env; dropPrices(); }
        refreshEvaluation();
        syncQuotes();
    });
    watchProtectionEnv(); // stream down → mode forgotten → no dispatch until fresh /info
    let wasLive = getStreamStatus() === 'live';
    subscribeStatusStore(() => {
        const live = getStreamStatus() === 'live';
        if (!live) { dropPrices(); sizedOn.clear(); }
        refreshEvaluation();
        if (live) syncQuotes();
        if (live !== wasLive) {
            wasLive = live;
            const env = currentProtectionEnv();
            const watched = new Set(triggers.filter(t => !t.paused && !t.suspended && (t.kind === 'alert' || !env || t.env === env)).map(t => t.id));
            if (noteHistory(watched, live ? '重新連線，恢復盯價' : '連線中斷，暫停盯價', live ? 'ok' : 'warn')) commit();
        }
    });
    refreshEvaluation();
    void refreshProtectionEnv();
    commit();
    subscribeBackground(recordBackgroundEnded);
    recordBackgroundEnded();
    for (const l of executorListeners) l();
}

const executorListeners = new Set<() => void>();
/** Runs once this window becomes the protection executor (main window only). */
export function onBecomeExecutor(listener: () => void): void {
    if (executing) listener();
    else executorListeners.add(listener);
}
