// src/lib/bracket-core.ts — pure state transitions for bracket (停損停利)
// protection plans (#102). No I/O: the runtime in bracket.ts feeds it
// de-duplicated order/deal reports, cache-only Trade lookups and explicit
// reconciliation results.
//
// Invariants:
// - a plan is bound to ONE environment (API base) and ONE account for life;
//   reports/trades from another account never count;
// - fills accumulate per fill identity (`<orderId>:<exchange_seq>`), so
//   the same fill seen through SSE and through the Trade cache counts once;
//   an event without exchange_seq is only keyed by its full event_id and
//   flagged, because it cannot be matched against the cache;
// - an order missing from the cache is never treated as filled/cancelled;
// - anything that could hide a report (disconnect, sequence gap, cache
//   health not Healthy, no baseline continuity, reload, unmatched metadata)
//   adds an issue — protection
//   is shown as NOT confirmed until an explicit reconciliation clears it;
// - fills after an exit was dispatched, or an exit that did not fully fill,
//   become explicit unprotected quantity. Nothing here resends orders.

import type { TrailRules } from './conditional/trailing';
import { isExchangeReturn, type OrderEventReport, type OrderReport } from './order-report';
import { isOrderRefused, isRefusalReport } from './order-refusal';
import { reportBody } from './portfolio-projection';
import type { Action, StockOrderLot, Trade } from './types/order';

export interface AccountRef {
    account_type: 'S' | 'F';
    broker_id: string;
    account_id: string;
}

export const accountRefKey = (a: AccountRef) => `${a.account_type}:${a.broker_id}:${a.account_id}`;

export type BracketIssueCode =
    | 'disconnect' // SSE dropped while the plan was live
    | 'gap' // event_id sequence gap on this market's stream
    | 'untrackable' // report without a supported event_id
    | 'cache-degraded' // trade_cache_health Degraded
    | 'not-subscribed' // trade_cache_health NotSubscribed
    | 'reload' // app restarted while the plan was live
    | 'lookup-failed' // cache/refresh lookup failed or trade not found
    | 'no-baseline' // cache-only read without an authoritative, continuous baseline
    | 'report-mismatch' // report for this order with wrong account/code/action or no fill identity
    | 'overfill' // fills exceed the entry quantity
    | 'fill-after-close'; // a fill after the entry was known closed (never protected, #177)

export interface BracketIssue {
    code: BracketIssueCode;
    detail: string;
    at: number;
}

export type ExitStatus =
    | 'sending' // dispatch in flight
    | 'working' // broker accepted, waiting for fills
    | 'filled' // exit fills cover its quantity
    | 'incomplete' // exit ended (cancel/fail) with unfilled quantity
    | 'not-sent' // refused before any broker request
    | 'unknown'; // request outcome unknown — never auto-resent

// A report is only evidence for this run. After reload, re-read pending
// orders instead of persisting an inferred count.
const cancelled = Symbol('cancelled');
export interface BracketExit {
    [cancelled]?: number;
    status: ExitStatus;
    kind: 'stop' | 'take';
    quantity: number; // requested exit quantity
    filled: number;
    fills: Record<string, number>;
    fillTs?: Record<string, number>; // fill identity → exchange ts (epoch s)
    fillConflict?: boolean; // event-only fill could not be matched to a cache row
    orderId?: string;
    detail?: string;
    acknowledged?: boolean; // user confirmed an unknown outcome by hand
    /** 時間出場: sent because its time came (the stop leg's send style) */
    timed?: boolean;
    /** 時間出場 that ended without closing everything: the stop / take, on
     * hold meanwhile, watch what is left again */
    released?: boolean;
    /** 自動拆單: the orders this one exit went out as, in the order sent (none:
     * a single order). `quantity`, `filled` and `status` above are the whole
     * exit; `orderId` is the first order's. */
    parts?: BracketExit[];
    at: number;
}

/** The leg an exit came from: 停損, 停利, or 時間到 (時間出場). */
export function exitKindWord(e: Pick<BracketExit, 'kind' | 'timed'>): string {
    return e.timed ? '時間到' : e.kind === 'stop' ? '停損' : '停利';
}

