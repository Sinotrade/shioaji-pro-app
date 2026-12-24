import { bookNo, hasBookNo, isSharedOrder, otherBookNo, SharedOrderError } from './shared-order';
import { sameTradingDay } from './conditional/session';
import { canTrade } from './account-tradable';
import { createAccountQuery } from './account-query';
import { getApiBase, isTauri } from './runtime';
import { beginOrderTrace, finishOrderTrace, ORDER_TRACE_ENABLED, traceResponse, traceSet, traceTrade, type OrderTraceKind, type OrderTraceRecord } from './order-trace';
import { isAgentHarnessEnabled } from './agent-harness-state';
import { isMainWindow } from './main-window-commands';
import { remainingWorkingOrderQuantity } from './working-order-quantity';
import { noteMutationIntent } from './mutation-intent';
import { guardQtyChange } from './qty-change-guard';
import { isOddLot, ODD_LOT_NO_PRICE_UPDATE, stockOrderProblem } from './odd-lot';
import { warrantOrderProblem } from './warrant-rules';
import { futuresOrderProblem } from './order-conditions';
import { FuturesGapError, futuresGapProblem } from './futures-gap';
import { markConfirmedCancellation, observeTradeMutation, onTradeMutation, type CancelWait } from './trade-mutations';
import { createCancelBatch, isCancelUnconfirmed, readMark, sharedAuthoritativeTrades, verifyCancellation, type CancelBatchMember } from './cancel-verification';
import { observeMarketSnapshots } from './market-snapshot-store';
import { observeTradeResponse } from './trade-observations';
import { unbookedKind } from './order-status-label';
import { isResultUnknown, rememberSent, resultUnknownError, withUnknownResult, type SentOrder } from './order-refusal';
import { reconcileAfterUnknownOutcome } from './order-outcome';
import { beginStockOrderRequest, noteStockOrderConditions } from './stock-order-conditions';
import { beginServerInfoRequest, captureServerMode, knownServerInfo, observeServerInfo } from './server-info-store';
// src/lib/shioaji.ts
// 改送單、刪單、改單之前，先讀 docs/design/ux-guidelines.md〈交易安全〉。

import { accountFor, getAccountState } from './account-store';
import { apiDelete, apiGet, apiGetWithStatus, apiPost, apiPut, shouldProxyAgentHarnessMutation } from './api';
import { confirmedAnswer, sameMembers, sameStored, stillListed, WatchlistWriteError } from './watchlist-confirm';
import { isExpiredMember } from './watchlist-expired';
import {
    registerCapabilitySubscription,
    registerSubscription,
    registerSubscriptionRaw,
    getRegisteredSubscription,
    resubscribeUsTicks,
    retainUsQuoteStreams,
    withUsTickLock,
    withStreamTimeout,
    ensureUsTickKind,
    isDefiniteStreamFailure,
    dropUsTickKind,
    otherUsTickKind,
    scheduleUsTickReconcile,
    setUsTickReconcile,
    unregisterCapabilitySubscription,
    unregisterSubscription,
} from './stream';
import type {
    ContractBase,
    ContractInfo,
    Region,
    SecurityType,
    TickBandsResponse,
} from './types/contract';
import type { Health } from './types/health';
import type {
    ContributionRanking,
    KBars,
    QuoteTypeName,
    ScannerExchange,
    ScannerItem,
    ScannerRule,
    ScannerType,
    Snapshot,
    SubscriptionResponse,
} from './types/market';
import type {
    FuturesOrderReq,
    StockOrderReq,
    Trade,
    TradeCacheHealth,
} from './types/order';
import type {
    Account,
    AccountBalance,
    AccountTypeName,
    FuturePosition,
    Margin,
    StockPosition,
} from './types/portfolio';
import type { HistoryTicks } from './types/tick';
import { contractMarket } from './contract-market';
import { todayStr } from './utils/date';
import { profitLossCacheKey, withProfitLossCache } from './profit-loss-cache-lock';
import { usIndexLinkKey, usLinkKey } from './contract-key';
import { ensureWarrantContracts, warrantContractsReady } from './warrant-preload';
import { US_QUOTE_TYPES, usSubscriptionBody } from './us/us-quotes';
import { isUsTickFullRejection, noteUsTickFullRejected, rememberedUsTickWire, rememberUsTickWire, usTickWire } from './us/us-tick-wire';

export interface ServerInfo {
    name: string;
    version: string;
    description: string;
    protocols: string[];
    simulation: boolean;
    /** SDK 1.7.8+：sidecar 程序的 instance id（每次啟動不同） */
    instance_id?: string;
    agent_harness?: Health['agent_harness'];
}

/** 美股合約（region US）：beta 沒有即時報價，也不走台股下單路徑 */
export function isUsContract(c: Pick<ContractBase, 'region'> | null | undefined): boolean {
    return c?.region === 'US';
}

const US_NO_QUOTES = '美股這個版本沒有即時行情';
const US_INDEX_QUOTE_ONLY = '美股指數只有指數報價，沒有逐筆與五檔';

/** 美股指數（SDK 1.8.1，NASDAQ）：不可下單、只有 quote_idx 報價 */
export function isUsIndexContract(c: Pick<ContractBase, 'region' | 'security_type'> | null | undefined): boolean {
    return c?.region === 'US' && c.security_type === 'IND';
}

/**
 * 美股指數訂閱：任何 quote_type 伺服器都訂 IS/v1/IDX/NASDAQ/{code}，推送走既有的
 * quote_idx SSE（不需要美股 SSE）。只接受 Quote，和台股指數（subscribeContractQuotes）一致；
 * 登記 key 用 `US:IND:CODE`，重連重播不和台股或同代碼個股相撞。
 */
function usIndexSubscriptionBody(contract: ContractBase) {
    return {
        security_type: 'IND',
        region: 'US',
        exchange: contract.exchange ?? 'NASDAQ',
        code: contract.code.trim().toUpperCase(),
        target_code: null,
        quote_type: 'Quote',
        intraday_odd: false,
    };
}

function subscribeUsIndexQuote(contract: ContractBase, quoteType: QuoteTypeName, oddLot: boolean) {
    if (oddLot || quoteType !== 'Quote') return Promise.reject(new Error(US_INDEX_QUOTE_ONLY));
    const body = usIndexSubscriptionBody(contract);
    return apiPost<SubscriptionResponse>('/api/v1/stream/subscribe', body).then((response) => {
        if (!response.success) throw new Error(response.message || '行情訂閱失敗');
        registerSubscriptionRaw(usIndexLinkKey(body.code), 'Quote', body);
        return response;
    });
}

function unsubscribeUsIndexQuote(contract: ContractBase, quoteType: QuoteTypeName, oddLot: boolean) {
    if (oddLot || quoteType !== 'Quote') return Promise.resolve({ success: true, message: '' } as SubscriptionResponse);
    const { quote_type, intraday_odd, ...key } = usIndexSubscriptionBody(contract);
    return apiPost<SubscriptionResponse>('/api/v1/stream/unsubscribe', { ...key, quote_type, intraday_odd }).then((response) => {
        if (!response.success) throw new Error(response.message || '取消行情訂閱失敗');
        unregisterSubscription(usIndexLinkKey(key.code), 'Quote');
        return response;
    });
}
const US_TW_ORDER_PATH = '美股請用下單或閃電面板下單；這個下單路徑只支援台股';

function contractKey(c: ContractBase) {
    return {
        security_type: c.security_type,
        region: c.region ?? 'TW',
        exchange: c.exchange,
        code: c.code,
        target_code: c.target_code || null,
    };
}

// 行情 API 的 contract 參數：組合商品（帶 combo meta 的合成合約）
// 需送腳陣列，一般合約送 flat key — 訂閱/快照/ticks/kbars 共用
function marketDataContract(c: ContractBase) {
    const combo = (c as { combo?: { legs: unknown; combo_type: unknown } })
        .combo;
    return combo
        ? { legs: combo.legs, combo_type: combo.combo_type }
        : contractKey(c);
}

function streamContractKey(c: ContractBase) {
    return {
        security_type: c.security_type,
        exchange: c.exchange,
        code: c.code,
        target_code: c.target_code || null,
    };
}

// ---- health / info / auth ----

const isHealthReport = (body: unknown): body is Health =>
    typeof body === 'object' && body !== null && typeof (body as { status?: unknown }).status === 'string';

// signal: lets a poller abort a hung probe so attempts never overlap.
// /health answers 503 with the same report while the broker session is
// recovering, and (SDK 1.8.1+) after it disconnected on a 401 (token revoked
// or banned): read that report instead of treating the server as unreachable,
// so the panel can say why. serverHealthReady still rejects it.
export function fetchHealth(opts?: { signal?: AbortSignal }) {
    return apiGetWithStatus<Health>('/api/v1/health', [503], isHealthReport, opts).then(r => r.body);
}

export function fetchInfo() {
    // Ordered per API base so a slow or failed earlier call cannot overwrite
    // a newer response; the caller still gets its own result/error unchanged.
    const request = beginServerInfoRequest();
    return apiGet<ServerInfo>('/api/v1/info').then(info => {
        observeServerInfo(request, info);
        return info;
    }, error => {
        observeServerInfo(request, undefined);
        throw error;
    });
}

export function fetchAccounts() {
    return apiGet<Account[]>('/api/v1/auth/accounts');
}

// CA expiry for a person_id — production orders fail (400) without an active,
// unexpired CA. Returns the expire time so the panel can show 有效/過期.
export function fetchCaExpire(personId: string) {
    return apiGet<{ person_id: string; expire_time: string }>(
        `/api/v1/auth/ca_expiretime?person_id=${encodeURIComponent(personId)}`,
    );
}

export async function subscribeTradeEvents(account: {
    broker_id: string;
    account_id: string;
    account_type: string;
}) {
    const query = createAccountQuery();
    const current = query.account(account.account_type as AccountTypeName, account);
    return apiPost<unknown>('/api/v1/auth/subscribe_trade', {
        broker_id: current.broker_id,
        account_id: current.account_id,
        account_type: current.account_type,
    }, { beforeDispatch: query.assertCurrent });
}

// ---- contracts ----

const LEGACY_INDEX_CODES: Record<string, string> = {
    '001': 'IX0001',
    '015': 'IX0010',
    '016': 'IX0011',
    '017': 'IX0012',
    '018': 'IX0016',
    '019': 'IX0017',
    '020': 'IX0018',
    '021': 'IX0021',
    '022': 'IX0022',
    '023': 'IX0023',
    '024': 'IX0024',
    '025': 'IX0025',
    '026': 'IX0026',
    '028': 'IX0036',
    '029': 'IX0037',
    '030': 'IX0038',
    '031': 'IX0039',
    '032': 'IX0040',
    '035': 'IX0041',
    '036': 'IX0028',
    '037': 'IX0029',
    '038': 'IX0030',
    '039': 'IX0031',
    '040': 'IX0032',
    '041': 'IX0033',
    '042': 'IX0034',
    '043': 'IX0035',
};

export function normalizeContractCode(
    code: string,
    securityType?: SecurityType,
) {
    const normalized = code.trim().toUpperCase();
    return securityType === 'IND' || normalized in LEGACY_INDEX_CODES
        ? (LEGACY_INDEX_CODES[normalized] ?? normalized)
        : normalized;
}

export interface ContractsQueryResponse {
    contracts: ContractBase[];
    security_type: Exclude<SecurityType, null>;
    region: string;
    total: number;
    page?: number;
    page_size?: number;
    max_page?: number;
}

export interface ContractRoot {
    root: string;
    name: string;
}

