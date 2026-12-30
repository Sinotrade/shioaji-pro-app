// Cancel confirmation (#120 / #116). An HTTP 200 from /order/cancel_order is
// not a broker cancellation: the returned Trade is usually still Submitted
// with cancel_quantity 0 (1.7.6 simulation, verified). Shioaji 1.7.6 projects
// active reports into the sidecar Trade cache before SSE delivery, so the
// confirmation reads that cache (`refresh:false`, no broker call) for a short
// window, then does exactly one authoritative `refresh:true` read.
//
// Rules (fail closed):
// - Confirmed only by a row with the same order.id and account, status
//   Cancelled, and cumulative cancel_quantity covering the quantity that was
//   remaining when the cancel started (original order.quantity minus filled).
//   status.order_quantity is never used: 1.7.6 HTTP rows report it as 0.
// - An order missing from the cache is NOT a cancellation, and no Cancelled
//   Trade is ever synthesized from local data.
// - Anything else throws CANCEL_UNCONFIRMED (mutationOutcomeUnknown). The
//   caller must reconcile; nothing here resends the cancel.
//
// Shioaji#234 (still open upstream): simulation reduce-then-cancel can leave
// HTTP rows Submitted after an SSE Cancel. Simulation results here are
// regression evidence only, not production proof.
import type { Trade, TradeCacheHealth } from './types/order';
import { orderStatusLabel } from './order-status-label';

export interface CancelAccountRef {
    account_type: string;
    broker_id: string;
    account_id: string;
}

export interface CancelVerificationDeps {
    /** POST /order/trades for the order's own account. */
    readTrades(refresh: boolean): Promise<Trade[]>;
    /** POST /order/trade_cache_health for the order's own account. */
    readHealth(): Promise<TradeCacheHealth>;
    /** Throws when the server/account the cancel was sent to is gone. */
    guard?(): void;
    /** False when the sidecar cache has no continuous baseline for this App
     *  (never reconciled on this sidecar, restart suspected, stream down):
     *  cache rows are then skipped and the single refresh:true read decides. */
    cacheTrusted?(): boolean;
    /** Local projection already shows this order Cancelled (from reports).
     *  Only used to time the authoritative read when the cache is not
     *  trusted; it never confirms by itself. */
    locallyCancelled?(): boolean;
    /** Member of a batch (flash 全刪, 鋪單全撤, 全部刪單, batch cancel): the
     *  authoritative read waits until every cancel of the batch has sent. */
    batch?: CancelBatchMember;
    /** Isolates shared in-flight reads (normally the API base). */
    scope?: string;
    sleep?(ms: number): Promise<void>;
    now?(): number;
}

export interface CancelVerificationOptions {
    /** Delay between cache reads. */
    intervalMs?: number;
    /** Cache-read window measured from the first read. */
    windowMs?: number;
    /** Longest wait for each read; past it the read counts as failed.
     *  Omitted: no limit. */
    readTimeoutMs?: number;
}

export type CancelConfirmationSource = 'cache' | 'refresh';

export interface CancelVerified {
    trade: Trade;
    source: CancelConfirmationSource;
    cacheReads: number;
}

export const CANCEL_CACHE_INTERVAL_MS = 300;
export const CANCEL_CACHE_WINDOW_MS = 3_000;

export interface CancelUnconfirmedDetails {
    tradeId: string;
    requiredCancelQuantity: number;
    observedStatus: string | null;
    observedCancelQuantity: number | null;
    observedDealQuantity: number | null;
    /** No row with this id/account in the last successful read. */
    missing: boolean;
    health: TradeCacheHealth | null;
    readError: string | null;
    refreshed: boolean;
}

