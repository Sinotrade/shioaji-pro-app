import type { PositionRead } from './position-gone';
import { canTrade } from './account-tradable';
import { createAccountQuery } from './account-query';
import { getServerModeVersion, knownServerInfo, subscribeServerInfo } from './server-info-store';
import { onTradeMutation } from './trade-mutations';
import { useEffect, useSyncExternalStore } from 'react';
import { getAccountState, refreshAccounts, subscribeAccounts, useAccounts } from './account-store';
import { ensureContract, getCachedContract } from './contracts-cache';
import { getApiBase } from './runtime';
import { currentProtectionEnv } from './protection-env';
import { listingStartedAt, noteOrderChange, refreshProtectionTrades, staleListing } from './bracket-reports';
import { subscribeTradeReports } from './boot';
import { serverReadsReady, subscribeServerIdentity } from './server-identity';
import { retainQuote } from './quote-ownership';
import { onTradeResponse } from './trade-observations';
import { fetchAccountBalance, fetchMargin, fetchPositions, fetchTradeCacheHealth, fetchTrades } from './shioaji';
import { ensureStream, getStreamStatus, isStreamOwner, onAnyTick, onOrderEvent, subscribeStatusStore } from './stream';
import { markPosition, positionFill, reportBody, type PositionFill } from './portfolio-projection';
import { PositionJournal } from './position-replay';
import { projectOrderReport, projectTradeDeal } from './order-projection';
import { noteOrderReport } from './order-trace';
import { onOrderCodeHintsChanged, orderCodeHint } from './order-code-hints';
import { adoptLedgerSnapshot, LEDGER_TRUST_MS, ledgerDealInRows, noteLedgerDeal, resetPositionLedger } from './position-ledger';
import { noteExchangeTime, noteListedStockDeals, noteStockDeal, noteStockRead, resetStockHoldings, settleStockRows, stockDealsKnown, stockDealsMissed, stockListWait } from './stock-holdings';
import { listedStockDeals, noteListedDeals, productOf } from './conditional/position-reads';
import { isResultUnknown } from './order-refusal';
import { stockOrderRequestPending } from './stock-order-conditions';
import { parseEventId, reportLedger } from './report-ledger';
import { remainingWorkingOrderQuantity } from './working-order-quantity';
import { hasOrderNo, unbookedKind } from './order-status-label';
import { takeMutationIntent, type MutationIntent } from './mutation-intent';
import { settleQtyChange, settleQtyChangesByUpdate } from './qty-change-guard';
import { cancelledByQuantity, findOrderRow, readMark } from './cancel-verification';
import { getTradingMirrorFresh, invalidateTradingMirror, markTradingMirrorSnapshot } from './trading-mirror-lease';
import { bookNo, isDealOf, isSharedOrder, isUnidentified, orderRowId } from './shared-order';
import { isOperationReportOf } from './order-op-report'; // 每個視窗都要在送出刪改之前開始記被拒絕的回報
import { isExchangeReturn, isFuturesReservation, type DealReport, type OrderEventReport, type OrderReport } from './order-report';
import type { Account, AccountBalance, AccountedPosition, AccountFunds, Margin } from './types/portfolio';
import type { AccountedTrade, Deal, Trade, TradeCacheHealth } from './types/order';
import { markStage } from './startup-timing';
import { classifyAccountQueryError } from './trading-limits-error';
import { isNoTradePermissionError, NO_TRADE_PERMISSION, noAccountPermissionText } from './trade-permission';
import { isPaperReportError, isPaperSessionInvalidError, onPaperReportStatus, PAPER_REPORT_DOWN_TEXT, PAPER_REPORT_RETRYING, paperReportStatusText } from './paper-report-subscription';

// Startup timing (#142): each accounting read of the initial refresh is
// marked with its own duration, so a slow `positions-loaded` shows whether
// the broker/sidecar was slow or the page was. No-op without an active run;
// accounts are named by type and order only (S1, F1), never by id.
// A read dropped only because the first known mode arrived meanwhile is
// reread at once (#287): it is marked `superseded`, never `failed`.
async function timedRead<T>(label: string, read: () => Promise<T>, superseded?: () => boolean): Promise<T> {
    const start = Date.now();
    let ok = false;
    try {
        const value = await read();
        ok = true;
        return value;
    } finally {
        markStage('account-read', `${label} ${Date.now() - start}ms${ok ? '' : superseded?.() ? ' superseded' : ' failed'}`);
    }
}
function accountLabel(account: Account, accounts: Account[]): string {
    const sameType = accounts.filter(a => a.account_type === account.account_type);
    return `${account.account_type}${sameType.indexOf(account) + 1}`;
}

export type TradingQueryScope = 'positions' | 'orders' | 'account';

/** Why a tab needs reconciliation (待對帳). Each reason has one cause and is
 *  cleared only by an action that actually resolves that cause. */
export type ReconcileReason =
    | 'metadata-missing' // report arrived before the order/contract it needs
    | 'unknown-fill' // fill cannot be attributed or applied to a holding
    | 'disconnect' // SSE dropped; reports may have been missed meanwhile
    | 'snapshot-boundary' // reports raced a snapshot that has no watermark
    | 'sequence-gap' // event_id sequence skipped (App ledger or server cache)
    | 'pending-report' // report not yet correlatable to a known order
    | 'projection-failed' // report contradicts / cannot apply to the order
    | 'untrackable-event' // event_id unsupported here or untracked by server
    | 'not-subscribed' // trade report subscription failed or was lost
    | 'mutation-outcome' // cancel/change HTTP result not confirmed by reports
    | 'query-failed' // the last read of this tab failed; data retained
    | 'overflow' // too many reports during a read to replay safely
    | 'cost-estimate'; // a close split an aggregate snapshot row: FIFO cost unknown

export const RECONCILE_REASON_LABELS: Record<ReconcileReason, string> = {
    'metadata-missing': '資料暫缺',
    'unknown-fill': '未知成交',
    disconnect: '串流中斷',
    'snapshot-boundary': '快照邊界',
    'sequence-gap': '回報跳號',
    'pending-report': '待關聯回報',
    'projection-failed': '投影失敗',
    'untrackable-event': '回報無法追蹤',
    'not-subscribed': '回報未訂閱',
    'mutation-outcome': '改刪待確認',
    'query-failed': '查詢失敗',
    overflow: '回報過多',
    'cost-estimate': '成本估算',
};

export interface TradingQueryStatus {
    updatedAt: number | null;
    needsReconcile: boolean;
    error: string | null;
    /** Distinct open reasons, oldest first. */
    reasons: ReconcileReason[];
    /** The last read's failures were all the broker's transient/unavailable
     *  answers (TKAP01 6044, 503, AS400 down): UI shows a grey hint with the
     *  raw text as tooltip instead of a red error. null/absent otherwise. */
    failure?: QueryFailure | null;
}
export interface QueryFailure {
    /** 'permission'：HTTP 403，金鑰沒有權限（重試不會好） */
    kind: 'temporary' | 'unavailable' | 'permission';
    /** Raw broker messages, joined for the tooltip. */
    raw: string;
}
// 一次查詢中某 scope 的失敗全是暫時性／未開放才回分類結果；夾一筆真錯誤就是 null
type FailureKind = QueryFailure['kind'] | null;
function summarizeFailures(raws: { raw: string; kind: FailureKind }[]): QueryFailure | null {
    if (!raws.length || raws.some(r => !r.kind)) return null;
    if (raws.some(r => r.kind === 'permission')) {
        return { kind: 'permission', raw: [...new Set(raws.filter(r => r.kind === 'permission').map(r => r.raw))].join('；') };
    }
    return { kind: raws.every(r => r.kind === 'unavailable') ? 'unavailable' : 'temporary',
        raw: [...new Set(raws.map(r => r.raw))].join('；') };
}
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
// 持倉、期貨保證金經券商 TKAP01 損益後台／r6：夜間偶發 503、6044（裸 500）、AS400 未連線
function classifiedQueryProblem(what: string, raw: string): { kind: FailureKind; text: string | null } {
    // 403：金鑰沒有權限，模擬／正式都一樣
    if (isNoTradePermissionError(raw)) return { kind: 'permission', text: noAccountPermissionText(what) };
    // 模擬環境不走券商後台：錯誤照舊，不分類
    if (knownServerInfo()?.simulation === true) return { kind: null, text: null };
    const classified = classifyAccountQueryError(raw);
    if (!classified) return { kind: null, text: null };
    // 'window'（明寫服務時段）對持倉／保證金也只是暫時查不到
    const kind = classified === 'unavailable' ? 'unavailable' : 'temporary';
    return { kind, text: kind === 'unavailable' ? `券商${what}服務目前未開放` : `券商${what}暫時查不到資料，稍後再試` };
}
// 回報訂閱失敗的狀態文字：403（金鑰沒有交易權限）重試不會好，不叫使用者重試
// 回報訂閱失敗共用一個 cause：較新的失敗原因取代舊的，不同時列出「重試」與「未接上」
const SUBSCRIBE_CAUSE = 'subscribe_trade';
// 模擬回報訂閱（#507）：503 背景自動重試中寫「正在重試」；401 或重試用完寫「未接上」，都不叫使用者手動重試
const subscribeFailureText = (e: unknown) => isNoTradePermissionError(e)
    ? `${NO_TRADE_PERMISSION}，無法訂閱委託回報`
    : isPaperSubscribeError(e) ? paperReportStatusText() ?? (isPaperSessionInvalidError(e) ? PAPER_REPORT_DOWN_TEXT : SUBSCRIBE_RETRY_HINT)
    : SUBSCRIBE_RETRY_HINT;
const SUBSCRIBE_RETRY_HINT = '委託回報訂閱失敗；請使用更新圖示重試';
/** paper 專屬的狀態文字不用在正式環境（模式未知仍可能是模擬） */
const isPaperSubscribeError = (e: unknown) => knownServerInfo()?.simulation !== false && isPaperReportError(e);
const PAPER_REPORT_RECOVERED = '回報訂閱已恢復，正在重新對帳';
const PAPER_TEXTS = new Set([PAPER_REPORT_RETRYING, PAPER_REPORT_DOWN_TEXT, PAPER_REPORT_RECOVERED]);
const queryScopes: TradingQueryScope[] = ['positions', 'orders', 'account'];
const emptyQuery = (): TradingQueryStatus => ({ updatedAt: null, needsReconcile: false, error: null, reasons: [] });
export interface TradingState {
    queries: Record<TradingQueryScope, TradingQueryStatus>;
    positions: AccountedPosition[];
    /** 各帳號這一輪持倉查詢的結果。整批部分失敗時，空陣列不足以判斷單一帳號是否查詢成功。
     *  只跟著查詢本身的 publish 送出，不另外通知。 */
    positionStatusByAccount?: Record<string, 'loading' | 'ready' | 'error'>;
    /** Issues scoped to a book, including books with no last known row. */
    positionIssues: PositionIssue[];
    trades: AccountedTrade[];
    /** Environment of the last complete authoritative orders snapshot.
     * Absent/null means retained rows must not be shown as current fills. */
    ordersSnapshotEnv?: string | null;
    funds?: AccountFunds[];
    balance?: AccountBalance;
    margin?: Margin;
    balanceAccount?: string;
    marginAccount?: string;
    updatedAt: number | null;
    loading: boolean;
    needsReconcile: boolean;
    error: string | null;
}
export interface PositionIssue {
    account?: Account;
    subaccount?: string;
    code: string;
    condition?: string;
    reason: ReconcileReason;
    message: string;
    reportKey: string;
    cause: string;
}
let state: TradingState = { queries: { positions: emptyQuery(), orders: emptyQuery(), account: emptyQuery() }, positions: [], positionIssues: [], trades: [], ordersSnapshotEnv: null, updatedAt: null, loading: false, needsReconcile: false, error: null };
const listeners = new Set<() => void>();
const isMirror = typeof location !== 'undefined' && new URLSearchParams(location.search).has('popout');
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`sj-trading-state:${getApiBase()}`) : null;

// ---- reconciliation reasons ----
// One reason can have several independent causes (e.g. an App-side unknown
// report and a server-reported PendingReport, or one unconfirmed mutation per
// order). Each cause has a key (default: its message), so resolving one cause
// never clears another.
type OpenReason = Map<string, { at: number; message: string }>; // cause -> raised

const reasonState: Record<TradingQueryScope, Map<ReconcileReason, OpenReason>> = { positions: new Map(), orders: new Map(), account: new Map() };
let reasonClock = 0;
const latest = (entry: OpenReason) => Math.max(...[...entry.values()].map(c => c.at));
function syncQuery(scope: TradingQueryScope, patch: Partial<TradingQueryStatus> = {}) {
    const open = [...reasonState[scope].entries()].sort((a, b) => latest(a[1]) - latest(b[1]));
    const queries = { ...state.queries, [scope]: { ...state.queries[scope], ...patch,
        reasons: open.map(([reason]) => reason),
        needsReconcile: open.length > 0,
        error: [...new Set(open.flatMap(([, entry]) => [...entry.values()].map(c => c.message)))].join('；') || null } };
    state = { ...state, queries,
        needsReconcile: queryScopes.some(key => queries[key].needsReconcile),
        error: [...new Set(queryScopes.map(key => queries[key].error).filter(Boolean))].join('；') || null,
        updatedAt: Math.max(...queryScopes.map(key => queries[key].updatedAt ?? 0)) || null,
    };
}
function raise(scope: TradingQueryScope, reason: ReconcileReason, message: string, cause = message) {
    const entry: OpenReason = reasonState[scope].get(reason) ?? new Map();
    entry.delete(cause); // re-insert so newer causes list last
    entry.set(cause, { at: ++reasonClock, message });
    reasonState[scope].set(reason, entry);
    if (scope === 'positions' && MISSED_DEALS.includes(reason)) { resetPositionLedger(); stockDealsMissed(); }
    syncQuery(scope);
}
/** Deals may be missing or unidentified: they cannot be counted against a snapshot. */
const MISSED_DEALS: readonly ReconcileReason[] = ['disconnect', 'sequence-gap', 'untrackable-event', 'overflow', 'not-subscribed'];
/** Clear causes of `reasons` raised at or before `through`. With `message`,
 *  clear only that cause key (the one the caller just resolved). */
