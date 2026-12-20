import type { Trade } from './types/order';

export const SHARED_ORDER_REASON = '其他通路的委託無法在此刪改，請到原下單通路操作';

// 一般連線的 id 只由序號產生。書號可以區分畫面上的列，但刪改只接受 id。
export function isSharedOrder(t: { order: { seqno?: string; account?: { account_type: string } }; account?: { account_type: string } }): boolean {
    return (t.account ?? t.order.account)?.account_type === 'F' && t.order.seqno === '000000';
}

export function orderRowId(t: Trade & { account?: Trade['order']['account'] }): string {
    if (!isSharedOrder(t)) return t.order.id;
    const a = (t.account ?? t.order.account)!;
    return `${a.broker_id}:${a.account_id}:${t.order.id}:${t.order.ordno}`;
}

export class SharedOrderError extends Error {
    readonly mutationNotStarted = true;
    constructor() { super(SHARED_ORDER_REASON); }
}