export interface BracketPlan {
    id: string;
    env: string;
    account: AccountRef;
    market: 'stock' | 'futures';
    orderId: string;
    seqno: string;
    quoteCode: string; // quote-stream code (e.g. TXFR1 alias)
    orderCode: string; // tradable code reported by the broker (e.g. TXFJ6)
    securityType: 'STK' | 'FUT' | 'OPT';
    exchange: string;
    action: Action; // entry direction
    quantity: number; // entry quantity (lots / contracts; shares for odd lots)
    orderLot?: StockOrderLot; // stocks: IntradayOdd → quantities are shares (#204)
    stopPrice: number | null;
    takePrice: number | null;
    group: string; // OCO group id of the protection triggers
    fills: Record<string, number>;
    fillTs?: Record<string, number>; // fill identity → exchange ts (epoch s)
    filled: number;
    /** #177: entry fills that came after the entry was known closed — an
     * anomaly: shown 未受保護, never protected (same rule as the background
     * engine's fillAfterClose) */
    lateFilled?: number;
    /** fill identities of those late fills — never part of the cost basis */
    lateKeys?: string[];
    entryClosed: boolean;
    [cancelled]?: number;
    entryCancel?: 'sending' | 'unconfirmed'; // cancel requested or return awaiting fills
    exit: BracketExit | null;
    issues: BracketIssue[];
    dismissed?: boolean;
    /** #226: user edits of stop / take (history). */
    edits?: { at: number; text: string }[];
    /** #226 分批停利: this plan is tier `index` (0-based) of `count` on one
     * entry order; it protects the entry's fills after `offset` lots, up to
     * its `quantity`. `entryQuantity` is the whole entry order. */
    tier?: { index: number; count: number; offset: number; entryQuantity: number };
    /** #226 stop / take set from the actual fill price (ticks) instead of
     * fixed prices; `base` is frozen at the first protected fill. */
    rules?: BracketRules;
    base?: number;
    /** the basis came from the order / last price (no fill price yet): the
     * first fill price replaces it */
    baseProvisional?: boolean;
    /** 保本 became due before this tier had its prices */
    beArmed?: boolean;
    /** fill identity → price (entry fills), for the cost basis */
    fillPx?: Record<string, number>;
    /** a price for the cost basis when fills carry none (limit / last) */
    refPrice?: number;
    /** 時間出場: when (ms) it is due — fixed at the first protected fill, never moved */
    timeExitAt?: number;
    /** 時間出場 is not (or no longer) armed: why. Never armed again. */
    timeExitOff?: string;
    /** closed by a 時間出場 that did not close everything: the stop / take
     * watch the rest again */
    timeExitFilled?: number;
    createdAt: number;
    updatedAt: number;
}

/** #226 rules of a 括號單 made in the management panel. */
export interface BracketRules {
    stopTicks: number;
    /** null: no fixed take (this tier leaves by 移動停損 / stop) */
    takeTicks: number | null;
    /** distancePct＝拉回 %（本視窗引擎每次創新高重算；背景執行不收）；stepTicks 1＝每跳動點 */
    trail: TrailRules | null;
    /** 保本: after tier `afterTier` (1-based) has taken profit, the stop
     * moves to cost + offset ticks */
    breakeven: { afterTier: number; offsetTicks: number } | null;
    /** 時間出場: what is still held then leaves the way the stop does (market) */
    timeExit?: BracketTimeExit | null;
}

/** 時間出場: a time (`at`, ms), or `afterMin` minutes after the entry's first fill. */
export type BracketTimeExit = { at: number } | { afterMin: number };

/** When (ms) a plan's 時間出場 is due: `at` as set; `afterMin` counted from
 * the entry's first fill (its exchange time — now when no fill carries one,
 * or when it is later than now). null without a 時間出場. */
export function timeExitAtOf(p: Pick<BracketPlan, 'rules' | 'fillTs' | 'lateKeys'>, now: number): number | null {
    const te = p.rules?.timeExit;
    if (!te) return null;
    if ('at' in te) return te.at;
    const firsts = Object.entries(p.fillTs ?? {})
        .filter(([key, ts]) => !p.lateKeys?.includes(key) && Number.isFinite(ts) && ts > 0)
        .map(([, ts]) => ts * 1000);
    const first = firsts.length ? Math.min(now, ...firsts) : now;
    return first + te.afterMin * 60_000;
}

/** Entry fills this plan protects (a tier: its share, in order). Fills
 * after the entry was known closed never count (#177). */
export function allocatedFill(p: Pick<BracketPlan, 'filled' | 'quantity' | 'tier' | 'lateFilled'>): number {
    const filled = Math.max(0, p.filled - (p.lateFilled ?? 0));
    if (!p.tier) return Math.min(filled, p.quantity);
    return Math.max(0, Math.min(Math.min(filled, p.tier.entryQuantity) - p.tier.offset, p.quantity));
}

/** Fills after the entry closed, shown once per entry order (tier 0 / a
 * plain bracket) — the tiers of one entry share them. */
export function lateFillQuantity(p: Pick<BracketPlan, 'lateFilled' | 'tier'>): number {
    return p.tier && p.tier.index > 0 ? 0 : p.lateFilled ?? 0;
}

/** Volume-weighted entry fill price (null when no fill carries a price). */
export function averageFillPrice(p: Pick<BracketPlan, 'fills' | 'fillPx' | 'lateKeys'>): number | null {
    let q = 0;
    let v = 0;
    for (const [key, qty] of Object.entries(p.fills)) {
        if (p.lateKeys?.includes(key)) continue; // after the close: never priced from (#177)
        const px = p.fillPx?.[key];
        if (px === undefined || !(px > 0)) continue;
        q += qty;
        v += qty * px;
    }
    return q > 0 ? v / q : null;
}