function resolve(scope: TradingQueryScope, reasons: readonly ReconcileReason[], through = Number.POSITIVE_INFINITY, message?: string) {
    let changed = false;
    for (const reason of reasons) {
        const entry = reasonState[scope].get(reason);
        if (!entry) continue;
        for (const [cause, { at: raisedAt }] of [...entry]) {
            // Book-specific causes clear only when that account's position
            // snapshot applied (or its metadata replay resolved the cause).
            if (scope === 'positions' && message === undefined && cause.startsWith('position:')) continue;
            if (raisedAt <= through && (message === undefined || cause === message)) { entry.delete(cause); changed = true; }
        }
        if (entry.size === 0) {
            reasonState[scope].delete(reason);
            // A full resolution also retires the App-side bookkeeping that
            // would otherwise wait forever for a replay that never comes.
            if (message === undefined && reason === 'metadata-missing') (scope === 'orders' ? orderMetaPending : positionMetaPending).clear();
            if (message === undefined && reason === 'pending-report' && scope === 'orders') pendingReportKeys.clear();
        }
    }
    if (changed) syncQuery(scope);
}
// An authoritative read (update_status / position snapshot) rebuilds the tab
// from the broker. A cache-only resync replaces only the order view with the
// sidecar's report projection, so it cannot confirm an unknown mutation.
/** Clear the cost-estimate causes of one account (optionally one code). */
function resolveCostEstimate(account: Account, code?: string) {
    clearPositionProblems(account, code, undefined, ['cost-estimate']);
    const entry = reasonState.positions.get('cost-estimate');
    if (!entry) return;
    const prefix = `cost-estimate:${accountKey(account)}:`;
    for (const cause of [...entry.keys()]) {
        if (code === undefined ? cause.startsWith(prefix) : cause === prefix + code) resolve('positions', ['cost-estimate'], Number.POSITIVE_INFINITY, cause);
    }
}
const AUTHORITATIVE_RESOLVES: Record<TradingQueryScope, readonly ReconcileReason[]> = {
    orders: ['metadata-missing', 'disconnect', 'snapshot-boundary', 'sequence-gap', 'pending-report', 'projection-failed', 'untrackable-event', 'not-subscribed', 'mutation-outcome', 'query-failed', 'overflow'],
    // cost-estimate is not here: it clears only when this account's snapshot
    // is actually applied, or when the flagged holding no longer exists.
    positions: ['metadata-missing', 'unknown-fill', 'disconnect', 'snapshot-boundary', 'sequence-gap', 'pending-report', 'projection-failed', 'untrackable-event', 'not-subscribed', 'mutation-outcome', 'query-failed'],
    account: ['disconnect', 'query-failed'],
};
const CACHE_RESYNC_RESOLVES: readonly ReconcileReason[] = ['metadata-missing', 'disconnect', 'sequence-gap', 'pending-report', 'projection-failed', 'untrackable-event'];
const MSG = {
    orderMeta: '成交回報缺少委託資料，委託狀態待對帳',
    positionOrderMeta: '成交回報缺少委託資料，持倉暫未套用',
    positionContractMeta: '商品資料載入中，成交暫未套用持倉',
    pendingReport: '回報已收到但尚無對應委託；委託快照待手動對帳',
    untrackable: '回報識別格式不支援，無法偵測漏收；請手動對帳',
};

let publishTimer: ReturnType<typeof setTimeout> | null = null;
// Mirrors (popouts) have no report ledger; they borrow the main window's
// cache-continuity verdict for cancel confirmation (cancelCacheTrusted).
let mirroredCacheContinuous = false;
function publish() {
    listeners.forEach(l => l());
    if (!isMirror) channel?.postMessage({ kind: 'state', state, cacheContinuous: tradeCacheContinuous() });
}
function schedulePublish() {
    if (!publishTimer) publishTimer = setTimeout(() => { publishTimer = null; publish(); }, 50);
}
// Subscribe before start(): mirrors return early there, and a newly mounted
// chart must not revive an older snapshot after simulation → production →
// simulation. Existing rows stay available for reconciliation.
let ordersMirrorInvalidatedAt = 0;
function invalidateOrdersSnapshot(markMirrorStale = true) {
    if (isMirror && markMirrorStale) ordersMirrorInvalidatedAt = Math.max(ordersMirrorInvalidatedAt, Date.now());
    if (state.ordersSnapshotEnv != null) {
        state = { ...state, ordersSnapshotEnv: null };
        publish();
    }
}
let ordersModeVersion = getServerModeVersion();
let ordersModeKnown = typeof knownServerInfo()?.simulation === 'boolean';
/** Last confirmed mode per server: a later /info failure does not undo a known switch. */
const confirmedModes = new Map<string, boolean>();
/** Which server and mode each account's position rows were read from. `confirmed` is false
 * when the mode was unknown during the read; `simulation` is then the next mode confirmed. */
const positionRowsFrom = new Map<string, { base: string; simulation?: boolean; confirmed: boolean }>();
/** The same for each account's order rows: set by a full (authoritative) orders read. */
const orderRowsFrom = new Map<string, { base: string; simulation?: boolean }>();
/** True when this server is now confirmed in the other mode than before. */
function confirmMode(): boolean {
    const mode = knownServerInfo()?.simulation;
    if (typeof mode !== 'boolean') return false;
    const base = getApiBase();
    const switched = confirmedModes.has(base) && confirmedModes.get(base) !== mode;
    confirmedModes.set(base, mode);
    // Rows read while the mode was unknown can belong to this mode, never to a later one
    for (const from of [...positionRowsFrom.values(), ...orderRowsFrom.values()]) if (from.base === base) from.simulation ??= mode;
    return switched;
}
/** simulation ↔ production on the same server: holdings, orders and funds of the
 * other mode must not stay on screen (or count as today's P&L) until the new
 * read ends. The tabs go back to not read yet; the mode change itself asks
 * for that read. A reconnect in the same mode never gets here. */
function dropOtherModeAccounts() {
    // reports, baselines and issues of the old mode go first
    ensurePositionEnvironment();
    const gone = new Set([...positionRowsFrom].filter(([, from]) => from.base === getApiBase()
        && from.simulation !== confirmedModes.get(from.base)).map(([key]) => key));
    // reports may have added rows without a read: only an account read in this mode keeps its orders
    const ordersKept = new Set([...orderRowsFrom].filter(([, from]) => from.base === getApiBase()
        && from.simulation === confirmedModes.get(from.base)).map(([key]) => key));
    // the authoritative orders read this App continued from was the other mode's
    ordersBaseline = false; baselineLostMark = readMark();
    state = { ...state,
        trades: state.trades.filter(t => t.account && ordersKept.has(accountKey(t.account))),
        positions: state.positions.filter(p => p.account && !gone.has(accountKey(p.account))),
        positionStatusByAccount: Object.fromEntries(Object.entries(state.positionStatusByAccount ?? {}).filter(([key]) => !gone.has(key))),
        funds: undefined, balance: undefined, margin: undefined, balanceAccount: undefined, marginAccount: undefined };
    syncQuery('positions', { updatedAt: null, failure: null });
    syncQuery('orders', { updatedAt: null, failure: null });
    syncQuery('account', { updatedAt: null, failure: null });
    publish();
}
confirmMode();
// This notification is unknown → known (mode re-learned): an account-scope change in the same round records no invalidation time either
let ordersModeRelearned = false;
const stopOrdersMode = subscribeServerInfo(() => {
    const version = getServerModeVersion();
    const known = typeof knownServerInfo()?.simulation === 'boolean';
    const switched = confirmMode();
    const invalidated = version !== ordersModeVersion || !known;
    ordersModeVersion = version;
    // A popout records the invalidation time only when leaving a known mode (rejecting authoritative reads completed before it).
    // Unknown → known only re-learns the mode: reads the main window completed meanwhile stay valid, or a late local /info
    // would leave the chart pending forever.
    if (invalidated) invalidateOrdersSnapshot(ordersModeKnown);
    if (switched && !isMirror) dropOtherModeAccounts();
    if (known && !ordersModeKnown) {
        ordersModeRelearned = true;
        queueMicrotask(() => { ordersModeRelearned = false; });
    }
    ordersModeKnown = known;
});
// A full read covers only the eligible accounts at that instant. If a
// retained account later becomes eligible, its old rows need a new read.
function tradableAccountScope(accounts = tradableAccounts()) {
    return JSON.stringify([...new Set(accounts.map(accountKey))].sort());
}
let ordersAccountScope = tradableAccountScope();
let ordersAccountsLoaded = getAccountState().loaded;
let ordersAccountsVersion = 0;
const stopOrdersAccounts = subscribeAccounts(() => {
    const next = tradableAccountScope();
    if (next !== ordersAccountScope) {
        ordersAccountScope = next;
        ordersAccountsVersion++;
        // 離開清單的帳號不再有可信的持倉結果：之後回來也要重新查詢才算確認
        const keys = new Set(tradableAccounts().map(accountKey));
        for (const key of readHistory.keys()) if (!keys.has(key)) readHistory.delete(key);
        if (state.positionStatusByAccount) state = { ...state, positionStatusByAccount:
            Object.fromEntries(Object.entries(state.positionStatusByAccount).filter(([key]) => keys.has(key))) };
        // Initial account discovery in a new popout may use the main's
        // existing current snapshot; later scope changes must invalidate it.
        // Re-learning the mode changes the tradable accounts too (unsigned simulation accounts); record no invalidation time in the same round
        const knownNow = typeof knownServerInfo()?.simulation === 'boolean';
        if (ordersAccountsLoaded) invalidateOrdersSnapshot(knownNow && ordersModeKnown && !ordersModeRelearned);
    }
    ordersAccountsLoaded ||= getAccountState().loaded;
});
import.meta.hot?.dispose(stopOrdersMode);
import.meta.hot?.dispose(stopOrdersAccounts);
channel?.addEventListener('message', e => {
    if (isMirror && e.data?.kind === 'main-gone') {
        invalidateTradingMirror();
        mirroredCacheContinuous = false;
        invalidateOrdersSnapshot();
    } else if (isMirror && e.data?.kind === 'state' && Array.isArray(e.data.state?.positions)
        && Array.isArray(e.data.state?.trades)) {
        const incoming = e.data.state as TradingState;
        const completedAt = incoming.queries?.orders?.updatedAt;
        // Receiving a heartbeat is not a new authoritative read. A delayed
        // frame cannot restore provenance revoked by this window.
        state = ordersMirrorInvalidatedAt > 0 && !(typeof completedAt === 'number' && Number.isFinite(completedAt) && completedAt > ordersMirrorInvalidatedAt)
            ? { ...incoming, ordersSnapshotEnv: null } : incoming;
        mirroredCacheContinuous = e.data.cacheContinuous === true;
        if (!isStreamOwner()) markTradingMirrorSnapshot();
        publish();
    } else if (!isMirror && e.data?.kind === 'request') publish();
    else if (!isMirror && e.data?.kind === 'release' && e.data.trade?.order?.id) releaseUnconfirmedOrder(e.data.trade);
    else if (!isMirror && e.data?.kind === 'refresh' && e.data.account) void reconcileOrdersOnce(e.data.account);
    else if (!isMirror && e.data?.kind === 'refresh' && queryScopes.includes(e.data.scope)) void refreshTradingState(e.data.scope);
});
// Normal close/reload should revoke the mirror's trading lease immediately.
// Abrupt browser loss is bounded by the short lease and SSE lock handoff.
if (!isMirror && typeof window !== 'undefined') window.addEventListener('pagehide', () => {
    channel?.postMessage({ kind: 'main-gone' });
}, { once: true });

let inFlight: Promise<void> | null = null;
let inFlightResult: Promise<void> | null = null;
let inFlightScopes = new Set<TradingQueryScope>();
const queuedRefreshScopes = new Set<TradingQueryScope>();
let queuedRefresh: Promise<void> | null = null;
let resyncInFlight: Promise<void> | null = null;
const snapshotEnds = new Map<string, number>();
const readHistory = new Map<string, PositionRead[]>();
const READ_HISTORY = 20;
const snapshotStarts = new Map<string, number>();
const changedSnapshotBooks = new Map<string, Set<string>>();
const seenFills = new Set<string>();
const SEEN_FILL_LIMIT = 10000;
const POSITION_ISSUE_LIMIT = 500;
function rememberFill(key: string) {
    seenFills.add(key);
    if (seenFills.size > SEEN_FILL_LIMIT) seenFills.delete(seenFills.values().next().value!);
}
const positionBaselines = new Map<string, AccountedPosition[]>();
const positionJournals = new Map<string, PositionJournal>();
const accountDealVersions = new Map<string, number>();
let positionDealSequence = 0;
const positionReads = new Set<string>();
const queuedPositionReads = new Map<string, Account>();
let positionReadTimer: ReturnType<typeof setTimeout> | null = null;
const pendingDeals = new Map<string, OrderEventReport>();
const pendingDealVersions = new Map<string, number>();
const pendingContracts = new Map<string, number>();
const orderTimes = new Map<string, number>();
function noteOrderTime(key: string, report: OrderReport) {
    // 期權預約與預約中的改單，時間可能標在未來，不能擋住放單與刪單。
    const ref = report.market === 'futures' ? (reportBody(report)?.order as { account?: Account })?.account : undefined;
    if (!report.ts || isFuturesReservation(report) || (ref && state.trades.some(t => t.order.id === report.id
        && t.status.status === 'PreSubmitted' && t.account && accountKey(t.account) === accountKey(ref)))) return;
    orderTimes.set(key, report.ts);
}
const pendingOrders = new Map<string, OrderReport>();
// Reject can precede the order itself. Keep the paired reports only until
// the order, its fills and Cancel account for the original quantity.
const pendingReturns = new Map<string, { reject?: OrderReport; cancel?: OrderReport }>();
const RETURN_PENDING = '刪單或退單數量待確認，請手動更新委託';
function settleReturns(id?: string) {
    if (!pendingReturns.size) return;
    for (const [key, pair] of pendingReturns) {
        const report = pair.reject ?? pair.cancel!;
        if (id !== undefined && report.id !== id) continue;
        const old = state.trades.find(t => t.order.id === report.id && t.account?.account_type === 'F'
            && `${orderKey(t.account, t.order.id)}:${report.ordno}` === key
            && (t.order.ordno === report.ordno || (!bookNo(t.order) && !isSharedOrder({ order: report, account: t.account })
                && !!report.seqno && t.order.seqno === report.seqno)));
        if (old) {
            let rows = [old];
            for (const event of [pair.reject, pair.cancel]) {
                if (event) rows = projectOrderReport(rows, event, getAccountState().accounts) ?? rows;
            }
            const row = rows[0]!;
            if (row !== old) state = { ...state, trades: state.trades.map(t => t === old ? row : t) };
            if (['Cancelled', 'Filled'].includes(row.status.status)
                && row.status.deal_quantity + row.status.cancel_quantity === row.order.quantity) {
                pendingReturns.delete(key);
            }
        }
    }
    if (!pendingReturns.size) resolve('orders', ['projection-failed'], undefined, RETURN_PENDING);
    else if (!reasonState.orders.get('projection-failed')?.has(RETURN_PENDING)) raise('orders', 'projection-failed', RETURN_PENDING);
}
function clearReturns() {
    pendingReturns.clear();
    resolve('orders', ['projection-failed'], undefined, RETURN_PENDING);
}
// Reports parked because the order (orders tab) or order/contract metadata
// (positions tab) was missing. Replaying all of them clears only that reason.
const orderMetaPending = new Set<string>();
const positionMetaPending = new Set<string>();
const pendingReportKeys = new Set<string>();
// Orders whose row an order response created with filled quantity it does not list
// (deal_quantity above its deals). The response may predate a fill whose report beat it,
// or count one whose report is still on its way: every deal onto such a row, live or
// replayed, uses the floor rule (projectTradeDeal). A later read of the order replaces it.
const responseGaps = new Set<string>();
// Futures orders whose last read counted more cancelled lots than our reports did.
// A reduction of at most that many may be one of them arriving late.
const cancelGaps = new Map<string, number>();
const isFuturesReduction = (report: OrderReport) => report.market === 'futures' && report.opType === 'UpdateQty' && !report.failed;
const orderKey = (account: Account, id: string) => `${accountKey(account)}:${id}`;
let queryEvents: OrderEventReport[] | null = null;
let queryOverflow = false;
let connectionEpoch = 0;
/** An authoritative orders read happened on this sidecar instance; cleared
 *  when a reconnect finds the server's trade subscription gone (restart). */
let ordersBaseline = false;
// Read sequence (cancel-verification readMark) when the baseline was last
// lost: any authoritative read started after it can re-resolve trade_ids.
let baselineLostMark = 0;
const nextRefreshAt: Record<TradingQueryScope, number> = { positions: 0, orders: 0, account: 0 };
let eventSequence = 0;
function accountKey(a: { broker_id: string; account_id: string; account_type: string }) { return `${a.account_type}:${a.broker_id}:${a.account_id}`; }
const reportKey = (report: OrderEventReport) => report.eventId ? `event:${report.eventId}` : JSON.stringify(report.raw);
const recoveryReports = new Set<string>();
const positionMetadataIssues = new Map<string, PositionIssue>();
let positionModeVersion = getServerModeVersion();
/** False when the retained rows come from another server or mode (a failed read after a
 * switch keeps the old rows). An unknown mode on either side is not a difference. */
