// src/lib/api.ts

import { getApiBase, isTauri } from './runtime';
import { foreignServerBlockedError, serverReadsHeld, serverUrlBlocked } from './server-read-gate';
import { isAgentHarnessEnabled } from './agent-harness-state';
import { serverIdentityVerified } from './server-identity';
import { getTradingMirrorFresh } from './trading-mirror-lease';
import { getServerModeVersion } from './server-info-store';
import { classifyHttpOrderError } from './order-outcome';
import { isMainWindow } from './main-window-commands';
import { popoutOrderPost } from './popout-order';

// resolved per request — the server port can move at runtime (e.g. the boot
// flow discovers the default port occupied and starts on a fallback), and a
// module-load-time capture kept every request on the dead old port
// (the stuck-at-載入交易終端 bug)
const base = () => getApiBase();

/** The same request against the API base as it is now (a request built
 * before boot's decision is sent where boot decided — or nowhere). */
function rebase(url: string): string {
    try {
        const u = new URL(url);
        const now = new URL(base());
        if (u.host === now.host && u.protocol === now.protocol) return url;
        return `${now.origin}${u.pathname}${u.search}`;
    } catch {
        return url;
    }
}

const AGENT_HARNESS_MUTATIONS = new Set([
    '/api/v1/order/place_order',
    '/api/v1/order/cancel_order',
    '/api/v1/order/update_price',
    '/api/v1/order/update_qty',
    '/api/v1/order/place_comboorder',
    '/api/v1/order/cancel_comboorder',
    '/api/v1/order/reserve_stock',
    '/api/v1/order/reserve_earmarking',
]);

// shioaji-pro-desktop ensure_agent_command_window: agent_harness_post is
// main-window only and returns this exact text before sending anything.
const NATIVE_MAIN_WINDOW_ONLY = '此視窗無權呼叫 Agent 原生命令';

export function shouldProxyAgentHarnessMutation(
    desktop: boolean,
    enabled: boolean,
    path: string,
): boolean {
    return desktop && enabled && AGENT_HARNESS_MUTATIONS.has(path);
}

export function shouldRejectUnsignedAgentMutation(
    desktop: boolean,
    enabled: boolean,
    path: string,
    agentInitiated: boolean,
): boolean {
    return (
        desktop &&
        agentInitiated &&
        !enabled &&
        AGENT_HARNESS_MUTATIONS.has(path)
    );
}

const WEBVIEW_INFO_MAX_IN_FLIGHT = 4; // leave browser connections free for SSE reconnects
const WEBVIEW_INFO_RETRY_MS = 5_000;
// A browser opens 6 connections to one server. Up to three are streams (TW, US
// trades, US best prices): with two contract reads an order finds one free.
const WEB_CONTRACT_MAX_IN_FLIGHT = 2;
const NATIVE_CONTRACT_MAX_IN_FLIGHT = 4;
/** An Info read unanswered for this long lets others use the native transport. */
const CONTRACT_SLOW_MS = 5_000;
/** Unanswered for this long it is dead: closing it does no new harm, and its
 * connection is needed. Much shorter, it would stop a load under way. */
const CONTRACT_DEAD_MS = 60_000;
/** The longest wait to be sent: past a dead one, so a slow start fails nobody.
 * An order waits less (ORDER_CONTRACT_WAIT_MS). */
const CONTRACT_QUEUE_MS = CONTRACT_DEAD_MS + 5_000;
/** An older read is not shared any more (ensureContract asks again after 9 s). */
const CONTRACT_SHARE_MS = 9_000;
const webviewInfoRetryAt = new Map<string, number>();