/** A 時間出場 still being settled: the stop / take are on hold and come back
 * for whatever it did not close. */
function timeExitPending(p: Pick<BracketPlan, 'exit'>): boolean {
    const e = p.exit;
    return !!e?.timed && e.status !== 'filled' && !(e.status === 'unknown' && e.acknowledged);
}

export type BracketPhase = 'waiting' | 'protected' | 'exiting' | 'done' | 'closed';

export function bracketPhase(p: BracketPlan): BracketPhase {
    if (p.exit) {
        if (p.exit.status === 'sending' || p.exit.status === 'working' || (p.exit.status !== 'unknown' && timeExitPending(p))) return 'exiting';
        return 'done';
    }
    if (allocatedFill(p) > 0) return 'protected';
    return p.entryClosed ? 'closed' : 'waiting';
}

/** Live = still needs reports: waiting for fills, protecting, or exiting. */
export function isLive(p: BracketPlan): boolean {
    const phase = bracketPhase(p);
    return phase === 'waiting' || phase === 'protected' || phase === 'exiting'
        || (phase === 'done' && p.exit?.status === 'unknown' && !p.exit.acknowledged)
        // exit done but the entry still works (or its cancel is unconfirmed):
        // its reports still matter and 對帳 must stay available
        || workingEntryAfterExit(p) > 0;
}

/** Quantity the OCO triggers should hold right now. */
export function protectionQuantity(p: BracketPlan): number {
    if (p.exit) return 0;
    // a rules bracket protects nothing until its prices exist
    if (p.rules && p.base === undefined) return 0;
    return Math.max(0, allocatedFill(p) - (p.timeExitFilled ?? 0));
}

/** Filled entry quantity no longer covered: late fills after an exit was
 * dispatched, a capped/refused exit, or an exit that ended unfilled. An
 * `unknown` exit counts as covering its quantity but is flagged separately. */
export function unprotectedQuantity(p: BracketPlan): number {
    const late = lateFillQuantity(p);
    if (!p.exit || timeExitPending(p)) return late;
    const counted = p.exit.status === 'not-sent' ? 0
        : p.exit.status === 'incomplete' ? p.exit.filled : p.exit.quantity;
    return late + Math.max(0, allocatedFill(p) - (p.timeExitFilled ?? 0) - counted);
}

/** Entry quantity still working after the exit fired: any later fill of it
 * is unprotected. Shown with a manual cancel; never cancelled automatically. */
export function workingEntryAfterExit(p: BracketPlan): number {
    // counts until the entry is confirmed closed (a pending cancel is not enough)
    if (!p.exit || p.entryClosed) return 0;
    return Math.max(0, p.quantity - allocatedFill(p));
}

export function needsAttention(p: BracketPlan): boolean {
    return p.issues.length > 0 || unprotectedQuantity(p) > 0 || workingEntryAfterExit(p) > 0
        || (p.exit !== null && (['incomplete', 'not-sent'].includes(p.exit.status)
            || (p.exit.status === 'unknown' && !p.exit.acknowledged)));
}

export function addIssue(p: BracketPlan, code: BracketIssueCode, detail: string, now: number): BracketPlan {
    if (p.issues.some(i => i.code === code)) return p;
    return { ...p, issues: [...p.issues, { code, detail, at: now }], updatedAt: now };
}

export interface FillEvidence {
    orderId: string;
    key: string; // fill identity
    quantity: number;
    ts?: number; // exchange fill time (epoch s): pairs an event-only fill with its cache row
    flagged?: BracketIssueCode; // counted but could not be fully verified
    price?: number; // #226 fill price (cost basis of panel brackets)
}

const text = (v: unknown) => typeof v === 'string' ? v : '';

export function reportAccountMatches(report: OrderEventReport, account: AccountRef): boolean | null {
    const body = reportBody(report);
    if (report.kind === 'deal') {
        const broker = text(body?.broker_id);
        const id = text(body?.account_id);
        if (!broker || !id) return null;
        return broker === account.broker_id && id === account.account_id;
    }
    const ref = body?.order && typeof body.order === 'object' ? (body.order as Record<string, unknown>).account : undefined;
    const r = ref && typeof ref === 'object' ? ref as Record<string, unknown> : undefined;
    if (!text(r?.broker_id) || !text(r?.account_id)) return null;
    return r?.broker_id === account.broker_id && r?.account_id === account.account_id;
}

export function reportCode(report: OrderEventReport): string {
    const body = reportBody(report);
    if (report.kind === 'deal') {
        return report.market === 'futures' ? (text(body?.full_code) || text(body?.code)) : text(body?.code);
    }
    const c = body?.contract && typeof body.contract === 'object' ? body.contract as Record<string, unknown> : undefined;
    return report.market === 'futures' ? (text(c?.full_code) || text(c?.code)) : text(c?.code);
}

export type DealMatch =
    | { kind: 'fill'; fill: FillEvidence }
    | { kind: 'mismatch'; detail: string }
    | { kind: 'unrelated' };