export class CancelUnconfirmedError extends Error {
    readonly code = 'CANCEL_UNCONFIRMED' as const;
    /** The cancel request was sent; its broker effect is unknown. */
    readonly mutationOutcomeUnknown = true as const;
    readonly reconcileRequired = true as const;
    readonly tradeId: string;
    readonly details: CancelUnconfirmedDetails;
    constructor(details: CancelUnconfirmedDetails) {
        const observed = details.missing
            ? '回讀找不到此委託'
            : details.observedStatus
              ? `最後狀態 ${orderStatusLabel(details.observedStatus)}、取消 ${details.observedCancelQuantity ?? '?'}／需 ${details.requiredCancelQuantity}`
              : '無法回讀委託';
        const health = details.health && details.health.state !== 'Healthy'
            ? `；回報快取 ${details.health.state}`
            : '';
        const failed = details.readError ? `；回讀失敗：${details.readError}` : '';
        super(`刪單已送出但未確認取消（${observed}${health}${failed}）；請手動更新委託核對，勿重送`);
        this.name = 'CancelUnconfirmedError';
        this.tradeId = details.tradeId;
        this.details = details;
    }
}

export function isCancelUnconfirmed(error: unknown): error is CancelUnconfirmedError {
    return typeof error === 'object' && error !== null
        && (error as { code?: unknown }).code === 'CANCEL_UNCONFIRMED';
}

const sameAccount = (a: CancelAccountRef, b: CancelAccountRef) =>
    a.account_type === b.account_type && a.broker_id === b.broker_id && a.account_id === b.account_id;

/** Quantity the cancel has to account for: original quantity minus fills at
 *  the start. cancel_quantity is cumulative (an earlier reduce counts). */
export function requiredCancelQuantity(before: Trade): number {
    return Math.max(0, before.order.quantity - before.status.deal_quantity);
}

/** The single row for this order in an account-scoped read, or null when it
 *  is missing or ambiguous. A row naming a different account never matches. */
export function findOrderRow<T extends Trade>(rows: readonly T[], tradeId: string, account: CancelAccountRef): T | null {
    const matches = rows.filter(row => row?.order?.id === tradeId
        && (!row.order.account || sameAccount(row.order.account, account)));
    return matches.length === 1 ? matches[0]! : null;
}

/** Cancelled without saying so: the broker status is not Cancelled/Filled but
 *  the row's own cumulative cancel_quantity (> 0) plus fills cover the order,
 *  and it is past PendingSubmit. After a sidecar restart update_status can
 *  return reduce-then-cancel orders this way (the Shioaji#234 pattern); the
 *  order table already treats such zero-remaining rows as not working. */
export function cancelledByQuantity(row: Trade, quantity = row?.order?.quantity): boolean {
    const status = row?.status;
    if (!status || status.status === 'Cancelled' || status.status === 'Filled' || status.status === 'PendingSubmit') return false;
    const { cancel_quantity: cancelled, deal_quantity: dealt } = status;
    return Number.isFinite(cancelled) && Number.isFinite(dealt) && Number.isFinite(quantity)
        && cancelled > 0 && cancelled + dealt >= quantity;
}
/** Display detail when the broker status still reads as working. */
export function brokerStatusNote(row: Trade): string | null {
    return cancelledByQuantity(row) ? `券商狀態仍為${orderStatusLabel(row.status.status, row.order.ordno, row.order.id)}，取消量已涵蓋全部` : null;
}

/** Nothing of the order is left working. Same order id and account (checked
 *  by findOrderRow), cumulative cancel_quantity plus fills cover
 *  max(local, read-back) order.quantity — so a row reporting a reduced
 *  quantity cannot shrink the requirement, and a fill racing the cancel still
 *  counts — and one of:
 *  - status Cancelled;
 *  - status Filled (filled before the cancel took effect: a known result);
 *  - cancel_quantity > 0 and not PendingSubmit (cancelledByQuantity).
 *  A read-back behind the local fill count is never evidence. */
export function isConfirmedCancellation(before: Trade, row: Trade | null): row is Trade {
    if (!row?.status) return false;
    const { status, cancel_quantity: cancelled, deal_quantity: dealt } = row.status;
    if (!Number.isFinite(cancelled) || !Number.isFinite(dealt)) return false;
    if (dealt < before.status.deal_quantity) return false;
    const quantity = Math.max(before.order.quantity, Number.isFinite(row.order?.quantity) ? row.order.quantity : 0);
    if (cancelled + dealt < quantity) return false;
    if (status === 'Cancelled' || status === 'Filled') return true;
    return cancelledByQuantity(row, quantity);
}