function loopbackContractInfoOrigin(url: string, init?: RequestInit): string | undefined {
    if (init?.method && init.method.toUpperCase() !== 'GET') return undefined;
    try {
        const parsed = new URL(url);
        return (
            (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            parsed.hostname === '127.0.0.1' &&
            /^\/api\/v1\/data\/contracts\/[^/]+\/info$/.test(parsed.pathname)
        ) ? parsed.origin : undefined;
    } catch {
        return undefined;
    }
}

// The server loads contract data once for everybody who asks. Closing the
// request that started a load stops the load without ending it: every later
// read of that data then waits for an answer that never comes, orders that
// need the price limits included. So a contract read that was sent is left to
// finish (for CONTRACT_DEAD_MS); who no longer needs it only stops waiting.
// Until it is sent it is dropped as any other. Identical reads share one request.
interface ContractRead {
    result: Promise<unknown>;
    waiting: number;
    since: number;
    /** Not sent by then: ended (set once it has to wait). */
    queueUntil?: number;
    /** When it left; 0: not yet. */
    sentAt: number;
    settled: boolean;
    /** Aborted only while not sent, or dead. */
    drop: AbortController;
    dead?: ReturnType<typeof setTimeout>;
}
const contractReads = new Map<string, ContractRead>();
const isContractRead = (path: string) => path.startsWith('/api/v1/data/contracts');

function abortReason(signal: AbortSignal): unknown {
    return signal.reason ?? new DOMException('aborted', 'AbortError');
}

/** Requests that hold a connection of the page, and those waiting for one. */
class ReadSlots {
    private readonly holders = new Set<ContractRead>();
    private readonly waiters: Array<(slot: boolean) => void> = [];
    /** `overflow`: another transport takes a read when the slots are held by
     * given-up reads only, or one of them is slow. */
    constructor(private readonly max: number, private readonly overflow: boolean) {}

    /** Null: no slot, use the other transport. */
    async run<T>(read: ContractRead, request: () => Promise<T>): Promise<T | null> {
        const signal = read.drop.signal;
        if (signal.aborted) throw abortReason(signal);
        if (this.holders.size < this.max) this.holders.add(read);
        else if (this.stuck() || !await this.wait(read, signal)) return null;
        try {
            if (signal.aborted) throw abortReason(signal);
            return await untilAborted(request(), signal);
        } finally {
            this.holders.delete(read);
            this.waiters.shift()?.(true);
        }
    }

    /** Somebody stopped waiting for a read, or one is slow. */
    recheck(): void {
        if (this.stuck()) for (const go of this.waiters.splice(0)) go(false);
    }

    private stuck(): boolean {
        if (!this.overflow || this.holders.size < this.max) return false;
        const held = [...this.holders];
        return held.every(read => read.waiting === 0) || held.some(read => read.sentAt > 0 && Date.now() - read.sentAt >= CONTRACT_SLOW_MS);
    }

    private wait(read: ContractRead, signal: AbortSignal): Promise<boolean> {
        return new Promise((resolve, reject) => {
            // one deadline, also when it waits for one transport after the other
            read.queueUntil ??= Date.now() + CONTRACT_QUEUE_MS;
            const deadline = setTimeout(() => {
                read.drop.abort(new Error('伺服器忙碌，商品資料查詢沒有送出，請稍後再試'));
            }, Math.max(0, read.queueUntil - Date.now()));
            const slow = this.overflow ? setInterval(() => this.recheck(), 1_000) : undefined;
            const stop = () => { clearTimeout(deadline); clearInterval(slow); };
            const go = (slot: boolean) => {
                stop();
                signal.removeEventListener('abort', onAbort);
                if (slot) this.holders.add(read); // the slot passes on at once
                resolve(slot);
            };
            const onAbort = () => {
                stop();
                const index = this.waiters.indexOf(go);
                if (index >= 0) this.waiters.splice(index, 1);
                reject(abortReason(signal));
            };
            this.waiters.push(go);
            signal.addEventListener('abort', onAbort, { once: true });
        });
    }
}

const webContractSlots = new Map<string, ReadSlots>();
const webviewInfoSlots = new Map<string, ReadSlots>();
const nativeContractSlots = new Map<string, ReadSlots>();
function slotsOf(all: Map<string, ReadSlots>, origin: string, max: number, overflow: boolean): ReadSlots {
    let slots = all.get(origin);
    if (!slots) all.set(origin, slots = new ReadSlots(max, overflow));
    return slots;
}

let nativeHttpModule: Promise<typeof import('@tauri-apps/plugin-http')> | undefined;
const nativeHttp = () => nativeHttpModule ??= import('@tauri-apps/plugin-http').catch(error => { nativeHttpModule = undefined; throw error; });

async function doFetch(url: string, init?: RequestInit, beforeDispatch?: (url: string) => void, read?: ContractRead): Promise<Response> {
    /** Right before a contract read leaves: from here on it is not dropped. */
    const leave = () => {
        if (!read) return;
        if (read.drop.signal.aborted) throw abortReason(read.drop.signal);
        if (read.sentAt) return;
        read.sentAt = Date.now();
        read.dead = setTimeout(() => read.drop.abort(new Error('商品資料查詢逾時，伺服器沒有回應')), CONTRACT_DEAD_MS);
    };
    if (read) init = { ...init, signal: read.drop.signal };
    // #285: an App launch reads nothing until boot has checked the server
    const held = serverReadsHeld();
    if (held) {
        await held;
        // the decision may have moved or blocked the server meanwhile
        url = rebase(url);
    }
    // #285: another program's server this App did not adopt is never read
    // — fail here at once (never hand the transport an unroutable address)
    const blocked = serverUrlBlocked(url);
    if (blocked !== null) throw foreignServerBlockedError(blocked);
    if (isTauri) {
        // Info is read-only and frequently requested in parallel by watchlists.
        // The WebView can reach the loopback sidecar directly, avoiding the
        // plugin-http queue. Keep the native transport for WebViews that reject
        // the local origin or certificate; never retry a caller-aborted request.
        const infoOrigin = loopbackContractInfoOrigin(url, init);
        if (read && infoOrigin && Date.now() >= (webviewInfoRetryAt.get(infoOrigin) ?? 0)) {
            try {
                const answer = await slotsOf(webviewInfoSlots, infoOrigin, WEBVIEW_INFO_MAX_IN_FLIGHT, true).run(read, async () => {
                    if (Date.now() < (webviewInfoRetryAt.get(infoOrigin) ?? 0)) {
                        throw new Error('WebView Info transport unavailable');
                    }
                    leave();
                    try {
                        const response = await fetch(url, init);
                        // fetch() resolves at headers. Buffer the small Info
                        // body before releasing this slot so slow bodies cannot
                        // occupy all browser connections during an SSE reconnect.
                        const body = await response.arrayBuffer();
                        return new Response(
                            [204, 205, 304].includes(response.status) ? null : body,
                            { status: response.status, statusText: response.statusText, headers: response.headers },
                        );
                    } catch (error) {
                        if (read.waiting > 0 && !read.drop.signal.aborted) webviewInfoRetryAt.set(infoOrigin, Date.now() + WEBVIEW_INFO_RETRY_MS);
                        throw error;
                    }
                });
                if (answer) return answer;
            } catch (error) {
                if (read.waiting === 0 || read.drop.signal.aborted) throw error;
            }
        }
        const { fetch: tauriFetch } = await nativeHttp();
        if (read) {
            const answer = await slotsOf(nativeContractSlots, new URL(url).origin, NATIVE_CONTRACT_MAX_IN_FLIGHT, false).run(read, async () => {
                leave();
                const response = await tauriFetch(url, init);
                const body = await response.arrayBuffer(); // the slot is held until all of it is here
                return new Response([204, 205, 304].includes(response.status) ? null : body,
                    { status: response.status, statusText: response.statusText, headers: response.headers });
            });
            if (answer) return answer;
        }
        beforeDispatch?.(url);
        return tauriFetch(url, init);
    }
    leave();
    beforeDispatch?.(url);
    return fetch(url, init);
}

async function runWithTimeout<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    timeoutMs?: number,
    mutation?: string,
): Promise<T> {
    if (!timeoutMs) return operation(new AbortController().signal);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const timedOut = new Promise<never>((_, reject) => {
        timer = globalThis.setTimeout(() => {
            reject(mutation
                ? Object.assign(new Error(`連線忙碌，${mutation}結果未確認；請求可能已送達，請先查詢委託，勿直接重送`), {
                    mutationOutcomeUnknown: true as const,
                    requestTimedOut: true as const,
                })
                : new DOMException('aborted', 'AbortError'));
            controller.abort();
        }, timeoutMs);
    });
    try {
        return await Promise.race([operation(controller.signal), timedOut]);
    } finally {
        globalThis.clearTimeout(timer!);
    }
}