export function positionRowsCurrent(account: Account): boolean {
    const from = positionRowsFrom.get(accountKey(account));
    if (!from) return true;
    const base = getApiBase();
    const mode = confirmedModes.get(base);
    return from.base === base && (mode === undefined || from.simulation === undefined || mode === from.simulation);
}
/** True when the mode was unknown while the rows were read, on a server whose mode has been
 * confirmed: the server may have restarted in another mode, so only a new read settles them. */
export function positionRowsUnconfirmed(account: Account): boolean {
    const from = positionRowsFrom.get(accountKey(account));
    return !!from && !from.confirmed && confirmedModes.has(from.base) && positionRowsCurrent(account);
}
/** A broker identity may be reused in another simulation/production session.
 * No fill, pending metadata replay or baseline can cross a mode generation. */
function ensurePositionEnvironment() {
    const version = getServerModeVersion();
    if (version === positionModeVersion) return;
    positionModeVersion = version;
    clearReturns();
    for (const issue of state.positionIssues) resolve('positions', [issue.reason], undefined, issue.cause);
    state = { ...state, positionIssues: [] };
    snapshotEnds.clear(); readHistory.clear(); snapshotStarts.clear(); changedSnapshotBooks.clear(); seenFills.clear(); positionBaselines.clear(); positionJournals.clear();
    accountDealVersions.clear(); recentPositionDeals.clear(); recentPositionDealVersions.clear();
    positionMetadataIssues.clear(); recoveryReports.clear(); queuedPositionReads.clear();
    pendingDeals.clear(); pendingDealVersions.clear(); positionMetaPending.clear(); orderMetaPending.clear(); pendingContracts.clear(); responseGaps.clear(); cancelGaps.clear();
    ++positionDealSequence;
    resetPositionLedger();
    resetStockHoldings();
    for (const timer of unseenReads.values()) clearTimeout(timer);
    unseenReads.clear();
    behind.clear();
    askedMissed.clear();
}
function fillIdentity(report: OrderEventReport): string | undefined {
    if (report.kind !== 'deal') return undefined;
    const account = dealAccount(report);
    const body = reportBody(report);
    const seq = body?.exchange_seq;
    const subaccount = typeof body?.subaccount === 'string' && body.subaccount ? `:subaccount:${body.subaccount}` : '';
    return account && typeof seq === 'string' && seq && report.ts && report.tradeId
        ? `${accountKey(account)}:${Math.floor(report.ts / 86400)}:${seq}:${report.tradeId}${subaccount}` : undefined;
}
function fillEventIdentity(report: OrderEventReport): string | undefined {
    const account = dealAccount(report);
    return report.eventId && account ? `${accountKey(account)}:event:${getApiBase()}:${report.eventId}` : undefined;
}

function dealAccount(report: OrderEventReport): Account | undefined {
    const body = reportBody(report);
    return getAccountState().accounts.find(a => a.account_type === (report.market === 'stock' ? 'S' : 'F')
        && a.broker_id === body?.broker_id && a.account_id === body?.account_id);
}
const bookCondition = (p: AccountedPosition) => 'yd_quantity' in p ? ('cond' in p ? p.cond ?? 'Cash' : 'Cash') : '';
const snapshotBookKey = (code: string, condition: string) => JSON.stringify([code, condition]);
const inBook = (p: AccountedPosition, fill: PositionFill) => p.account && accountKey(p.account) === accountKey(fill.account)
    && p.code === fill.code && bookCondition(p) === fill.condition;

function clearPositionProblems(account: Account, code?: string, condition?: string, reasons?: ReconcileReason[], reportKeys?: { has(reportKey: string): boolean }) {
    const cleared = state.positionIssues.filter(p => !p.subaccount && p.account && accountKey(p.account) === accountKey(account)
        && (code === undefined || p.code === code) && (condition === undefined || p.condition === condition)
        && (!reasons || reasons.includes(p.reason)) && (!reportKeys || reportKeys.has(p.reportKey)));
    for (const issue of cleared) resolve('positions', [issue.reason], undefined, issue.cause);
    const issues = state.positionIssues.filter(p => !cleared.includes(p));
    state = { ...state, positionIssues: issues };
    attachPositionProblems(account);
    if (!issues.some(i => i.account && accountKey(i.account) === accountKey(account))) queuedPositionReads.delete(accountKey(account));
}

function attachPositionProblems(account: Account) {
    state = { ...state, positions: state.positions.map(p => {
        if (!p.account || accountKey(p.account) !== accountKey(account)) return p;
        const issue = state.positionIssues.find(i => !i.subaccount && i.account && accountKey(i.account) === accountKey(account) && i.code === p.code
            && (i.condition === undefined || i.condition === bookCondition(p)));
        if (issue) return { ...p, reconcileReason: issue.message };
        if (!p.reconcileReason) return p;
        const { reconcileReason: _removed, ...row } = p;
        return row;
    }) };
}

/** An unsafe fill never invalidates another account/product/credit book.
 * A missing book is recorded separately rather than inventing a quantity. */
function positionProblem(report: OrderEventReport, reason: ReconcileReason, message: string, query = true) {
    const account = dealAccount(report);
    const body = reportBody(report);
    // A futures deal may name only the product (TXF): use the contract of its
    // known order in this account, which is the code the position row has.
    const known = report.kind === 'deal' && report.market === 'futures' && !body?.full_code && account ? state.trades.find(t => isDealOf(t, report)
        && t.account && accountKey(t.account) === accountKey(account)) : undefined;
    const code = String(body?.full_code || known?.contract.target_code || known?.contract.code || report.code || '?');
    const condition = report.market === 'stock' && typeof body?.order_cond === 'string' ? body.order_cond : undefined;
    const subaccount = typeof body?.subaccount === 'string' ? body.subaccount : undefined;
    const key = reportKey(report);
    const cause = `position:${account ? accountKey(account) : '?'}:${code}:${condition ?? ''}:${reason}${subaccount ? `:subaccount:${subaccount}` : ''}:report:${key}`;
    const issue: PositionIssue = { account, code, condition, reason, message, cause, reportKey: key, ...(subaccount ? { subaccount } : {}) };
    if (reason === 'metadata-missing') positionMetadataIssues.set(key, issue);
    raise('positions', reason, `${code}：${message}`, cause);
    const issues = state.positionIssues.filter(p => p.cause !== cause);
    if (issues.length >= POSITION_ISSUE_LIMIT) {
        const oldest = issues.shift()!;
        resolve('positions', [oldest.reason], undefined, oldest.cause);
        positionMetadataIssues.delete(oldest.reportKey);
        // Keep an aggregate warning when the bounded detail list overflows.
        raise('positions', 'overflow', '持倉待對帳明細超限，請手動更新持倉');
    }
    state = { ...state, positionIssues: [...issues, issue], positions: state.positions.map(p =>
        !subaccount && p.account && account && accountKey(p.account) === accountKey(account) && p.code === code
            && (condition === undefined || bookCondition(p) === condition) ? { ...p, reconcileReason: message } : p) };
    if (query && account && canTrade(account) && !subaccount && !recoveryReports.has(reportKey(report))) {
        if (recoveryReports.size >= 10000) recoveryReports.delete(recoveryReports.values().next().value!);
        recoveryReports.add(reportKey(report));
        queuePositionRead(account);
    }
}

/** One debounced recovery per burst, never polling or retrying failed reads.
 * Unrepresented accounts cannot be recovered with parent/account queries. */
function queuePositionRead(account: Account) {
    if (!positionReads.has(accountKey(account))) queuedPositionReads.set(accountKey(account), account);
    if (!queuedPositionReads.size || positionReadTimer) return;
    positionReadTimer = setTimeout(() => {
        positionReadTimer = null;
        if (inFlight || resyncInFlight) {
            // Join the active batch; wait to spend accounting quota until it ends.
            void (inFlight ?? resyncInFlight)!.finally(() => {
                const pending = [...queuedPositionReads.values()];
                for (const a of pending) queuePositionRead(a);
            });
            return;
        }
        const accounts = [...queuedPositionReads.values()];
        queuedPositionReads.clear();
        const query = createAccountQuery();
        const run = mapLimit(accounts, ACCOUNT_READ_CONCURRENCY, async a => {
            try { await readPositionsSnapshot(a, query, false); }
            catch { raise('positions', 'query-failed', `${a.account_type} 持倉查詢失敗，保留上次資料`); }
        }).then(() => { prepareQuotes(); publish(); });
        inFlight = run.finally(() => { inFlight = null; });
        // A recovery only adopts snapshots; it never runs a manual refresh's
        // finalization (query timestamp, shared/unknown-account reasons), so a
        // manual request of any scope waits for it and then runs on its own.
        inFlightScopes = new Set();
        inFlightResult = inFlight;
    }, 250);
}

/** position_unit has no watermark. Always adopt the broker snapshot, less the
 * stock sells it certainly does not have yet (see stock-holdings.ts); a
 * raced fill requests one follow-up snapshot instead of guessing whether
 * the broker already included it. A second race remains visibly uncertain. */
async function readPositionsSnapshot(account: Account, query: ReturnType<typeof createAccountQuery>, followup: boolean,
    read = (fn: () => Promise<Awaited<ReturnType<typeof fetchPositions>>>) => fn()) {
    ensurePositionEnvironment();
    const key = accountKey(account);
    const version = accountDealVersions.get(key) ?? 0;
    const dealStart = positionDealSequence;
    const readAt = Date.now();
    const asked = performance.now();
    const reported = getStreamStatus() === 'live';
    const parkedAtStart = new Map([...pendingDeals].filter(([pendingKey]) => positionMetaPending.has(pendingKey)));
    // A parked cash sell that only lacks the request-only 當沖先賣 flag waits
    // for this window's own place_order response. With none pending for the
    // account, no request will ever supply it (sent by the background engine,
    // another program or computer): this snapshot decides, as for any
    // classified fill received before it (QA 12/03: stuck 待對帳).
    const unclaimed = stockOrderRequestPending(account) ? new Set<string>()
        : new Set([...parkedAtStart].filter(([, report]) => awaitsShortFlag(report)).map(([pendingKey]) => pendingKey));
    const retired = new Set<string>();
    positionReads.add(key);
    try {
        const positions = await read(() => fetchPositions(account.account_type as 'S' | 'F', query.account(account.account_type as 'S' | 'F', account)));
        query.account(account.account_type as 'S' | 'F', account);
        snapshotEnds.set(key, Date.now() / 1000);
        snapshotStarts.set(key, dealStart);
        let rows: AccountedPosition[] = positions.map(p => ({ ...p, account }));
        readHistory.set(key, [...readHistory.get(key) ?? [], { start: readAt, end: Date.now(), rows }].slice(-READ_HISTORY));
        if (account.account_type === 'S') {
            noteStockRead(account, positions, asked);
            if (!reported) stockDealsMissed();
            const settled = settleStockRows(account, rows, code => hasUnknownStockOrder(account, code));
            rows = settled.rows;
            readAgainAt(account, settled.again === null ? null : Date.now() + settled.again);
            if (settled.again === null) behind.delete(key); else behind.set(key, true);
            if (settled.unexplained) askMissedDeals(account);
        }
        // A changed quantity that local reports did not explain can have
        // included a still-undelivered fill. Do not add such a report twice.
        const previous = state.positions.filter(p => p.account && accountKey(p.account) === key);
        const books = new Set([...previous, ...rows].map(p => snapshotBookKey(p.code, bookCondition(p))));
        const changed = new Set<string>();
        if (positionBaselines.has(key)) for (const book of books) {
            const quantity = (ps: AccountedPosition[], direction: string) => ps.filter(p => snapshotBookKey(p.code, bookCondition(p)) === book && p.direction === direction)
                .reduce((sum, p) => sum + p.quantity, 0);
            const buy = quantity(rows, 'Buy') - quantity(previous, 'Buy');
            const sell = quantity(rows, 'Sell') - quantity(previous, 'Sell');
            if (buy > 0 || sell < 0) changed.add(`${book}:Buy`);
            if (sell > 0 || buy < 0) changed.add(`${book}:Sell`);
        }
        changedSnapshotBooks.set(key, changed);
        positionBaselines.set(key, rows);
        positionJournals.delete(key);
        if (account.account_type === 'F') {
            const net = new Map<string, number>();
            for (const p of rows) net.set(p.code, (net.get(p.code) ?? 0) + (p.direction === 'Sell' ? -p.quantity : p.quantity));
            const latest = adoptLedgerSnapshot(account, net, readAt);
            readAgainAt(account, latest === null ? null : latest + LEDGER_TRUST_MS);
        }
        const simulation = knownServerInfo()?.simulation;
        positionRowsFrom.set(key, { base: getApiBase(), simulation, confirmed: typeof simulation === 'boolean' });
        // Only classified reports may be retired by an authoritative read.
        // A parked report may not yet be in broker accounting. Keep its arrival
        // sequence and warning until metadata arrives, then query after that.
        const reports = new Map([...recentPositionDeals, ...pendingDeals]);
        for (const report of reports.values()) if (dealAccount(report) && accountKey(dealAccount(report)!) === key && !reportBody(report)?.subaccount) {
            const parkedKey = reportKey(report);
            const settle = unclaimed.has(parkedKey) && positionMetaPending.has(parkedKey) && awaitsShortFlag(report);
            if ((positionMetaPending.has(parkedKey) || parkedAtStart.has(parkedKey)) && !settle) continue;
            if (settle) retired.add(parkedKey);
            const id = fillIdentity(report);
            if (id) rememberFill(id);
            const eventId = fillEventIdentity(report);
            if (eventId) rememberFill(eventId);
            const pendingKey = reportKey(report);
            releasePositionMeta(pendingKey);
            if (!orderMetaPending.has(pendingKey)) {
                pendingDeals.delete(pendingKey);
                pendingDealVersions.delete(pendingKey);
            }
        }
        resolveCostEstimate(account);
        const retained = state.positionIssues.filter(p => p.subaccount || !p.account || accountKey(p.account) !== key
            || ((positionMetaPending.has(p.reportKey) || parkedAtStart.has(p.reportKey)) && !retired.has(p.reportKey)));
        for (const issue of state.positionIssues) if (!retained.includes(issue)) resolve('positions', [issue.reason], undefined, issue.cause);
        state = { ...state, positions: [...state.positions.filter(p => !p.account || accountKey(p.account) !== key), ...rows],
            positionIssues: retained };
        // Reattach retained metadata warnings to the newly adopted rows.
        attachPositionProblems(account);
        const classifiedDuringRead = [...parkedAtStart.values()].filter(report => !positionMetaPending.has(reportKey(report))
            && !retired.has(reportKey(report)) && dealAccount(report) && accountKey(dealAccount(report)!) === key);
        for (const report of classifiedDuringRead) positionProblem(report, 'snapshot-boundary', '成交資料於持倉查詢期間補齊，快照是否包含成交待對帳', false);
        const raced = version !== (accountDealVersions.get(key) ?? 0);
        if (raced) {
            // Only affected books are uncertain; reports in another account or
            // order-only reports do not race this position snapshot.
            for (const report of recentPositionDeals.values()) if (dealAccount(report) && accountKey(dealAccount(report)!) === key && !reportBody(report)?.subaccount) {
                if ((recentPositionDealVersions.get(reportKey(report)) ?? 0) <= dealStart) continue;
                positionProblem(report, 'snapshot-boundary', '持倉查詢期間收到成交，快照已採用；等待一次對帳', false);
            }
        }
        // Retire queued recovery for this account: this read already covered
        // earlier failures. A new race gets at most one extra query below.
        queuedPositionReads.delete(key);
        // If metadata resolved during this request, a new read must start
        // after that classification. Do not let this early read retire it.
        if (classifiedDuringRead.length) queuedPositionReads.set(key, account);
        state = { ...state, positionStatusByAccount: { ...state.positionStatusByAccount, [key]: 'ready' } };
        return raced;
    } catch (error) {
        state = { ...state, positionStatusByAccount: { ...state.positionStatusByAccount, [key]: 'error' } };
        // the rows may still count shares that are gone: one more read, not after a second failure
        if (behind.get(key) && !unseenReads.has(key)) { behind.set(key, false); readAgainAt(account, Date.now() + FAILED_READ_AGAIN_MS); }
        throw error;
    } finally {
        positionReads.delete(key);
        if (followup && version !== (accountDealVersions.get(key) ?? 0)) queuePositionRead(account);
        else if (queuedPositionReads.has(key)) queuePositionRead(account);
    }
}
/** One more read, at `at` (ms), for a snapshot that does not count a deal yet. */
/** An order of the product may stand or have dealt: nobody was told. */
const hasUnknownStockOrder = (account: Account, code: string) => state.trades.some(t => t.account && accountKey(t.account) === accountKey(account)
    && productOf(t) === code && !t.released && isResultUnknown(t));