/** Classify a deal report against an order this plan tracks. */
export function matchDeal(report: OrderEventReport, orderId: string, account: AccountRef,
    market: BracketPlan['market'], orderCode: string, action: Action): DealMatch {
    if (report.kind !== 'deal' || report.market !== market || report.tradeId !== orderId) return { kind: 'unrelated' };
    const accountOk = reportAccountMatches(report, account);
    if (accountOk === false) return { kind: 'unrelated' }; // same id, other account
    if (accountOk === null) return { kind: 'mismatch', detail: '成交回報缺少帳戶欄位，未計入保護量' };
    if (reportCode(report) !== orderCode) return { kind: 'mismatch', detail: `成交回報商品 ${reportCode(report) || '（空）'} 與委託 ${orderCode} 不符，未計入` };
    if (report.action !== action) return { kind: 'mismatch', detail: '成交回報買賣別與委託不符，未計入' };
    if (!Number.isSafeInteger(report.quantity) || report.quantity <= 0) return { kind: 'mismatch', detail: '成交回報數量無效，未計入' };
    const seq = text(reportBody(report)?.exchange_seq);
    const price = report.price > 0 ? { price: report.price } : {};
    if (seq) return { kind: 'fill', fill: { orderId, key: `${orderId}:${seq}`, quantity: report.quantity, ts: report.ts, ...price } };
    if (report.eventId) {
        return { kind: 'fill', fill: { orderId, key: `event:${report.eventId}`, quantity: report.quantity, ts: report.ts, flagged: 'report-mismatch', ...price } };
    }
    return { kind: 'mismatch', detail: '成交回報沒有成交序號與事件 ID，無法去重，未計入' };
}

/** Fills recorded on a Trade from `/order/trades` (cache-only or refreshed). */
export function fillsFromTrade(trade: Trade): FillEvidence[] {
    return (trade.status.deals ?? [])
        // quantities as the background engine reads them (an integer, or a whole-number string)
        .map(d => ({ d, qty: exactQuantity(d.quantity as unknown, true) }))
        .filter(({ d, qty }) => typeof d.seq === 'string' && d.seq && qty !== null)
        .map(({ d, qty }) => ({ orderId: trade.order.id, key: `${trade.order.id}:${d.seq}`, quantity: qty!,
            ts: typeof d.ts === 'number' && Number.isFinite(d.ts) ? d.ts : undefined,
            ...(typeof d.price === 'number' && d.price > 0 ? { price: d.price } : {}) }));
}

export function tradeMatchesPlan(trade: Trade, p: Pick<BracketPlan, 'account' | 'orderId' | 'orderCode' | 'action'>): boolean {
    if (trade.order.id !== p.orderId) return false;
    const a = trade.order.account;
    if (a && (a.broker_id !== p.account.broker_id || a.account_id !== p.account.account_id)) return false;
    if ((trade.contract.target_code || trade.contract.code) !== p.orderCode) return false;
    return trade.order.action === p.action;
}

/** Add a fill to a fill set, keeping ONE identity per real fill. The
 * preferred identity is `<orderId>:<exchange_seq>`. A fill known only by its
 * event_id (report without exchange_seq) and a seq-keyed row (e.g. the Trade
 * cache) are the same fill only when quantity AND exchange fill time match
 * exactly; then the event key is replaced (either arrival order). Without
 * such a match both are kept (could double count) and `conflict` is set so
 * the caller marks protection unconfirmed. Returns null when already known. */
const SAME_TS = 1e-6;
export function mergeFill(fills: Record<string, number>, fillTs: Record<string, number> | undefined, fill: FillEvidence):
    { fills: Record<string, number>; fillTs: Record<string, number>; added: number; conflict: boolean } | null {
    if (fills[fill.key] !== undefined) return null;
    const times = { ...(fillTs ?? {}) };
    const isEvent = (k: string) => k.startsWith('event:');
    const sameFill = (k: string) => fills[k] === fill.quantity && fill.ts !== undefined
        && times[k] !== undefined && Math.abs(times[k]! - fill.ts) < SAME_TS;
    const counterpart = Object.keys(fills).find(k => isEvent(k) !== isEvent(fill.key) && sameFill(k));
    if (counterpart) {
        if (isEvent(fill.key)) return null; // the seq-keyed identity is already counted
        const next = { ...fills, [fill.key]: fill.quantity };
        delete next[counterpart];
        delete times[counterpart];
        if (fill.ts !== undefined) times[fill.key] = fill.ts;
        return { fills: next, fillTs: times, added: 0, conflict: false };
    }
    // an event-only fill that no seq row explains (or vice versa) may be the same fill
    const conflict = Object.keys(fills).some(k => isEvent(k) !== isEvent(fill.key) && fills[k] === fill.quantity);
    if (fill.ts !== undefined) times[fill.key] = fill.ts;
    return { fills: { ...fills, [fill.key]: fill.quantity }, fillTs: times, added: fill.quantity, conflict };
}