// shioaji errors come back as JSON: {"code":400,"message":"...","details":...}
// surface that message instead of a bare "400 Bad Request" — the message is
// what tells you it's CA / unsigned account / bad params (issue #1 support)
//
// Order mutations (#249): the gateway answers 409 OrderOutcomeUnknown when the
// order was written but not acknowledged (it may exist), 503 NotConnected when
// it was never sent. Shioaji 1.7.8+ passes those through with
// details.error_code; 1.7.7 turns 409 into 400 with the code in the message.
// Mark them here so every caller sees the same outcome flags. An unknown
// outcome deliberately carries no 4xx `status` and its message does not start
// with the status digits: callers that read "4xx = rejected, safe to resend"
// (e.g. the Agent idempotency classifier) must not treat it as not sent.
async function throwApiError(res: Response, path?: string): Promise<never> {
    let detail = '';
    let reason = ''; // what the server said, without our additions
    let errorCode: string | undefined;
    try {
        const data = (await res.json()) as {
            message?: string;
            details?: unknown;
        };
        detail =
            data.message ??
            (typeof data.details === 'string' ? data.details : '');
        reason = detail.trim();
        if (data.details && typeof data.details !== 'string') {
            const code = (data.details as { error_code?: unknown }).error_code;
            if (typeof code === 'string') errorCode = code;
            detail += ` ${JSON.stringify(data.details)}`;
        }
    } catch {
        // non-JSON body — fall back to status text
    }
    const text = (detail || res.statusText).trim();
    const outcome = path && ORDER_OUTCOME_PATHS.has(path)
        ? classifyHttpOrderError(res.status, errorCode, reason ? text : '')
        : null;
    if (outcome === 'unknown') {
        throw Object.assign(
            new Error(`委託結果不確定（HTTP ${res.status}${errorCode ? ` ${errorCode}` : ''}）：${text}`),
            { httpStatus: res.status, errorCode, mutationOutcomeUnknown: true as const, orderOutcomeUnknown: true as const },
        );
    }
    throw Object.assign(
        new Error(`${res.status} ${text}`.trim()),
        {
            status: res.status,
            ...(errorCode ? { errorCode } : {}),
            ...(outcome === 'not-sent' ? { mutationNotStarted: true as const, orderNotConnected: true as const } : {}),
            // 改價、改量、刪單被拒：原委託沒有改變，之後也沒有回報
            ...(!outcome && res.status === 400 && /\/order\/(update_|cancel_)/.test(path ?? '') ? { orderRefused: true as const } : {}),
            // a new order refused: like a Failed answer, no order stands
            ...(!outcome && res.status === 400 && path?.includes('/order/place_') ? { mutationNotStarted: true as const, orderRefused: true as const } : {}),
        },
    );
}