/** Deals no report came for, by the account's order list: the positions are counted with them. */
function takeListedDeals(account: Account, trades: readonly Trade[], asked: number): void {
    const { deals, complete } = listedStockDeals(account, trades);
    if (noteListedStockDeals(account, deals, asked, complete)) queuePositionRead(account);
}
/** Per stock account: the deals known when its order list was last asked for them. */
const askedMissed = new Map<string, string>();
/** The numbers do not match the deals known: one may be missing. The order list
 * is read once for that, again only after another deal or interruption. */
function askMissedDeals(account: Account): void {
    const key = accountKey(account), known = stockDealsKnown(account);
    if (askedMissed.get(key) === known) return;
    askedMissed.set(key, known);
    const mode = getServerModeVersion(), same = () => mode === getServerModeVersion();
    setTimeout(() => {
        if (!same() || askedMissed.get(key) !== known || !serverReadsReady()) return;
        const asked = performance.now();
        void fetchTrades('S', account, { refresh: true }).then(trades => {
            if (!same()) return;
            const before = stockDealsKnown(account);
            takeListedDeals(account, trades, asked);
            // the list may have closed the gap without a new deal
            if (before === stockDealsKnown(account) && !stockListWait()) queuePositionRead(account);
            askedMissed.set(key, stockDealsKnown(account));
        }).catch(() => undefined); // the row stays marked; the next deal asks again
    }, stockListWait());
}
const unseenReads = new Map<string, ReturnType<typeof setTimeout>>();
/** Stock accounts whose last read lacks a deal; false: the read after it failed. */
const behind = new Map<string, boolean>();
const FAILED_READ_AGAIN_MS = 30_000;
function readAgainAt(account: Account, at: number | null) {
    const key = accountKey(account);
    clearTimeout(unseenReads.get(key));
    unseenReads.delete(key);
    if (at === null) return;
    unseenReads.set(key, setTimeout(() => {
        unseenReads.delete(key);
        ensurePositionEnvironment();
        const now = tradableAccounts().find(a => accountKey(a) === key);
        if (now && positionBaselines.has(key) && serverReadsReady()) queuePositionRead(now);
    }, Math.max(0, at - Date.now())));
}
const recentPositionDeals = new Map<string, OrderEventReport>();
/** A cash sell whose fill only lacks the request-only 當沖先賣 flag. */
function awaitsShortFlag(report: OrderEventReport): boolean {
    const fill = positionFill(report, getAccountState().accounts, state.trades);
    return fill?.condition === 'Cash' && fill.action === 'Sell' && fill.daytradeShort === undefined;
}
const recentPositionDealVersions = new Map<string, number>();

const positionQuotes = new Map<string, { release?: () => void }>();
// Latest non-simulated tick per code (price + receive time), so a fill never
// rewinds a newer quote (#85 B-4). Only trusted for an account while it is
// newer than that account's snapshot (its rows' mark source) and fresh; so an
// account refresh retires older ticks for that account only. Cleared on
// stream reconnect and when the code's position quote is released.
const lastTicks = new Map<string, { price: number; at: number }>();
const TICK_MARK_MAX_AGE_MS = 60_000;
/** The cached tick for a fill, only when it is newer than the account's
 *  snapshot mark; otherwise the rows' own last_price is kept. */
function tickMark(code: string, account: Account): number | undefined {
    const t = lastTicks.get(code);
    const snapshot = snapshotEnds.get(accountKey(account));
    return t && snapshot !== undefined && t.at > snapshot * 1000 && Date.now() - t.at <= TICK_MARK_MAX_AGE_MS
        ? t.price : undefined;
}
function prepareQuotes() {
    const codes = new Set(state.positions.map(p => p.code));
    for (const [code, entry] of positionQuotes) if (!codes.has(code)) { entry.release?.(); positionQuotes.delete(code); lastTicks.delete(code); }
    for (const code of codes) if (!positionQuotes.has(code)) {
        const entry: { release?: () => void } = {};
        positionQuotes.set(code, entry);
        void ensureContract(code).then(contract => {
            if (positionQuotes.get(code) === entry) entry.release = retainQuote(contract, 'Tick');
        }).catch(() => { if (positionQuotes.get(code) === entry) positionQuotes.delete(code); });
    }
}

function tradableAccounts() { return getAccountState().accounts.filter(a => canTrade(a) && ['S', 'F'].includes(a.account_type)); }

/** [reason, message, cause]: the cause key defaults to the message */
type Problem = [ReconcileReason, string, string?];

/** A cache-only row may omit fills this App already holds (the cache can hold the
 *  order without its deals). Only fill that gap: while the row's deals sum below its
 *  deal_quantity, add held deals it does not repeat (`seq`, the key projectTradeDeal
 *  dedupes on) that still fit. Invariant: held deals are only added up to
 *  deal_quantity, never past it, so one fill spelled with two seqs (REST vs SSE) is
 *  not counted twice; a row already covering it is kept as is. A gap that is not a
 *  finite positive number (NaN quantities) counts as no gap. */
function keepHeldDeals<T extends Trade>(fresh: T, held: Trade): T {
    const arrived = fresh.status.deals;
    let gap = fresh.status.deal_quantity - arrived.reduce((n, d) => n + d.quantity, 0);
    if (!Number.isFinite(gap) || gap <= 0) return fresh;
    const seen = new Set(arrived.map(d => d.seq));
    // The same fill can carry another seq in REST than in SSE: a held deal with the price and
    // quantity of an arrived one, under a second apart, is not added. Two genuinely identical
    // fills then leave the gap open, and the chart says the deals are incomplete (fail closed).
    const twin = (a: Deal, b: Deal) => a.price === b.price && a.quantity === b.quantity && Math.abs(a.ts - b.ts) < 1;
    const missing = (held.status.deals ?? []).filter(d => {
        if (seen.has(d.seq) || arrived.some(a => twin(a, d)) || !(d.quantity > 0 && d.quantity <= gap)) return false;
        gap -= d.quantity;
        return true;
    });
    return missing.length ? { ...fresh, status: { ...fresh.status, deals: [...arrived, ...missing] } } : fresh;
}

/** Content identity of a trade rejected before it got an order id: the same
 *  rejection read again from the cache has the same contract, side, price,
 *  quantity, time and reject code. */
function idlessKey(t: Trade): string {
    return JSON.stringify([t.contract.code, t.contract.target_code ?? null, t.order.action, t.order.price, t.order.quantity,
        t.status.order_ts ?? null, t.status.status_code ?? null, t.status.msg ?? null]);
}

/** 結果未確認、使用者已核對並釋放的委託；之後的更新若還是同一個樣子，照樣不算。只在這次執行期間有效。 */
const releasedOrders = new Set<string>();
const releaseKey = (account: Account, t: Trade) => `${accountKey(account)}:${t.order.id}:${t.status.order_ts ?? ''}`;

/** 完成一次更新後仍未確認、還在佔持股的委託，才能由使用者釋放 */
export function canReleaseOrder(trade: AccountedTrade): boolean {
    return unbookedKind(trade) === 'unconfirmed' && trade.released === false && remainingWorkingOrderQuantity(trade) > 0;
}
/** 使用者核對後釋放一筆結果未確認的委託。只改本機的計算，不送出也不刪除任何委託。 */
export function releaseUnconfirmedOrder(trade: AccountedTrade): void {
    if (isMirror) { channel?.postMessage({ kind: 'release', trade }); return; }
    const row = trade.account && findOrderRow(state.trades, trade.order.id, trade.account);
    if (!row?.account || !canReleaseOrder(row)) return;
    releasedOrders.add(releaseKey(row.account, row));
    state = { ...state, trades: state.trades.map(t => t === row ? { ...t, released: true } : t) };
    publish();
}

/** Merge one account's HTTP rows and replay reports received meanwhile.
 *  Returns whether the merge was applied; false keeps the previous view
 *  (a replay could not connect, or too many reports raced the read).
 *  `replace` (authoritative update_status) rebuilds the account's rows;
 *  `upsert` (cache-only) only adds/updates rows and never deletes a local
 *  order — a restarted sidecar's cache can simply lack it. */
function mergeOrders(account: Account, trades: Trade[], accounts: Account[], problems: Problem[], mode: 'replace' | 'upsert' = 'replace') {
    const matches = (a: Account | undefined) => a && accountKey(a) === accountKey(account);
    const incoming = trades
        .filter(t => !t.order.account || (t.order.account.account_id === account.account_id && t.order.account.broker_id === account.broker_id))
        // A row without a deals array (cache) must not put undefined into state.
        .map((t): AccountedTrade => ({ ...t, account, status: { ...t.status, deals: Array.isArray(t.status.deals) ? t.status.deals : [] } }))
        // Only a completed authoritative read ('replace') can offer a release.
        .map(t => unbookedKind(t) !== 'unconfirmed' ? t : { ...t, released: releasedOrders.has(releaseKey(account, t)) || (mode === 'replace' ? false
            : state.trades.find(o => matches(o.account) && orderRowId(o) === orderRowId(t))?.released) });
    let merged: AccountedTrade[];
    if (mode === 'replace') merged = [...state.trades.filter(t => !matches(t.account)), ...incoming];
    else {
        // SDK 1.8.1 (!527): placements rejected before an order id was
        // assigned all come back with an empty id, one trade each. Match
        // those by content instead (one-to-one, in place, so the list stays
        // chronological); unmatched local ones are kept like any other order.
        const identified = incoming.filter(t => !isUnidentified(t));
        const byId = new Map(identified.map(t => [orderRowId(t), t]));
        const idless = new Map<string, AccountedTrade[]>();
        for (const t of incoming) if (isUnidentified(t)) idless.set(idlessKey(t), [...idless.get(idlessKey(t)) ?? [], t]);
        merged = state.trades.map(t => {
            if (!matches(t.account)) return t;
            if (!isUnidentified(t)) { const fresh = byId.get(orderRowId(t)); return fresh ? keepHeldDeals(fresh, t) : t; }
            return idless.get(idlessKey(t))?.shift() ?? t;
        });
        const known = new Set(state.trades.filter(t => matches(t.account) && !isUnidentified(t)).map(orderRowId));
        merged.push(...identified.filter(t => !known.has(orderRowId(t))), ...[...idless.values()].flat());
    }
    let replayFailed = false;
    const local = new Map(state.trades.filter(t => matches(t.account)).map(t => [orderRowId(t), t.status.cancel_quantity]));
    for (const report of queryEvents ?? []) {
        const projected = report.kind === 'order'
            ? projectOrderReport(merged, report, accounts, null, isFuturesReduction(report) ? local.get(orderRowId({ order: report, account })) ?? 0 : undefined) : projectTradeDeal(merged, report);
        if (projected) merged = projected;
        else replayFailed = true;
    }
    if (replayFailed) problems.push(['projection-failed', '委託更新期間有無法銜接的回報，保留本地資料待確認']);
    const applied = !queryOverflow && !replayFailed;
    if (applied) {
        state = { ...state, trades: merged };
        if (mode === 'replace') orderRowsFrom.set(accountKey(account), { base: getApiBase(), simulation: knownServerInfo()?.simulation });
        if (account.account_type === 'F') for (const t of incoming) {
            const id = orderRowId(t);
            const gap = t.status.cancel_quantity - (local.get(id) ?? 0);
            if (gap > 0) cancelGaps.set(orderKey(account, id), gap);
            else cancelGaps.delete(orderKey(account, id));
        }
        // A read that lists every fill it counts ends the response's gap; one that still
        // omits details may count a fill whose report is on its way, so the floor stays.
        for (const t of merged) if (t.order.id && matches(t.account)
            && t.status.deal_quantity <= (t.status.deals ?? []).reduce((n, d) => n + d.quantity, 0)) responseGaps.delete(orderKey(account, t.order.id));
    }
    return applied;
}

// Accounting reads (positions, orders, balance/margin) share a broker rate
// limit (25 per 5 s); two accounts in flight roughly halves a two-account
// refresh without letting many accounts burst past it.
export const ACCOUNT_READ_CONCURRENCY = 2;

/** Mode discovery/reconnect invalidates old reads. Wait for them, bypass
 * their cooldown, and repeat if this refresh also outlives a mode version. */
let modeRefresh: Promise<void> | null = null;
export function refreshTradingStateForModeChange(): Promise<void> {
    if (modeRefresh) return modeRefresh;
    modeRefresh = (async () => {
        if (inFlight) await inFlight;
        do {
            const version = getServerModeVersion();
            for (const key of queryScopes) nextRefreshAt[key] = 0;
            await refreshTradingState();
            if (getServerModeVersion() === version || typeof knownServerInfo()?.simulation !== 'boolean') break;
        } while (true);
    })().finally(() => { modeRefresh = null; });
    return modeRefresh;
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the
 *  input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i]!);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}

/** Initial connection reads all groups; manual actions reconcile only their tab. */
export function refreshTradingState(scope: TradingQueryScope | 'all' = 'all'): Promise<void> {
    if (isMirror) {
        if (scope !== 'all') channel?.postMessage({ kind: 'refresh', scope });
        return Promise.resolve();
    }
    // #489: a fill parked for its unknown order cannot be classified from a
    // position snapshot; the order comes only from an orders read.
    const scopes: TradingQueryScope[] = scope === 'all' ? queryScopes
        : scope === 'positions' && positionsAwaitOrder() ? ['positions', 'orders'] : [scope];
    return refreshTradingScopes(scopes);
}
/** A manual retry immediately after failure should survive the shared cooldown. */
export async function retryPositions(): Promise<void> {
    const wait = nextRefreshAt.positions - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    return refreshTradingState('positions');
}

function positionsAwaitOrder(): boolean {
    for (const [key, deal] of pendingDeals) {
        const owner = dealAccount(deal);
        if (deal.kind === 'deal' && positionMetaPending.has(key) && owner && !dealInView(deal, owner)) return true;
    }
    return false;
}

