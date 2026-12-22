// A send can be answered with HTTP 200 and status "Failed" while the order may
// stand: the server gave up waiting for the broker's answer. That is an unknown
// result, like our own HTTP timeout, never a refusal: nothing is sent again,
// and the order's reports or the order list settle it.

interface Answer { status?: string | null; status_code?: string | number | null; msg?: string | null }

// 74010-74014: 「處理中, 請再確認委託狀態」, without any order id. 74015: 「忙線中」.
// The others may stand too, as far as we know.
const UNKNOWN_CODES: ReadonlySet<string> = new Set(['74010', '74011', '74012', '74013', '74014', '74015', '30004', '20057', '20058']);
const UNKNOWN_TEXTS = ['請再確認委託狀態', '忙線中'];

const saysUnknown = (code: unknown, msg: string) =>
    UNKNOWN_CODES.has(String(code ?? '').trim()) || UNKNOWN_TEXTS.some(text => msg.includes(text));

/** Failed (or a row `withUnknownResult` marked) without saying whether the
 * order stands. No message at all: the server did not know the code either. */
export function isResultUnknown(s: Answer | null | undefined): boolean {
    if (s?.status !== 'Failed' && s?.status !== 'Inactive') return false;
    const msg = String(s.msg ?? '').trim();
    return !msg || saysUnknown(s.status_code, msg);
}

/** The broker really refused the order: it does not stand. */
export const isOrderRefused = (s: Answer | null | undefined): boolean => s?.status === 'Failed' && !isResultUnknown(s);

/** A new-order report that says the order was refused. A report is the broker's
 * own answer, so one without a message still counts. */
export const isRefusalReport = (r: { kind: string; opType?: string; failed?: boolean; opCode?: string; opMsg?: string }): boolean =>
    r.kind === 'order' && r.opType === 'New' && !!r.failed && !saysUnknown(r.opCode, r.opMsg ?? '');

/** An order row whose Failed does not settle it reads 未確認 (Inactive, not
 * final) until a later report or read corrects the same id. */
export function withUnknownResult<T extends { status: Answer }>(trade: T): T {
    return trade?.status?.status === 'Failed' && isResultUnknown(trade.status)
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