/** The native proxy's answer (this window's or the main window's) as a response. */
async function finishProxied<T>(proxied: { status: number; body: string; headers?: Record<string, string> }, path: string,
    onResponse?: (res: Response) => void): Promise<T> {
    const headers = new Headers(proxied.headers);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const res = new Response(proxied.body, { status: proxied.status, headers });
    onResponse?.(res);
    if (!res.ok) await throwApiError(res, path);
    return parseDispatchedBody<T>(res, path);
}

// Order-sending paths whose HTTP errors are classified (#249).
const ORDER_OUTCOME_PATHS = new Set([...AGENT_HARNESS_MUTATIONS].filter(path => !path.includes('/reserve_')));

// 2xx 但 body 讀不完／解析失敗：委託可能已成立 → 結果不確定
async function parseDispatchedBody<T>(res: Response, path: string): Promise<T> {
    try {
        return (await res.json()) as T;
    } catch (error) {
        throw markDispatchedOrderError(error, path, true);
    }
}

// After the request may have left (beforeDispatch passed), a transport error
// on an order-sending path is ambiguous: the order may exist. Errors from the
// pre-dispatch gates are rethrown untouched.
function markDispatchedOrderError(error: unknown, path: string, dispatched: boolean): unknown {
    if (!dispatched || !ORDER_OUTCOME_PATHS.has(path)) return error;
    // 原生橋接可能丟字串（例如 'UI trading proxy request failed: timeout'）
    if (typeof error !== 'object' || error === null) {
        return Object.assign(new Error(String(error)), { mutationOutcomeUnknown: true as const });
    }
    const e = error as Record<string, unknown>;
    if (e.mutationNotStarted === true || e.mutationOutcomeUnknown === true || typeof e.status === 'number') return error;
    return Object.assign(error, { mutationOutcomeUnknown: true as const });
}

export async function apiGet<T>(path: string, opts?: { signal?: AbortSignal; headers?: HeadersInit }): Promise<T> {
    if (isContractRead(path)) return contractGet<T>(path, opts);
    const res = await doFetch(base() + path, opts);
    if (!res.ok) await throwApiError(res);
    return res.json() as Promise<T>;
}

function startContractRead(url: string, headers?: HeadersInit): ContractRead {
    const read = { waiting: 0, since: Date.now(), sentAt: 0, settled: false, drop: new AbortController() } as ContractRead;
    const request = async () => {
        const res = await doFetch(url, headers ? { headers } : undefined, undefined, read);
        if (!res.ok) await throwApiError(res);
        return res.json() as Promise<unknown>;
    };
    read.result = (isTauri ? request() : slotsOf(webContractSlots, new URL(url, globalThis.location?.href ?? 'http://localhost').origin,
        WEB_CONTRACT_MAX_IN_FLIGHT, false).run(read, request)).finally(() => {
        read.settled = true;
        clearTimeout(read.dead);
        if (contractReads.get(url) === read) contractReads.delete(url);
    });
    return read;
}