/** Accumulate one entry fill. Idempotent by fill identity. */
export function applyEntryFill(p: BracketPlan, fill: FillEvidence, now: number): BracketPlan {
    if (fill.orderId !== p.orderId) return p;
    const merged = mergeFill(p.fills, p.fillTs, fill);
    if (!merged) {
        // the same fill seen again (e.g. the order listing) may bring its price
        if (fill.price !== undefined && p.fills[fill.key] !== undefined && p.fillPx?.[fill.key] === undefined) {
            return { ...p, fillPx: { ...(p.fillPx ?? {}), [fill.key]: fill.price }, updatedAt: now };
        }
        return p;
    }
    let next: BracketPlan = { ...p, fills: merged.fills, fillTs: merged.fillTs, filled: p.filled + merged.added, updatedAt: now };
    if (p.entryClosed && merged.added > 0) {
        // the entry was reported closed (cancel succeeded / final in a
        // refreshed listing): this fill is an anomaly — never protected
        next.lateFilled = (p.lateFilled ?? 0) + merged.added;
        next.lateKeys = [...(p.lateKeys ?? []), fill.key];
        next = addIssue(next, 'fill-after-close',
            '委託已結束後仍收到成交（資料異常），已記為未受保護，不會自動補保護；請到委託與持倉核對', now);
    }
    if (fill.price !== undefined && merged.fills[fill.key] !== undefined) next.fillPx = { ...(p.fillPx ?? {}), [fill.key]: fill.price };
    if (merged.conflict) next = addIssue(next, 'report-mismatch', '成交回報與委託快取無法對應為同一筆（可能重複計算）；請對帳', now);
    if (fill.flagged) next = addIssue(next, fill.flagged, '成交回報缺少成交序號，僅以事件 ID 去重；請對帳確認', now);
    const cap = next.tier?.entryQuantity ?? next.quantity;
    if (next.filled > cap) next = addIssue(next, 'overfill', `成交累計 ${next.filled} 超過委託量 ${cap}，保護量以委託量為上限`, now);
    // Protection is only extended while no exit has started; after that a
    // late fill shows up in unprotectedQuantity().
    return next.entryCancel === 'unconfirmed' && next.filled + (next[cancelled] ?? 0) === cap
        ? closeEntry(next, now) : next;
}

const pendingDetail = '刪單或退單數量待確認，請手動更新委託';

export function closeEntry(p: BracketPlan, now: number): BracketPlan {
    return { ...p, entryClosed: true, entryCancel: undefined, updatedAt: now,
        issues: p.issues.filter(i => i.detail !== pendingDetail) };
}

function endsRemainder(r: OrderReport) {
    return (r.opType === 'Cancel' && r.opCode === '00') || isExchangeReturn(r);
}

function cancellation(r: OrderReport, account: AccountRef) {
    if (r.opType !== 'Cancel' || !reportAccountMatches(r, account)) return undefined;
    const status = reportBody(r)?.status as { cancel_quantity?: unknown } | undefined;
    return exactQuantity(status?.cancel_quantity, true) ?? undefined;
}

export function exitRowFinality(e: BracketExit, trade: Trade): ListingFinality {
    return listingRowFinality({ order: { quantity: e.quantity, ordno: trade.order?.ordno }, status: trade.status }, e.filled, e[cancelled]);
}

/** History line of a stop / take that waits for another exit of its position. */
export const EXIT_WAIT_TEXT = '可平倉數量已被其他出場委託保留，等它結束後依剩餘部位送出';

/** History line of a stop that was touched and waits for the position. */
export const POSITION_WAIT_TEXT = '已觸價，剛有成交，等持倉更新後送出';

/** Why a stop that waited is held as 待確認 instead of sent. */
export const EXIT_HOLD_TEXT = {
    working: '前一張出場委託一直沒有結束',
    fills: '前一張出場委託的成交數量無法確認',
    position: '前一張出場委託結束後，剩餘部位無法確認',
    unsettled: '剛成交的委託還沒算進持倉，剩餘部位無法確認',
    touched: '已觸價，等持倉更新時程式重新啟動或行情中斷',
    resting: '可平倉數量被掛單中的限價出場單保留',
    silent: '前一張出場委託結束時行情已中斷',
    closed: '前一張出場委託結束時已收盤',
    split: '超過期交所每筆口數上限，自動拆單已關閉',
} as const;

/** The EXIT_HOLD_TEXT a held trigger's last history line states, if any. */
export function exitHoldText(history: readonly { text: string }[] | undefined): string | undefined {
    const last = history?.at(-1)?.text;
    return last && Object.values(EXIT_HOLD_TEXT).find(text => last.startsWith(text));
}

/** 待確認的原因是「自動拆單已關閉」：使用者按下去就是「拆單送出」。 */
export const heldForSplit = (t: { pending?: unknown; history?: readonly { text: string }[] }) => !!t.pending && exitHoldText(t.history) === EXIT_HOLD_TEXT.split;