function refreshTradingScopes(requested: TradingQueryScope[]): Promise<void> {
    // No server confirmed by boot (not started, stopped, warming up): every
    // read could only fail on the connection. Keep the last view and report
    // nothing; the first read runs once boot confirms the server.
    if (!serverReadsReady()) return Promise.resolve();
    if (inFlight) {
        const missing = requested.filter(key => !inFlightScopes.has(key));
        if (!missing.length) return inFlightResult ?? inFlight;
        missing.forEach(key => queuedRefreshScopes.add(key));
        if (!queuedRefresh) queuedRefresh = (inFlightResult ?? inFlight).then(() => {
            const scopes = [...queuedRefreshScopes];
            queuedRefreshScopes.clear();
            queuedRefresh = null;
            return refreshTradingScopes(scopes);
        });
        return queuedRefresh;
    }
    const targets = requested.filter(key => Date.now() >= nextRefreshAt[key]);
    if (!targets.length) return Promise.resolve();
    inFlightScopes = new Set(targets);
    const readPositions = targets.includes('positions');
    const readOrders = targets.includes('orders');
    const readAccount = targets.includes('account');
    let ordersRead = false;
    let ordersEnv: string | null = null;
    let ordersReadScope: string | null = null;
    let ordersReadAccountsVersion = ordersAccountsVersion;
    let reread = false;
    const run: Promise<void> = inFlight = (async () => {
        if (resyncInFlight) await resyncInFlight;
        const query = createAccountQuery();
        const queryAccount = (account: Account) => query.account(account.account_type as 'S' | 'F', account);
        // #287: the boot snapshot can start before the first /info answer
        // (early stream). Learning the mode for the first time bumps the mode
        // version and drops these reads in 0 ms; that is not a failed query.
        // Record nothing and reread under the now-known mode instead. A change
        // between two known modes still fails closed below.
        const modeKnownAtStart = typeof knownServerInfo()?.simulation === 'boolean';
        const superseded = () => !modeKnownAtStart && getServerModeVersion() !== query.version
            && typeof knownServerInfo()?.simulation === 'boolean';
        const timed = <T>(label: string, read: () => Promise<T>) => timedRead(label, read, superseded);
        const before = eventSequence;
        const connectionBefore = connectionEpoch;
        const clockBefore = reasonClock;
        const ledgerBefore = reportLedger.clock();
        state = { ...state, loading: true };
        if (readPositions) state = { ...state, positionStatusByAccount: {} };
        publish();
        const problems: Record<TradingQueryScope, Problem[]> = { positions: [], orders: [], account: [] };
        const failed = new Set<TradingQueryScope>();
        const failures: Record<TradingQueryScope, { raw: string; kind: FailureKind }[]> = { positions: [], orders: [], account: [] };
        queryEvents = readOrders ? [] : null;
        queryOverflow = false;
        try {
            let subscribed = true;
            if (readPositions || readOrders) {
                try { await timed('subscribe', () => subscribeTradeReports()); }
                catch (e) {
                    subscribed = false;
                    const message = isNoTradePermissionError(e) || isPaperSubscribeError(e) ? subscribeFailureText(e)
                        : e instanceof Error ? e.message : String(e);
                    for (const key of targets) { failed.add(key); problems[key].push([key === 'account' ? 'query-failed' : 'not-subscribed', message, SUBSCRIBE_CAUSE]); }
                }
            }
            if (subscribed) {
                if (!getAccountState().accounts.length) await refreshAccounts();
                const accounts = tradableAccounts();
                if (!accounts.length) throw new Error('尚未取得可查詢帳戶；請連線後按更新');
                if (readPositions) state = { ...state, positionStatusByAccount:
                    Object.fromEntries(accounts.map(a => [accountKey(a), 'loading' as const])) };
                ordersReadScope = tradableAccountScope(accounts);
                ordersReadAccountsVersion = ordersAccountsVersion;
                let ordersOk = true;
                // accounts are read up to ACCOUNT_READ_CONCURRENCY at a time
                // (was one after another): each account's own positions →
                // orders order is kept, and every state write below is a
                // synchronous merge scoped to that account, so interleaving
                // across accounts is safe. The cap keeps a many-account user
                // under the broker's accounting-query rate limit.
                await mapLimit(accounts, ACCOUNT_READ_CONCURRENCY, async (account) => {
                    if (readPositions) try {
                        await readPositionsSnapshot(account, query, true, fn => timed(`${accountLabel(account, accounts)} positions`, fn));
                    } catch (e) {
                        failed.add('positions');
                        const raw = errorText(e);
                        const { kind, text } = classifiedQueryProblem('持倉', raw);
                        failures.positions.push({ raw, kind });
                        problems.positions.push(['query-failed', text
                            ? `${account.account_type} ${text}，保留上次資料`
                            : `${account.account_type} 持倉查詢失敗，保留上次資料`]);
                    }
                    if (readOrders) try {
                        // Initial/manual reconciliation stays authoritative:
                        // refresh:true runs update_status(account) (accounting quota).
                        const startedAt = Date.now(), asked = performance.now();
                        const trades = await timed(`${accountLabel(account, accounts)} orders`, () => fetchTrades(account.account_type as 'S' | 'F', queryAccount(account), { refresh: true }));
                        queryAccount(account);
                        if (account.account_type === 'S') {
                            noteListedDeals(account, trades);
                            takeListedDeals(account, trades, asked);
                        }
                        const awaiting = ordersAwaitedByDeals(account);
                        // A kept (not rebuilt) view resolves nothing.
                        if (!mergeOrders(account, trades, accounts, problems.orders)) { ordersOk = false; failed.add('orders'); }
                        // #489: the read supplied an order its parked fills waited for (its
                        // place_order reply was lost). Replay them as a late reply would.
                        else {
                            for (const id of awaiting) if (orderInView(id, account)) releasePendingDeals(id);
                            settleQtyChangesByUpdate(account, startedAt, id => state.trades.find(t => t.order.id === id)?.status.cancel_quantity);
                        }
                    } catch (e) {
                        ordersOk = false;
                        failed.add('orders');
                        problems.orders.push(['query-failed', isNoTradePermissionError(e)
                            ? `${account.account_type} ${noAccountPermissionText('委託')}，保留上次資料`
                            : `${account.account_type} 委託查詢失敗，保留上次資料`]);
                    }
                });
                query.assertCurrent();
                if (readAccount) {
                    // concurrently too; results keep the account order
                    const funds: AccountFunds[] = await mapLimit(accounts, ACCOUNT_READ_CONCURRENCY, async (account): Promise<AccountFunds> => {
                        const previous = state.funds?.find(f => accountKey(f.account) === accountKey(account));
                        try {
                            const value = account.account_type === 'S'
                                ? { balance: await timed(`${accountLabel(account, accounts)} balance`, () => fetchAccountBalance(queryAccount(account))) }
                                : { margin: await timed(`${accountLabel(account, accounts)} margin`, () => fetchMargin(queryAccount(account))) };
                            queryAccount(account);
                            if (value.balance?.errmsg?.trim()) throw new Error('券商餘額查詢回報錯誤');
                            return { account, ...value, updatedAt: Date.now() };
                        } catch (e) {
                            const raw = errorText(e);
                            // 只有期貨保證金（r6）分類；證券餘額不經這些後台，失敗照舊（403 沒有權限除外）
                            const { kind, text } = account.account_type === 'F' || isNoTradePermissionError(raw)
                                ? classifiedQueryProblem(account.account_type === 'S' ? '餘額' : '保證金', raw) : { kind: null as FailureKind, text: null };
                            const error = text
                                ? `${text}，保留此帳戶上次資料`
                                : `${account.account_type === 'S' ? '餘額' : '保證金'}查詢失敗，保留此帳戶上次資料`;
                            failed.add('account');
                            failures.account.push({ raw, kind });
                            problems.account.push(['query-failed', error]);
                            // errorKind 不能沿用上一次失敗的分類
                            return { ...previous, account, error, rawError: raw, errorKind: kind ?? undefined };
                        }
                    });
                    // Another account can still be waiting after this one's
                    // response; validate again at the shared funds write.
                    accounts.forEach(queryAccount);
                    const stock = getAccountState().selectedStock ?? accounts.find(a => a.account_type === 'S');
                    const future = getAccountState().selectedFutures ?? accounts.find(a => a.account_type === 'F');
                    state = { ...state, funds,
                        balance: funds.find(f => stock && accountKey(f.account) === accountKey(stock))?.balance,
                        margin: funds.find(f => future && accountKey(f.account) === accountKey(future))?.margin,
                        balanceAccount: stock && accountKey(stock), marginAccount: future && accountKey(future) };
                }
                if (readOrders && ordersOk) {
                    query.assertCurrent();
                    ordersRead = true;
                    ordersEnv = currentProtectionEnv();
                }
                if (readPositions) prepareQuotes();
            }
        } catch (e) {
            for (const key of targets) {
                failed.add(key);
                problems[key].push(['query-failed', errorText(e)]);
                // 帳戶清單、訂閱等外層失敗不是券商帳務後台的暫時性錯誤
                failures[key].push({ raw: errorText(e), kind: null });
            }
        }
        // #287: reads dropped by the first mode discovery are reread right
        // after this run (finally below); none of them is a failure, so no
        // reason, timestamp or settled-with-error status is recorded here.
        if (failed.size && superseded()) {
            reread = true;
            state = { ...state, loading: false, ...(readPositions ? { positionStatusByAccount: {} } : {}) };
            publish();
            return;
        }
        if (queryOverflow && readOrders) problems.orders.push(['overflow', '更新期間回報過多，已保留即時資料；請稍後手動確認']);
        for (const key of targets) {
            if (connectionBefore !== connectionEpoch || getStreamStatus() !== 'live') problems[key].push(['disconnect', '串流曾中斷，資料可能不完整；請連線後手動確認']);
            if (key !== 'positions' && before !== eventSequence) problems[key].push(['snapshot-boundary', '更新期間收到回報，快照邊界不明；請確認後手動對帳']);
            // A tab that fully read clears what it resolved before the read
            // started; a failed read keeps every earlier reason.
            if (!failed.has(key)) {
                if (key === 'positions') {
                    // A complete authoritative refresh can dismiss reports for
                    // accounts the UI cannot represent. They never race or
                    // trigger reads of unrelated accounts. Child accounts stay
                    // visible: parent snapshots cannot reconcile their books.
                    // Judge the account as it is now: one removed or turned
                    // untradable after the issue was raised is not read again.
                    const accountsNow = getAccountState().accounts;
                    const cleared = state.positionIssues.filter(i => !i.subaccount && (!i.account
                        || !canTrade(accountsNow.find(a => accountKey(a) === accountKey(i.account!))))
                        && (reasonState.positions.get(i.reason)?.get(i.cause)?.at ?? Infinity) <= clockBefore);
                    for (const issue of cleared) resolve('positions', [issue.reason], clockBefore, issue.cause);
                    state = { ...state, positionIssues: state.positionIssues.filter(i => !cleared.includes(i)) };
                    resolve('positions', ['overflow'], clockBefore);
                }
                resolve(key, AUTHORITATIVE_RESOLVES[key], clockBefore);
            }
            for (const [reason, message, cause] of problems[key]) raise(key, reason, message, cause);
            const failure = failed.has(key) ? summarizeFailures(failures[key]) : null;
            syncQuery(key, problems[key].length === 0 ? { updatedAt: Date.now(), failure } : { failure });
        }
        // The authoritative read covers event_id gaps detected before it began.
        if (ordersRead) {
            // A read that began after every report already states the outcome.
            if (before === eventSequence) clearReturns(); else settleReturns();
            ordersBaseline = true;
            if (!failed.has('orders') && problems.orders.length === 0
                && ordersReadAccountsVersion === ordersAccountsVersion && ordersReadScope === tradableAccountScope()) {
                ordersAccountScope = ordersReadScope;
                state = { ...state, ordersSnapshotEnv: ordersEnv };
            }
            // update_status covers order and deal gaps for the orders tab; a
            // deal gap still leaves positions unreconciled unless read too.
            const kinds = reportLedger.takeGaps(getApiBase(), ledgerBefore);
            if (kinds.has('deal') && (!readPositions || failed.has('positions'))) raise('positions', 'sequence-gap', '成交回報序號跳號，可能漏收；持倉待對帳');
        }
        state = { ...state, loading: false };
        publish();
    })().finally(() => {
        queryEvents = null;
        for (const key of targets) nextRefreshAt[key] = Date.now() + 1500;
        inFlight = null;
        inFlightScopes.clear();
        // Joins boot's own mode-change reread when it already started one.
        if (reread) void refreshTradingStateForModeChange();
    });
    // Health is cache-only (no broker call): check it once after an explicit
    // orders reconciliation to surface what the server still cannot track.
    inFlightResult = targets.length === 1 && readOrders ? run.then(() => { if (ordersRead) return checkTradeCacheHealth('manual'); }) : run;
    return inFlightResult;
}

/** 模擬回報重試成功後的對帳讀取（#507）：等進行中的讀取結束，不受冷卻時間限制，一定會讀。 */
async function recoveryRefresh(scopes: TradingQueryScope[]): Promise<void> {
    for (let i = 0; i < 20 && inFlight; i += 1) await inFlight.catch(() => {});
    for (const key of scopes) nextRefreshAt[key] = 0;
    return refreshTradingScopes(scopes);
}

type AccountId = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;
/** One-account reads that wait for their turn. */
const waitingReads = new Map<string, Promise<void>>();
/** One orders reconciliation that really reads orders (#249: after an unknown
 *  order outcome). Wait out any active batch and the orders cooldown before
 *  issuing the authoritative read. `account`: only the orders of the account
 *  the order was sent from (the server sends nothing while it reads).
 *  Never sends or resends anything. */
export function reconcileOrdersOnce(account?: AccountId): Promise<void> {
    if (isMirror) { channel?.postMessage({ kind: 'refresh', scope: 'orders', account }); return Promise.resolve(); }
    if (!account) return reconcileInTurn();
    const key = accountKey(account);
    const waiting = waitingReads.get(key);
    if (waiting) return waiting;
    let started = false;
    const run = reconcileInTurn(account, () => { started = true; waitingReads.delete(key); });
    if (!started) waitingReads.set(key, run);
    return run;
}
async function reconcileInTurn(account?: AccountId, onStart?: () => void): Promise<void> {
    try {
        for (let i = 0; i < 20; i += 1) {
            if (inFlight) { await inFlight.catch(() => {}); continue; }
            // before the first full read there is nothing to add one account to
            if (account && ordersBaseline) { onStart?.(); return await readOrdersOf(account); }
            const wait = nextRefreshAt.orders - Date.now();
            if (wait > 0) { await new Promise(resolve => setTimeout(resolve, wait + 10)); continue; }
            onStart?.();
            return await refreshTradingState('orders');
        }
        onStart?.();
    } catch (e) { onStart?.(); throw e; }
}

/** The authoritative orders of one account. It settles only what that account's
 *  list proves and leaves the 更新時間 alone. */
function readOrdersOf(ref: AccountId): Promise<void> {
    const account = tradableAccounts().find(a => accountKey(a) === accountKey(ref));
    if (!account || !serverReadsReady()) return Promise.resolve();
    const type = account.account_type as 'S' | 'F';
    const from = { account_type: type, broker_id: account.broker_id, account_id: account.account_id };
    const failure = `query-failed:${accountKey(account)}`;
    const run = (async () => {
        if (resyncInFlight) await resyncInFlight;
        const problems: Problem[] = [];
        try {
            // An answer or a settled cancel during the read makes it unusable: read once more.
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const env = currentProtectionEnv() ?? getApiBase();
                // A conditional order looking for the same send shares this read, but
                // one asked for before the latest report would take that report back.
                for (let stale = staleListing(env, from); stale; stale = staleListing(env, from)) await stale.catch(() => {});
                const clock = reasonClock;
                queryEvents = [];
                queryOverflow = false;
                const startedAt = listingStartedAt(env, from); // a shared one began earlier
                const trades = await refreshProtectionTrades(env, from);
                const awaiting = ordersAwaitedByDeals(account);
                if (mergeOrders(account, trades, tradableAccounts(), problems)) {
                    for (const id of awaiting) if (orderInView(id, account)) releasePendingDeals(id);
                    settleQtyChangesByUpdate(account, startedAt, id => state.trades.find(t => t.order.id === id)?.status.cancel_quantity);
                    for (const t of trades) resolve('orders', ['mutation-outcome'], clock, `mutation:${t.order.id}`);
                    resolve('orders', ['query-failed'], clock, failure);
                } else if (queryOverflow) {
                    if (attempt === 0 && !problems.length) continue;
                    problems.push(['overflow', '更新期間回報過多，已保留即時資料；請稍後手動確認']);
                }
                break;
            }
        } catch (e) {
            problems.push(['query-failed', isNoTradePermissionError(e)
                ? `${type} ${noAccountPermissionText('委託')}，保留上次資料` : `${type} 委託查詢失敗，保留上次資料`, failure]);
        } finally { queryEvents = null; }
        for (const [reason, message, cause] of problems) raise('orders', reason, message, cause);
        publish();
    })().finally(() => { inFlight = null; });
    inFlight = run;
    // a refresh asked for meanwhile waits for this one, then reads by itself
    inFlightScopes = new Set();
    inFlightResult = run;
    return run;
}

