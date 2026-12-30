// src/lib/us/us-unknown-send.ts — 美股送單結果不確定之後的委託更新
//
// 券商端最久可能約 2 分鐘才處理完，只更新一次會看不到後來成立的委託。
// 查不到不代表被拒絕：這裡只更新委託列表，不改變「結果不確定」。

import { closeSend, isResultUnknown, openSendsLike, ordersLike, sentOrderOf, unknownOrderId } from '../order-refusal';
import { captureServerMode } from '../server-info-store';
import type { Account } from '../types/portfolio';
import { getUsTradingState, refreshUsAccount } from './us-trading-state';

/** ms after the answer without a result */
const READS = [0, 22_000, 125_000];

/** Reads the account's orders again until the order of this send is listed. */
export async function lookUpUsSend(error: unknown, account: Account): Promise<void> {
    const sameServer = captureServerMode();
    const sent = sentOrderOf(error);
    const orderId = unknownOrderId(error);
    const start = Date.now();
    for (const after of READS) {
        const wait = start + after - Date.now();
        if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
        if (!sameServer()) return;
        try { await refreshUsAccount(account); } catch { continue; }
        if (!sent) continue;
        const rows = getUsTradingState().trades
            .filter(t => t.account.broker_id === account.broker_id && t.account.account_id === account.account_id && t.contract.code === sent.code)
            .map(t => ({ order: { ...t.order, price: Number(t.order.price), quantity: Number(t.order.quantity) }, status: t.status }));
        // two sends with the same content need two orders
        const found = orderId
            ? rows.some(r => r.order.id === orderId && !isResultUnknown(r))
            : ordersLike(sent, rows).length >= Math.max(1, openSendsLike(sent));
        if (found) { closeSend(sent); return; }
    }
}