export interface WarrantUnderlying {
    underlying_code: string;
    name?: string | null;
    warrant_count?: number;
}

function contractQuery(params: Record<string, string | number | undefined>) {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') qs.set(key, String(value));
    }
    return qs.size ? `?${qs.toString()}` : '';
}

export function fetchContractBase(code: string, securityType?: SecurityType, opts?: { signal?: AbortSignal }) {
    const normalized = normalizeContractCode(code, securityType);
    return apiGet<ContractBase>(
        `/api/v1/data/contracts/${encodeURIComponent(normalized)}${contractQuery({
            security_type: securityType ?? undefined,
            region: 'TW',
        })}`,
        opts,
    );
}

export function fetchContractInfo(code: string, securityType?: SecurityType, opts?: { signal?: AbortSignal }) {
    const normalized = normalizeContractCode(code, securityType);
    return apiGet<ContractInfo>(
        `/api/v1/data/contracts/${encodeURIComponent(normalized)}/info${contractQuery({
            security_type: securityType ?? undefined,
            region: 'TW',
        })}`,
        opts,
    );
}

// FUT/OPT 跳動級距表 — rule 名稱來自 contract info 的 tick_rule
export function fetchTickBands(rule: string, securityType: 'FUT' | 'OPT') {
    return apiGet<TickBandsResponse>(
        `/api/v1/data/contracts/tick-bands/${encodeURIComponent(rule)}${contractQuery(
            { security_type: securityType, region: 'TW' },
        )}`,
    );
}

export function fetchContract(
    code: string,
    securityType: SecurityType = 'STK',
) {
    return fetchContractInfo(code, securityType);
}

export async function resolveContract(
    code: string,
    securityType?: SecurityType,
    opts?: { signal?: AbortSignal },
): Promise<ContractInfo> {
    const base = await fetchContractBase(code, securityType, opts);
    // Cancellation must also stop the next GET when a transport finishes late.
    if (opts?.signal?.aborted) throw opts.signal.reason ?? new DOMException('aborted', 'AbortError');
    if (base.security_type === 'WRT') {
        // Warrant info is sharded by underlying and cannot be fetched from
        // /{code}/info. A later warrant search can prime the full record.
        return {
            ...base,
            name: base.code,
            currency: 'TWD',
            reference: 0,
            limit_up: 0,
            limit_down: 0,
            day_trade: '',
            update_date: '',
            category: '',
            margin_trading_balance: 0,
            short_selling_balance: 0,
        };
    }
    return fetchContractInfo(base.code, base.security_type, opts);
}

export function fetchContracts(
    securityType: Exclude<SecurityType, null>,
    page?: number,
    pageSize?: number,
    opts?: { signal?: AbortSignal },
) {
    return apiGet<ContractsQueryResponse>(
        `/api/v1/data/contracts${contractQuery({
            security_type: securityType,
            region: 'TW',
            page,
            page_size: pageSize,
        })}`,
        opts,
    );
}

export function fetchFutures(filters: {
    root?: string;
    underlyingCode?: string;
    deliveryMonth?: string;
} = {}, opts?: { signal?: AbortSignal }) {
    return apiGet<ContractInfo[]>(
        `/api/v1/data/contracts/futures${contractQuery({
            root: filters.root,
            underlying_code: filters.underlyingCode,
            delivery_month: filters.deliveryMonth,
            region: 'TW',
        })}`,
        opts,
    );
}

export function fetchFuturesRoots(opts?: { signal?: AbortSignal }) {
    return apiGet<ContractRoot[]>(
        '/api/v1/data/contracts/futures/roots?region=TW',
        opts,
    );
}

export function fetchOptions(
    root: string,
    filters: {
        deliveryMonth?: string;
        optionRight?: 'C' | 'P';
        strikeMin?: number;
        strikeMax?: number;
        expiryWeekday?: string;
    } = {},
    opts?: { signal?: AbortSignal },
) {
    return apiGet<ContractInfo[]>(
        `/api/v1/data/contracts/options${contractQuery({
            root,
            delivery_month: filters.deliveryMonth,
            option_right: filters.optionRight,
            strike_min: filters.strikeMin,
            strike_max: filters.strikeMax,
            expiry_weekday: filters.expiryWeekday,
            region: 'TW',
        })}`,
        opts,
    );
}

export function fetchOptionRoots(opts?: { signal?: AbortSignal }) {
    return apiGet<ContractRoot[]>(
        '/api/v1/data/contracts/options/roots?region=TW',
        opts,
    );
}

export function fetchWarrants(
    underlyingCode: string,
    filters: {
        code?: string;
        callPut?: 'C' | 'P';
        strikeMin?: number;
        strikeMax?: number;
        expiryFrom?: string;
        expiryTo?: string;
    } = {},
    opts?: { signal?: AbortSignal },
) {
    return apiGet<ContractInfo[]>(
        `/api/v1/data/contracts/warrants${contractQuery({
            underlying_code: underlyingCode,
            code: filters.code,
            call_put: filters.callPut,
            strike_min: filters.strikeMin,
            strike_max: filters.strikeMax,
            expiry_from: filters.expiryFrom,
            expiry_to: filters.expiryTo,
            region: 'TW',
        })}`,
        opts,
    );
}

export function fetchWarrantUnderlyings(opts?: { signal?: AbortSignal }) {
    return apiGet<WarrantUnderlying[]>(
        '/api/v1/data/contracts/warrants/underlyings?region=TW&include_name=true',
        opts,
    );
}

// ---- market data ----

export function fetchSnapshots(contracts: ContractBase[]) {
    if (contracts.some(isUsContract)) return Promise.reject(new Error(US_NO_QUOTES));
    return observeMarketSnapshots(contracts, apiPost<Snapshot[]>('/api/v1/data/snapshots', {
        contracts: contracts.map(marketDataContract),
    }));
}

// 開盤壅塞時 kbars 可能懸住（無回應非錯誤）— 每次 10s timeout，
// timeout/網路/5xx 以 2/4/8s 退避重試，4xx（參數/權限）直接拋出。
// 比照 capability 訂閱懸住的修法；下單路徑絕不套用這種 abort。
const KBARS_RETRY_DELAYS = [2000, 4000, 8000];

export async function fetchKbars(
    contract: ContractBase,
    start: string,
    end: string,
    opts?: { timeoutMs?: number },
): Promise<KBars> {
    if (isUsContract(contract)) throw new Error(US_NO_QUOTES);
    const body = { contract: marketDataContract(contract), start, end };
    for (let attempt = 0; ; attempt++) {
        try {
            return await apiPost<KBars>('/api/v1/data/kbars', body, {
                timeoutMs: opts?.timeoutMs ?? 10_000,
            });
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            // 4xx（參數/權限）不重試；( |$) 涵蓋無 reason phrase 的裸狀態碼
            const is4xx = /^4\d\d( |$)/.test(msg);
            if (is4xx || attempt >= KBARS_RETRY_DELAYS.length) throw e;
            await new Promise((r) =>
                setTimeout(r, KBARS_RETRY_DELAYS[attempt]),
            );
        }
    }
}

export function fetchHistoryTicks(contract: ContractBase, date: string) {
    return apiPost<HistoryTicks>('/api/v1/data/ticks', {
        contract: marketDataContract(contract),
        date,
    });
}

export function fetchLastTicks(
    contract: ContractBase,
    count: number,
    date = todayStr(),
) {
    return apiPost<HistoryTicks>('/api/v1/data/ticks', {
        contract: marketDataContract(contract),
        date,
        query_type: 'LastCount',
        last_cnt: count,
    });
}

export function fetchScanner(
    scannerType: ScannerType,
    count = 30,
    ascending = false,
) {
    return apiPost<ScannerItem[]>('/api/v1/data/scanner', {
        scanner_type: scannerType,
        date: todayStr(),
        ascending,
        count,
    });
}

// ---- streaming subscriptions ----

export interface QuoteSubscribeOptions {
    /** 盤中零股行情（intraday_odd）— 與整股是兩個獨立訂閱（#204） */
    oddLot?: boolean;
}

// 美股訂閱期間保持獨立的美股 SSE（key：US:CODE:quoteType）
const usStreamHolds = new Map<string, () => void>();

type UsQuoteType = (typeof US_QUOTE_TYPES)[number];

async function postUsSubscription(path: 'subscribe' | 'unsubscribe', body: ReturnType<typeof usSubscriptionBody>, failure: string) {
    // 逾時＝結果不確定（見 stream.ts withStreamTimeout）；success=false 是 sidecar 明確拒絕
    const response = await withStreamTimeout(apiPost<SubscriptionResponse>(`/api/v1/stream/${path}`, body));
    if (!response.success) throw Object.assign(new Error(response.message || failure), { streamRejected: true as const });
    return response;
}

/**
 * 美股訂閱：Tick 依設定（us-tick-prefs）與 sidecar 能力送 Tick 或 TickFull；registry 記要訂的 body
 * （重連照它重播），sessionStorage 也記一份（重新整理後退訂／換種類用）。同一商品已經用另一種訂著
 * （本頁或上一次載入）或要對帳時先退掉另一種；退不掉就不訂新的，避免 Tick 與 TickFull 同時在。
 * 訂閱結果不確定（逾時、沒收到回應）時照樣登記並回成功：之後由對帳補訂，關閉時也找得到它來退。
 */
async function subscribeUsQuote(contract: ContractBase, quoteType: UsQuoteType): Promise<SubscriptionResponse> {
    const key = usLinkKey(contract.code);
    const holdKey = `${key}:${quoteType}`;
    if (quoteType !== 'Tick') {
        const body = usSubscriptionBody(contract, quoteType);
        const response = await postUsSubscription('subscribe', body, '美股行情訂閱失敗');
        registerSubscriptionRaw(key, quoteType, body);
        if (!usStreamHolds.has(holdKey)) usStreamHolds.set(holdKey, retainUsQuoteStreams());
        return response;
    }
    // 同一商品的逐筆操作排隊（見 stream.ts withUsTickLock），registry 才會是實際種類
    return withUsTickLock(holdKey, async () => {
        const base = getApiBase();
        const before = getRegisteredSubscription(key, 'Tick');
        const registered = before?.quote_type;
        const current = registered === 'Tick' || registered === 'TickFull' ? registered : undefined;
        let sent = false;
        try {
            const { wire, response } = await ensureUsTickKind({
                key: holdKey, base, present: [current, rememberedUsTickWire(base, key)], wanted: usTickWire(),
                post: (path, kind) => postUsSubscription(path, usSubscriptionBody(contract, kind),
                    path === 'subscribe' ? '美股行情訂閱失敗' : '取消行情訂閱失敗'),
                beforeSubscribe: (kind) => {
                    sent = true;
                    registerSubscriptionRaw(key, 'Tick', usSubscriptionBody(contract, kind));
                    if (!usStreamHolds.has(holdKey)) usStreamHolds.set(holdKey, retainUsQuoteStreams());
                },
            });
            // 訂閱途中使用者切換了美股成交資料設定：那一輪改訂看不到這筆，補跑一次
            if (usTickWire() !== wire) void resubscribeUsTicks();
            return response;
        } catch (e) {
            if (sent && !isDefiniteStreamFailure(e)) {
                // 訂閱可能已送達：留著登記（關閉時會退、對帳會補訂），對呼叫端算訂上了
                scheduleUsTickReconcile();
                return { success: true, message: '美股行情訂閱結果未確認，稍後自動確認' } as SubscriptionResponse;
            }
            if (sent && !before) {
                // 確定沒訂上、之前也沒有：收回這次的登記
                unregisterSubscription(key, 'Tick');
                usStreamHolds.get(holdKey)?.();
                usStreamHolds.delete(holdKey);
                rememberUsTickWire(base, key, null);
                setUsTickReconcile(holdKey, false, base);
            } else if (before) {
                scheduleUsTickReconcile();
            }
            throw e;
        }
    });
}