// ---- Shioaji 1.7.6 trade cache health (event-driven, including parked-report grace) ----
export type HealthTrigger = 'reconnect' | 'gap' | 'manual' | 'parked';
let healthInFlight: Promise<void> | null = null;
let healthQueued: HealthTrigger | null = null;
let lastHealthAt = 0;
const HEALTH_MIN_INTERVAL_MS = 3000;
const HEALTH_MAX_INTERVAL_MS = 60000;
// Consecutive gap-triggered reads that found every cache Healthy: the gap is
// App-side only, so back off instead of re-reading on every new gap.
let healthyGapStreak = 0;
// Set while the store runs: a report was parked (see start)
let onParked: () => void = () => {};
const PARKED_CHECKS = 3;
const HEALTH_REASONS: Partial<Record<string, Problem>> = {
    SequenceGap: ['sequence-gap', '伺服器委託快取偵測到回報跳號；請手動對帳'],
    PendingReport: ['pending-report', '伺服器有尚未關聯的回報；請手動對帳'],
    UntrackableEventId: ['untrackable-event', '伺服器無法追蹤部分回報識別；請手動對帳'],
    ProjectionFailed: ['projection-failed', '伺服器無法套用部分回報；請手動對帳'],
};

/** Read trade_cache_health for every tradable account. Triggered only by a
 *  reconnect, a detected sequence gap, a manual reconciliation or a report still
 *  parked after its 1.5 s grace — never by a periodic timer. When every cache is
 *  Healthy on the same sidecar instance, the orders view is resynced cache-only
 *  (refresh:false) without accounting quota. */
export function checkTradeCacheHealth(trigger: HealthTrigger): Promise<void> {
    if (isMirror || !serverReadsReady()) return Promise.resolve();
    if (healthInFlight) {
        // Coalesce bursts into one follow-up; a reconnect outranks the rest.
        if (!healthQueued || trigger === 'reconnect') healthQueued = trigger;
        return healthInFlight;
    }
    const interval = Math.min(HEALTH_MAX_INTERVAL_MS, HEALTH_MIN_INTERVAL_MS * 2 ** Math.min(healthyGapStreak, 5));
    const wait = trigger === 'gap' ? Math.max(0, lastHealthAt + interval - Date.now()) : 0;
    const run: Promise<void> = healthInFlight = (async () => {
        if (wait) await new Promise(r => setTimeout(r, wait));
        lastHealthAt = Date.now();
        const accounts = tradableAccounts();
        if (!accounts.length) return;
        const base = getApiBase();
        const query = createAccountQuery();
        const clockBefore = reasonClock;
        const eventsBefore = eventSequence;
        const epochBefore = connectionEpoch;
        const results = await Promise.allSettled(accounts.map(a => query.read(a.account_type as 'S' | 'F', a,
            current => fetchTradeCacheHealth(current.account_type as 'S' | 'F', current))));
        if (base !== getApiBase()) return;
        // A stale health read must neither change continuity nor trigger a
        // subscription or a cache read using the earlier account list.
        try { query.assertCurrent(); } catch { return; }
        // An older server lacks the route; health only ever adds information,
        // so a failed read leaves every existing reason untouched.
        if (results.some(r => r.status === 'rejected')) {
            if (trigger === 'reconnect') {
                // Continuity after a reconnect is unproven (the sidecar may
                // still be booting after a restart): stop trusting its cache
                // and make sure reports flow again.
                ordersBaseline = false; baselineLostMark = readMark();
                try { await subscribeTradeReports(); }
                catch (e) { for (const key of ['orders', 'positions'] as const) raise(key, 'not-subscribed', subscribeFailureText(e), SUBSCRIBE_CAUSE); }
                schedulePublish();
            }
            return;
        }
        const healths = results.map(r => (r as PromiseFulfilledResult<TradeCacheHealth>).value);
        let notSubscribed = false;
        for (const health of healths) {
            for (const { event_type, reason } of health?.reasons ?? []) {
                if (reason === 'NotSubscribed') { notSubscribed = true; continue; }
                // After an authoritative read every stream has a baseline
                // (update_status sets it), so NoBaseline on reconnect means the
                // sidecar restarted and someone else subscribed first.
                if (reason === 'NoBaseline' && trigger === 'reconnect' && ordersBaseline) { notSubscribed = true; continue; }
                const mapped = HEALTH_REASONS[reason];
                if (!mapped) continue; // NoBaseline alone is normal after subscribing
                raise('orders', ...mapped);
                if (String(event_type).endsWith('Deal')) raise('positions', ...mapped);
            }
        }
        if (notSubscribed) {
            // A lost subscription means the sidecar restarted or dropped it:
            // its cache no longer continues this App's authoritative baseline.
            ordersBaseline = false; baselineLostMark = readMark();
            try { await subscribeTradeReports(); }
            catch (e) { for (const key of ['orders', 'positions'] as const) raise(key, 'not-subscribed', subscribeFailureText(e), SUBSCRIBE_CAUSE); }
        }
        const allHealthy = !notSubscribed && healths.every(h => h?.state === 'Healthy');
        healthyGapStreak = trigger === 'gap' && allHealthy ? healthyGapStreak + 1 : 0;
        if (allHealthy && trigger !== 'manual' && ordersBaseline && !inFlight
            && reasonState.orders.size > 0 && getStreamStatus() === 'live') {
            resyncInFlight = resyncOrdersFromCache(accounts, { clockBefore, eventsBefore, epochBefore }, query);
            await resyncInFlight.finally(() => { resyncInFlight = null; });
        }
        schedulePublish();
    })().finally(() => {
        healthInFlight = null;
        const next = healthQueued;
        healthQueued = null;
        if (next) void checkTradeCacheHealth(next);
    });
    return run;
}

async function resyncOrdersFromCache(accounts: Account[], before: { clockBefore: number; eventsBefore: number; epochBefore: number }, query: ReturnType<typeof createAccountQuery>) {
    const base = getApiBase();
    queryEvents = [];
    queryOverflow = false;
    try {
        const rows = await Promise.all(accounts.map(a => query.read(a.account_type as 'S' | 'F', a,
            current => fetchTrades(current.account_type as 'S' | 'F', current, { refresh: false }))));
        if (base !== getApiBase()) return;
        query.assertCurrent();
        const saved = state.trades;
        const savedGaps = new Set(responseGaps), savedCancelGaps = new Map(cancelGaps);
        const problems: Problem[] = [];
        const merged = accounts.every((account, i) => mergeOrders(account, rows[i]!, accounts, problems, 'upsert'));
        // A local working order the cache does not know means the cache does
        // not continue our baseline (e.g. an external sidecar restart): keep
        // the order, stop trusting the cache and ask for reconciliation.
        const missing = accounts.some((account, i) => saved.some(t => t.account && accountKey(t.account) === accountKey(account)
            && remainingWorkingOrderQuantity(t) > 0 && !rows[i]!.some(r => r.order.id === t.order.id)));
        if (missing) {
            ordersBaseline = false; baselineLostMark = readMark();
            raise('orders', 'projection-failed', '伺服器委託快取缺少本地有效委託，已保留；請手動對帳');
            return;
        }
        // Reports raced the cache read, the stream dropped, or a replay failed:
        // keep the previous view and every reason rather than guess.
        if (!merged || queryOverflow || eventSequence !== before.eventsBefore
            || connectionEpoch !== before.epochBefore || getStreamStatus() !== 'live') {
            state = { ...state, trades: saved };
            responseGaps.clear(); savedGaps.forEach(key => responseGaps.add(key));
            cancelGaps.clear(); savedCancelGaps.forEach((gap, key) => cancelGaps.set(key, gap));
            return;
        }
        resolve('orders', CACHE_RESYNC_RESOLVES, before.clockBefore);
        // A healthy cache settles an ordinary Cancel; a Reject still waits for its Cancel.
        for (const [key, pair] of pendingReturns) if (!pair.reject) pendingReturns.delete(key);
        settleReturns();
        for (const [key, deal] of [...pendingDeals]) {
            if (deal.kind === 'deal' && state.trades.some(t => isDealOf(t, deal))) { pendingDeals.delete(key); applyDeal(deal, true); }
        }
    } catch {
        // A failed cache read keeps existing reasons; the user can reconcile.
    } finally { queryEvents = null; }
}

// Price/quantity changes whose HTTP reply settled without confirming them.
// A successful report for the same order id arriving afterwards that carries
// exactly the requested price / reduction confirms that one mutation.
const awaitingConfirmation = new Map<string, MutationIntent>();
// Recently applied order reports per order id (with their event sequence), so
// a report that beat the HTTP reply can still confirm the settled mutation.
const recentOrderReports = new Map<string, { report: OrderEventReport; sequence: number }[]>();
function rememberOrderReport(report: OrderEventReport) {
    if (report.kind !== 'order') return;
    const list = recentOrderReports.get(report.id) ?? [];
    list.push({ report, sequence: eventSequence });
    if (list.length > 5) list.shift();
    recentOrderReports.delete(report.id);
    recentOrderReports.set(report.id, list);
    if (recentOrderReports.size > 500) recentOrderReports.delete(recentOrderReports.keys().next().value!);
}
function confirmMutation(report: OrderEventReport) {
    if (report.kind !== 'order' || report.failed) return;
    const intent = awaitingConfirmation.get(report.id);
    if (!intent) return;
    const matches = intent.kind === 'price'
        ? report.opType === 'UpdatePrice' && (report.modifiedPrice || report.price) === intent.price
        : report.opType === 'UpdateQty' && report.cancelQuantity === intent.quantity;
    if (!matches) return;
    awaitingConfirmation.delete(report.id);
    resolve('orders', ['mutation-outcome'], undefined, `mutation:${report.id}`);
}

let started = false;
let hasConnected = false;
let downSinceLive = false;
function park(report: OrderEventReport, set: Set<string>) {
    const key = reportKey(report);
    if (!pendingDeals.has(key) && pendingDeals.size >= 500) {
        const oldest = pendingDeals.keys().next().value!;
        pendingDeals.delete(oldest); pendingDealVersions.delete(oldest);
        positionMetaPending.delete(oldest); orderMetaPending.delete(oldest);
        positionMetadataIssues.delete(oldest);
        raise('positions', 'overflow', '等待成交資料超限，請手動更新持倉');
    }
    set.add(key);
    pendingDeals.set(key, report);
    if (!pendingDealVersions.has(key)) pendingDealVersions.set(key, recentPositionDealVersions.get(key) ?? positionDealSequence);
}
// The deal no longer waits for order/contract metadata (it applied, was a
// duplicate, or now fails for another, separately raised reason).
function releasePositionMeta(key: string) {
    const issue = positionMetadataIssues.get(key);
    if (issue?.account) clearPositionProblems(issue.account, issue.code, issue.condition, ['metadata-missing'], new Set([key]));
    positionMetadataIssues.delete(key);
    if (positionMetaPending.delete(key) && positionMetaPending.size === 0) {
        resolve('positions', ['metadata-missing'], undefined, MSG.positionOrderMeta);
        resolve('positions', ['metadata-missing'], undefined, MSG.positionContractMeta);
    }
    if (!orderMetaPending.has(key) && !pendingDeals.has(key)) pendingDealVersions.delete(key);
}
/** `replayed`: the deal comes from pendingDeals (parked for a missing order row
 *  or contract), so it reached us before the read that built the row it now
 *  meets (cache, update_status, order response): deals arriving during an
 *  update_status read are applied by mergeOrders' queryEvents replay
 *  (unflagged), and any report during a cache resync discards that resync.
 *  Such a row may or may not count it already, and so may a row an order
 *  response created (responseGaps) for a live deal: both use projectTradeDeal's
 *  floor rule, which never counts one fill twice. Positions need no flag:
 *  seenFills and the snapshot cutoff already apply each fill at most once. */
