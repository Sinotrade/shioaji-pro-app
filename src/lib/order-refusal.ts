// A send can be answered with HTTP 200 and status "Failed" while the order may
// stand: the server gave up waiting for the broker's answer. That is an unknown
// result, like our own HTTP timeout, never a refusal: nothing is sent again,
// and the order's reports or the order list settle it.

import { unbookedKind } from './order-status-label';
import { knownServerInfo } from './server-info-store';
import { ACTIVE_ORDER_STATUSES } from './types/order';

interface Answer { status?: string | null; status_code?: string | number | null; msg?: string | null }
/** A place answer or a listed order. */
interface Answered { status: Answer; order?: { id?: string | null; ordno?: string | null } | null; contract?: { security_type?: string | null } | null }

// 74010-74014: 「處理中, 請再確認委託狀態」, without any order id. 74015: 「忙線中」.
// The others may stand too, as far as we know.
const UNKNOWN_CODES: ReadonlySet<string> = new Set(['74010', '74011', '74012', '74013', '74014', '74015', '30004', '20057', '20058']);
// 88: refused by risk control, 74009: outside trading hours. Never unknown.
const REFUSED_CODES: ReadonlySet<string> = new Set(['88', '74009']);
const UNKNOWN_TEXTS = ['請再確認委託狀態', '忙線中'];

const saysUnknown = (code: unknown, msg: string) =>
    UNKNOWN_CODES.has(String(code ?? '').trim()) || UNKNOWN_TEXTS.some(text => msg.includes(text));

/** A futures code that says the order was refused: 99xx, over VPN just "99".
 * In simulation the codes differ, and a reason makes it a refusal. Any other
 * code is not known to us: the order may stand. */
function isFuturesRefusalCode(code: unknown, msg: string): boolean {
    const c = String(code ?? '').trim();
    return c.startsWith('99') || REFUSED_CODES.has(c)
        || (knownServerInfo()?.simulation === true && !!msg.trim() && !['0000', '8014'].includes(c));
}

/** Failed (or a row `withUnknownResult` marked) without saying whether the
 * order stands. `placed`: the answer of a send, where a code with neither a
 * message nor an order number is unknown too: the server does not know it. */
export function isResultUnknown(t: Answered | null | undefined, placed = t?.status?.status === 'Inactive'): boolean {
    const s = t?.status;
    if (s?.status !== 'Failed' && s?.status !== 'Inactive') return false;
    const msg = String(s.msg ?? '').trim();
    return saysUnknown(s.status_code, msg)
        // a futures row left by a report with a code we do not know
        || (s.status === 'Inactive' && !!s.status_code && ['FUT', 'OPT'].includes(t?.contract?.security_type ?? '') && !isFuturesRefusalCode(s.status_code, msg))
        || (placed && !msg && s.status_code != null && !t?.order?.ordno?.trim() && !REFUSED_CODES.has(String(s.status_code).trim()));
}

/** The broker really refused the order: it does not stand. */
export const isOrderRefused = (t: Answered | null | undefined): boolean => t?.status?.status === 'Failed' && !isResultUnknown(t);

/** A new-order report that says the order was refused. A report is the broker's
 * own answer, so one without a message still counts. */
export const isRefusalReport = (r: { kind: string; market?: string; opType?: string; failed?: boolean; opCode?: string; opMsg?: string }): boolean =>
    r.kind === 'order' && r.opType === 'New' && !!r.failed && !saysUnknown(r.opCode, r.opMsg ?? '')
    && (r.market !== 'futures' || isFuturesRefusalCode(r.opCode, r.opMsg ?? ''));

/** An order row whose Failed does not settle it reads 未確認 (Inactive, not
 * final) until a later report or read corrects the same id. */
export function withUnknownResult<T extends Answered>(trade: T, placed = false): T {
    return trade?.status?.status === 'Failed' && isResultUnknown(trade, placed)
        ? { ...trade, status: { ...trade.status, status: 'Inactive' } } : trade;
}

/** The error of such an answer. `orderId`: the order's id, when it has one. */
export function resultUnknownError(trade: { status: Answer; order?: { id?: string | null } | null }) {
    return Object.assign(new Error(trade.status.msg || '伺服器沒有等到券商的結果'),
        { mutationOutcomeUnknown: true as const, orderId: trade.order?.id?.trim() || undefined });
}

/** The order id an unknown result came with. */
export function unknownOrderId(e: unknown): string | undefined {
    const x = e as { mutationOutcomeUnknown?: boolean; orderId?: unknown } | null;
    return x?.mutationOutcomeUnknown === true && typeof x.orderId === 'string' && x.orderId ? x.orderId : undefined;
}