/** Lots the exit's Cancel report said were returned (that operation only). */
export function exitCancelled(e: BracketExit) {
    return e[cancelled] ?? 0;
}

export function exitAccounted(e: BracketExit) {
    return e.filled + exitCancelled(e) === e.quantity && !e.fillConflict;
}

/** Entry order report: terminal operations close the entry. */
export function applyEntryOrderReport(p: BracketPlan, report: OrderEventReport, now: number): BracketPlan {
    if (report.kind !== 'order' || report.id !== p.orderId || report.market !== p.market) return p;
    if (reportAccountMatches(report, p.account) === false) return p;
    if (p.entryClosed) return p;
    if (isRefusalReport(report)) return closeEntry(p, now);
    if (!endsRemainder(report)) return p;
    const qty = cancellation(report, p.account) ?? p[cancelled];
    if (p.filled + (qty ?? 0) === (p.tier?.entryQuantity ?? p.quantity)) return closeEntry(p, now);
    if (p.entryCancel === 'unconfirmed' && p[cancelled] === qty && p.issues.some(i => i.detail === pendingDetail)) return p;
    return addIssue({ ...p, [cancelled]: qty, entryCancel: 'unconfirmed', updatedAt: now },
        'report-mismatch', pendingDetail, now);
}

/**
 * An entry's row from `/order/trades`. Its fills always count; the entry is
 * closed only by a final row of a listing refreshed now (`refresh:true`,
 * update_status) — never by a cache-only read — with the background engine's
 * rule for a final row (#177, `listingRowFinality`). Inactive is still
 * working: in the SDK it is the placeholder before the broker answered.
 */
export function applyEntryTrade(p: BracketPlan, trade: Trade, now: number, source: 'cache' | 'refreshed'): BracketPlan {
    let next = p;
    for (const fill of fillsFromTrade(trade)) next = applyEntryFill(next, fill, now);
    const listed = fillsFromTrade(trade).reduce((s, f) => s + f.quantity, 0);
    if (trade.status.deal_quantity > Math.max(listed, next.filled)) {
        next = addIssue(next, 'lookup-failed', `委託顯示成交 ${trade.status.deal_quantity}，但成交明細只有 ${listed}；請對帳`, now);
    }
    if (source !== 'refreshed') return next;
    if (next.entryClosed) return next.entryCancel === 'unconfirmed' ? closeEntry(next, now) : next;
    const finality = listingRowFinality(trade, next.filled, next[cancelled]);
    if (finality === 'ended' || finality === 'filled') return closeEntry(next, now);
    if (finality === 'inconsistent') {
        next = addIssue(next, 'report-mismatch', '對帳結果的委託數量彼此不一致，未據此判斷委託已結束；請至委託分頁確認', now);
    }
    return next;
}

export type ListingFinality = 'working' | 'ended' | 'filled' | 'inconsistent';

const MAX_SAFE_QUANTITY = Number.MAX_SAFE_INTEGER;

/** An exact quantity: an integer, or a string whose fraction is all zeros. */
function exactQuantity(v: unknown, positive: boolean): number | null {
    let n: number;
    if (typeof v === 'number') {
        if (!Number.isSafeInteger(v)) return null;
        n = v;
    } else if (typeof v === 'string') {
        const m = /^\+?(\d{1,16})(?:\.(0*))?$/.exec(v.trim());
        if (!m) return null;
        n = Number(m[1]);
    } else {
        return null;
    }
    return (positive ? n > 0 : n >= 0) && n <= MAX_SAFE_QUANTITY ? n : null;
}

/** absent / null → undefined; present but inexact → null */
function optionalQuantity(v: unknown): number | undefined | null {
    return v === undefined || v === null ? undefined : exactQuantity(v, false);
}

/**
 * Is a listing row's order final? The background engine's rule
 * (src-tauri execution/sidecar.rs `row_evidence`), pinned by the shared
 * cases in `bracket-finality-scenarios.json`:
 * - Filled: every lot filled (or filled what a reduction left, all counted);
 * - Cancelled: only with every count stated and accounting for every lot;
 *   Failed: ended;
 * - any status with every lot accounted for: filled / ended;
 * - PendingSubmit / PreSubmitted / Submitted / PartFilled / Inactive / a new
 *   status: still working;
 * - counts that contradict each other: inconsistent (no evidence).
 */