/** A read of contract data, see [`ContractRead`]. */
async function contractGet<T>(path: string, opts?: { signal?: AbortSignal; headers?: HeadersInit }): Promise<T> {
    const signal = opts?.signal;
    if (signal?.aborted) throw abortReason(signal);
    const url = base() + path;
    const inFlight = opts?.headers ? undefined : contractReads.get(url);
    const known = inFlight && Date.now() - inFlight.since < CONTRACT_SHARE_MS ? inFlight : undefined;
    const read = known ?? startContractRead(url, opts?.headers);
    if (!known && !opts?.headers && !read.settled) contractReads.set(url, read);
    read.waiting++;
    let left = false;
    const leave = () => {
        if (left) return;
        left = true;
        read.waiting--;
        if (read.waiting > 0 || read.settled) return;
        if (read.sentAt) for (const slots of webviewInfoSlots.values()) slots.recheck();
        else {
            if (contractReads.get(url) === read) contractReads.delete(url);
            read.drop.abort();
        }
    };
    signal?.addEventListener('abort', leave, { once: true });
    try {
        const value = await (signal ? untilAborted(read.result, signal) : read.result) as T;
        return known ? JSON.parse(JSON.stringify(value)) as T : value; // nobody changes another's copy
    } finally {
        signal?.removeEventListener('abort', leave);
        leave();
    }
}