/** 仍可能在場上：有效的委託，以及送單結果不明但有委託編號的（佔持股、可刪單，
 * 直到回報或查詢確認）。沒有編號的不算：真的成立時會以另一筆新委託出現，由那
 * 一筆計入，同一批股數不會佔兩次。SDK 的空白佔位列（沒有代碼也沒有訊息）不算 */
export function mayBeWorking(t: { order: { id?: string | null; ordno?: string | null }; status: Answer; contract?: Answered['contract'] }): boolean {
    const s = t.status;
    return ACTIVE_ORDER_STATUSES.has(s.status ?? '')
        || (s.status === 'Inactive' && !!t.order.id && !!(s.status_code || s.msg) && isResultUnknown(t));
}

/** What a send asked for. An answer without an order id leaves only this to
 * find the order by: if it stands, it is listed later under a new id. */
export interface SentOrder {
    id?: string; // of the send, set by rememberSent
    orderId?: string; // the unknown answer named one
    at: number; // ms, before the request left
    code: string;
    action: string;
    price: number;
    quantity: number;
    price_type: string;
    order_lot?: string;
    order_cond?: string;
    custom_field?: string;
}
interface ListedOrder {
    order: { id: string; ordno?: string; action: string; price: number; quantity: number; price_type?: string; order_lot?: string; order_cond?: string; custom_field?: string };
    status: Answer & { order_ts?: number };
}

/** Sends whose order is not known yet: still waiting for the answer, or
 * answered without a result. Every window tells the others. */
const openSends = new Map<string, SentOrder>();
const OPEN_MS = 12 * 3600_000; // no longer than the session of the order
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-open-sends') : null;
channel?.addEventListener('message', ({ data }) => {
    if (typeof data?.id === 'string') setOpen(data.id, data.sent);
});
function setOpen(id: string, sent: SentOrder | undefined, tell = false) {
    if (sent) openSends.set(id, sent); else openSends.delete(id);
    if (tell) try { channel?.postMessage({ id, sent }); } catch { /* a closed channel cannot fail an order */ }
}
import.meta.hot?.dispose(() => channel?.close());

const CONTENT = ['code', 'action', 'price', 'quantity', 'price_type', 'order_lot', 'order_cond', 'custom_field'] as const;
/** Such sends with the same content, this one included: with two, one listed
 * order could be either. `rows`: listed now, a send whose own order they settle
 * is not open any more. */
export function openSendsLike(s: SentOrder, rows: readonly ListedOrder[] = []): number {
    for (const [id, x] of openSends) {
        if (Date.now() - x.at > OPEN_MS) openSends.delete(id);
        else if (x.orderId && rows.some(r => r.order.id === x.orderId && !isResultUnknown(r, true) && unbookedKind(r) !== 'unconfirmed')) closeSend(x);
    }
    return [...openSends.values()].filter(x => CONTENT.every(k => (x[k] ?? '') === (s[k] ?? ''))).length;
}
/** The order of this send was found, or the user settled it. */
export const closeSend = (sent: SentOrder) => { if (sent.id) setOpen(sent.id, undefined, true); };

/** `send`, open until its answer; its error carries what was sent when the
 * order may stand. */
export async function rememberSent<T>(order: SentOrder, send: Promise<T>): Promise<T> {
    const id = `${Date.now()}-${Math.random()}`; // randomUUID needs a secure page
    const sent = { ...order, id };
    setOpen(id, sent, true);
    try {
        const answer = await send;
        closeSend(sent);
        return answer;
    } catch (e) {
        if (!e || typeof e !== 'object' || (e as { mutationNotStarted?: boolean }).mutationNotStarted) closeSend(sent);
        else {
            const orderId = unknownOrderId(e);
            if (orderId) setOpen(id, Object.assign(sent, { orderId }), true);
            Object.assign(e, { sentOrder: sent });
        }
        throw e;
    }
}
export const sentOrderOf = (e: unknown): SentOrder | undefined => (e as { sentOrder?: SentOrder } | null)?.sentOrder;

/** Listed orders that can be this send, by content and time (the caller checks
 * account and product). Not exactly one: the user decides. */
export function ordersLike<T extends ListedOrder>(sent: SentOrder, rows: readonly T[]): T[] {
    return rows.filter(({ order: o, status }) => !!o.id && !isResultUnknown({ order: o, status })
        && o.action === sent.action && o.quantity === sent.quantity
        && (o.price_type ?? sent.price_type) === sent.price_type
        && (sent.price_type !== 'LMT' || o.price === sent.price)
        && (o.order_lot || 'Common') === (sent.order_lot || 'Common')
        && (o.order_cond || 'Cash') === (sent.order_cond || 'Cash')
        && (o.custom_field || '') === (sent.custom_field || '')
        && (status.order_ts ?? 0) * 1000 >= sent.at - 2000);
}