// Reads are shared per account so a batch (flash 全刪, 鋪單全撤, 全部刪單,
// batch cancel) does not multiply HTTP calls — refresh:true costs accounting
// quota (25/5s). A read is only used when it started after the caller's
// reference point (for a verification: after its cancel request returned), so
// nobody is judged by an older observation.
type SharedRead = { seq: number; promise: Promise<Trade[]> };
// Reads are ordered by a monotonic sequence, not the wall clock: a read taken
// in the same millisecond as (or before) the caller's reference point must
// never count, and a clock step cannot revive an old read.
let readSeq = 0;
/** Reference point: only reads started after this call qualify. */
export const readMark = () => readSeq;
const cacheInFlight = new Map<string, SharedRead>();
// Latest authoritative read per account, kept after it settles: every cancel
// of a round joins the same in-flight or just-completed refresh, so a round
// costs at most one refresh:true per account.
const lastAuthoritative = new Map<string, SharedRead>();
function startRead(key: string, read: () => Promise<Trade[]>, keep: Map<string, SharedRead>, dropOnSettle: boolean) {
    const entry: SharedRead = { seq: ++readSeq, promise: read() };
    const drop = () => { if (keep.get(key) === entry) keep.delete(key); };
    // Only successful reads are shared after they settle: a rejected read
    // (429, sidecar still logging in) is dropped so the next caller retries.
    // Callers that joined it while in flight still get its error.
    entry.promise.then(dropOnSettle ? drop : () => undefined, drop);
    keep.set(key, entry);
    return entry.promise;
}
const readKey = (scope: string | undefined, account: CancelAccountRef, refresh: boolean) =>
    `${scope ?? ''}|${account.account_type}:${account.broker_id}:${account.account_id}|${refresh}`;

/** One authoritative (refresh:true) read per account, shared with any read of
 *  the same account started after `mark` (from readMark(); in flight or just
 *  completed). Used by the mutation preflight and by cancel verification. */
export function sharedAuthoritativeTrades(
    scope: string, account: CancelAccountRef, mark: number, read: () => Promise<Trade[]>,
): Promise<Trade[]> {
    const key = readKey(scope, account, true);
    const prior = lastAuthoritative.get(key);
    if (prior && prior.seq > mark) return prior.promise;
    return startRead(key, read, lastAuthoritative, false);
}

/** Barrier for a batch of cancels. Each member arrives exactly once: after its
 *  cancel request returned and its read mark was taken, or when it failed
 *  before sending. The confirmation refresh:true of any member starts only
 *  after all arrived, so one read per account (shared) serves the whole batch
 *  even when the Web Lock or the sidecar serialises the sends. */
export interface CancelBatchMember { arrive(): void; allSent: Promise<void> }
export const CANCEL_BATCH_MAX_WAIT_MS = 15_000;
export function createCancelBatch(size: number): { member(): CancelBatchMember } {
    let remaining = Math.max(0, size);
    let release!: () => void;
    const allSent = new Promise<void>(resolve => { release = resolve; });
    if (remaining === 0) release();
    return {
        member() {
            let arrived = false;
            return {
                allSent,
                arrive() { if (arrived) return; arrived = true; remaining -= 1; if (remaining <= 0) release(); },
            };
        },
    };
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => { globalThis.setTimeout(resolve, ms); });
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The read's answer, or a failure once `ms` passed without one. For reads
 *  only: an order that may have been sent is never given up this way. */
export async function readWithin<T>(read: Promise<T>, ms: number | undefined): Promise<T> {
    if (!ms) return read;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = globalThis.setTimeout(() => reject(new Error(`查詢逾時（${ms / 1000} 秒沒有回應）`)), ms);
    });
    try { return await Promise.race([read, late]); } finally { globalThis.clearTimeout(timer); }
}

/** An order that needs contract data waits this long for it, then it is "not sent". */
export const ORDER_CONTRACT_WAIT_MS = 8_000;