/** Stop waiting when aborted; what was asked for goes on. */
function untilAborted<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
    let onAbort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(abortReason(signal));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
    });
    return Promise.race([read, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

/** GET whose listed non-2xx statuses still answer with a body the caller reads
 *  (e.g. /health: 503 carries the same health report while the session is down).
 *  `accept` decides whether that body is such an answer; otherwise it throws
 *  like apiGet. */
export async function apiGetWithStatus<T>(path: string, statuses: readonly number[], accept: (body: unknown) => body is T,
    opts?: { signal?: AbortSignal; headers?: HeadersInit }): Promise<{ status: number; body: T }> {
    const res = await doFetch(base() + path, opts);
    if (res.ok) return { status: res.status, body: await res.json() as T };
    if (!statuses.includes(res.status)) await throwApiError(res);
    const copy = res.clone();
    let body: unknown;
    try { body = await res.json(); } catch { await throwApiError(copy); }
    if (!accept(body)) await throwApiError(copy);
    return { status: res.status, body: body as T };
}

export async function apiPost<T>(
    path: string,
    body: unknown,
    opts?: {
        timeoutMs?: number; agentInitiated?: boolean; agentCallId?: string; agentAuto?: boolean;
        /** 送出前一刻呼叫；直接 fetch 的路徑會帶上實際送出的 URL（啟動閘門改派之後） */
        beforeDispatch?: (url?: string) => void;
        // 讀取回應標頭（例如 X-Shioaji-Instance，SDK 1.7.8+）；在解析 body 前呼叫
        onResponse?: (res: Response) => void;
    },
): Promise<T> {
    // Trade reports are account-scoped; market-data subscriptions are not.
    // Loading the native transport (or serializing the body) can outlive a
    // mode change, even when the final mode is the same as the initial one.
    const subscriptionVersion = path === '/api/v1/auth/subscribe_trade' ? getServerModeVersion() : undefined;
    const beforeDispatch = (url?: string) => {
        if (subscriptionVersion !== undefined && getServerModeVersion() !== subscriptionVersion) {
            throw Object.assign(new Error('訂閱期間伺服器模式已變更，未送出請求；請重新訂閱'),
                { subscriptionNotStarted: true as const });
        }
        opts?.beforeDispatch?.(url);
    };
    if (isTauri && AGENT_HARNESS_MUTATIONS.has(path) && !serverIdentityVerified()) {
        throw Object.assign(
            new Error('伺服器身分尚未驗證，已暫停交易操作；請等待重新連線'),
            { mutationNotStarted: true },
        );
    }
    if (AGENT_HARNESS_MUTATIONS.has(path) && !getTradingMirrorFresh()) {
        throw Object.assign(new Error('主視窗交易狀態未同步，委託尚未送出；請重新開啟主視窗'), { mutationNotStarted: true as const });
    }
    const harnessEnabled = isAgentHarnessEnabled();
    if (
        shouldRejectUnsignedAgentMutation(
            isTauri,
            harnessEnabled,
            path,
            opts?.agentInitiated === true,
        )
    ) {
        throw Object.assign(
            new Error('Agent Harness 未啟用，拒絕 unsigned Agent mutation'),
            { mutationNotStarted: true },
        );
    }
    // Serialize once in the WebView, then let the native bridge sign and send
    // these exact bytes. The native bridge fails closed when Harness is absent
    // or disabled; it never falls back to an unsigned protected mutation.
    if (shouldProxyAgentHarnessMutation(isTauri, harnessEnabled, path)) {
        const blockedPort = serverUrlBlocked(base());
        if (blockedPort !== null) throw foreignServerBlockedError(blockedPort);
        const bodyText = JSON.stringify(body);
        let proxied: { status: number; body: string; headers?: Record<string, string> };
        if (!isMainWindow()) {
            // a popped-out window: its own narrower native command (flash
            // popouts only, order endpoints only, one-time id, approved server
            // mode — checked natively). Never resent; not sent / unknown kept.
            if (opts?.agentInitiated) {
                throw Object.assign(new Error('這個操作只能在主視窗執行，這筆沒有送出'), { mutationNotStarted: true });
            }
            proxied = await popoutOrderPost(path, bodyText, beforeDispatch);
            try {
                return await finishProxied<T>(proxied, path, opts?.onResponse);
            } catch (error) {
                // the request went out: an unreadable answer is an unknown outcome
                // for every popout mutation (cancel / update too), never "not sent"
                const e = error as Record<string, unknown> | null;
                if (e && typeof e === 'object' && (e.mutationNotStarted === true || e.mutationOutcomeUnknown === true || typeof e.status === 'number')) throw error;
                throw Object.assign(error instanceof Error ? error : new Error(String(error)), { mutationOutcomeUnknown: true as const });
            }
        }
        const { invoke } = await import('@tauri-apps/api/core');
        beforeDispatch();
        let dispatched = true;
        try {
            proxied = await invoke<typeof proxied>(
                'agent_harness_post',
                {
                    url: base() + path,
                    body: bodyText,
                    agentInitiated: opts?.agentInitiated === true,
                    ...(opts?.agentCallId ? { agentCallId: opts.agentCallId, agentAuto: opts.agentAuto === true } : {}),
                },
            );
        } catch (error) {
            const message = String(error);
            const marker = 'AGENT_MUTATION_NOT_STARTED:';
            if (message.startsWith(marker)) {
                dispatched = false;
                throw Object.assign(
                    new Error(message.slice(marker.length).trim()),
                    { mutationNotStarted: true },
                );
            }
            // The native proxy only serves the main window and refuses any
            // other window first, before any HTTP (#244: a popout flash
            // panel's cancel showed only "失敗或結果未知").
            if (message === NATIVE_MAIN_WINDOW_ONLY) {
                dispatched = false;
                throw Object.assign(
                    new Error('彈出視窗目前不能下單或刪單，這筆沒有送出；請在主視窗操作'),
                    { mutationNotStarted: true },
                );
            }
            throw markDispatchedOrderError(error, path, dispatched);
        }
        return finishProxied<T>(proxied, path, opts?.onResponse);
    }
    // Without an answer in 3 s the outcome is unknown; the name is for the message.
    const timedMutation = path === '/api/v1/order/place_order' || path === '/api/v1/order/cancel_order' ? '委託送出'
        : /\/order\/update_(?:price|qty)$/.test(path) ? '改單' : undefined;
    return runWithTimeout(async signal => {
        let dispatched = false;
        let res: Response;
        try {
            res = await doFetch(base() + path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal,
            }, (url) => { beforeDispatch(url); dispatched = true; });
        } catch (error) {
            throw markDispatchedOrderError(error, path, dispatched);
        }
        opts?.onResponse?.(res);
        if (!res.ok) await throwApiError(res, path);
        return parseDispatchedBody<T>(res, path);
    }, opts?.timeoutMs ?? (timedMutation ? 3000 : undefined), timedMutation);
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
    const res = await doFetch(base() + path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (!res.ok) await throwApiError(res);
    return res.json() as Promise<T>;
}

export async function apiDelete<T>(path: string, body?: unknown): Promise<T> {
    const res = await doFetch(base() + path, {
        method: 'DELETE',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) await throwApiError(res);
    return res.json() as Promise<T>;
}
