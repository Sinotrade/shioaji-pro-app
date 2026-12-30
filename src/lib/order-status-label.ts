// src/lib/order-status-label.ts — 券商委託狀態的中文顯示。
// 畫面、通知與下單回饋一律用這裡的中文；英文原始狀態只留在診斷用的
// title／技術資訊，不直接給使用者看。

import { isOddLot } from './odd-lot';
import type { OrderStatusName } from './types/order';

// Inactive：SDK 在券商尚未回覆前給的佔位狀態（非同步送單的 Trade
// 佔位），之後仍可能變成已委託或成交 — 不是「已結束」。
const LABELS: Readonly<Record<OrderStatusName, string>> = {
    PendingSubmit: '送出中',
    PreSubmitted: '預約中',
    Submitted: '已委託',
    PartFilled: '部分成交',
    Filled: '全部成交',
    Cancelled: '已取消',
    Failed: '失敗',
    Inactive: '未確認',
};

/** 已有真的委託書號（或委託序號）：空白、全 0 不算；VPN 預約單放單前填的是委託 id，也不算。 */
export function hasOrderNo(ordno: string | null | undefined, id?: string | null): boolean {
    return /[^0\s]/.test(ordno ?? '') && ordno?.trim() !== id;
}

const RESERVED_TEXT = '委託處理中,請於交易時間確認委託狀態!';
type Quantity = number | string | null;
interface PlacedRow {
    status?: { status?: string | null; status_code?: string | number | null; msg?: string | null;
        deal_quantity?: Quantity; cancel_quantity?: Quantity } | null;
    order?: { id?: string | null; ordno?: string | null; quantity?: Quantity; order_lot?: string | null } | null;
}

/** 已結束的委託只成交一部分：「成交 1／3，其餘已取消」；不是這種回 null。
 * 其餘可能是刪單、減量，或交易所退回（市價單剩餘量，取消量是 0），分不出來，用同一句。
 * 委託查詢把它寫成 Filled（只表示沒有剩餘量），回報推算的則是 Cancelled，所以看數量。 */
export function endedInPart({ status, order }: PlacedRow): string | null {
    if (status?.status !== 'Filled' && status?.status !== 'Cancelled') return null;
    const dealt = Number(status.deal_quantity ?? 0), quantity = Number(order?.quantity ?? 0);
    return dealt > 0 && dealt < quantity ? `成交 ${dealt}／${quantity}${isOddLot(order?.order_lot) ? ' 股' : ''}，其餘已取消` : null;
}

/** 證券下單回應 PendingSubmit／"0"／書號 00000 有兩種：預約單，或已被風控擋下，
 * 只差在 msg。只認得預約單的固定文字；其他文字不猜，算結果未確認，
 * 等回報或更新委託決定。在那之前委託可能還在：照樣佔持股、可以刪單。其他委託回 null。 */
export function unbookedKind(trade: PlacedRow): 'reserved' | 'unconfirmed' | null {
    const { status, order } = trade;
    const msg = status?.msg?.replace(/\s/g, '');
    if (status?.status !== 'PendingSubmit' || String(status.status_code) !== '0' || order?.ordno !== '00000' || !msg) return null;
    return msg === RESERVED_TEXT ? 'reserved' : 'unconfirmed';
}

/** 一筆委託的狀態文字 */
export function tradeStatusLabel(trade: PlacedRow): string {
    const kind = unbookedKind(trade);
    if (kind) return kind === 'reserved' ? LABELS.PreSubmitted : '結果未確認';
    return endedInPart(trade) ?? orderStatusLabel(trade.status?.status, trade.order?.ordno, trade.order?.id);
}

/** 中文委託狀態；未知的新狀態保留原字並標明「狀態」，不猜意思。
 * 預約單已有真的書號就是「已委託」，還沒有書號才是「預約中」。 */
export function orderStatusLabel(status: string | null | undefined, ordno?: string | null, id?: string | null): string {
    if (!status) return '狀態未知';
    if (status === 'PreSubmitted' && hasOrderNo(ordno, id)) return LABELS.Submitted;
    return Object.hasOwn(LABELS, status) ? LABELS[status as OrderStatusName] : `狀態 ${status}`;
}

/** 委託編號：優先委託序號，沒有時用 trade id 前 8 碼；都沒有回空字串。 */
export function orderNumber(trade: { order?: { seqno?: string | null; id?: string | null } | null }): string {
    return trade.order?.seqno || (trade.order?.id ?? '').slice(0, 8);
}

/** 「已委託 #003627」：送單回饋與通知用（沒有編號時只顯示狀態）。 */
export function orderStatusWithNumber(trade: {
    status?: PlacedRow['status'];
    order?: { seqno?: string | null; id?: string | null; ordno?: string | null; quantity?: Quantity; order_lot?: string | null } | null;
}): string {
    const no = orderNumber(trade);
    const label = tradeStatusLabel(trade);
    return no ? `${label} #${no}` : label;
}