/**
 * 美股退訂：Tick 與 TickFull 兩種都退（sidecar 對沒訂的退訂回 200，冪等），兩種都 2xx 才清掉
 * 登記、記錄與 SSE hold；任何一種失敗就整筆留著，讓呼叫端（quote-ownership）之後重試。
 * 舊 sidecar 確定沒有 TickFull 時不送；版本不明時 TickFull 被 400 拒絕也算不在。
 */
async function unsubscribeUsQuote(contract: ContractBase, quoteType: UsQuoteType): Promise<SubscriptionResponse> {
    const key = usLinkKey(contract.code);
    const holdKey = `${key}:${quoteType}`;
    if (quoteType !== 'Tick') {
        const response = await postUsSubscription('unsubscribe', usSubscriptionBody(contract, quoteType), '取消行情訂閱失敗');
        unregisterSubscription(key, quoteType);
        usStreamHolds.get(holdKey)?.();
        usStreamHolds.delete(holdKey);
        return response;
    }
    // 排在同一商品進行中的改訂／訂閱之後
    return withUsTickLock(holdKey, async () => {
        const base = getApiBase();
        const registered = getRegisteredSubscription(key, 'Tick')?.quote_type;
        const known = registered === 'Tick' || registered === 'TickFull' ? registered : rememberedUsTickWire(base, key);
        const first = known ?? usTickWire();
        const post = (path: 'unsubscribe', kind: 'Tick' | 'TickFull') =>
            postUsSubscription(path, usSubscriptionBody(contract, kind), '取消行情訂閱失敗');
        try {
            for (const kind of [first, otherUsTickKind(first)]) await dropUsTickKind(kind, base, post);
        } catch (e) {
            // 只退掉一部分（例如 Tick 已退、TickFull 429）：登記還在但實際可能沒有逐筆。
            // 標記對帳，重新開啟的消費者（ownership 仍視為訂著）或 5 秒後的對帳會補訂要的種類
            setUsTickReconcile(holdKey, true, base);
            scheduleUsTickReconcile();
            throw e;
        }
        setUsTickReconcile(holdKey, false, base);
        rememberUsTickWire(base, key, null);
        unregisterSubscription(key, quoteType);
        usStreamHolds.get(holdKey)?.();
        usStreamHolds.delete(holdKey);
        return { success: true, message: '' } as SubscriptionResponse;
    });
}

export function subscribeQuote(
    contract: ContractBase,
    quoteType: QuoteTypeName,
    options?: QuoteSubscribeOptions,
) {
    const oddLot = options?.oddLot === true;
    // 美股：只有 Tick／BidAsk，沒有零股分流。逐筆（Tick）預設訂 Tick（TICL）；使用者選
    // 「完整成交」時訂 TickFull，舊 sidecar 拒收時退回 Tick（見 us/us-tick-wire.ts）
    if (isUsIndexContract(contract)) return subscribeUsIndexQuote(contract, quoteType, oddLot);
    if (isUsContract(contract)) {
        if (oddLot || quoteType === 'Quote') return Promise.reject(new Error(US_NO_QUOTES));
        return subscribeUsQuote(contract, quoteType);
    }
    // 組合商品走巢狀腳訂閱（flat code 如 TXFI6/J6 server 不認）
    const comboMeta = (contract as { combo?: unknown }).combo;
    if (comboMeta) {
        if (oddLot) return Promise.reject(new Error('組合商品沒有零股行情'));
        return subscribeComboQuote(
            comboMeta as Parameters<typeof subscribeComboQuote>[0],
            quoteType,
        );
    }
    const body = {
        ...contractKey(contract),
        // empty string must become null — the server 500s on target_code ""
        target_code: contract.target_code || null,
        quote_type: quoteType,
        intraday_odd: oddLot,
    };
    return apiPost<SubscriptionResponse>('/api/v1/stream/subscribe', body).then(
        (response) => {
            if (!response.success) {
                throw new Error(response.message || '行情訂閱失敗');
            }
            registerSubscription(body);
            return response;
        },
    );
}

export function unsubscribeQuote(
    contract: ContractBase,
    quoteType: QuoteTypeName,
    options?: QuoteSubscribeOptions,
) {
    const oddLot = options?.oddLot === true;
    if (isUsIndexContract(contract)) return unsubscribeUsIndexQuote(contract, quoteType, oddLot);
    if (isUsContract(contract)) {
        if (oddLot || quoteType === 'Quote') return Promise.resolve({ success: true, message: '' } as SubscriptionResponse);
        return unsubscribeUsQuote(contract, quoteType);
    }
    const comboMeta = (contract as { combo?: unknown }).combo;
    if (comboMeta && !oddLot) {
        return unsubscribeComboQuote(
            comboMeta as Parameters<typeof unsubscribeComboQuote>[0],
            quoteType,
        );
    }
    return apiPost<SubscriptionResponse>('/api/v1/stream/unsubscribe', {
        ...contractKey(contract),
        quote_type: quoteType,
        intraday_odd: oddLot,
    }).then((response) => {
        if (!response.success) {
            throw new Error(response.message || '取消行情訂閱失敗');
        }
        unregisterSubscription(contract.code, quoteType, oddLot);
        return response;
    });
}

export function subscribeContractQuotes(contract: ContractBase) {
    const quoteTypes: QuoteTypeName[] =
        contract.security_type === 'IND' ? ['Quote'] : ['Tick', 'BidAsk'];
    return Promise.allSettled(
        quoteTypes.map((quoteType) => subscribeQuote(contract, quoteType)),
    );
}

type CapabilityResponse = { success: boolean; message: string };
const capabilityQueues = new Map<string, Promise<CapabilityResponse>>();
const capabilityRefs = new Map<string, number>();

function enqueueCapability(
    key: string,
    operation: () => Promise<CapabilityResponse>,
) {
    const previous = capabilityQueues.get(key);
    const next = (previous ?? Promise.resolve())
        .catch(() => undefined)
        .then(operation);
    capabilityQueues.set(key, next);
    const cleanup = () => {
        if (capabilityQueues.get(key) === next) capabilityQueues.delete(key);
    };
    void next.then(cleanup, cleanup);
    return next;
}

// The first subscribe after a server (re)start can race its warmup window:
// the listener is bound but the derived-data plumbing isn't serving yet, so
// the request hangs (apiPost has no timeout) or fails — and the panel then
// sat on 訂閱中 forever (2026-08-07 盤中實測). Bound every attempt and retry
// transient failures; explicit 4xx rejections are permanent and surface
// immediately.
const CAPABILITY_TIMEOUT_MS = 10_000;
const CAPABILITY_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000];

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`訂閱請求逾時（${ms / 1000} 秒）`)),
            ms,
        );
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (reason: unknown) => {
                clearTimeout(timer);
                reject(
                    reason instanceof Error ? reason : new Error(String(reason)),
                );
            },
        );
    });
}

// apiPost errors lead with the HTTP status — 4xx means the request itself is
// wrong (unsupported code, bad ranking) and retrying can't help. A request
// rejected before dispatch must also stop, rather than retry in another mode.
function isPermanentApiError(reason: unknown): boolean {
    return reason instanceof Error && (/^4\d\d\b/.test(reason.message)
        || (reason as { subscriptionNotStarted?: boolean }).subscriptionNotStarted === true);
}

async function updateCapabilitySubscription(
    action: 'subscribe' | 'unsubscribe',
    path: string,
    key: string,
    body: Record<string, unknown>,
) {
    return enqueueCapability(key, async () => {
        const refs = capabilityRefs.get(key) ?? 0;
        if (action === 'subscribe' && refs > 0) {
            capabilityRefs.set(key, refs + 1);
            return { success: true, message: 'Subscription retained' };
        }
        if (action === 'unsubscribe' && refs > 1) {
            capabilityRefs.set(key, refs - 1);
            return { success: true, message: 'Subscription retained' };
        }
        if (action === 'unsubscribe' && refs === 0) {
            return { success: true, message: 'Already unsubscribed' };
        }
        // the last consumer releases nothing the server should drop (every
        // stock is still fed under another key): forget the key locally
        if (action === 'unsubscribe' && Array.isArray(body.stocks) && body.stocks.length === 0) {
            capabilityRefs.delete(key);
            unregisterCapabilitySubscription(key);
            return { success: true, message: 'Nothing to release' };
        }
        let response: CapabilityResponse;
        for (let attempt = 0; ; attempt++) {
            try {
                response = await withTimeout(
                    apiPost<CapabilityResponse>(
                        `/api/v1/stream/${action}/${path}`,
                        body,
                    ),
                    CAPABILITY_TIMEOUT_MS,
                );
                break;
            } catch (reason) {
                const delay = CAPABILITY_RETRY_DELAYS_MS[attempt];
                if (
                    action !== 'subscribe' ||
                    delay === undefined ||
                    isPermanentApiError(reason)
                ) {
                    // the last consumer is gone even if the server could not
                    // be told (e.g. disconnected): never replay it on reconnect
                    if (action === 'unsubscribe') {
                        capabilityRefs.delete(key);
                        unregisterCapabilitySubscription(key);
                    }
                    throw reason;
                }
                await new Promise((r) => setTimeout(r, delay));
            }
        }
        if (!response.success) {
            if (action === 'unsubscribe') {
                capabilityRefs.delete(key);
                unregisterCapabilitySubscription(key);
            }
            throw new Error(response.message || `${path} 訂閱操作失敗`);
        }
        if (action === 'subscribe') {
            capabilityRefs.set(key, 1);
            registerCapabilitySubscription(key, path, body);
        } else {
            capabilityRefs.delete(key);
            unregisterCapabilitySubscription(key);
        }
        return response;
    });
}

export type EnrichedIndexCapability =
    | 'calculated_index'
    | 'index_contribution'
    | 'industry_contribution';

export function subscribeEnrichedIndex(
    capability: EnrichedIndexCapability,
    contract: ContractBase,
    ranking?: ContributionRanking,
) {
    const body: Record<string, unknown> = {
        index: streamContractKey(contract),
    };
    if (capability === 'index_contribution') {
        body.ranking = ranking ?? 'top10';
    }
    const suffix =
        capability === 'index_contribution' ? `:${body.ranking}` : '';
    return updateCapabilitySubscription(
        'subscribe',
        capability,
        `${capability}:${contract.code}${suffix}`,
        body,
    );
}

export function unsubscribeEnrichedIndex(
    capability: EnrichedIndexCapability,
    contract: ContractBase,
    ranking?: ContributionRanking,
) {
    const body: Record<string, unknown> = {
        index: streamContractKey(contract),
    };
    if (capability === 'index_contribution') {
        body.ranking = ranking ?? 'top10';
    }
    const suffix =
        capability === 'index_contribution' ? `:${body.ranking}` : '';
    return updateCapabilitySubscription(
        'unsubscribe',
        capability,
        `${capability}:${contract.code}${suffix}`,
        body,
    );
}

// 即時 1 分 K 訂閱（stocks only，1.7.7 專屬路由，body 可多檔）— 一個批次一個
// capability key：同一批 key 由多個面板共用時 ref-count，重連由 capability
// registry 重播。sidecar 請求 body 上限 64 KB，呼叫端需分批（≤300 檔）。
export function subscribeKbars(key: string, contracts: ContractBase[]) {
    return updateCapabilitySubscription('subscribe', 'kbars', `kbars:${key}`, {
        stocks: contracts.map(streamContractKey),
    });
}