/** Call only after the cancel request itself resolved. */
export async function verifyCancellation(
    before: Trade,
    account: CancelAccountRef,
    deps: CancelVerificationDeps,
    options: CancelVerificationOptions = {},
): Promise<CancelVerified> {
    const tradeId = before.order.id;
    const interval = options.intervalMs ?? CANCEL_CACHE_INTERVAL_MS;
    const windowMs = options.windowMs ?? CANCEL_CACHE_WINDOW_MS;
    const sleep = deps.sleep ?? defaultSleep;
    const now = deps.now ?? Date.now;
    const sentAt = now();
    // Reads started after this point observe the state after the cancel.
    const mark = readMark();
    deps.batch?.arrive();
    // Batch members start the authoritative read only after every send of the
    // batch returned (bounded, so a stuck member cannot hold the others).
    const batchSent = async () => {
        if (!deps.batch) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([deps.batch.allSent, new Promise<void>(r => { timer = setTimeout(r, CANCEL_BATCH_MAX_WAIT_MS); })]);
        if (timer) clearTimeout(timer);
    };
    const maxCacheReads = Math.max(1, Math.floor(windowMs / Math.max(1, interval)) + 1);
    let last: Trade | null = null;
    let missing = false;
    let readError: string | null = null;
    let health: TradeCacheHealth | null = null;
    let refreshed = false;
    const unconfirmed = () => new CancelUnconfirmedError({
        tradeId,
        requiredCancelQuantity: requiredCancelQuantity(before),
        observedStatus: missing ? null : last?.status.status ?? null,
        observedCancelQuantity: missing ? null : last?.status.cancel_quantity ?? null,
        observedDealQuantity: missing ? null : last?.status.deal_quantity ?? null,
        missing,
        health,
        readError,
        refreshed,
    });
    // The server or account the cancel went to is gone: stop reading, the
    // outcome stays unknown.
    const guard = () => {
        try { deps.guard?.(); } catch (error) { readError = message(error); throw unconfirmed(); }
    };
    const record = (rows: Trade[]) => {
        guard(); // Also validates results joined from an already completed read.
        readError = null;
        const row = findOrderRow(rows, tradeId, account);
        missing = !row;
        if (row) last = row;
        return row;
    };
    const observe = async (refresh: boolean) => {
        guard();
        try {
            if (refresh) return record(await readWithin(sharedAuthoritativeTrades(deps.scope ?? '', account, mark, () => deps.readTrades(true)), options.readTimeoutMs));
            const key = readKey(deps.scope, account, false);
            const joined = cacheInFlight.get(key);
            return record(await readWithin(joined && joined.seq > mark
                ? joined.promise
                : startRead(key, () => deps.readTrades(false), cacheInFlight, true), options.readTimeoutMs));
        } catch (error) {
            readError = message(error);
            return null;
        }
    };

    let cacheReads = 0;
    if (deps.cacheTrusted && !deps.cacheTrusted()) {
        // No cache reads and no health: go straight to the one authoritative
        // read, timed after the local Cancel report (or the window) so the
        // broker has had a chance to process the request.
        for (let wait = 1; wait < maxCacheReads && !deps.locallyCancelled?.() && now() - sentAt < windowMs; wait += 1) {
            guard();
            await sleep(interval);
        }
        await batchSent();
        refreshed = true;
        const row = await observe(true);
        if (isConfirmedCancellation(before, row)) return { trade: row, source: 'refresh', cacheReads };
        throw unconfirmed();
    }
    for (let attempt = 0; attempt < maxCacheReads; attempt += 1) {
        if (attempt > 0) {
            if (now() - sentAt >= windowMs) break;
            await sleep(interval);
        }
        cacheReads += 1;
        const row = await observe(false);
        if (isConfirmedCancellation(before, row)) return { trade: row, source: 'cache', cacheReads };
    }

    // Still unconfirmed. Health explains why; it never confirms by itself.
    // Healthy or not, the order is unconfirmed, so exactly one authoritative
    // read follows.
    guard();
    try {
        const result = await readWithin(deps.readHealth(), options.readTimeoutMs);
        guard();
        health = result;
    } catch {
        health = null; // pre-1.7.6 route or read failure: no information
    }
    await batchSent();
    refreshed = true;
    const row = await observe(true);
    if (isConfirmedCancellation(before, row)) return { trade: row, source: 'refresh', cacheReads };
    throw unconfirmed();
}