function applyDeal(report: OrderEventReport, replayed = false) {
    if (report.kind !== 'deal') return;
    ensurePositionEnvironment();
    const key = reportKey(report);
    const account = dealAccount(report);
    if (!account || !canTrade(account) || reportBody(report)?.subaccount) {
        positionProblem(report, 'unknown-fill', '成交帳戶無法投影至目前持倉，請核對帳戶', false);
        return;
    }
    const knownOrder = dealInView(report, account);
    const fill = positionFill(report, getAccountState().accounts, state.trades);
    if (!fill && report.market === 'stock') stockDealsMissed();
    else if (fill?.account.account_type === 'S') noteStockDeal(fill.account, { key: fill.key, seq: String(reportBody(report)?.exchange_seq ?? ''), code: fill.code, cond: fill.condition, ts: fill.ts * 1000,
        shares: fill.action === 'Buy' ? fill.quantity : -fill.quantity,
        ...(fill.action === 'Sell' && fill.condition === 'Cash' ? { opensShort: () =>
            positionFill(report, getAccountState().accounts, state.trades)?.daytradeShort ?? stockOrderRequestPending(fill.account) } : {}) });
    // responseGaps is empty on the common path: skip building the key for every fill.
    const floor = replayed || (responseGaps.size > 0 && !!report.tradeId && responseGaps.has(orderKey(account, report.tradeId)));
    const trades = projectTradeDeal(state.trades, report, floor);
    if (trades) {
        state = { ...state, trades };
        settleReturns(report.tradeId);
        if (orderMetaPending.delete(key) && orderMetaPending.size === 0) resolve('orders', ['metadata-missing'], undefined, MSG.orderMeta);
    } else if (!knownOrder) {
        // Deal-before-order is documented; the order report/response replays it.
        raise('orders', 'metadata-missing', MSG.orderMeta);
        park(report, orderMetaPending);
        onParked();
    } else {
        raise('orders', 'projection-failed', '成交回報無法套用到委託，委託狀態待對帳');
        if (orderMetaPending.delete(key) && orderMetaPending.size === 0) resolve('orders', ['metadata-missing'], undefined, MSG.orderMeta);
    }
    // Fill identity: the complete event_id (Shioaji 1.7.6+) plus the legacy
    // exchange-sequence key. Either one already applied means a duplicate.
    const eventKey = fillEventIdentity(report);
    const identity = fillIdentity(report);
    if ((identity && seenFills.has(identity)) || (eventKey && seenFills.has(eventKey))) {
        releasePositionMeta(key);
        return;
    }
    const cutoff = fill ? snapshotStarts.get(accountKey(fill.account)) : undefined;
    const received = pendingDealVersions.get(key) ?? recentPositionDealVersions.get(key);
    const afterSnapshot = cutoff !== undefined && received !== undefined && received > cutoff;
    const changedBook = fill && changedSnapshotBooks.get(accountKey(fill.account))?.has(`${snapshotBookKey(fill.code, fill.condition)}:${fill.action}`);
    const c = fill && getCachedContract(fill.code);
    if (fill?.account.account_type === 'F' && !c) {
        park(report, positionMetaPending);
        positionProblem(report, 'metadata-missing', MSG.positionContractMeta);
        if (!pendingContracts.has(fill.code)) {
            const modeVersion = getServerModeVersion();
            pendingContracts.set(fill.code, modeVersion);
            // Metadata only: several fills of a new contract share this lookup.
            void ensureContract(fill.code).then(() => {
                if (modeVersion !== getServerModeVersion()) return;
                for (const [pendingKey, pending] of [...pendingDeals]) {
                    if (positionFill(pending, getAccountState().accounts, state.trades)?.code !== fill.code) continue;
                    pendingDeals.delete(pendingKey);
                    applyDeal(pending, true);
                }
                schedulePublish();
            }).catch(() => {
                // A snapshot or mode change may already have retired this
                // report while the metadata request was still pending.
                if (modeVersion !== getServerModeVersion() || !positionMetaPending.has(key)) return;
                positionProblem(report, 'metadata-missing', '商品資料載入失敗，等待一次對帳');
                schedulePublish();
            }).finally(() => { if (pendingContracts.get(fill.code) === modeVersion) pendingContracts.delete(fill.code); });
        }
        return;
    }
    const multiplier = fill?.account.account_type === 'S' ? 1 : c?.multiplier ?? c?.contract_size ?? 0;
    if (fill?.condition === 'Cash' && fill.action === 'Sell' && fill.daytradeShort === undefined) {
        // A New report may classify the order before the HTTP response adds
        // its request-only short flag. Crossing a snapshot is not evidence
        // that the still-unclassified fill has reached broker accounting.
        park(report, positionMetaPending);
        positionProblem(report, 'unknown-fill', '成交無法安全投影，等待一次對帳');
        return;
    }
    let next: AccountedPosition[] | null = null;
    if (fill && afterSnapshot && !changedBook) {
        const akey = accountKey(fill.account);
        const journal = positionJournals.get(akey) ?? new PositionJournal();
        positionJournals.set(akey, journal);
        if (journal.size < 1000 || journal.has(fill.key)) {
            const mark = tickMark(fill.code, fill.account) ?? state.positions.find(p => inBook(p, fill))?.last_price;
            const baseline = positionBaselines.get(akey);
            // Replays the book's journal (incrementally when the fill is the
            // latest, #508); an unsafe report cannot poison later valid fills.
            const book = journal.add(snapshotBookKey(fill.code, fill.condition), { ...fill, reportKey: key }, {
                baseline: (baseline ?? []).filter(p => inBook(p, fill)), baselineSource: baseline,
                multiplier, mark, futures: fill.account.account_type === 'F',
            });
            if (book) next = [...state.positions.filter(p => !inBook(p, fill)), ...book];
        }
    }
    if (next && fill) {
        rememberFill(fill.key);
        if (eventKey) rememberFill(eventKey);
        state = { ...state, positions: next };
        ledgerDealInRows(fill.account, key);
        const book = positionJournals.get(accountKey(fill.account))?.book(snapshotBookKey(fill.code, fill.condition));
        clearPositionProblems(fill.account, fill.code, fill.condition, ['unknown-fill'], { has: reportKey => !!book?.hasReport(reportKey) });
        const split = next.find(p => 'costUncertain' in p && p.costUncertain && p.code === fill.code
            && p.account && accountKey(p.account) === accountKey(fill.account));
        if (split) positionProblem(report, 'cost-estimate', '部分平倉沖銷券商彙總持倉，FIFO 成本與損益為估算');
        // Flat, or the aggregate lot fully closed: nothing is estimated any more.
        else resolveCostEstimate(fill.account, fill.code);
        prepareQuotes();
        releasePositionMeta(key);
    } else if (!fill && !knownOrder) {
        // Futures open/close needs the order; replay once it arrives.
        park(report, positionMetaPending);
        positionProblem(report, 'metadata-missing', MSG.positionOrderMeta);
    } else if (fill && (!afterSnapshot || changedBook)) {
        // Metadata arrived after this baseline was requested: that earlier
        // read could not establish whether this parked report was included.
        if (positionMetaPending.has(key)) recoveryReports.delete(key);
        positionProblem(report, 'snapshot-boundary', '成交可能已含在持倉快照內，等待一次對帳');
        // Keep the identity/arrival sequence until the next authoritative
        // snapshot even if this report has aged out of the recent-report ring.
        park(report, positionMetaPending);
        releasePositionMeta(key);
    } else {
        positionProblem(report, 'unknown-fill', '成交無法安全投影，等待一次對帳');
        releasePositionMeta(key);
    }
}
const orderInView = (tradeId: string, account: Account) => state.trades.some(t => t.order.id === tradeId && t.account && accountKey(t.account) === accountKey(account));
const dealInView = (deal: DealReport, account: Account) => state.trades.some(t => isDealOf(t, deal) && t.account && accountKey(t.account) === accountKey(account));
/** #489: ids of orders not in the view that this account's parked fills wait
 *  for (the place_order reply was lost, e.g. timed out). */
function ordersAwaitedByDeals(account: Account): Set<string> {
    const ids = new Set<string>();
    for (const deal of pendingDeals.values()) {
        const owner = dealAccount(deal);
        if (deal.kind === 'deal' && owner && accountKey(owner) === accountKey(account) && !dealInView(deal, account)) ids.add(deal.tradeId);
    }
    return ids;
}
/** Replay fills parked for this order (`replayed`: projectTradeDeal's floor rule,
 *  so a row that already counts a fill only gains its detail). */
function releasePendingDeals(tradeId: string) {
    settleReturns(tradeId);
    for (const [key, deal] of [...pendingDeals]) {
        // 共用 id 的另一筆委託出現時，這筆成交繼續等自己的委託
        const owner = deal.kind === 'deal' && deal.tradeId === tradeId ? dealAccount(deal) : undefined;
        if (deal.kind === 'deal' && owner && dealInView(deal, owner)) { pendingDeals.delete(key); applyDeal(deal, true); }
    }
}
/** A cancellation that cancelOrder read back from the order's own account
 *  (Cancelled, cancel_quantity covering the remainder). Reports that arrived
 *  meanwhile (usually the Cancel itself) do not make it "pending": it is
 *  terminal, so it may replace the row unless the row already knows more fills
 *  or cancellations than the read-back row. Returns false to fall back to the
 *  conservative "待確認" path. */
function applyConfirmedCancellation(trade: AccountedTrade): boolean {
    const ref = trade.account ?? trade.order.account;
    if (!ref || (trade.status.status !== 'Cancelled' && trade.status.status !== 'Filled' && !cancelledByQuantity(trade))) return false;
    const rows = state.trades.filter(t => t.order.id === trade.order.id && t.account && accountKey(t.account) === accountKey(ref));
    if (rows.length > 1) return false;
    const current = rows[0];
    if (!current) return false; // no matching local row: keep the conservative path
    if (trade.status.deal_quantity < current.status.deal_quantity || trade.status.cancel_quantity < current.status.cancel_quantity) return false;
    if (trade.status.deal_quantity > current.status.deal_quantity) raise('positions', 'mutation-outcome', '刪單回讀包含新增成交；持倉尚待回報或手動對帳');
    // Keep the local order (original quantity, metadata).
    // Take only the outcome fields; HTTP rows can carry 0 for order_quantity
    // and modified_price, which must not overwrite known local values.
    const cur = current.status.deals ?? [], got = trade.status.deals ?? [];
    const status = { ...current.status, status: trade.status.status, status_code: trade.status.status_code || current.status.status_code,
        deal_quantity: trade.status.deal_quantity, cancel_quantity: trade.status.cancel_quantity,
        deals: got.length >= cur.length ? got : cur };
    state = { ...state, trades: state.trades.map(t => t === current ? { ...current, status } : t) };
    // The order is terminal and read back: an earlier unconfirmed change or
    // cancel of this same order no longer needs reconciling.
    awaitingConfirmation.delete(trade.order.id);
    settleReturns(trade.order.id);
    takeMutationIntent(trade.order.id); // a leftover (e.g. broadcast from a popout) intent is moot now
    resolve('orders', ['mutation-outcome'], undefined, `mutation:${trade.order.id}`);
    return true;
}
/** Start the shared trading store outside React (idempotent; the hook's
 *  mount effect then finds it running). Boot calls this at page load on
 *  the reload into a server already known healthy, so the first accounts
 *  + positions/orders read overlaps the dashboard's first render instead of
 *  waiting for it (#142: ~1.5 s of render, then ~2.4 s to positions). */
export function startTradingState() { start(); }