export function unsubscribeKbars(key: string, contracts: ContractBase[]) {
    return updateCapabilitySubscription('unsubscribe', 'kbars', `kbars:${key}`, {
        stocks: contracts.map(streamContractKey),
    });
}

// index_components projection 訂閱（1.7.4）— 一條 (指數, 投影) 一個
// capability key，ref-count／重連重播沿用既有 capability 基建。
// projKey 由 index-components store 產生（同一投影必須產生同一 key）。
export function subscribeIndexComponents(
    contract: ContractBase,
    projection: Record<string, unknown>,
    projKey: string,
) {
    return updateCapabilitySubscription(
        'subscribe',
        'index_components',
        `index_components:${contract.code}:${projKey}`,
        { index: streamContractKey(contract), projection },
    );
}

export function unsubscribeIndexComponents(
    contract: ContractBase,
    projection: Record<string, unknown>,
    projKey: string,
) {
    return updateCapabilitySubscription(
        'unsubscribe',
        'index_components',
        `index_components:${contract.code}:${projKey}`,
        { index: streamContractKey(contract), projection },
    );
}

// index_components 權威建底查詢 — 呼叫紀律見 docs/adr/0001：
// 僅限首次與日切，429（日額度）不得重試，503（暖機）可退避重試
export function fetchIndexComponents<T>(contract: ContractBase) {
    return apiPost<T>('/api/v1/data/index_components', {
        contract: contractKey(contract),
    });
}

export function scannerSubscriptionBody(
    scanner: ScannerRule,
    exchange: ScannerExchange,
) {
    return {
        scanner:
            scanner === 'simtrade' || scanner === 'suspend'
                ? scanner
                : { kind: 'preset_rule', id: scanner },
        region: 'TW',
        security_type: 'STK',
        exchange,
    };
}

export function subscribeMarketSignal(
    scanner: ScannerRule,
    exchange: ScannerExchange,
) {
    const body = scannerSubscriptionBody(scanner, exchange);
    return updateCapabilitySubscription(
        'subscribe',
        'scanner',
        `scanner:${exchange}:${scanner}`,
        body,
    );
}

export function unsubscribeMarketSignal(
    scanner: ScannerRule,
    exchange: ScannerExchange,
) {
    const body = scannerSubscriptionBody(scanner, exchange);
    return updateCapabilitySubscription(
        'unsubscribe',
        'scanner',
        `scanner:${exchange}:${scanner}`,
        body,
    );
}

// ---- orders ----

/** Every mutation shares this dispatch gate. Re-read the wire account from
 * the current list and the current mode, including after transport loading. */
export function sendOrderMutation<T>(
    path: string,
    body: unknown,
    account: Account | undefined,
    opts?: Parameters<typeof apiPost>[2],
) {
    const base = getApiBase();
    const assertAccountCurrent = () => {
        const current = account && getAccountState().accounts.find(a =>
            a.account_type === account.account_type && a.broker_id === account.broker_id && a.account_id === account.account_id);
        if (base !== getApiBase() || !canTrade(current)) {
            throw Object.assign(new Error('伺服器模式或帳戶已變更，帳戶不可交易；未送出此筆'),
                { mutationNotStarted: true as const, tradingGateRejected: true as const });
        }
    };
    try { assertAccountCurrent(); }
    catch (error) { return Promise.reject(error); }
    const beforeDispatch = () => {
        assertAccountCurrent();
        opts?.beforeDispatch?.();
    };
    return apiPost<T>(path, body, { ...opts, beforeDispatch }).catch((e: unknown) => { throw withSentFrom(e, account); });
}
/** An error says which account it was sent from: after an unknown result only
 * that one is read again. */
function withSentFrom(e: unknown, account: Account | undefined): unknown {
    return account && e && typeof e === 'object' ? Object.assign(e, { sentFrom: account }) : e;
}

// R1/R2 continuous-month aliases are data-only — orders must target the
// resolved real contract (target_code, e.g. TXFR1 → TXFF6), otherwise the
// exchange rejects them (issue #1: TXFR1 下單 Failed)
function orderableKey(c: ContractBase) {
    const key = contractKey(c);
    if (c.target_code && /R[12]$/.test(c.code)) {
        return { ...key, code: c.target_code };
    }
    return key;
}

// place_order can return HTTP 200 with an immediately-rejected trade:
// status "Failed" and the real reason only in status.msg（CA 問題、未簽署、
// 價格不合法…）。Turn that into a thrown error so every order path's
// existing error handling surfaces it（issue #1: 只顯示 Failed 沒有原因）
// A "Failed" that only says the server got no answer in time is not a refusal:
// the order may stand (order-refusal.ts).
function ensureAccepted<
    T extends { status: { status: string; msg?: string }; order?: { id?: string; ordno?: string } },
>(t: T): T {
    if (isResultUnknown(t, true)) throw resultUnknownError(t);
    if (t.status?.status === 'Failed') {
        throw Object.assign(
            new Error(t.status.msg || '委託被拒絕（券商未說明原因）'),
            { mutationNotStarted: true as const },
        );
    }
    return t;
}

// 被風控擋下的證券委託可能和預約單回一樣的欄位，只差在 msg（unbookedKind）。
// 不是預約單的文字就不當成已送出：照「結果不確定」處理，顯示原因、更新委託一次。
// 委託列已先記下，回報或更新委託會決定它的狀態。
function ensureStockOutcome(trade: Trade): Trade {
    if (unbookedKind(trade) === 'unconfirmed') {
        throw resultUnknownError(trade);
    }
    return trade;
}

const sentOrder = (code: string, { action, price, quantity, price_type, custom_field, order_lot, order_cond }: FuturesOrderReq & Partial<Pick<StockOrderReq, 'order_lot' | 'order_cond'>>
    | StockOrderReq): SentOrder => ({ at: Date.now(), code, action, price, quantity, price_type, custom_field, order_lot, order_cond });

/** An order whose result is unknown is listed as 未確認 when it has an id: a
 * later report or 更新委託 corrects the same row. */
const answeredTrade = (account: Account | undefined) => (trade: Trade): Trade => {
    if (isResultUnknown(trade, true) && trade.order?.id) observeTradeResponse(withUnknownResult(trade, true), account);
    try { return ensureAccepted(trade); } catch (e) { throw withSentFrom(e, account); }
};

// `account` routes the order to an explicit account (split orders / 分倉);
// omitted keeps the existing behavior — the store's selected account.
export function placeStockOrder(
    contract: ContractBase,
    order: StockOrderReq,
    account?: Account,
    opts?: { agentInitiated?: boolean; agentCallId?: string; agentAuto?: boolean; beforeDispatch?: () => void; onResponse?: (res: Response) => void },
) {
    // 美股不走這條路（grid／括號單／觸價／背景引擎／Agent 都經過這裡）：
    // 這裡的 order_lot／order_cond／custom_field 美股都會被拒
    if (isUsContract(contract)) return Promise.reject(Object.assign(new Error(US_TW_ORDER_PATH), { mutationNotStarted: true as const }));
    // 零股不支援的組合（融資券／當沖／市價／IOC／超過 999 股）與整股信用規則
    // （融券買進、不可當沖的當沖先賣）一律在送出前擋下（#204）
    // 權證：沒有零股、只能現股、外國標的不收市價（docs/qa/warrant-rules.md）
    const problem = warrantOrderProblem(contract, order)
        ?? stockOrderProblem({ ...order, day_trade: (contract as { day_trade?: string }).day_trade });
    if (problem) return Promise.reject(Object.assign(new Error(problem), { mutationNotStarted: true as const }));
    const selected = account ?? accountFor('S');
    // 回應前先到的現股賣出成交可能是當沖先賣：送單期間持倉等這個回應補旗標
    const requestDone = beginStockOrderRequest(selected);
    return rememberSent(sentOrder(contractKey(contract).code, order), sendOrderMutation<Trade>('/api/v1/order/place_order', {
        contract: contractKey(contract),
        stock_order: { ...order, account: selected },
    }, selected, opts).then(answeredTrade(selected)).then(trade => {
        // 回報與 update_status 都不帶 daytrade_short：送出時記下條件（委託合計用）
        noteStockOrderConditions(selected, { id: trade.order?.id, seqno: trade.order?.seqno, ordno: trade.order?.ordno }, order);
        return ensureStockOutcome(observeTradeResponse(trade, selected));
    })).finally(requestDone);
}

/** 日盤收盤後不收單的時段：不送出（確認視窗開著時也可能跨過收盤，送出前再查一次） */
function assertOutsideGap(contracts: readonly ContractBase[], rangeMarket = false) {
    const problem = contracts.map(c => futuresGapProblem(c, { rangeMarket })).find(Boolean);
    if (problem) throw new FuturesGapError(problem);
}

export function placeFuturesOrder(
    contract: ContractBase,
    order: FuturesOrderReq,
    account?: Account,
    opts?: { agentInitiated?: boolean; agentCallId?: string; agentAuto?: boolean; beforeDispatch?: () => void },
) {
    if (isUsContract(contract)) return Promise.reject(Object.assign(new Error(US_TW_ORDER_PATH), { mutationNotStarted: true as const }));
    // 倉別／效期／價別不在下單面板提供的範圍就不送（與下單面板、閃電同一套規則）
    const problem = futuresOrderProblem(order);
    if (problem) return Promise.reject(Object.assign(new Error(problem), { mutationNotStarted: true as const }));
    const selected = account ?? accountFor('F');
    // Production lists futures and options without custom_field: a tag cannot
    // tell a 鋪單 order from a 觸價單 order with the same content.
    return rememberSent(sentOrder(orderableKey(contract).code, { ...order, custom_field: undefined }), sendOrderMutation<Trade>('/api/v1/order/place_order', {
        contract: orderableKey(contract),
        futures_order: { ...order, account: selected },
    }, selected, { ...opts, beforeDispatch: () => { assertOutsideGap([contract], order.price_type === 'MKP'); opts?.beforeDispatch?.(); } }).then(answeredTrade(selected)).then(trade => observeTradeResponse(trade, selected)));
}

/** Preflight for cancel/update. Shioaji 1.7.6 fixed Sinotrade/Shioaji#235
 * (production futures cache lacked ordno), so the temporary same-account
 * update_status before every futures mutation is gone. The request still
 * needs one unambiguous local order of a tradable account whose market matches
 * the product, on the server that is still current.
 *
 * trade_id only exists in the sidecar process that observed the order. When
 * the App has no authoritative baseline on the current sidecar instance (e.g.
 * it restarted outside the App), run ONE authoritative update_status for that
 * account and re-resolve the trade_id by the order's known identifiers. No
 * polling, no retry; any doubt refuses before dispatch.
 */
// trading-state imports this module; load it lazily, once, and share the
// promise so concurrent mutations (a cancel-all batch) resolve the same module.
let tradingStateModule: Promise<typeof import('./trading-state')> | null = null;
const loadTradingState = () => (tradingStateModule ??= import('./trading-state'));

