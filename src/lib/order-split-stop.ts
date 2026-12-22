// src/lib/order-split-stop.ts — 停止拆單裡還沒送出的各筆（刪單、全部刪單、全平並取消）
//
// 單獨一個檔案：刪單（shioaji.ts）也要用，不能帶進行情等其他模組。

import type { AccountRef } from './bracket-core';
import { getApiBase } from './runtime';

export interface StopScope { orderId?: string; account?: Pick<AccountRef, 'broker_id' | 'account_id'>; codes?: readonly string[]; action?: 'Buy' | 'Sell' }
export interface RunningSplit {
    /** 停止的原因；送下一筆之前會看 */
    stop: string | null;
    record: { account: AccountRef; code: string; action?: 'Buy' | 'Sell'; orderIds: readonly string[] };
}

const running = new Set<RunningSplit>();
export function trackSplit(r: RunningSplit): () => void {
    running.add(r);
    return () => { running.delete(r); };
}

const inScope = (scope: StopScope, { record: r }: RunningSplit) =>
    (scope.orderId === undefined || r.orderIds.includes(scope.orderId))
    && (!scope.account || (scope.account.broker_id === r.account.broker_id && scope.account.account_id === r.account.account_id))
    && (!scope.action || !r.action || scope.action === r.action)
    && (!scope.codes || scope.codes.includes(r.code));

function stopHere(scope: StopScope, why: string) {
    for (const r of running) if (inScope(scope, r)) r.stop ??= why;
}

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`sj-order-split:${getApiBase()}`) : null;
channel?.addEventListener('message', e => {
    const d = e.data as { scope?: StopScope; why?: string } | null;
    if (d?.scope && typeof d.why === 'string') stopHere(d.scope, d.why);
});
import.meta.hot?.dispose(() => channel?.close());

/** 還沒送出的各筆不再送（所有視窗）。已經送出的不受影響。 */
export function stopSplits(scope: StopScope, why: string): void {
    stopHere(scope, why);
    try { channel?.postMessage({ scope, why }); } catch { /* 視窗正在關閉 */ }
}

/** 這個視窗有拆單還在送。 */
export const splitRunning = (scope: StopScope) => [...running].some(r => inScope(scope, r));