export function listingRowFinality(row: unknown, refreshedHeld?: number, reportedCancel = 0): ListingFinality {
    const r = (row ?? {}) as { order?: { quantity?: unknown; ordno?: string }; status?: Record<string, unknown> };
    const st = r.status ?? {};
    const qty = exactQuantity(r.order?.quantity, true);
    const cancelled = optionalQuantity(st.cancel_quantity);
    const dealt = optionalQuantity(st.deal_quantity);
    const ordered = optionalQuantity(st.order_quantity);
    if (qty === null || cancelled === null || dealt === null || ordered === null) return 'inconsistent';
    if (ordered !== undefined && ordered > qty) return 'inconsistent';
    const rawDeals = st.deals;
    const counted = cancelled !== undefined && dealt !== undefined && Array.isArray(rawDeals);
    const deals: { seq: string; qty: number }[] = [];
    if (Array.isArray(rawDeals)) {
        for (const d of rawDeals as Record<string, unknown>[]) {
            const seq = typeof d?.seq === 'string' && d.seq ? d.seq : null;
            const q = exactQuantity(d?.quantity, true);
            if (seq === null || q === null) return 'inconsistent';
            deals.push({ seq, qty: q });
        }
    } else if (rawDeals !== undefined && rawDeals !== null) {
        return 'inconsistent';
    }
    const filled = deals.reduce((s, d) => s + d.qty, 0);
    const gone = filled + (cancelled ?? 0);
    if (gone > qty || new Set(deals.map(d => d.seq)).size !== deals.length) return 'inconsistent';
    // A successful update_status can report Filled for a partial execution
    // without stating the returned balance. Never infer fills from the total.
    // A reported cancellation that leaves lots unexplained proves the count stale.
    if (st.status === 'Filled' && refreshedHeld !== undefined && dealt !== undefined) {
        if (reportedCancel > 0 && dealt + Math.max(cancelled ?? 0, reportedCancel) < qty) return 'inconsistent';
        return dealt > 0 && refreshedHeld === dealt && filled <= dealt && dealt + (cancelled ?? 0) <= qty
            ? 'filled' : 'inconsistent';
    }
    if (dealt !== undefined && dealt !== filled) return 'inconsistent';
    const status = st.status;
    if (status === 'Filled') {
        if (filled === qty || (counted && filled > 0 && gone === qty)) return 'filled';
        return 'inconsistent';
    }
    if (status === 'PartFilled' && filled === 0) return 'inconsistent';
    if (status === 'Cancelled') return counted && gone === qty ? 'ended' : 'inconsistent';
    if (status === 'Failed') return isOrderRefused({ order: r.order, status: st }) ? 'ended' : 'working';
    if (counted && gone === qty) return filled === qty ? 'filled' : 'ended';
    return 'working';
}

// ---- 自動拆單: one exit, several orders ----

/** The ids of the exit's orders. */
export function exitOrderIds(e: BracketExit): string[] {
    return (e.parts ?? [e]).flatMap(p => p.orderId ? [p.orderId] : []);
}

/** The exit seen as its single orders. */
export function exitOrders<E extends BracketExit>(e: E): E[] {
    return e.parts ? e.parts.map(p => ({ ...e, [cancelled]: undefined, fillConflict: undefined, fillTs: undefined, orderId: undefined, parts: undefined, ...p })) : [e];
}

/** Lots of the exit not handed to the broker yet (still to be sent). */
export const exitLotsToSend = (e: BracketExit) => e.parts ? Math.max(0, e.quantity - e.parts.reduce((s, p) => s + p.quantity, 0)) : 0;

/** An order of the exit is on its way, or still to be sent. */
export const exitLeaving = (e: BracketExit) => e.status === 'sending' || exitLotsToSend(e) > 0 || !!e.parts?.some(p => p.status === 'sending');

const ENDED_DETAIL = '出場委託已結束';
/** The whole exit from its orders. Lots still to be sent keep it working, so
 * they stay reserved and nothing treats it as over. */
function fromParts<E extends BracketExit>(e: E, parts: BracketExit[], now: number): E {
    const filled = parts.reduce((s, p) => s + p.filled, 0);
    const some = (s: ExitStatus) => parts.some(p => p.status === s);
    const open = exitLotsToSend({ ...e, parts }) > 0 || some('working') || some('sending');
    const status: ExitStatus = some('unknown') ? 'unknown'
        : open ? (parts.some(p => p.orderId) ? 'working' : 'sending')
            : parts.every(p => p.status === 'filled') ? 'filled' : 'incomplete';
    const returned = parts.map(p => p.status === 'filled' ? 0 : p[cancelled]);
    const own = e.detail && !e.detail.startsWith(ENDED_DETAIL) ? e.detail : undefined;
    const left = status === 'incomplete' ? `${ENDED_DETAIL}，剩餘 ${e.quantity - filled} 待確認；請按「對帳」確認` : undefined;
    return { ...e, parts, filled, status, at: now, orderId: parts[0]?.orderId ?? e.orderId, detail: own ?? left,
        fills: Object.assign({}, ...parts.map(p => p.fills)) as Record<string, number>,
        fillTs: Object.assign({}, ...parts.map(p => p.fillTs ?? {})) as Record<string, number>,
        ...(parts.some(p => p.fillConflict) ? { fillConflict: true } : {}),
        [cancelled]: !open && returned.every(r => r !== undefined) ? returned.reduce<number>((s, r) => s + r!, 0) : undefined };
}

