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

type Numbered = { id?: string; ordno?: string | null };
/** 這筆委託自己的書號，還沒有就是空字串：預約單放單前是 00000，VPN 預約單填的是委託 id。真的書號之後才來，不是別張單 */
export const bookNo = (o: Numbered) => {
    const no = o.ordno?.trim() ?? '';
    return hasBookNo(no) && no !== o.id ? no : '';
};
/** 顯示用的編號：書號，還沒有就用序號。全 0 的序號（其他通路）不是編號，回空字串 */
export const shownOrderNo = (o: Numbered & { seqno?: string }) => bookNo(o) || (hasBookNo(o.seqno) ? o.seqno! : '');
/** 兩邊都有自己的書號而且不同：不是同一筆委託 */
export const otherBookNo = (order: Numbered, ordno: string | undefined) => {
    const mine = bookNo(order), other = bookNo({ id: order.id, ordno });
    return !!mine && !!other && mine !== other;
};

/** 這一列沒有能和別列分開的編號：沒有 id，或共用 id 又沒有書號 */
export const isUnidentified = (t: Parameters<typeof isSharedOrder>[0] & { order: { id: string; ordno?: string } }) =>
    !t.order.id || (isSharedOrder(t) && !hasBookNo(t.order.ordno));

/** 成交屬於這筆委託（帳戶另外比對）。共用 id 的委託要有書號才認：兩邊都空白或全 0 不算相同 */
export const isDealOf = (t: Trade, deal: DealReport) =>
    t.order.id === deal.tradeId && (!isSharedOrder(t) || (hasBookNo(t.order.ordno) && t.order.ordno === orderLookupOrdno(deal)));

export class SharedOrderError extends Error {
    readonly mutationNotStarted = true;
    constructor() { super(SHARED_ORDER_REASON); }
}
