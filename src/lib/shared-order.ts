import { orderLookupOrdno, type DealReport } from './order-report';
import type { Trade } from './types/order';

export const SHARED_ORDER_REASON = '其他通路的委託無法在此刪改，請到原下單通路操作';
// 查詢只會回同帳戶其中一筆，其他筆（也可能是別的商品）看不到。sw 與 SDK 修好後移除。
export const SHARED_ORDERS_PARTIAL = '其他通路的委託可能不完整，請到原下單通路核對';

// 一般連線的 id 只由序號產生。書號可以區分畫面上的列，但刪改只接受 id。
export function isSharedOrder(t: { order: { seqno?: string; account?: { account_type: string } }; account?: { account_type: string } }): boolean {
    return (t.account ?? t.order.account)?.account_type === 'F' && t.order.seqno === '000000';
}

type RowAccount = { account_type: string; broker_id: string; account_id: string };
export function orderRowId(t: { order: { id: string; seqno?: string; ordno?: string; account?: RowAccount }; account?: RowAccount }): string {
    if (!isSharedOrder(t)) return t.order.id;
    const a = (t.account ?? t.order.account)!;
    return `${a.broker_id}:${a.account_id}:${t.order.id}:${t.order.ordno}`;
}

/** 空字串、全 0、全空白都當成沒有書號（拒單回報多半是 00） */
export const hasBookNo = (ordno?: string) => /[^0\s]/.test(ordno ?? '');

/** 這一列沒有能和別列分開的編號：沒有 id，或共用 id 又沒有書號 */
export const isUnidentified = (t: Parameters<typeof isSharedOrder>[0] & { order: { id: string; ordno?: string } }) =>
    !t.order.id || (isSharedOrder(t) && !hasBookNo(t.order.ordno));

/** 成交屬於這筆委託（帳戶另外比對） */
export const isDealOf = (t: Trade, deal: DealReport) =>
    t.order.id === deal.tradeId && (!isSharedOrder(t) || t.order.ordno === orderLookupOrdno(deal));

export class SharedOrderError extends Error {
    readonly mutationNotStarted = true;
    constructor() { super(SHARED_ORDER_REASON); }
}
