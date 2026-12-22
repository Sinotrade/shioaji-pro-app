import { isSharedOrder, SharedOrderError, SHARED_ORDER_REASON, SHARED_ORDERS_PARTIAL } from './shared-order';
import { getApiBase } from './runtime';
import type { Trade } from './types/order';
import { brokerStatusNote, cancelledByQuantity } from './cancel-verification';
import { isNoTradePermissionError, NO_TRADE_PERMISSION, NO_TRADE_PERMISSION_GUIDANCE } from './trade-permission';

export type MutationOutcome = 'confirmed' | 'filled' | 'pending' | 'unknown';
/** A resolved HTTP request alone is not a broker cancellation acknowledgement.
 *  cancelOrder resolves only with a read-back row with nothing left working:
 *  Cancelled, Filled before the cancel took effect, or a working-looking status
 *  whose cancel_quantity already covers everything (#120, Shioaji#234). */
export function cancellationOutcome(trade: Trade): MutationOutcome {
    if (trade?.status?.status === 'Cancelled') return 'confirmed';
    if (trade?.status?.status === 'Filled') return 'filled';
    if (cancelledByQuantity(trade)) return 'confirmed';
    if (['Submitted', 'PreSubmitted', 'PendingSubmit', 'PartFilled'].includes(trade?.status?.status)) return 'pending';
    return 'unknown';
}
const flag = (reason: unknown, key: 'mutationNotStarted' | 'mutationOutcomeUnknown') =>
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
    let confirmed = 0, filled = 0, unconfirmed = 0, notSent = 0, unknown = 0, denied = 0;
    const notes = new Map<string, number>();
    // Each failure kind shows its reason (#244: a refused cancel only said
    // "失敗或結果未知"). Server text can carry identity numbers, so they are masked.
    const notSentReasons = new Set<string>(), unknownReasons = new Set<string>();
    const reasonOf = (reason: unknown) => maskIdentifiers(
        reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '').trim();
    for (const result of results) {
        if (result.status === 'fulfilled') {
            const outcome = cancellationOutcome(result.value);
            if (outcome === 'confirmed') {
                confirmed++;
                const note = brokerStatusNote(result.value);
                if (note) notes.set(note, (notes.get(note) ?? 0) + 1);
            } else if (outcome === 'filled') filled++;
            else if (outcome === 'pending') unconfirmed++; else { unknown++; unknownReasons.add(''); }
        } else if (result.reason instanceof SharedOrderError) skipped++;
        else if (flag(result.reason, 'mutationNotStarted')) { notSent++; notSentReasons.add(reasonOf(result.reason)); }
        else if (flag(result.reason, 'mutationOutcomeUnknown')) unconfirmed++;
        // 403：金鑰沒有交易權限，sw 擋下、委託仍在；不是「結果未知」
        else if (isNoTradePermissionError(result.reason)) denied++;
        else { unknown++; unknownReasons.add(reasonOf(result.reason)); }
    }
    const detail = [...notes].map(([note, n]) => `（${n} 筆${note}）`).join('');
    const parts = [`已確認取消 ${confirmed} 筆${detail}`];
    if (skipped) parts.push(`未刪單 ${skipped} 筆（${SHARED_ORDER_REASON}）`);
    if (filled) parts.push(`已全部成交、無可取消 ${filled} 筆`);
    if (unconfirmed) parts.push(`已送出未確認 ${unconfirmed} 筆`);
    if (notSent) parts.push(`未送出 ${notSent} 筆${why(notSentReasons)}`);
    if (unknown) parts.push(`失敗或結果未知 ${unknown} 筆${why(unknownReasons)}`);
    if (denied) parts.push(`${NO_TRADE_PERMISSION}，未刪單 ${denied} 筆`);
    const unresolved = unconfirmed + unknown;
    // Anything not cancelled as asked (not sent, unconfirmed, unknown) is an
    // error tone: a cancel-all that left orders working must not look fine.
    return {
        kind: skipped || unresolved || notSent || denied ? 'err' as const : partial ? 'warn' as const : filled ? 'info' as const : 'ok' as const,
        body: `${parts.join('；')}。${unresolved ? '未確認項目請手動更新委託核對，勿自動重送。' : notSent ? '未送出的委託仍在，請確認後再處理。' : ''}${denied ? NO_TRADE_PERMISSION_GUIDANCE : ''}${partial ? `${SHARED_ORDERS_PARTIAL}。` : ''}`,
    };
}
// Results that cancelOrder read back and confirmed (same id/account, Cancelled,
// cancel_quantity covering the remaining quantity). Only these may overtake
// reports that arrived while the request was in flight.
const confirmedResults = new WeakSet<Trade>();
export function markConfirmedCancellation<T extends Trade>(trade: T): T {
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

/** Exclusive per-order dispatch, never queue a second mutation. */
export async function observeTradeMutation(tradeId: string, request: () => Promise<Trade>): Promise<Trade> {
    if (typeof navigator === 'undefined' || !navigator.locks) {
        throw notStarted('此環境不支援跨視窗委託互斥（Web Locks），未送出刪單／改單；請使用支援的桌面環境');
    }
    const base = getApiBase();
    return await navigator.locks.request(
        `sj-trade-mutation:${base}:${tradeId}`, { ifAvailable: true }, lock => {
            if (!lock) throw notStarted('此委託已有刪單／改單送出，請等待結果再確認');
            if (base !== getApiBase()) throw notStarted('伺服器已切換，未送出刪單／改單');
            return dispatchTradeMutation(tradeId, request);
        });
}
