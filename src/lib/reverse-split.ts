// src/lib/reverse-split.ts — 反手超過期交所每筆口數上限：先平倉、確認沒有部位，再反向開倉
//
// 沒有超過上限的反手照舊是一筆 2 倍口數的委託。超過時平倉與開倉分開拆：
// 平倉全部送出、而且讀回持倉是 0，才送開倉；中途被退、結果不明、15 秒內還有部位都停下，
// 並說出讀回的持倉。因為可能只做一半，不管有沒有開下單確認都先問。

import { flashReadHeld } from './flash-conditional';
import { requestOrderConfirm, accountConfirmLabel } from './order-confirm';
import { PLAN_CHANGED, REVERSE_NOTE, reversePlan, splitStoppedText, stepLabel, type ReversePlan, type SendPlan } from './order-split';
import { trackSplit } from './order-split-stop';
import { secretMoney } from './privacy';
import { checkOrderAllowed } from './risk';
import { captureServerMode, SERVER_MODE_CHANGED_MESSAGE, type ServerModeGuard } from './server-info-store';
import { OrderConfirmCancelled, placeQuickOrder } from './trade';
import type { ContractBase } from './types/contract';
import type { Account } from './types/portfolio';

export const REVERSE_FLAT_WAIT_MS = 15_000;
const POLL_MS = 1_000;

const refuse = (message: string) => Object.assign(new Error(message), { mutationNotStarted: true as const });

/** 送出前給使用者看的內容；各筆就是之後照著送的 `plan`。 */
export const reverseSendPlan = (open: 'Buy' | 'Sell', plan: ReversePlan): SendPlan => ({
    steps: [{ label: stepLabel(open, 'Cover'), parts: plan.close }, { label: stepLabel(open, 'New'), parts: plan.open }], type: '市價', note: REVERSE_NOTE });

const heldText = (net: number) => net === 0 ? '目前沒有部位' : `目前${net > 0 ? '多單' : '空單'} ${secretMoney(`${Math.abs(net)} 口`)}`;

/** 送出分開的反手。沒有全部送完就丟出說明（含讀回的持倉）；確定一筆都沒送的帶 mutationNotStarted。 */
export async function reverseInParts(contract: ContractBase, p: { direction: 'Buy' | 'Sell'; quantity: number }, account: Account, plan: ReversePlan,
    opts: { beforeSend?: () => void; serverMode?: ServerModeGuard; waitMs?: number; pollMs?: number } = {}): Promise<void> {
    const action = p.direction === 'Buy' ? 'Sell' as const : 'Buy' as const;
    const { quantity } = p;
    const serverMode = opts.serverMode ?? captureServerMode();
    // 風控先看整筆：平掉之後才發現不能開倉，就變成只平倉
    const blocked = checkOrderAllowed(quantity * 2);
    if (blocked) throw refuse(blocked);
    const approved = await requestOrderConfirm({ code: contract.code, name: (contract as { name?: string }).name, action, price: null, quantity: quantity * 2, unit: '口',
        accountLabel: accountConfirmLabel(account), plan: reverseSendPlan(action, plan),
        reverse: { result: p.direction === 'Buy' ? `多 ${quantity} 口 → 空 ${quantity} 口` : `空 ${quantity} 口 → 多 ${quantity} 口` } }, { serverMode });
    if (!approved) throw new OrderConfirmCancelled();
    if (!serverMode()) throw refuse(SERVER_MODE_CHANGED_MESSAGE);
    const now = reversePlan(contract, quantity);
    if (!now || String(now.close) !== String(plan.close) || String(now.open) !== String(plan.open)) throw refuse(PLAN_CHANGED);

    const codes = [...new Set([contract.code, contract.target_code].filter((x): x is string => !!x))];
    const read = () => flashReadHeld(account, codes, false).catch(() => null);
    // 已經送出過的：說出讀回的持倉，不用算的
    const stop = async (why: string) => {
        const net = await read();
        return new Error(`反手沒有完成：${why}。${net === null ? '持倉讀取失敗，請到持倉核對' : heldText(net)}；不會自動補送`);
    };
    // source 'auto'：上面已經確認過整筆，不再逐段問；風控照樣檢查
    const send = (ocType: 'Cover' | 'Auto') => placeQuickOrder(contract, action, null, quantity, { account, serverMode, source: 'auto', ocType,
        split: { entry: ocType === 'Auto', quiet: true, parts: ocType === 'Cover' ? plan.close : plan.open }, beforeSend: (part = 0) => { if (part === 0 && ocType === 'Cover') opts.beforeSend?.(); } });

    // 刪單、全平並取消在等待期間按下：開倉也不送
    let cancelled: string | null = null;
    const watch = watchStop({ account, codes }, why => { cancelled ??= why; });
    try {
        const closed = (await send('Cover')).split;
        const closeStopped = closed && splitStoppedText(closed, secretMoney);
        if (closeStopped) throw await stop(`平倉${closeStopped}，沒有送出開倉`);
        const until = performance.now() + (opts.waitMs ?? REVERSE_FLAT_WAIT_MS);
        for (;;) {
            if (cancelled) throw await stop(`${cancelled}，沒有送出開倉`);
            if (!serverMode()) throw await stop(`${SERVER_MODE_CHANGED_MESSAGE}，沒有送出開倉`);
            if (await read() === 0) break;
            if (performance.now() >= until) throw await stop('平倉還沒有全部成交，沒有送出開倉');
            await new Promise(r => setTimeout(r, opts.pollMs ?? POLL_MS));
        }
        if (cancelled) throw await stop(`${cancelled}，沒有送出開倉`);
        let opened;
        try { opened = (await send('Auto')).split; } catch (e) {
            throw await stop(`已平倉，開倉${(e as { mutationNotStarted?: boolean } | null)?.mutationNotStarted ? '沒有送出' : '結果不明，請先核對委託'}（${e instanceof Error ? e.message : String(e)}）`);
        }
        const openStopped = opened && splitStoppedText(opened);
        if (openStopped) throw await stop(`已平倉，開倉${openStopped}`);
    } finally { watch(); }
}

/** 等待平倉成交的期間也算一筆還沒送完的拆單，刪單與全平才停得到它。 */
function watchStop(scope: { account: Account; codes: readonly string[] }, onStop: (why: string) => void): () => void {
    const run = { record: { account: scope.account as never, code: scope.codes.at(-1) ?? '', orderIds: [] as string[] },
        get stop(): string | null { return null; }, set stop(why: string | null) { if (why) onStop(why); } };
    return trackSplit(run);
}