// Debug order trace (VITE_DEBUG_ORDER_TRACE=1 only): which transport an order mutation takes.
function traceEndpoint(trace: OrderTraceRecord | null, path: string) {
    if (!ORDER_TRACE_ENABLED || !trace) return;
    traceSet(trace, {
        endpoint: path,
        transport: shouldProxyAgentHarnessMutation(isTauri, isAgentHarnessEnabled(), path)
            ? (isMainWindow() ? 'native:agent_harness_post' : 'native:popout_order_post')
            : `http ${getApiBase()}${path}`,
    });
}
async function tracedMutation(kind: OrderTraceKind, tradeId: string, run: (trace: OrderTraceRecord | null) => Promise<Trade>, wait?: CancelWait): Promise<Trade> {
    // 先於跨視窗鎖與「送出中」廣播拒絕，取鎖後仍由 prepareOrderMutation 重查。
    if (kind !== 'cancel_verified') {
        const base = getApiBase();
        const { trades } = (await loadTradingState()).getTradingState();
        if (base !== getApiBase()) throw Object.assign(new Error('伺服器已切換，未送出改刪單'), { mutationNotStarted: true });
        if (trades.some(t => t.order.id === tradeId && isSharedOrder(t))) throw new SharedOrderError();
    }
    const trace = beginOrderTrace(kind, tradeId);
    return finishOrderTrace(trace, observeTradeMutation(tradeId, () => run(trace),
        { cancel: kind === 'cancel' || kind === 'cancel_verified', wait }));
}

const DAY_S = 86400;
/** When an order was placed. A futures list row keeps only the time of day and
 * takes the date of the query (UTC), so a night order read after 08:00 is
 * dated a day late, i.e. in the future: take that day off again. (A row kept
 * on screen until that time the next evening is no longer in the future: then
 * only the seqno, the terms and the minute tell it from a new order.) */
function placedAt(ts: number | undefined, futures: boolean): number {
    if (!ts || !Number.isFinite(ts)) return 0;
    return futures && ts > Date.now() / 1000 + 60 ? ts - DAY_S : ts;
}
/** Same trading day and same time of day (within a minute). Stocks change day at 14:30, futures at 15:00. */
function samePlacement(a: number, b: number, futures: boolean): boolean {
    const apart = Math.abs(a - b) % DAY_S;
    const shift = futures ? 0 : 1800;
    return Math.min(apart, DAY_S - apart) <= 60 && sameTradingDay((a + shift) * 1000, (b + shift) * 1000);
}

async function prepareOrderMutation(tradeId: string, trace: OrderTraceRecord | null = null): Promise<{ base: string; tradeId: string; trade: Trade; account: Account; tradingState: typeof import('./trading-state') }> {
    const base = getApiBase();
    const query = createAccountQuery();
    const requestedMark = readMark();
    const refuse = (message: string): never => { throw Object.assign(new Error(message), { mutationNotStarted: true }); };
    const tradingState = await loadTradingState();
    const { getTradingState, hasOrdersBaseline } = tradingState;
    if (base !== getApiBase()) refuse('伺服器已切換，未送出改刪單');
    const matches = getTradingState().trades.filter(t => t.order.id === tradeId);
    if (matches.some(isSharedOrder)) throw new SharedOrderError();
    if (matches.length !== 1) refuse('委託或帳戶歸屬不明，請先手動更新委託；未送出改刪單');
    const trade = matches[0]!;
    if (trade.account && trade.order.account && (['account_type', 'broker_id', 'account_id'] as const).some(
        key => trade.account![key] !== trade.order.account![key])) refuse('委託帳戶資料矛盾，未送出改刪單');
    const reference = trade.account ?? trade.order.account;
    const account = getAccountState().accounts.find(a => canTrade(a) && reference
        && a.account_type === reference.account_type && a.broker_id === reference.broker_id && a.account_id === reference.account_id);
    if (!account) refuse('缺少已驗證的委託帳戶，未送出改刪單');
    const futures = contractMarket(trade.contract.security_type) === 'F';
    if (account!.account_type !== (futures ? 'F' : 'S')) refuse('商品與委託帳戶不符，未送出改刪單');
    traceTrade(trace, trade, trade.account ?? trade.order.account ?? account);
    traceSet(trace, { reconcile: { ran: false } });
    if (hasOrdersBaseline()) return { base, tradeId, trade, account: account!, tradingState };
    const seqno = hasBookNo(trade.order.seqno) ? trade.order.seqno!.trim() : '';
    const ordno = bookNo(trade.order);
    if (!seqno && !ordno) refuse('伺服器委託基準未建立且委託缺少序號，請先手動更新委託；未送出改刪單');
    // The read only has to find trade_ids on the current sidecar instance, so
    // any authoritative read of this account started after the baseline was
    // lost is shared (one per account per baseline loss, e.g. a whole popout
    // cancel-all). Only an order missing from that read gets one fresh read.
    const read = async (mark: number) => {
        try { return await query.read(account!.account_type as 'S' | 'F', account!, current =>
            sharedAuthoritativeTrades(`${base}|mode:${query.version}`, current, mark,
                () => fetchTrades(current.account_type as 'S' | 'F', current, { refresh: true }))); }
        catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { mutationNotStarted: true }); }
    };
    const code = (t: Trade) => t.contract.target_code || t.contract.code;
    // Our order has no number of its own yet: a seqno alone may be another
    // order's, so the terms, the trading day and the time must agree too. The
    // same id proves no more than the seqno it is made of; a row with another
    // id must also have our price type and, for stocks, credit condition.
    const sameUnnumbered = (r: Trade) => {
        const sameId = r.order.id === trade.order.id;
        const [ours, theirs] = [trade, r].map(t => placedAt(t.status.order_ts, futures));
        return r.order.quantity === trade.order.quantity
            && (futures || r.order.order_lot === trade.order.order_lot)
            && (sameId || (r.order.price_type === trade.order.price_type && (futures || r.order.order_cond === trade.order.order_cond)))
            && !!ours && !!theirs && samePlacement(ours, theirs, futures);
    };
    const resolveId = (rows: Trade[]) => {
        query.assertCurrent();
        let candidates = rows.filter(r => (!r.order.account || (r.order.account.broker_id === account!.broker_id && r.order.account.account_id === account!.account_id))
            && ((seqno && r.order.seqno === seqno) || (ordno && r.order.ordno === ordno)));
        if (candidates.some(t => isSharedOrder({ order: t.order, account: account! }))) throw new SharedOrderError();
        if (!ordno && candidates.some(r => r.order.id === trade.order.id)) candidates = candidates.filter(r => r.order.id === trade.order.id);
        const found = candidates[0];
        if (candidates.length !== 1 || !found
            // ours has its number: a row without one is not proven to be ours
            || (ordno ? !bookNo(found.order) : !sameUnnumbered(found))
            || (seqno && found.order.seqno && found.order.seqno !== seqno) || otherBookNo(found.order, ordno)
            || found.order.action !== trade.order.action || code(found) !== code(trade)
            || remainingWorkingOrderQuantity(found) <= 0 || !found.order.id) return null;
        return found;
    };
    const lostMark = tradingState.ordersBaselineLostMark();
    let found = resolveId(await read(lostMark));
    if (!found && lostMark < requestedMark) found = resolveId(await read(requestedMark));
    if (base !== getApiBase()) refuse('對帳期間伺服器已切換，未送出改刪單');
    if (ORDER_TRACE_ENABLED) {
        const after = (found?.order.account ?? null) as { person_id?: string } | null;
        traceSet(trace, { reconcile: { ran: true, found_same_trade: !!found,
            resolved_trade_id_changed: !!found && found.order.id !== tradeId,
            person_id_present_after: !!after?.person_id } });
    }
    if (!found) refuse('伺服器重新對帳後無法確定是同一筆委託，未送出改刪單；請更新委託，核對後再操作');
    return { base, tradeId: found!.order.id, trade, account: account!, tradingState };
}

/** Resolves only with a read-back-confirmed cancellation (#120/#116): the
 *  order's own account row is Cancelled and cancel_quantity covers what was
 *  remaining. Otherwise rejects with CANCEL_UNCONFIRMED (mutationOutcomeUnknown)
 *  — the cancel was sent, its effect is unknown, and it is never resent. */
export function cancelOrder(
    tradeId: string,
    opts?: {
        agentInitiated?: boolean; agentCallId?: string; agentAuto?: boolean; batch?: CancelBatchMember;
        onResponse?: (res: Response) => void;
        // runs synchronously right before the HTTP cancel is sent; throwing
        // refuses it (mutationNotStarted) — e.g. the caller's bound environment changed
        beforeSend?: () => void;
        // pressed by the user: behind a price/quantity change still without a
        // result, wait for it (CANCEL_WAIT_MS) instead of being refused
        waitForUpdate?: { onWaiting?: () => void };
    },
) {
    const { batch, beforeSend, waitForUpdate, ...requestOpts } = opts ?? {};
    // A batch member that fails before verification still arrives, so the
    // batch's shared confirmation read is not held back.
    return observeCancel(tradeId, requestOpts, batch, beforeSend, waitForUpdate).finally(() => batch?.arrive());
}

/**
 * Cancel an order identified by a row the caller has just read from the server
 * (POST /order/trades on the current sidecar, under the caller's verified server
 * identity). Unlike cancelOrder, nothing is resolved through the App's local
 * trading-state rows: a stale local row carrying the same trade_id (e.g. a trade
 * id reused by another order after a sidecar restart) can never redirect the
 * cancel. The trade_id and the quantities used for confirmation all come from
 * the supplied server row; confirmation reads the same sidecar's cache.
 */
export function cancelVerifiedOrder(
    row: Trade,
    account: Account,
    opts?: { beforeSend?: () => void; onResponse?: (res: Response) => void;
        /** longest wait for each confirmation read (default: no limit); the
         * reads then do not wait for the warrant table either */
        readTimeoutMs?: number },
): Promise<Trade> {
    if (isSharedOrder({ order: row.order, account })) return Promise.reject(new SharedOrderError());
    const tradeId = row.order.id;
    return tracedMutation('cancel_verified', tradeId, async trace => {
        traceTrade(trace, row, account);
        traceEndpoint(trace, '/api/v1/order/cancel_order');
        const base = getApiBase();
        const refuse = (message: string): never => { throw Object.assign(new Error(message), { mutationNotStarted: true }); };
        if (!tradeId) refuse('缺少委託編號，未送出刪單');
        const type = account.account_type as 'S' | 'F';
        const query = createAccountQuery();
        const sentAt = Date.now();
        await sendOrderMutation<Trade>('/api/v1/order/cancel_order', { trade_id: tradeId }, account, {
            onResponse: traceResponse(trace, opts?.onResponse),
            beforeDispatch: () => {
                try {
                    opts?.beforeSend?.();
                    query.account(type, account);
                } catch (e) {
                    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { mutationNotStarted: true });
                }
            }
        });
        const { trade } = await verifyCancellation(row, account, {
            scope: `${base}|mode:${query.version}`,
            // The row came from this sidecar's own cache just now: its cache is the reference.
            cacheTrusted: () => true,
            locallyCancelled: () => false,
            guard: () => {
                if (base !== getApiBase()) throw new Error('刪單後伺服器已切換');
                query.assertCurrent();
            },
            readTrades: refresh => query.read(type, account, current => fetchTrades(type, current, { refresh, ...(opts?.readTimeoutMs ? { waitWarrants: false } : {}) })),
            readHealth: () => query.read(type, account, current => fetchTradeCacheHealth(type, current)),
        }, { readTimeoutMs: opts?.readTimeoutMs }).catch(cancelRefused({ ...row, account }, sentAt));
        query.assertCurrent();
        return markConfirmedCancellation({ ...trade, account }, row);
    });
}

/** Cancel several orders: every request is sent first, then each account's
 *  cancels share one authoritative confirmation read (refresh:true) instead of
 *  one per order. Used by every batch path (flash 全刪, 鋪單全撤, 全部刪單,
 *  batch cancel). Single cancels use cancelOrder. All of these are pressed by
 *  the user, so each waits for a price/quantity change still in flight;
 *  onWaiting runs once for the whole batch, when the first of them waits. */