/** Change the order `orderId` of the exit (or its only one). */
export function updateExitOrder<E extends BracketExit>(e: E, orderId: string, now: number, change: <X extends BracketExit>(x: X) => X): E {
    if (!e.parts) return change(e);
    const parts = e.parts.map(p => p.orderId === orderId ? change(p) : p);
    return parts.some((p, i) => p !== e.parts![i]) ? fromParts(e, parts, now) : e;
}

/** The next order of the exit is about to leave. */
export function startExitPart<E extends BracketExit>(e: E, quantity: number, now: number): E {
    return fromParts(e, [...e.parts ?? [], { status: 'sending', kind: e.kind, quantity, filled: 0, fills: {}, at: now }], now);
}

/** What became of the order that was leaving. `not-sent`: it is not part of
 * the exit. `unknown`: it may stand, with its order id when the answer had one. */
export function settleExitPart<E extends BracketExit>(e: E, result: { orderId: string } | { unknown: string | undefined } | 'not-sent', now: number): E {
    const last = e.parts?.at(-1);
    if (!last || last.status !== 'sending') return e;
    const before = e.parts!.slice(0, -1);
    return fromParts(e, result === 'not-sent' ? before : [...before, 'unknown' in result
        ? { ...last, status: 'unknown', at: now, ...(result.unknown ? { orderId: result.unknown } : {}) } : { ...last, status: 'working', orderId: result.orderId, at: now }], now);
}

/** The order of the exit whose result is unknown (never more than one: nothing
 * is sent after it). */
export const unknownExitOrder = <E extends BracketExit>(e: E): E | undefined => exitOrders(e).find(p => p.status === 'unknown');

/** The unknown order was found in the order list. */
export function bindUnknownExit<E extends BracketExit>(e: E, orderId: string, now: number): E {
    return e.parts ? fromParts(e, e.parts.map(p => p.status === 'unknown' && !p.orderId ? { ...p, orderId } : p), now) : { ...e, orderId };
}

/** The unknown order `orderId` turned out to stand: the exit is working again. */
export function unknownExitStands<E extends BracketExit>(e: E, orderId: string, now: number): E {
    if (unknownExitOrder(e)?.orderId !== orderId) return e;
    const working = <X extends BracketExit>(x: X): X => ({ ...x, status: 'working', detail: undefined, at: now });
    return e.parts ? updateExitOrder({ ...e, detail: undefined }, orderId, now, working) : working(e);
}

/** Nothing more is sent: the exit is what went out, the rest is released. */
export function endExitParts<E extends BracketExit>(e: E, now: number, detail?: string): E {
    if (!e.parts) return e;
    const quantity = e.parts.reduce((s, p) => s + p.quantity, 0);
    if (quantity === e.quantity && detail === undefined) return e;
    return fromParts({ ...e, quantity, ...(detail === undefined ? {} : { detail }) }, e.parts, now);
}

/** Exit fills (from the exit order id). Idempotent by fill identity. */
export function applyExitFill<E extends BracketExit>(exit: E, fill: FillEvidence, now: number): E {
    if (exit.orderId !== fill.orderId) return exit;
    const merged = mergeFill(exit.fills, exit.fillTs, fill);
    if (!merged) return exit;
    const filled = exit.filled + merged.added;
    const status: ExitStatus = filled >= exit.quantity ? 'filled' : exit.status;
    return { ...exit, fills: merged.fills, fillTs: merged.fillTs, filled, status, at: now,
        ...(merged.conflict ? { fillConflict: true } : {}) };
}

/** Exit order report: an ended remainder may still have trailing deals. */
export function applyExitOrderReport<E extends BracketExit>(exit: E, report: OrderEventReport, account: AccountRef, now: number): E {
    if (report.kind !== 'order' || report.id !== exit.orderId) return exit;
    if (reportAccountMatches(report, account) === false) return exit;
    const ended = isRefusalReport(report) || endsRemainder(report);
    if (!ended || exit.status === 'filled') return exit;
    const qty = cancellation(report, account) ?? exit[cancelled];
    if (exit.status === 'incomplete' && qty === exit[cancelled]) return exit;
    if (exit.filled >= exit.quantity) return { ...exit, status: 'filled', at: now };
    return { ...exit, [cancelled]: qty, status: 'incomplete', at: now,
        detail: report.failed ? (report.opMsg || '出場委託失敗') : `出場委託已結束，剩餘 ${exit.quantity - exit.filled} 待確認；請按「對帳」確認` };
}

/** A working exit whose lots are all filled or taken off by 減量 has ended:
 * no Cancel report follows. `reduced`: lots its 減量 reports took off. */
export function endReducedExit<E extends BracketExit>(exit: E, reduced: number, now: number): E {
    if (exit.status !== 'working' || !(reduced > 0) || exit.filled + reduced !== exit.quantity) return exit;
    return { ...exit, [cancelled]: reduced, status: 'incomplete', at: now, detail: `出場委託已結束，成交 ${exit.filled}、減量 ${reduced}` };
}
