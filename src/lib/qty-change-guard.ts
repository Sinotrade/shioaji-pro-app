// src/lib/qty-change-guard.ts — 改量（減量）結果不明後，同一筆委託先不能再改量。
//
// update_qty 送的是「要減掉多少」，畫面用目前剩餘量算出這個數字。逾時之後委託列
// 還是舊的剩餘量，再輸入同一個目標就會減兩次。鎖住到更新委託有結果，或收到這筆
// 委託的減量／刪單回報；刪單不受影響。台股與美股共用，每個視窗都有效。
import { classifyOrderError } from './order-outcome';
import { getApiBase } from './runtime';

export const QTY_CHANGE_UNSETTLED = '上一次改量的結果還沒確認，可能已經減少；請先更新委託，看到新的剩餘量再改。沒有送出，刪單不受影響';

interface AccountRef { account_type: string; broker_id: string; account_id: string }
const accountKey = (a: AccountRef) => `${a.account_type}:${a.broker_id}:${a.account_id}`;
/** cancelled：送出前的已取消量（減量累計在這裡；成交不會改變它） */
type Lock = { account: string; at: number; cancelled: number };
type Amount = number | string | null | undefined;
type Message = { lock: [string, Lock][] } | { release: string[] } | { ask: true };

const MAX_LOCKS = 500;
/** 券商可能還沒處理完：更早開始的查詢，要看到已取消量改變才算數 */
const SETTLE_MS = 5_000;
const locks = new Map<string, Lock>();
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`sj-qty-change-guard:${getApiBase()}`) : null;
const post = (message: Message) => { try { channel?.postMessage(message); } catch { /* closed window */ } };

function add(entries: [string, Lock][]) {
    for (const [id, lock] of entries) {
        locks.delete(id);
        locks.set(id, lock);
    }
    while (locks.size > MAX_LOCKS) locks.delete(locks.keys().next().value!);
}
function release(ids: string[]) {
    const held = ids.filter(id => locks.delete(id));
    if (held.length) post({ release: held });
}
channel?.addEventListener('message', (event: { data: Message | null }) => {
    const data = event.data;
    if (!data) return;
    if ('lock' in data) add(data.lock);
    else if ('release' in data) for (const id of data.release) locks.delete(id);
    else if (locks.size) post({ lock: [...locks] });
});
// 晚開的視窗：向其他視窗要目前鎖住的委託
post({ ask: true });

/** 送出一次改量。這筆的上一次改量結果不明時不送；這次結果不明時鎖住這筆。 */
export async function guardQtyChange<T>(account: AccountRef, tradeId: string, cancelled: Amount, send: () => Promise<T>): Promise<T> {
    if (locks.has(tradeId)) throw Object.assign(new Error(QTY_CHANGE_UNSETTLED), { mutationNotStarted: true as const });
    try {
        return await send();
    } catch (error) {
        if (classifyOrderError(error) === 'unknown') {
            const entry: [string, Lock] = [tradeId, { account: accountKey(account), at: Date.now(), cancelled: Number(cancelled ?? 0) }];
            add([entry]);
            post({ lock: [entry] });
        }
        throw error;
    }
}

/** 收到這筆委託的減量或刪單回報（成立或被拒絕），而且已經套到委託列。
 * 改價、晚到的新單與成交回報看不出減量有沒有成立，不算。 */
export function settleQtyChange(report: { kind: string; id?: string; opType?: string }): void {
    if (report.kind === 'order' && report.id && (report.opType === 'UpdateQty' || report.opType === 'Cancel')) release([report.id]);
}

/** 一個帳戶的更新委託已完成並套用。`cancelledOf`：更新後那筆的已取消量，沒列出時 undefined。
 * 已取消量變了，或查詢在結果不明 5 秒之後才開始，才算有結果。 */
export function settleQtyChangesByUpdate(account: AccountRef, startedAt: number, cancelledOf: (tradeId: string) => Amount): void {
    const key = accountKey(account);
    release([...locks].filter(([id, lock]) => {
        if (lock.account !== key || startedAt < lock.at) return false;
        const now = cancelledOf(id);
        return startedAt >= lock.at + SETTLE_MS || (now != null && Number(now) !== lock.cancelled);
    }).map(([id]) => id));
}
import.meta.hot?.dispose(() => channel?.close());