export function cancelOrders(tradeIds: string[], onSettled?: () => void, beforeSend?: () => void, onResponse?: (res: Response) => void, onWaiting?: () => void): Promise<PromiseSettledResult<Trade>[]> {
    const batch = createCancelBatch(tradeIds.length);
    let told = false;
    const waitForUpdate = { onWaiting: () => { if (!told) { told = true; onWaiting?.(); } } };
    return Promise.allSettled(tradeIds.map(id => cancelOrder(id, { batch: batch.member(), beforeSend, onResponse, waitForUpdate }).finally(() => onSettled?.())));
}

/** 回讀沒有確認取消：收過這次刪單被拒絕的回報，就說被拒絕與原因，不說未確認。 */
const cancelRefused = (row: Trade & { account: Account }, sentAt: number) => async (error: unknown): Promise<never> => {
    const reason = isCancelUnconfirmed(error)
        ? await import('./order-op-report').then(({ refusalSince }) => refusalSince(row, 'Cancel', sentAt)).catch(() => undefined) : undefined;
    if (reason !== undefined) reconcileAfterUnknownOutcome(); // 清掉「刪單結果待確認」
    throw reason === undefined ? error : Object.assign(new Error(reason), { orderRefused: true as const, cause: error });
};

function observeCancel(
    tradeId: string,
    opts: { agentInitiated?: boolean; agentCallId?: string; agentAuto?: boolean; onResponse?: (res: Response) => void },
    batch: CancelBatchMember | undefined,
    beforeSend?: () => void,
    waitForUpdate?: { onWaiting?: () => void },
) {
    const wait = waitForUpdate && { ...waitForUpdate, stillValid: cancelStillWanted(tradeId) };
    return tracedMutation('cancel', tradeId, async trace => {
        const target = await prepareOrderMutation(tradeId, trace);
        traceEndpoint(trace, '/api/v1/order/cancel_order');
        const { account } = target;
        const { cancelCacheTrusted, locallyCancelled } = target.tradingState;
        if (target.base !== getApiBase()) throw Object.assign(new Error('伺服器已切換，未送出改刪單'), { mutationNotStarted: true });
        const sentAt = Date.now();
        await sendOrderMutation<Trade>(
            '/api/v1/order/cancel_order',
            { trade_id: target.tradeId },
            account,
            { ...opts, onResponse: traceResponse(trace, opts.onResponse), beforeDispatch: () => {
                try {
                    beforeSend?.();
                } catch (e) {
                    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { mutationNotStarted: true });
                }
            } },
        );
        // Quantities come from the local order at the start; the id is the one
        // the current sidecar knows (re-resolved when there was no baseline).
        const before: Trade = { ...target.trade, order: { ...target.trade.order, id: target.tradeId } };
        const type = account.account_type as 'S' | 'F';
        const query = createAccountQuery();
        query.account(type, account);
        const { trade } = await verifyCancellation(before, account, {
            scope: `${target.base}|mode:${query.version}`,
            // A re-resolved trade_id means no continuous baseline: skip the cache.
            cacheTrusted: () => target.tradeId === tradeId && cancelCacheTrusted(),
            locallyCancelled: () => locallyCancelled(tradeId, account),
            guard: () => {
                if (target.base !== getApiBase()) throw new Error('刪單後伺服器已切換');
                query.assertCurrent();
            },
            readTrades: refresh => query.read(type, account, current => fetchTrades(type, current, { refresh })),
            readHealth: () => query.read(type, account, current => fetchTradeCacheHealth(type, current)),
            batch,
        }).catch(cancelRefused({ ...target.trade, account }, sentAt));
        query.assertCurrent();
        // A trade_id re-resolved after a sidecar restart is the same order the
        // caller named; report it under the caller's id so the App's row and
        // the Agent's order_id match. Status and quantities are the broker's.
        const confirmed = target.tradeId === tradeId ? trade : { ...trade, order: { ...trade.order, id: tradeId } };
        return markConfirmedCancellation({ ...confirmed, account }, before);
    }, wait);
}

/** 刪單等到改價／改量的結果後，送出前再確認：同一個伺服器與模式、委託還沒結束 */
function cancelStillWanted(tradeId: string): () => void {
    const refuse = (message: string): never => { throw Object.assign(new Error(message), { mutationNotStarted: true }); };
    const sameServerMode = captureServerMode();
    const state = loadTradingState();
    let current: Awaited<typeof state> | undefined;
    void state.then(loaded => { current = loaded; }, () => undefined);
    return () => {
        if (!sameServerMode()) refuse('伺服器或模式已變更，刪單沒有送出');
        const row = current?.getTradingState().trades.find(t => t.order.id === tradeId);
        if (row && remainingWorkingOrderQuantity(row) <= 0) refuse('等待期間這筆委託已全部成交或已取消，不需要刪單，沒有送出');
    };
}

/** 改價送出前檢查價格。不拿這筆委託的互斥鎖：查商品要等，期間刪單與全部刪單照常送出。
 * 期間委託有任何刪單／改單、伺服器或模式改變，改價就不送。回傳取鎖後的最後確認。 */
async function checkReprice(tradeId: string, price: number): Promise<() => void> {
    const refuse = (message: string): never => { throw Object.assign(new Error(message), { mutationNotStarted: true }); };
    const base = getApiBase();
    const sameServerMode = captureServerMode();
    let touched = false;
    const off = onTradeMutation(e => { if (e.tradeId === tradeId && e.base === base) touched = true; });
    try {
        const { getTradingState } = await loadTradingState();
        const find = () => getTradingState().trades.find(t => t.order.id === tradeId);
        const named = find();
        // 其他通路的委託、零股：後面有自己的拒絕原因
        if (!named || isSharedOrder(named) || isOddLot(named.order.order_lot)) return () => {};
        const working = remainingWorkingOrderQuantity(named) > 0;
        const problem = await (await import('./reprice-check')).repriceProblem(named, price);
        if (problem) refuse(problem);
        if (touched) refuse('檢查價格期間，這筆委託已有刪單或改單送出，未送出改價');
        return () => {
            if (base !== getApiBase()) refuse('伺服器已切換，未送出改刪單');
            if (!sameServerMode()) refuse('伺服器或模式已變更，未送出改價');
            const current = find();
            if (working && current && remainingWorkingOrderQuantity(current) <= 0) refuse('這筆委託已取消或已沒有未成交量，未送出改價');
        };
    } finally {
        off();
    }
}

export async function updateOrderPrice(tradeId: string, price: number) {
    const sameServerMode = captureServerMode();
    if (typeof knownServerInfo()?.simulation !== 'boolean') {
        await (await import('./server-mode-ready')).ensureServerMode(sameServerMode, { notDone: '改價沒有送出' });
    }
    const stillValid = await checkReprice(tradeId, price);
    return tracedMutation('update_price', tradeId, async trace => {
        stillValid();
        const target = await prepareOrderMutation(tradeId, trace);
        traceEndpoint(trace, '/api/v1/order/update_price');
        if (target.base !== getApiBase()) throw Object.assign(new Error('伺服器已切換，未送出改刪單'), { mutationNotStarted: true });
        // 零股委託只能減量（#204）— 任何改價路徑都在送出前擋下
        if (isOddLot(target.trade.order.order_lot)) throw Object.assign(new Error(ODD_LOT_NO_PRICE_UPDATE), { mutationNotStarted: true });
        noteMutationIntent(tradeId, { kind: 'price', price });
        return sendOrderMutation<Trade>('/api/v1/order/update_price', {
        trade_id: target.tradeId,
        price,
    }, target.account, { onResponse: traceResponse(trace), beforeDispatch: () => {
        if (!sameServerMode()) throw Object.assign(new Error('伺服器或模式已變更，未送出改價'), { mutationNotStarted: true as const, tradingGateRejected: true as const });
    } }); });
}

export function updateOrderQty(tradeId: string, quantity: number) {
    return tracedMutation('update_qty', tradeId, async trace => {
        const target = await prepareOrderMutation(tradeId, trace);
        traceEndpoint(trace, '/api/v1/order/update_qty');
        if (target.base !== getApiBase()) throw Object.assign(new Error('伺服器已切換，未送出改刪單'), { mutationNotStarted: true });
        return guardQtyChange(target.account, tradeId, target.trade.status.cancel_quantity, () => {
            noteMutationIntent(tradeId, { kind: 'qty', quantity });
            return sendOrderMutation<Trade>('/api/v1/order/update_qty', {
                trade_id: target.tradeId,
                quantity,
            }, target.account, { onResponse: traceResponse(trace) });
        }); });
}

// Explicit account selector — omitted resolves the store's selected account.
// Missing/unqualified accounts never fall through to a server default.
// 全部帳戶 mode fans out one request per
// account and merges client-side.
export interface AccountSelector {
    broker_id: string;
    account_id: string;
}

function accountQueryPost<T>(path: string, type: AccountTypeName, selector?: AccountSelector, extra: Record<string, unknown> = {},
    guard?: () => void, query = createAccountQuery(), timeoutMs?: number): Promise<T> {
    return query.read(type, selector, account => apiPost<T>(path, {
        ...extra,
        account_type: type,
        broker_id: account.broker_id,
        account_id: account.account_id,
    }, { timeoutMs, beforeDispatch: () => { query.assertCurrent(); guard?.(); } }));
}

export interface FetchTradesOptions {
    /** Shioaji 1.7.6+. `false` reads only this sidecar's process-local Trade
     *  cache (no upstream call, no accounting quota); `true` runs
     *  update_status(account) — the authoritative reconciliation. Omitted keeps
     *  the server default (`true`). Cache rows are not a reconciliation. */
    refresh?: boolean;
    /** `false`: do not wait (up to 15 s) for the warrant table (#409). A warrant
     *  order may then read as STK; for reads that only cancel and size (全平並取消). */
    waitWarrants?: boolean;
}

export function fetchTrades(
    accountType: AccountTypeName,
    account?: AccountSelector,
    options?: FetchTradesOptions,
): Promise<Trade[]> {
    // 查詢的伺服器／模式世代在等權證表之前就定下：等待期間換了伺服器，這次查詢作廢
    // （不會對新伺服器送出沒預載過的查詢、也不會把它的回應當成這次的結果）
    const generation = createAccountQuery();
    const base = getApiBase();
    const query = () => {
        if (getApiBase() !== base) return Promise.reject(new Error('查詢期間伺服器已變更，已丟棄回應；請重新更新'));
        return accountQueryPost<Trade[]>('/api/v1/order/trades', accountType, account,
            options?.refresh === undefined ? {} : { refresh: options.refresh }, undefined, generation)
            .then(rows => Array.isArray(rows) ? rows.map(row => withUnknownResult(row)) : rows);
    };
    // 證券帳戶：這個 sidecar 第一次查委託成交前先載入權證合約表，權證委託才會
    // 標 WRT（#409）；載過之後照原本同步送出
    if (accountType === 'S' && options?.waitWarrants !== false && !warrantContractsReady()) return ensureWarrantContracts().then(query);
    return query();
}

/** Shioaji 1.7.6+: health of the sidecar's process-local Trade cache for one
 *  account. Cache-only (no broker call); still an HTTP request, so callers
 *  must trigger it from events (reconnect, detected gap, manual), not timers. */
export function fetchTradeCacheHealth(
    accountType: 'S' | 'F',
    account?: AccountSelector,
) {
    return accountQueryPost<TradeCacheHealth>('/api/v1/order/trade_cache_health', accountType, account);
}

