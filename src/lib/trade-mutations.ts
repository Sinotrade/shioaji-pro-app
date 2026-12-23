import { isSharedOrder, SharedOrderError, SHARED_ORDER_REASON, SHARED_ORDERS_PARTIAL } from './shared-order';
import { getApiBase } from './runtime';
import type { Trade } from './types/order';
import { brokerStatusNote, cancelledByQuantity, isCancelUnconfirmed } from './cancel-verification';
import { endedInPart } from './order-status-label';
import { isNoTradePermissionError, NO_TRADE_PERMISSION, NO_TRADE_PERMISSION_GUIDANCE, noTradePermissionNotice } from './trade-permission';

export type MutationOutcome = 'confirmed' | 'filled' | 'pending' | 'unknown';
/** A resolved HTTP request alone is not a broker cancellation acknowledgement.
 *  cancelOrder resolves only with a read-back row with nothing left working:
 *  Cancelled, Filled, or a working-looking status whose cancel_quantity already
 *  covers everything (#120, Shioaji#234). Filled only says nothing is left: a
 *  delete after a partial fill is listed so too, and counts as confirmed unless
 *  this cancel added nothing (reduced earlier, then the rest filled). */
export function cancellationOutcome(trade: Trade): MutationOutcome {
    if (trade?.status?.status === 'Cancelled') return 'confirmed';
    if (trade?.status?.status === 'Filled') return trade.status.cancel_quantity > 0 && endedInPart(trade) && !filledFirst.has(trade) ? 'confirmed' : 'filled';
    if (cancelledByQuantity(trade)) return 'confirmed';
    if (['Submitted', 'PreSubmitted', 'PendingSubmit', 'PartFilled'].includes(trade?.status?.status)) return 'pending';
    return 'unknown';
}
const flag = (reason: unknown, key: 'mutationNotStarted' | 'mutationOutcomeUnknown' | 'orderRefused') =>
    typeof reason === 'object' && reason !== null && (reason as Record<string, unknown>)[key] === true;
// National ID / ARC numbers (e.g. "CA not activated for: A123456789") and
// account-length digit runs never go into a toast or the notification log.
export function maskIdentifiers(text: string): string {
    return text.replace(/\b[A-Z][A-Z0-9]\d{8}\b/g, '***').replace(/\d{7,}/g, '***');
}
// One distinct reason reads as everyone's; several show the first as an example.
function why(reasons: Set<string>): string {
    const shown = [...reasons].filter(Boolean);
    if (shown.length === 0) return '';
    return reasons.size === 1 ? `（${shown[0]}）` : `（其中一筆：${shown[0]}）`;
}
// 先按列略過，再取 id 送批次。結果與原列一一對應，閃電梯子依此解除刪單中的標記。
export async function cancelEligible(rows: Trade[], send: (ids: string[]) => Promise<PromiseSettledResult<Trade>[]>) {
    const skipped = rows.map(isSharedOrder);
    const ids = rows.flatMap((t, i) => skipped[i] ? [] : [t.order.id]);
    if (ids.length === rows.length) return send(ids);
    const results = ids.length ? await send(ids) : [];
    let i = 0;
    return skipped.map(skip => skip ? { status: 'rejected' as const, reason: new SharedOrderError() } : results[i++]!);
}