function start() {
    if (started) return;
    started = true;
    if (isMirror) { channel?.postMessage({ kind: 'request' }); return; }
    const stateHeartbeat = setInterval(publish, 1000);
    // 模擬回報背景重試（#507）：狀態變了就更新委託、持倉（及帳務，若它也記著訂閱失敗）的狀態文字。
    // 重試成功時先改成「正在重新對帳」，等對帳讀取成功才由它清掉（訂閱中斷期間可能漏了回報）
    const subscribeScopes = (): [TradingQueryScope, ReconcileReason][] => [
        ['orders', 'not-subscribed'], ['positions', 'not-subscribed'],
        ...(reasonState.account.get('query-failed')?.has(SUBSCRIBE_CAUSE) ? [['account', 'query-failed'] as [TradingQueryScope, ReconcileReason]] : []),
    ];
    const stopPaperReport = onPaperReportStatus((event, error) => {
        const text = paperReportStatusText();
        if (text) {
            for (const [key, reason] of subscribeScopes()) raise(key, reason, text, SUBSCRIBE_CAUSE);
        } else {
            const recovered = event === 'recovered';
            const scopes = subscribeScopes().filter(([key, reason]) => {
                const cause = reasonState[key].get(reason)?.get(SUBSCRIBE_CAUSE);
                return cause && PAPER_TEXTS.has(cause.message);
            });
            // 取消（伺服器停止、重啟、帳戶異動）或遇到其他錯誤：不再寫「正在重試／未接上」
            const replacement = recovered ? PAPER_REPORT_RECOVERED : error !== undefined ? subscribeFailureText(error) : SUBSCRIBE_RETRY_HINT;
            for (const [key, reason] of scopes) raise(key, reason, replacement, SUBSCRIBE_CAUSE);
            if (recovered) void recoveryRefresh(scopes.some(([key]) => key === 'account') ? queryScopes : ['positions', 'orders']);
        }
        schedulePublish();
    });
    const mutationBaselines = new Map<string, { trade: AccountedTrade | undefined; sequence: number }>();
    const stopMutations = onTradeMutation(event => {
        if (event.phase === 'begin') {
            const matches = state.trades.filter(t => t.order.id === event.tradeId);
            if (mutationBaselines.size >= 500) mutationBaselines.delete(mutationBaselines.keys().next().value!);
            mutationBaselines.set(event.token, { trade: matches.length === 1 ? matches[0] : undefined, sequence: eventSequence });
            return;
        }
        const baseline = mutationBaselines.get(event.token);
        const old = baseline?.trade;
        mutationBaselines.delete(event.token);
        const trade = event.trade;
        if (event.confirmed && trade?.order.id === event.tradeId && applyConfirmedCancellation(trade)) {
            noteOrderChange();
            if (queryEvents) queryOverflow = true;
            schedulePublish();
            return;
        }
        const account = trade?.order?.account;
        // Preserve every newer SSE/snapshot result. Never insert an unknown or
        // ambiguously scoped response, nor turn an old working state into finality.
        const sameAccount = old?.account && account && accountKey(old.account) === accountKey(account);
        if (old && baseline?.sequence === eventSequence && state.trades.includes(old) && sameAccount && trade?.order.id === event.tradeId
            && ['Cancelled', 'Filled'].includes(trade.status.status)
            && trade.status.deal_quantity >= old.status.deal_quantity
            && trade.status.cancel_quantity >= old.status.cancel_quantity) {
            if (trade.status.deal_quantity > old.status.deal_quantity) raise('positions', 'mutation-outcome', '刪單／改單回應包含新增成交；持倉尚待回報或手動對帳');
            state = { ...state, trades: state.trades.map(t => t === old ? { ...trade, account: old.account } : t) };
        } else {
            // One cause per order: a later matching report clears only this one.
            raise('orders', 'mutation-outcome', '刪單／改單結果待確認；請手動更新委託，不要自動重送', `mutation:${event.tradeId}`);
            const intent = takeMutationIntent(event.tradeId);
            if (intent && event.trade) {
                if (awaitingConfirmation.size >= 500) awaitingConfirmation.delete(awaitingConfirmation.keys().next().value!);
                awaitingConfirmation.set(event.tradeId, intent);
                // The confirming report may have arrived before the reply.
                if (baseline) for (const { report, sequence } of recentOrderReports.get(event.tradeId) ?? []) {
                    if (sequence > baseline.sequence) confirmMutation(report);
                }
            } else awaitingConfirmation.delete(event.tradeId);
        }
        noteOrderChange();
        if (queryEvents) queryOverflow = true;
        schedulePublish();
    });
    const stopResponses = onTradeResponse(({ trade, account: requestedAccount }) => {
        const ref = trade.order.account ?? requestedAccount;
        const account = getAccountState().accounts.find(a => canTrade(a) && a.account_type === ref?.account_type
            && a.account_id === ref?.account_id && a.broker_id === ref?.broker_id);
        if (!account) return;
        const old = state.trades.find(t => t.order.id === trade.order.id && t.account && accountKey(t.account) === accountKey(account));
        // A response may arrive after newer reports. Keep their quantities,
        // prices/status and only enrich metadata missing from the event schema.
        if (old) {
            state = { ...state, trades: state.trades.map(t => t !== old ? t : { ...t, order: { ...t.order,
                custom_field: t.order.custom_field || trade.order.custom_field,
                price_type: t.order.price_type || trade.order.price_type,
                order_type: t.order.order_type || trade.order.order_type } }) };
        } else {
            state = { ...state, trades: [...state.trades, { ...trade, account }] };
            const listed = (Array.isArray(trade.status.deals) ? trade.status.deals : []).reduce((n, d) => n + d.quantity, 0);
            if (trade.order.id && trade.status.deal_quantity > listed) {
                if (responseGaps.size >= 1000) responseGaps.delete(responseGaps.values().next().value!);
                responseGaps.add(orderKey(account, trade.order.id));
            }
        }
        // A native New event can omit full_code before the HTTP response has
        // supplied canonical metadata. Replay only the same account/id and code.
        const pendingKey = `${account.account_type === 'S' ? 'stock' : 'futures'}:${account.broker_id}:${account.account_id}:${trade.order.id}`;
        const pendingOrder = pendingOrders.get(pendingKey);
        if (pendingOrder && !old
            && ['PendingSubmit', 'PreSubmitted', 'Inactive'].includes(trade.status.status)
            && (!pendingOrder.ts || pendingOrder.ts >= (orderTimes.get(pendingKey) ?? 0))) {
            const body = reportBody(pendingOrder);
            const eventContract = body?.contract as { code?: string; full_code?: string } | undefined;
            const canonical = trade.contract.target_code || trade.contract.code;
            if ((eventContract?.full_code || eventContract?.code) === canonical) {
                const projected = projectOrderReport(state.trades, pendingOrder, getAccountState().accounts);
                if (projected) {
                    state = { ...state, trades: projected };
                    noteOrderTime(pendingKey, pendingOrder);
                    pendingOrders.delete(pendingKey);
                    if (pendingReportKeys.delete(pendingKey) && pendingReportKeys.size === 0) resolve('orders', ['pending-report'], undefined, MSG.pendingReport);
                }
            }
        }
        // Do not allow an in-flight snapshot to overwrite a response that was
        // received afterwards; the user can explicitly reconcile once settled.
        noteOrderChange();
        if (queryEvents) queryOverflow = true;
        releasePendingDeals(trade.order.id);
        schedulePublish();
    });
    // a background-engine New report parked before the engine's snapshot
    // named its order id: try it again once the id is known
    const stopHints = onOrderCodeHintsChanged(() => {
        let changed = false;
        for (const [key, pending] of [...pendingOrders]) {
            const ref = (reportBody(pending)?.order as { account?: { broker_id?: string; account_id?: string } })?.account;
            const code = orderCodeHint(pending.id, ref);
            if (!code) continue;
            const projected = projectOrderReport(state.trades, pending, getAccountState().accounts, code);
            if (!projected) continue;
            state = { ...state, trades: projected };
            noteOrderTime(key, pending);
            pendingOrders.delete(key);
            if (pendingReportKeys.delete(key) && pendingReportKeys.size === 0) resolve('orders', ['pending-report'], undefined, MSG.pendingReport);
            releasePendingDeals(pending.id);
            changed = true;
        }
        // a cash sell parked for its 當沖先賣 flag: the engine may now name
        // the conditions it sent the order with
        for (const [key, deal] of [...pendingDeals]) {
            if (deal.kind !== 'deal' || !positionMetaPending.has(key) || orderMetaPending.has(key)) continue;
            const fill = positionFill(deal, getAccountState().accounts, state.trades);
            if (fill?.condition !== 'Cash' || fill.action !== 'Sell' || fill.daytradeShort === undefined) continue;
            pendingDeals.delete(key);
            applyDeal(deal);
            changed = true;
        }
        if (changed) schedulePublish();
    });
    const stopOrders = onOrderEvent(report => {
        // 美股（H）回報由 us-trading-state 處理，不影響台股的快照邊界與對帳原因
        if (report.market === 'us') return;
        ensurePositionEnvironment();
        eventSequence++;
        noteOrderChange();
        if (report.market === 'stock' && report.kind === 'deal' && report.ts) noteExchangeTime(report.ts * 1000);
        if (queryEvents && queryEvents.length >= 1000) queryOverflow = true;
        // A nonempty ID outside the supported v1 format cannot show gaps; keep
        // the report but say so. Empty IDs (pre-1.7.6/history) use legacy paths.
        if (report.eventId && !parseEventId(report.eventId)) {
            raise('orders', 'untrackable-event', MSG.untrackable);
            if (report.kind === 'deal') raise('positions', 'untrackable-event', MSG.untrackable);
        }
        // Normal fills stay local. Only unsafe fills coalesce one scoped
        // position recovery query; they never trigger order/account polling.
        if (report.kind === 'deal') {
            const identity = fillIdentity(report);
            const eventId = fillEventIdentity(report);
            if (!(identity && seenFills.has(identity)) && !(eventId && seenFills.has(eventId))
                && !recentPositionDeals.has(reportKey(report)) && !pendingDealVersions.has(reportKey(report))) {
                const account = dealAccount(report);
                const version = ++positionDealSequence;
                if (account && canTrade(account) && !reportBody(report)?.subaccount) accountDealVersions.set(accountKey(account), version);
                if (recentPositionDeals.size >= 1000) {
                    const oldest = recentPositionDeals.keys().next().value!;
                    recentPositionDeals.delete(oldest); recentPositionDealVersions.delete(oldest);
                }
                recentPositionDeals.set(reportKey(report), report);
                const body = reportBody(report);
                if (account?.account_type === 'F' && canTrade(account) && !body?.subaccount && (report.action === 'Buy' || report.action === 'Sell')) {
                    const row = body?.full_code ? undefined : state.trades.find(t => isDealOf(t, report) && t.account && accountKey(t.account) === accountKey(account));
                    noteLedgerDeal(account, String(body?.full_code || row?.contract.target_code || row?.contract.code || report.code),
                        { key: reportKey(report), tradeId: report.tradeId, action: report.action, quantity: report.quantity, at: Date.now() });
                }
                recentPositionDealVersions.set(reportKey(report), version);
            }
            if (queryEvents && queryEvents.length < 1000) queryEvents.push(report);
            applyDeal(report);
        }
        else {
            const ref = (reportBody(report)?.order as { account?: { broker_id?: string; account_id?: string } })?.account;
            const rowId = orderRowId({ order: report, account: { account_type: report.market === 'futures' ? 'F' : 'S', broker_id: ref?.broker_id ?? '', account_id: ref?.account_id ?? '' } });
            const key = `${report.market}:${ref?.broker_id}:${ref?.account_id}:${rowId}`;
            noteOrderReport(report); // debug trace only (VITE_DEBUG_ORDER_TRACE=1)
            const returned = isExchangeReturn(report);
            const ended = returned || (report.market === 'futures' && report.opType === 'Cancel' && report.opCode === '00');
            const owner = ended ? tradableAccounts().find(a => a.account_type === 'F' && a.broker_id === ref?.broker_id && a.account_id === ref.account_id) : undefined;
            const returnKey = owner && report.id && report.ordno ? `${orderKey(owner, report.id)}:${report.ordno}` : '';
            if (report.ts && report.ts < (orderTimes.get(key) ?? 0) && !returned && !pendingReturns.has(returnKey)) {
                // Its price is superseded, its lots are not.
                if (isFuturesReduction(report)) { raise('orders', 'projection-failed', '減量回報晚到，剩餘數量待手動對帳'); schedulePublish(); }
                return;
            }
            if (queryEvents && queryEvents.length < 1000) queryEvents.push(report);
            const maybeRead = isFuturesReduction(report) && report.cancelQuantity <= (cancelGaps.get(`F:${ref?.broker_id}:${ref?.account_id}:${rowId}`) ?? 0);
            const trades = returned || maybeRead ? null : projectOrderReport(state.trades, report, getAccountState().accounts, orderCodeHint(report.id, ref));
            if (!trades && owner && returnKey) {
                if (pendingReturns.size >= 500 && !pendingReturns.has(returnKey)) {
                    pendingReturns.delete(pendingReturns.keys().next().value!);
                    raise('orders', 'overflow', '待確認的刪單或退單過多，請手動更新委託');
                }
                const pair = pendingReturns.get(returnKey) ?? {};
                if (returned) pair.reject = report;
                else pair.cancel = report;
                pendingReturns.set(returnKey, pair);
                settleReturns(report.id);
                if (pendingReturns.has(returnKey) && !orderInView(report.id, owner)) onParked();
            } else if (trades) {
                state = { ...state, trades };
                noteOrderTime(key, report);
                releasePendingDeals(report.id);
                rememberOrderReport(report);
                confirmMutation(report);
                settleQtyChange(report);
                // 證券減量被拒的回報帶自己的編號，用書號認。回報沒有請求編號：連送兩次減量時，前一次晚到的拒絕也會放開
                if (report.kind === 'order' && report.failed && report.opType === 'UpdateQty') settleQtyChange({ ...report, id: state.trades.find(t => isOperationReportOf(t, report))?.order.id });
            } else {
                const known = state.trades.some(t => t.order.id === report.id);
                const previous = pendingOrders.get(key);
                if (report.opType === 'New' && (!previous?.ts || (report.ts ?? 0) >= previous.ts)) {
                    if (pendingOrders.size >= 500 && !pendingOrders.has(key)) pendingOrders.delete(pendingOrders.keys().next().value!);
                    pendingOrders.set(key, report);
                }
                if (known) raise('orders', 'projection-failed', '回報與已知委託不一致；委託快照待手動對帳');
                else {
                    if (pendingReportKeys.size < 500) pendingReportKeys.add(key);
                    raise('orders', 'pending-report', MSG.pendingReport);
                    onParked();
                }
            }
        }
        schedulePublish();
    });
    // A report this window cannot correlate (the order was placed in another window or the
    // desktop App, and simulation New reports carry no full_code) would otherwise wait for a
    // manual read. Give the order's own response a short grace, then let the cache-only health
    // path (refresh:false, no accounting quota) resync it. Bursts share one check.
    let parkedTimer: ReturnType<typeof setTimeout> | null = null;
    // A cache resync is discarded when any report arrives during it, so one check can come
    // back empty-handed: check again (still cache-only, no accounting quota), at most
    // PARKED_CHECKS times per parked burst, while the report stays parked.
    let parkedChecks = 0;
    const stillParked = () => reasonState.orders.has('pending-report') || reasonState.orders.has('metadata-missing') || pendingReturns.size > 0;
    const scheduleParkedCheck = () => {
        if (parkedTimer) return;
        parkedTimer = setTimeout(() => {
            parkedTimer = null;
            const check = () => {
                if (!stillParked()) return;
                parkedChecks += 1;
                void checkTradeCacheHealth('parked').then(() => {
                    if (stillParked() && parkedChecks < PARKED_CHECKS) scheduleParkedCheck();
                });
            };
            // A read in flight (e.g. the scoped position recovery the same parked
            // fill queued) would make the health check skip its cache resync:
            // check once it has settled, and only if the report is still parked.
            const busy = inFlight ?? resyncInFlight;
            if (busy) void busy.catch(() => undefined).finally(check);
            else check();
        }, 1500);
    };
    onParked = () => {
        parkedChecks = 0;
        scheduleParkedCheck();
    };
    // A skipped event_id may still arrive late: surface it (and read the
    // cache-only health) only if it is still missing after a short grace.
    const gapTimers = new Set<ReturnType<typeof setTimeout>>();
    const stopGaps = reportLedger.onGap((base, opened) => {
        const timer = setTimeout(() => {
            gapTimers.delete(timer);
            if (base !== getApiBase()) return;
            const kinds = reportLedger.takeGaps(base, opened);
            if (!kinds.size) return;
            raise('orders', 'sequence-gap', '回報序號跳號，可能漏收；請手動對帳');
            if (kinds.has('deal')) raise('positions', 'sequence-gap', '成交回報序號跳號，可能漏收；持倉待對帳');
            schedulePublish();
            void checkTradeCacheHealth('gap');
        }, 1500);
        gapTimers.add(timer);
    });
    const stopTicks = onAnyTick(tick => {
        // day ticks of the Taiwan market only: their date is the calendar's
        if (!tick.us && tick.time >= '08:45' && tick.time < '14:30') noteExchangeTime(Date.parse(`${tick.date.replaceAll('/', '-')}T${tick.time.slice(0, 8)}+08:00`));
        const price = Number(tick.close);
        if (!Number.isFinite(price) || price <= 0 || tick.simtrade) return;
        if (lastTicks.size >= 2000 && !lastTicks.has(tick.code)) lastTicks.clear();
        lastTicks.set(tick.code, { price, at: Date.now() });
        let changed = false;
        const positions = state.positions.map(p => {
            if (p.code !== tick.code) return p;
            const c = getCachedContract(p.code);
            const multiplier = p.account?.account_type === 'S' ? 1 : c?.multiplier ?? c?.contract_size ?? 0;
            const next = markPosition(p, price, multiplier);
            changed ||= next !== p;
            return next;
        });
        if (changed) { state = { ...state, positions }; schedulePublish(); }
    });
    // Until boot confirms a healthy server (not started, stopped, warming up)
    // a live stream proves nothing: no first read, and a drop is no report gap.
    const statusChanged = () => {
        const live = getStreamStatus() === 'live';
        const confirmed = serverReadsReady();
        if (live && !hasConnected) { if (confirmed) { hasConnected = true; void refreshTradingState(); } }
        else if (live && downSinceLive) {
            downSinceLive = false;
            lastTicks.clear(); // a restarted stream may resume after a gap
            void checkTradeCacheHealth('reconnect');
        } else if (!live && hasConnected) {
            connectionEpoch++;
            downSinceLive = true;
            lastTicks.clear();
            const message = getStreamStatus() === 'stale'
                ? '串流逾時沒有心跳，期間可能漏收回報；重新連線後請手動對帳'
                : '串流曾中斷；重新連線後請手動對帳';
            if (confirmed) for (const key of queryScopes) raise(key, 'disconnect', message);
            publish();
        }
    };
    const stopStatus = subscribeStatusStore(statusChanged);
    const stopIdentity = subscribeServerIdentity(statusChanged);
    import.meta.hot?.dispose(() => {
        stopMutations(); stopPaperReport(); stopResponses(); stopOrders(); stopHints(); stopGaps(); gapTimers.forEach(clearTimeout); if (parkedTimer) clearTimeout(parkedTimer); onParked = () => {}; stopTicks(); lastTicks.clear(); stopStatus(); stopIdentity(); channel?.close();
        positionQuotes.forEach(entry => entry.release?.());
        if (publishTimer) clearTimeout(publishTimer);
        if (positionReadTimer) clearTimeout(positionReadTimer);
        clearInterval(stateHeartbeat);
        invalidateTradingMirror();
    });
    ensureStream();
    statusChanged();
}

export const getTradingState = () => state;
/** Whether cancel confirmation may read the sidecar cache (refresh:false):
 *  the same continuity as tradeCacheContinuous (health is not required — a
 *  cache row only ever confirms, a stale cache can only fail to confirm).
 *  Otherwise it goes straight to one refresh:true read. */
export function cancelCacheTrusted() {
    return isMirror ? getTradingMirrorFresh() && mirroredCacheContinuous : tradeCacheContinuous();
}
/** Local projection shows this account's order Cancelled (report-driven).
 *  Timing hint only — never a cancellation confirmation. */
export function locallyCancelled(tradeId: string, account: { account_type: string; broker_id: string; account_id: string }) {
    return state.trades.some(t => t.order.id === tradeId && t.account && accountKey(t.account) === accountKey(account)
        && t.status.status === 'Cancelled');
}
/** 改價回報所屬委託的未成交量，和委託列同一個來源；找不到委託列時回 undefined。
 * 其他通路的期貨委託序號是 000000，不同委託共用同一個 id，分不出是哪一筆，也回 undefined。 */
export function reportedOrderRemaining(report: OrderEventReport): number | undefined {
    if (report.kind !== 'order' || report.market === 'us' || report.opType !== 'UpdatePrice' || !hasOrderNo(report.seqno)) return undefined;
    const ref = (reportBody(report)?.order as { account?: { broker_id?: string; account_id?: string } } | undefined)?.account;
    if (!ref?.broker_id || !ref.account_id) return undefined;
    const row = findOrderRow(state.trades, report.id,
        { account_type: report.market === 'stock' ? 'S' : 'F', broker_id: ref.broker_id, account_id: ref.account_id });
    return row ? remainingWorkingOrderQuantity(row) : undefined;
}
/** An authoritative orders read happened on this sidecar instance and no
 *  restart has been detected since (order mutation preflight uses this). */
export function hasOrdersBaseline() { return !isMirror && ordersBaseline; }
/** Read mark at the last baseline loss (0 in mirrors / before any loss): the
 *  no-baseline preflight may share any authoritative read started after it. */
export function ordersBaselineLostMark() { return isMirror ? 0 : baselineLostMark; }
/** Cache-only order reads (refresh:false) are trustworthy only while this App
 *  holds an authoritative baseline on the same sidecar instance and has not
 *  missed reports since; callers must still require every health Healthy. */
export function tradeCacheContinuous() {
    return !isMirror && ordersBaseline && getStreamStatus() === 'live' && !reasonState.orders.has('disconnect');
}
/** The last successful position reads of this account, oldest first; none
 * while its result does not count (left the list, being read again). */
export function positionReadsOf(account: Pick<Account, 'account_type' | 'broker_id' | 'account_id'>): readonly PositionRead[] {
    const key = accountKey(account);
    return state.positionStatusByAccount?.[key] === 'ready' ? readHistory.get(key) ?? [] : [];
}
export function subscribeTradingState(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
// Order actions wait for active reports. They must not fan out accounting reads.
export function tradingActionObserved() { /* reports drive the shared view */ }
export function useTradingState() {
    useEffect(start, []);
    const accounts = useAccounts();
    const current = useSyncExternalStore(subscribeTradingState, getTradingState);
    return { ...current,
        balance: current.funds?.find(f => accounts.selectedStock && accountKey(f.account) === accountKey(accounts.selectedStock))?.balance,
        margin: current.funds?.find(f => accounts.selectedFutures && accountKey(f.account) === accountKey(accounts.selectedFutures))?.margin,
    };
}