// ---- portfolio ----

export function fetchPositions(
    accountType: AccountTypeName,
    account?: AccountSelector,
    timeoutMs?: number,
) {
    // stocks use Share unit so odd lots aren't truncated (issue #2);
    // futures stay in contracts (Common)
    return accountQueryPost<(StockPosition | FuturePosition)[]>('/api/v1/portfolio/position_unit', accountType, account,
        { unit: accountType === 'S' ? 'Share' : 'Common' }, undefined, undefined, timeoutMs);
}

/** 台股庫存明細（逐筆成交批次）：`detail_id` 是 sidecar 最近一次 position_unit 回傳的列 `id`。
 *  股票：`unit: 'Share'`（SDK 1.8.0b2 起支援）時 quantity 是股數；不帶 unit 時券商以「張」計，
 *  未滿 1 張的零股會是 0。只有確定 sidecar 支援時才帶 unit（見 tw-account-detail.ts）。
 *  期貨為口數。模擬環境 SDK 直接回空陣列、不送出請求。 */
export function fetchPositionDetail(
    accountType: 'S' | 'F',
    account: AccountSelector,
    detailId: number,
    unit?: 'Share',
) {
    return accountQueryPost<unknown>('/api/v1/portfolio/position_detail', accountType, account,
        unit ? { detail_id: detailId, unit } : { detail_id: detailId });
}

export function fetchAccountBalance(account?: AccountSelector) {
    return accountQueryPost<AccountBalance>('/api/v1/portfolio/account_balance', 'S', account);
}

export function fetchMargin(account?: AccountSelector) {
    return accountQueryPost<Margin>('/api/v1/portfolio/margin', 'F', account);
}

export interface Settlement {
    date: string;
    amount: number;
    /** T 日偏移：0=今日、1=T+1、2=T+2 */
    T: number;
}

export function fetchSettlements(account?: AccountSelector) {
    return accountQueryPost<Settlement[]>('/api/v1/portfolio/settlements', 'S', account);
}

// ---- realized P&L 已實現損益（帳務/交割 tab）----
// 模擬環境 profit_loss 會切到 paper endpoint（有真資料）；profitloss_sum
// 則回空 summary＋全 0 total — 呼叫端要能拿列表自行加總當 fallback

export interface StockProfitLoss {
    id: number;
    code: string;
    quantity: number;
    pnl: number;
    /** YYYYMMDD，如 "20260724" */
    date: string;
    dseq: string;
    price: number;
    pr_ratio: number;
    /** 1.8+：百分比（5.55 代表 5.55%）；舊版只有 pr_ratio（分數） */
    pnl_pct?: number;
    cond: string;
    seqno: string;
}

export interface FutureProfitLoss {
    id: number;
    code: string;
    quantity: number;
    pnl: number;
    date: string;
    direction: 'Buy' | 'Sell';
    entry_price: number;
    cover_price: number;
    fee: number;
    tax: number;
}

export type ProfitLoss = StockProfitLoss | FutureProfitLoss;

function rawProfitLoss(accountType: AccountTypeName, account: AccountSelector | undefined, beginDate: string, endDate: string, unit?: 'Common' | 'Share') {
    return accountQueryPost<ProfitLoss[]>('/api/v1/portfolio/profit_loss', accountType, account, {
        begin_date: beginDate,
        end_date: endDate,
        ...(unit && accountType === 'S' ? { unit } : {}),
    });
}

export function fetchProfitLoss(
    accountType: AccountTypeName,
    account?: AccountSelector,
    beginDate = todayStr(),
    endDate = todayStr(),
    /** 股票數量單位：Share 回股數（零股不被截成 0 張）；未給沿用 SDK 預設 Common（張） */
    unit?: 'Common' | 'Share',
) {
    // 和沖銷明細共用 sidecar 快取：同帳戶依序執行（見 profit-loss-cache-lock）
    return withProfitLossCache(profitLossCacheKey(account, accountType),
        () => rawProfitLoss(accountType, account, beginDate, endDate, unit));
}

/**
 * 沖銷明細：先查 `day` 當天的 profit_loss（換掉 sidecar 快取），用 `pick` 找回那一列現在的 id，
 * 再查 profit_loss_detail。兩次查詢之間不讓本 App 同帳戶的其他 profit_loss 插隊。
 * `pick` 回 null 時不查明細，回 null。
 */
export function fetchProfitLossDetailOf(
    accountType: 'S' | 'F',
    account: AccountSelector,
    day: string,
    pick: (rows: ProfitLoss[]) => ProfitLoss | undefined,
): Promise<{ row: ProfitLoss; detail: unknown } | null> {
    const unit = accountType === 'S' ? 'Share' : 'Common';
    return withProfitLossCache(profitLossCacheKey(account, accountType), async () => {
        const row = pick(await rawProfitLoss(accountType, account, day, day, accountType === 'S' ? 'Share' : undefined));
        if (!row) return null;
        const detail = await accountQueryPost<unknown>('/api/v1/portfolio/profit_loss_detail', accountType, account, { detail_id: row.id, unit });
        return { row, detail };
    });
}

export interface ProfitLossTotal {
    entry_amount: number;
    cover_amount: number;
    quantity: number;
    buy_cost: number;
    sell_cost: number;
    pnl: number;
    pr_ratio: number;
}

export interface StockProfitLossSummary {
    code: string;
    quantity: number;
    pnl: number;
    pr_ratio: number;
    entry_price: number;
    cover_price: number;
    entry_cost: number;
    cover_cost: number;
    buy_cost: number;
    sell_cost: number;
    cond: string;
    currency: string;
}

export interface FutureProfitLossSummary {
    code: string;
    quantity: number;
    pnl: number;
    direction: 'Buy' | 'Sell';
    entry_price: number;
    cover_price: number;
    fee: number;
    tax: number;
    currency: string;
}

export type ProfitLossSummary =
    | StockProfitLossSummary
    | FutureProfitLossSummary;

export interface ProfitLossSummaryTotal {
    profitloss_sum: ProfitLossSummary[];
    total: ProfitLossTotal;
}

export function fetchProfitLossSummary(
    accountType: AccountTypeName,
    account?: AccountSelector,
    beginDate = todayStr(),
    endDate = todayStr(),
) {
    return accountQueryPost<ProfitLossSummaryTotal>(
        '/api/v1/portfolio/profitloss_sum', accountType, account,
        {
            begin_date: beginDate,
            end_date: endDate,
        },
    );
}

// 交易額度：股票帳戶限定，交易日 08:30-15:00 才有值；模擬環境回全 0
export interface TradingLimits {
    trading_limit: number;
    trading_used: number;
    trading_available: number;
    margin_limit: number;
    margin_used: number;
    margin_available: number;
    short_limit: number;
    short_used: number;
    short_available: number;
}

/** `beforeDispatch` 在請求真正送出前執行，丟錯即不送（交易額度的服務時段閘門用） */
export function fetchTradingLimits(account?: AccountSelector, beforeDispatch?: () => void) {
    return accountQueryPost<TradingLimits>('/api/v1/portfolio/trading_limits', 'S', account, {}, beforeDispatch);
}

// ---- 預收券款/圈存（查詢類 only）----
// reserve_stock / reserve_earmarking 申請屬下單類動作，刻意不在這裡實作。
// 模擬環境不支援預收，回空 stocks 或錯誤 — 呼叫端 catch 後顯示提示

export interface ReserveStockSummaryRow {
    contract: ContractBase;
    available_share: number;
    reserved_share: number;
}

export interface ReserveStocksSummary {
    stocks: ReserveStockSummaryRow[];
    account: Account;
}

export function fetchStockReserveSummary(account?: AccountSelector) {
    return accountQueryPost<ReserveStocksSummary>('/api/v1/order/stock_reserve_summary', 'S', account);
}

export interface ReserveStockDetailRow {
    contract: ContractBase;
    share: number;
    order_datetime: string;
    status: boolean;
    info: string;
}

export interface ReserveStocksDetail {
    stocks: ReserveStockDetailRow[];
    account: Account;
}

export function fetchStockReserveDetail(account?: AccountSelector) {
    return accountQueryPost<ReserveStocksDetail>('/api/v1/order/stock_reserve_detail', 'S', account);
}

export interface EarmarkStockDetailRow {
    contract: ContractBase;
    share: number;
    price: number;
    amount: number;
    order_datetime: string;
    status: boolean;
    info: string;
}

export interface EarmarkStocksDetail {
    stocks: EarmarkStockDetailRow[];
    account: Account;
}

export function fetchEarmarkingDetail(account?: AccountSelector) {
    return accountQueryPost<EarmarkStocksDetail>('/api/v1/order/earmarking_detail', 'S', account);
}

// ---- combo (spread) orders ----
// 1.7.3 managed 語意（issue #32）：腳不帶 action，ComboOrder.action 是
// 交易所 BS_Code，腳方向由 server 依組合型別展開。舊 directed 模式
// （腳各帶 action、order action 被忽略）已不再使用 — 兩套 action 並存
// 是誤操作根源。

export interface ComboLeg {
    // managed 下單的腳不帶 action；ComboTrade 回報的腳由 server 展開後
    // 會帶實際方向
    action?: 'Buy' | 'Sell';
    security_type: SecurityType;
    exchange: string | null;
    code: string;
    target_code?: string | null;
}

export type ComboType =
    | 'PriceSpread'
    | 'TimeSpread'
    | 'Straddle'
    | 'Strangle'
    | 'ConversionReversal'
    | 'WeeklyTimeSpread';

export interface ManagedComboLegReq {
    security_type: SecurityType;
    region: string;
    exchange: string | null;
    code: string;
    target_code: string | null;
}

// server 驗證後的 managed 組合合約 — code（如 TXFH6/I6）同時是 FOP SSE
// 行情事件的身分，可直接餵 useQuote
export interface ManagedComboContract {
    code: string;
    legs: ManagedComboLegReq[];
    region: string;
    exchange: string;
    combo_type: ComboType;
    managed: boolean;
}

export function comboLegReq(c: ContractBase): ManagedComboLegReq {
    // R1/R2 連續月別名不能當組合腳 — server 會拒絕，先換成真實合約
    const code =
        c.target_code && /R[12]$/.test(c.code) ? c.target_code : c.code;
    return {
        security_type: c.security_type,
        region: c.region ?? 'TW',
        exchange: c.exchange,
        code,
        target_code: null,
    };
}

/** server 端驗證兩腳並回 canonical 組合（期貨限定；反序回 400）。 */
export function buildComboContract(legs: ManagedComboLegReq[]) {
    return apiPost<ManagedComboContract>('/api/v1/data/contracts/combo', {
        legs,
    });
}

/** 枚舉一個期貨家族目前所有可交易的 managed 組合（近月在前）。 */
export function fetchComboFutures(root: string) {
    return apiGet<ManagedComboContract[]>(
        `/api/v1/data/contracts/combo/futures?root=${encodeURIComponent(root)}&region=TW`,
    );
}

function comboStreamBody(
    combo: Pick<ManagedComboContract, 'legs' | 'combo_type'>,
    quoteType: QuoteTypeName,
) {
    return {
        contract: { legs: combo.legs, combo_type: combo.combo_type },
        quote_type: quoteType,
        intraday_odd: false,
    };
}

export function subscribeComboQuote(
    combo: Pick<ManagedComboContract, 'code' | 'legs' | 'combo_type'>,
    quoteType: QuoteTypeName,
) {
    const body = comboStreamBody(combo, quoteType);
    return apiPost<SubscriptionResponse>('/api/v1/stream/subscribe', body).then(
        (response) => {
            if (!response.success) {
                throw new Error(response.message || '組合行情訂閱失敗');
            }
            registerSubscriptionRaw(combo.code, quoteType, body);
            return response;
        },
    );
}