/** partial：刪單範圍的帳戶有共用 id 的委託，畫面上的委託可能不完整 */
export function cancellationSummary(results: PromiseSettledResult<Trade>[], partial = false) {
    let skipped = 0;
    let confirmed = 0, inPart = 0, ended = 0, filled = 0, unconfirmed = 0, notSent = 0, unknown = 0, denied = 0, refused = 0;
    const notes = new Map<string, number>();
    // Each failure kind shows its reason (#244: a refused cancel only said
    // "失敗或結果未知"). Server text can carry identity numbers, so they are masked.
    const notSentReasons = new Set<string>(), unknownReasons = new Set<string>(), refusedReasons = new Set<string>();
    const reasonOf = (reason: unknown) => maskIdentifiers(
        reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '').trim();
    for (const result of results) {
        if (result.status === 'fulfilled') {
            const outcome = cancellationOutcome(result.value);
            if (outcome === 'confirmed') {
                confirmed++;
                if (endedInPart(result.value)) inPart++;
                const note = brokerStatusNote(result.value);
                if (note) notes.set(note, (notes.get(note) ?? 0) + 1);
            } else if (outcome === 'filled') { if (endedInPart(result.value)) ended++; else filled++; }
            else if (outcome === 'pending') unconfirmed++; else { unknown++; unknownReasons.add(''); }
        } else if (result.reason instanceof SharedOrderError) skipped++;
        else if (flag(result.reason, 'mutationNotStarted')) { notSent++; notSentReasons.add(reasonOf(result.reason)); }
        else if (flag(result.reason, 'mutationOutcomeUnknown')) unconfirmed++;
        // 403：金鑰沒有交易權限，sw 擋下、委託仍在；不是「結果未知」
        else if (isNoTradePermissionError(result.reason)) denied++;
        else if (flag(result.reason, 'orderRefused')) { refused++; refusedReasons.add(reasonOf(result.reason)); }
        else { unknown++; unknownReasons.add(reasonOf(result.reason)); }
    }
    const detail = (inPart ? `（${inPart} 筆部分成交，其餘已取消）` : '') + [...notes].map(([note, n]) => `（${n} 筆${note}）`).join('');
    const parts = [`已確認取消 ${confirmed} 筆${detail}`];
    if (skipped) parts.push(`未刪單 ${skipped} 筆（${SHARED_ORDER_REASON}）`);
    if (filled) parts.push(`已全部成交、無可取消 ${filled} 筆`);
    if (ended) parts.push(`部分成交後已結束、無可取消 ${ended} 筆`);
    if (unconfirmed) parts.push(`已送出未確認 ${unconfirmed} 筆`);
    if (notSent) parts.push(`未送出 ${notSent} 筆${why(notSentReasons)}`);
    if (unknown) parts.push(`失敗或結果未知 ${unknown} 筆${why(unknownReasons)}`);
    if (refused) parts.push(`刪單被拒 ${refused} 筆${why(refusedReasons)}`);
    if (denied) parts.push(`${NO_TRADE_PERMISSION}，未刪單 ${denied} 筆`);
    const unresolved = unconfirmed + unknown;
    // Anything not cancelled as asked (not sent, unconfirmed, unknown) is an
    // error tone: a cancel-all that left orders working must not look fine.
    return {
        kind: skipped || unresolved || notSent || denied || refused ? 'err' as const : partial ? 'warn' as const : filled || ended ? 'info' as const : 'ok' as const,
        body: `${parts.join('；')}。${unresolved ? '未確認項目請手動更新委託核對，勿自動重送。' : notSent ? '未送出的委託仍在，請確認後再處理。' : ''}${denied ? NO_TRADE_PERMISSION_GUIDANCE : ''}${partial ? `${SHARED_ORDERS_PARTIAL}。` : ''}`,
    };
}
// Results that cancelOrder read back and confirmed (same id/account, Cancelled,
// cancel_quantity covering the remaining quantity). Only these may overtake
// reports that arrived while the request was in flight.
const confirmedResults = new WeakSet<Trade>();
/** Confirmed results whose cancelled quantity did not grow: the rest filled first. */
const filledFirst = new WeakSet<Trade>();
export function markConfirmedCancellation<T extends Trade>(trade: T, before?: Trade): T {
    if (before && trade.status.cancel_quantity <= before.status.cancel_quantity) filledFirst.add(trade);
    confirmedResults.add(trade);
    return trade;
}
export interface MutationObservation { token: string; base: string; tradeId: string; phase: 'begin' | 'settled'; trade?: Trade; confirmed?: boolean }
// Refusals before any request: this call sent nothing (another one may be in flight).
const notStarted = (message: string) => Object.assign(new Error(message), { mutationNotStarted: true as const });
const pendingIds = new Map<string, string>();
const listeners = new Set<(event: MutationObservation) => void>();
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`sj-trade-mutations:${getApiBase()}`) : null;
function emit(event: MutationObservation) {
    if (event.base !== getApiBase()) return;
    for (const listener of listeners) { try { listener(event); } catch { /* display cannot reject an accepted request */ } }
}
channel?.addEventListener('message', event => { if (event.data?.token && event.data?.tradeId && ['begin', 'settled'].includes(event.data.phase)) emit(event.data); });
function publish(event: MutationObservation) { emit(event); try { channel?.postMessage(event); } catch { /* closed window */ } }
function dispatchTradeMutation(tradeId: string, request: () => Promise<Trade>): Promise<Trade> {
    if (pendingIds.has(tradeId)) return Promise.reject(notStarted('此委託已有刪單／改單送出，請等待結果再確認'));
    const context = { token: crypto.randomUUID(), base: getApiBase(), tradeId };
    // Remote observations must never own the local dispatch gate: a window may close
    // before publishing settled. Cross-window exclusion belongs to the Web Lock.
    pendingIds.set(tradeId, context.token);
    publish({ ...context, phase: 'begin' });
    let pending: Promise<Trade>;
    try { pending = request(); } catch (error) { pending = Promise.reject(error); }
    return pending.then(trade => {
        publish({ ...context, phase: 'settled', trade, ...(confirmedResults.has(trade) ? { confirmed: true } : {}) }); return trade;
    }, error => { publish({ ...context, phase: 'settled' }); throw error; }).finally(() => {
        if (pendingIds.get(tradeId) === context.token) pendingIds.delete(tradeId);
    });
}
export function onTradeMutation(listener: (event: MutationObservation) => void) {
    listeners.add(listener); return () => { listeners.delete(listener); };
}
import.meta.hot?.dispose(() => channel?.close());

