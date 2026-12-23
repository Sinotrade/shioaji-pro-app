// src/lib/change-confirm.ts — 改價、減量送出後，有沒有真的改到。
//
// 伺服器回 200 只代表有收到：回來的是它記住的委託列，不是券商的結果，被拒絕也
// 一樣。所以看委託列或回報；時限內看不出來就更新委託一次，還是沒變就是未確認。
import { CANCEL_CACHE_INTERVAL_MS, CANCEL_CACHE_WINDOW_MS } from './cancel-verification';
import type { MutationIntent } from './mutation-intent';
import { refusalSince } from './order-op-report';
import { orderRowId } from './shared-order';
import type { Trade } from './types/order';
import { remainingWorkingOrderQuantity } from './working-order-quantity';

export type ChangeResult = 'confirmed' | 'refused' | 'unconfirmed';
export const changeUnconfirmedNotice = (label: '改價' | '減量', what: string) =>
    ({ kind: 'err' as const, title: `未確認${label}`, body: `${what}：沒有看到${label}結果，請看委託列` });

const refusedChange = (before: Trade, change: MutationIntent, since: number) =>
    refusalSince(before, change.kind === 'price' ? 'UpdatePrice' : 'UpdateQty', since) !== undefined;
/** 委託列已經是改後的樣子。委託已結束也算有結果（沒有東西可以再確認）。 */
function applied(row: Trade | undefined, before: Trade, change: MutationIntent): boolean {
    return !!row && (remainingWorkingOrderQuantity(row) <= 0 || (change.kind === 'price'
        ? (row.status.modified_price || row.order.price) === change.price
        : row.status.cancel_quantity >= before.status.cancel_quantity + change.quantity));
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** `before`：送出前的那一列；`since`：送出的時間。 */
export async function changeResult(before: Trade, change: MutationIntent, since: number): Promise<ChangeResult> {
    const { getTradingState, reconcileOrdersOnce } = await import('./trading-state');
    const id = orderRowId(before);
    const watch = async () => {
        // 被拒絕的通知由回報自己發（帶原因）
        for (const until = Date.now() + CANCEL_CACHE_WINDOW_MS; !refusedChange(before, change, since); await sleep(CANCEL_CACHE_INTERVAL_MS)) {
            if (applied(getTradingState().trades.find(t => orderRowId(t) === id), before, change)) return true;
            if (Date.now() >= until) return false;
        }
        return false;
    };
    if (await watch()) return 'confirmed';
    if (refusedChange(before, change, since)) {
        void reconcileOrdersOnce().catch(() => undefined); // 清掉「改單結果待確認」
        return 'refused';
    }
    await reconcileOrdersOnce().catch(() => undefined);
    // 彈出視窗的更新由主視窗做，結果晚一點才到
    return await watch() ? 'confirmed' : refusedChange(before, change, since) ? 'refused' : 'unconfirmed';
}

const LATER_MS = 30 * 60_000;
/** 未確認之後（期貨的結果只在回報或更新委託裡，可能很慢）：等到委託列改變、收到
 * 被拒絕的回報，或之後完成一次更新委託。true＝最後看到的仍是原本的樣子。 */
export async function changeNotAppliedLater(before: Trade, change: MutationIntent, since: number): Promise<boolean> {
    const { getTradingState } = await import('./trading-state');
    const id = orderRowId(before);
    const listedAt = getTradingState().queries.orders.updatedAt ?? 0;
    for (const until = Date.now() + LATER_MS; Date.now() < until; await sleep(1_000)) {
        const { trades, queries } = getTradingState();
        const row = trades.find(t => orderRowId(t) === id);
        if (!row || applied(row, before, change)) return false;
        if (refusedChange(before, change, since) || (queries.orders.updatedAt ?? 0) > listedAt) return true;
    }
    return false;
}