export function unsubscribeComboQuote(
    combo: Pick<ManagedComboContract, 'code' | 'legs' | 'combo_type'>,
    quoteType: QuoteTypeName,
) {
    return apiPost<SubscriptionResponse>(
        '/api/v1/stream/unsubscribe',
        comboStreamBody(combo, quoteType),
    ).then((response) => {
        unregisterSubscription(combo.code, quoteType);
        return response;
    });
}

/** 原生組合商品批次快照（一整個家族一發，rate limit 友善）。 */
export function fetchComboSnapshots(
    combos: Pick<ManagedComboContract, 'legs' | 'combo_type'>[],
) {
    return apiPost<Snapshot[]>('/api/v1/data/snapshots', {
        contracts: combos.map((c) => ({
            legs: c.legs,
            combo_type: c.combo_type,
        })),
    });
}

/** 原生組合商品快照 — 訂閱後簿未變動前的初始畫面。 */
export function fetchComboSnapshot(
    combo: Pick<ManagedComboContract, 'legs' | 'combo_type'>,
) {
    return fetchComboSnapshots([combo]).then((arr) => arr[0] ?? null);
}

export interface ComboOrderReq {
    action: 'Buy' | 'Sell';
    price: number;
    quantity: number;
    price_type: 'LMT' | 'MKT' | 'MKP';
    order_type: 'ROD' | 'IOC' | 'FOK';
    octype?: 'Auto' | 'New' | 'Cover' | 'DayTrade';
}

export interface ComboTrade {
    contract: { legs: (ComboLeg & { [k: string]: unknown })[] };
    order: {
        id: string;
        seqno: string;
        action: 'Buy' | 'Sell';
        price: number;
        quantity: number;
    };
    status: { id: string; status: string; msg?: string; [k: string]: unknown };
}

/**
 * managed 組合下單：actionless 腳＋整體 action。combo_type 僅在必要時
 * 傳（曖昧 C+P 由使用者選、期貨用 server 驗證回的值）；未傳時 server
 * 以 Contract V2 Info 推導（含 WeeklyTimeSpread 變體）。
 */
export function placeComboOrder(
    combo: { legs: ManagedComboLegReq[]; combo_type?: ComboType | null },
    order: ComboOrderReq,
    // explicit account captured by the caller; omitted = current selection
    account?: Account,
    opts?: { beforeDispatch?: () => void },
) {
    const acc = account ?? accountFor('F');
    return sendOrderMutation<ComboTrade>('/api/v1/order/place_comboorder', {
        combo_contract: {
            legs: combo.legs,
            ...(combo.combo_type ? { combo_type: combo.combo_type } : {}),
        },
        order: { ...order, account: acc },
    }, acc, { ...opts, beforeDispatch: () => { assertOutsideGap(combo.legs as ContractBase[]); opts?.beforeDispatch?.(); } }).then(ensureAccepted);
}

export function cancelComboOrder(order: Pick<ComboTrade['order'], 'id' | 'seqno'>) {
    if (isSharedOrder({ order, account: { account_type: 'F' } })) return Promise.reject(new SharedOrderError());
    return sendOrderMutation<ComboTrade>('/api/v1/order/cancel_comboorder', {
        trade_id: order.id,
    }, accountFor('F'));
}

export function fetchComboTrades() {
    return accountQueryPost<ComboTrade[]>('/api/v1/order/combotrades', 'F');
}

// ---- server watchlists ----

/**
 * 伺服器自選清單的成員。region 由 sw／SDK 1.8 起回傳（TW／US）；舊伺服器
 * 沒有這個欄位，一律視為台股。美股成員的 exchange 是實際交易所
 * （NASDAQ／NYSE／BATS／TXSE）。
 */
export interface ServerWatchlistContract {
    security_type: SecurityType;
    exchange: string;
    code: string;
    region?: Region;
    target_code?: string | null;
}

export interface ServerWatchlist {
    id: string;
    name: string;
    contracts: ServerWatchlistContract[];
}

// 自選成員的 wire 格式：region 一律送（舊伺服器忽略）；美股必須帶實際
// 交易所（NASDAQ／NYSE／BATS／TXSE），缺交易所就不送，避免存成無法還原的成員
function watchlistContractKey(c: ContractBase) {
    // 查不到商品資料的成員本來就在清單裡：照伺服器存的送回，才能移動、移除
    if (c.region === 'US' && !c.exchange && !isExpiredMember(c as ContractInfo)) {
        throw new Error(`美股 ${c.code} 缺少交易所，無法加入自選`);
    }
    return contractKey(c);
}

export function fetchWatchlists() {
    return apiGet<ServerWatchlist[]>('/api/v1/watchlist');
}

const watchlistPath = (id: string) => `/api/v1/watchlist/${id}`;

/**
 * 清單寫入沒收到回應（斷線、逾時、5xx）：可能已經寫入，只是不知道結果。
 * 4xx 與確定沒送出的（送出前擋下、NotConnected）照原樣丟出，那些沒有寫入。
 */
function answered<T>(write: Promise<T>): Promise<T> {
    return write.catch((error: unknown) => {
        const { status, mutationNotStarted, errorCode } = (error ?? {}) as { status?: unknown; mutationNotStarted?: unknown; errorCode?: unknown };
        if (mutationNotStarted === true || (typeof status === 'number' && status >= 400 && status < 500) ||
            errorCode === 'NotConnected' || String((error as Error | null)?.message).includes('NotConnected')) throw error;
        throw new WatchlistWriteError('unconfirmed', '沒有收到伺服器的結果');
    });
}

/** 新清單的 id 由伺服器給：不能是空的，內容要和送出的一樣 */
async function postWatchlist(name: string, contracts: (ServerWatchlistContract | ReturnType<typeof watchlistContractKey>)[]): Promise<ServerWatchlist> {
    const created = await answered(apiPost<ServerWatchlist>('/api/v1/watchlist', { name, contracts })).catch((error: unknown) => {
        // 同名清單已存在：伺服器拒絕，原有的清單沒有變
        if ((error as { status?: unknown } | null)?.status === 400 && String((error as Error).message).includes('名稱已存在')) {
            throw new WatchlistWriteError('duplicate', `已有名為「${name}」的清單`);
        }
        throw error;
    });
    return confirmedAnswer(created, created?.id, (saved) => sameStored(saved, contracts));
}

export async function createWatchlist(name: string, contracts: ContractBase[]) {
    return postWatchlist(name, contracts.map(watchlistContractKey));
}

export async function syncWatchlist(id: string, contracts: ContractBase[]) {
    const sent = contracts.map(watchlistContractKey);
    return confirmedAnswer(await answered(apiPut<ServerWatchlist>(watchlistPath(id), { contracts: sent })), id,
        (saved) => sameMembers(saved, sent));
}

/** 回應裡可能只有一部分：是否都加入由呼叫端核對 */
export async function addWatchlistContracts(id: string, contracts: ContractBase[]) {
    const sent = contracts.map(watchlistContractKey);
    return confirmedAnswer(await answered(apiPost<ServerWatchlist>(`${watchlistPath(id)}/contracts`, { contracts: sent })), id);
}

/** 對不到的商品伺服器不會報錯，只能從回應的內容看出還在不在 */
export async function removeWatchlistContracts(id: string, contracts: ContractBase[]) {
    const sent = contracts.map(watchlistContractKey);
    return confirmedAnswer(await answered(apiDelete<ServerWatchlist>(`${watchlistPath(id)}/contracts`, { contracts: sent })), id, (left) => !contracts.some((contract) => stillListed(left, contract)));
}

/** 回應的 id 不對（清單不存在或伺服器出錯都是 200、id 空白）就重讀，確定不在了才算刪除 */
export async function deleteWatchlist(id: string): Promise<void> {
    const answer = await answered(apiDelete<ServerWatchlist | null>(watchlistPath(id)));
    if (answer?.id === id) return;
    const lists = await fetchWatchlists().catch(() => []);
    // 讀到空的可能是伺服器出錯，不能證明已刪除
    if (!lists.length || lists.some((list) => list.id === id)) {
        throw new WatchlistWriteError('unconfirmed', '伺服器沒有確認清單已刪除');
    }
}

const RENAME_READS = 3;
const RENAME_READ_GAP_MS = 500;

// the server has no rename endpoint (PUT ignores `name`) — recreate the
// list under the new name with the same contracts, then drop the old id.
// Contracts are already in wire format so they round-trip untouched.
// The old list is deleted only after a fresh read shows the new one complete
// and the old one unchanged since `seen` (the server copy this rename is based
// on); otherwise both stay. A doubtful new list is never cleaned up here.
// Once the new list exists, a failed delete of the old id is reported as
// `oldDeleted: false` rather than thrown: throwing would leave a duplicate
// whose name blocks the retry. Never roll back by deleting the new list.
export async function renameWatchlist(
    list: ServerWatchlist,
    name: string,
    seen: ServerWatchlist = list,
    /** 上一次用這個名稱改名已送出建立、但沒能確認：伺服器上有完整的那一份就接著做完 */
    resume = false,
): Promise<ServerWatchlist & { oldDeleted: boolean; oldChanged?: true }> {
    const before = await fetchWatchlists();
    // 空的回應可能是伺服器出錯，還沒寫入任何東西就停
    if (!before.length) throw new Error('讀不到伺服器上的清單');
    const taken = before.find((other) => other.id !== list.id && other.name === name);
    const resumed = resume && taken && sameStored(taken.contracts, list.contracts) ? taken : undefined;
    if (taken && !resumed) {
        throw new WatchlistWriteError('duplicate', `已有名為「${name}」的清單`);
    }
    const old = before.find((other) => other.id === list.id);
    if (!old || !sameMembers(old.contracts, seen.contracts)) {
        throw new WatchlistWriteError('changed', '清單剛在其他地方變更');
    }
    const id = resumed?.id ?? (await postWatchlist(name, list.contracts)).id;
    if (id === list.id) throw new WatchlistWriteError('unconfirmed', '新清單和原清單是同一份');
    /** 新清單完整時回傳它與原清單（已不在＝undefined）；無法證明就回 null */
    const compare = async () => {
        const lists = await fetchWatchlists().catch(() => []);
        const created = lists.find((other) => other.id === id);
        return created && created.name === name && sameStored(created.contracts, list.contracts)
            ? { created, still: lists.find((other) => other.id === list.id) } : null;
    };
    let now = await compare();
    for (let read = 1; !now && read < RENAME_READS; read++) {
        await new Promise((resolve) => setTimeout(resolve, RENAME_READ_GAP_MS));
        now = await compare();
    }
    if (!now) throw new WatchlistWriteError('unconfirmed', '無法確認新清單的內容');
    const { created } = now;
    // 每次送出刪除前都重新比對：第一次失敗之後，原清單可能又被別處改過
    for (let attempt = 1; now; attempt++) {
        if (!now.still) return { ...now.created, oldDeleted: true };
        if (!sameMembers(now.still.contracts, seen.contracts)) return { ...now.created, oldDeleted: false, oldChanged: true };
        try {
            await deleteWatchlist(list.id);
            return { ...now.created, oldDeleted: true };
        } catch (error) {
            // 404 means an earlier delete did go through.
            if ((error as { status?: unknown } | null)?.status === 404) return { ...now.created, oldDeleted: true };
            if (attempt === 2) break;
            now = await compare();
        }
    }
    return { ...created, oldDeleted: false };
}