/** 刪單等前一筆改價／改量的結果，最多這麼久 */
export const CANCEL_WAIT_MS = 5_000;
export interface CancelWait {
    /** 開始等待時呼叫一次（給畫面通知） */
    onWaiting?: () => void;
    /** 等到之後、送出之前執行；丟錯就不送（委託已結束、伺服器或模式已變更） */
    stillValid?: () => void;
}
export interface MutationKind {
    cancel: boolean;
    /** App 使用者按的刪單：前一筆改價／改量還沒結果時等它，不是直接拒絕 */
    wait?: CancelWait;
}
const BUSY = Symbol('busy');

/** Exclusive per-order dispatch, never queue a second mutation — except one
 * cancel with `wait`, behind a price/quantity change. Every cancel first takes
 * a lock of its own, so what holds the order lock then is never a cancel:
 * a cancel is neither queued behind another one nor sent twice. */
export async function observeTradeMutation(tradeId: string, request: () => Promise<Trade>, kind: MutationKind = { cancel: false }): Promise<Trade> {
    if (typeof navigator === 'undefined' || !navigator.locks) {
        throw notStarted('此環境不支援跨視窗委託互斥（Web Locks），未送出刪單／改單；請使用支援的桌面環境');
    }
    const { locks } = navigator;
    const base = getApiBase();
    const name = `sj-trade-mutation:${base}:${tradeId}`;
    const dispatch = () => {
        if (base !== getApiBase()) throw notStarted('伺服器已切換，未送出刪單／改單');
        return dispatchTradeMutation(tradeId, request);
    };
    const now = () => locks.request(name, { ifAvailable: true }, async (lock): Promise<Trade | typeof BUSY> => lock ? dispatch() : BUSY);
    if (!kind.cancel) {
        const done = await now();
        if (done === BUSY) throw notStarted('此委託已有刪單／改單送出，請等待結果再確認');
        return done;
    }
    return await locks.request(`sj-trade-cancel:${base}:${tradeId}`, { ifAvailable: true }, async (lock): Promise<Trade> => {
        if (!lock) throw notStarted('此委託已有刪單送出或等待送出，這次沒有再送；請等待結果');
        const done = await now();
        if (done !== BUSY) return done;
        if (!kind.wait) throw notStarted('此委託已有改價或改量還在等結果，刪單沒有送出；請等結果出來再刪');
        return afterUpdate(name, kind.wait, dispatch);
    });
}

async function afterUpdate(name: string, wait: CancelWait, dispatch: () => Promise<Trade>): Promise<Trade> {
    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), CANCEL_WAIT_MS);
    let granted = false;
    try {
        try { wait.onWaiting?.(); } catch { /* a notice cannot stop the cancel */ }
        return await navigator.locks.request(name, { signal: giveUp.signal }, async () => {
            granted = true;
            clearTimeout(timer);
            wait.stillValid?.();
            return dispatch();
        });
    } catch (error) {
        if (granted) throw error;
        throw notStarted(`前一筆改價或改量 ${CANCEL_WAIT_MS / 1000} 秒內沒有回覆，刪單沒有送出、之後也不會自動送；請更新委託確認後再刪`);
    } finally {
        clearTimeout(timer);
    }
}

/** 單筆刪單沒有完成的通知：確定沒送出的不說成結果未知 */
export function cancelErrorNotice(error: unknown): { kind: 'err'; title: string; body: string } {
    const body = error instanceof Error ? error.message : String(error);
    if (isCancelUnconfirmed(error)) return { kind: 'err', title: '刪單未確認', body };
    if (isNoTradePermissionError(error)) return noTradePermissionNotice('刪單');
    if (flag(error, 'orderRefused')) return { kind: 'err', title: '刪單被拒', body: `${body.replace(/^400\s+/, '')}；請看委託列` };
    if (error instanceof SharedOrderError || flag(error, 'mutationNotStarted')) return { kind: 'err', title: '刪單未送出', body };
    return { kind: 'err', title: '刪單失敗或結果未知', body: `${body}；請手動更新委託確認，勿自動重送` };
}
export const CANCEL_WAITING_NOTICE = { kind: 'info' as const, title: '刪單等待中', body: `這筆委託的改價或改量還沒有結果，收到後就送出刪單（最多等 ${CANCEL_WAIT_MS / 1000} 秒），請勿關閉視窗` };
export const CANCEL_ALL_WAITING_NOTICE = { ...CANCEL_WAITING_NOTICE, body: `有委託的改價或改量還沒有結果，收到後就送出刪單（最多等 ${CANCEL_WAIT_MS / 1000} 秒），請勿關閉視窗；不用等的委託照常刪單` };
