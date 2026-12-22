// src/components/order-split-row.tsx — 數量下方固定一行：期交所每筆口數上限、收單時段，與「自動拆單」開關
//
// 下單面板與閃電下單共用，開關是整個 App 一個。這一行一直占位，文字改變不會移動按鈕。

import { X } from 'lucide-react';
import { useLayoutEffect, type RefObject } from 'react';
import { getCachedContract, useContract } from '../lib/contracts-cache';
import { closeSplitLine, dismissSplitRecord, mayNeedSplit, partLimit, setAutoSplit, shownParts, splitInterrupted, splitLine, splitRecordShort, splitRecordText,
    unsentOf, useAutoSplit, useSessionClock, useSplitRecords, type SplitOrder } from '../lib/order-split';
import { maskMoney, usePrivacyMoney } from '../lib/privacy';
import { notify } from '../lib/trade';
import type { ContractBase } from '../lib/types/contract';
import type { OrderType } from '../lib/types/order';
import { Switch } from '../ui';
import { icon } from './controls.css';
import * as styles from './order-split-row.css';

/** 關掉以後觸發時不會自動送出的停損停利張數。 */
const affectedConditions = async () => (await import('../lib/trigger-engine')).getTriggers().filter(t => {
    const c = t.kind !== 'alert' && t.role !== 'entry' && !t.time && t.account?.account_type === 'F' ? getCachedContract(t.code) : undefined;
    return !!c && mayNeedSplit(c, { quantity: t.quantity, market: (t.send?.type ?? 'MKT') === 'MKT' });
}).length;

async function toggle(on: boolean) {
    setAutoSplit(on);
    const n = on ? 0 : await affectedConditions();
    if (n > 0) notify({ kind: 'warn', title: '自動拆單已關閉',
        body: `有 ${n} 張停損停利的口數可能超過每筆上限。觸發時若超過就不會自動送出，部位會留著，並列為待確認讓你決定` });
}

/** 畫面上寫的各筆口數（沒有寫出來的是 undefined），送出時帶回去核對。 */
export interface ShownParts { order?: readonly number[]; limit?: readonly number[]; close?: readonly number[] }

export function OrderSplitRow({ contract, order, limitType, inPanel, closeLots = 0, shown }: {
    contract: ContractBase; order: SplitOrder; inPanel?: boolean;
    /** 這個面板點價送的是限價：效期。口數超過限價的上限時另外寫一行 */
    limitType?: OrderType;
    /** 這個面板的「平倉」不會先問時：持有的口數，要拆單就一起寫出來 */
    closeLots?: number;
    shown?: RefObject<ShownParts>;
}) {
    const auto = useAutoSplit();
    const records = useSplitRecords();
    const privMoney = usePrivacyMoney();
    useSessionClock();
    const code = contract.target_code || contract.code;
    const last = records.filter(r => r.code === code).at(-1);
    // 中途停止的紀錄另外寫：下一筆要送的內容一直都在
    const unfinished = last && (last.state === 'stopped' || splitInterrupted(last)) && (unsentOf(last) > 0 || last.unknown > 0) ? last : null;
    const line = splitLine(contract, order, { auto });
    const limitOrder = limitType && { ...order, price_type: 'LMT' as const, order_type: limitType };
    const overLimit = limitOrder && order.quantity > partLimit(contract, 'LMT') ? splitLine(contract, limitOrder, { auto }) : null;
    // 收單時段的提醒兩種都一樣，寫一次就好
    const limit = overLimit && overLimit.text !== line?.text ? { ...overLimit, text: `點價：${overLimit.text}` } : null;
    const close = closeLots > 0 ? closeSplitLine(contract, closeLots) : null;
    useLayoutEffect(() => {
        if (shown) shown.current = {
            order: shownParts(contract, order, auto),
            ...(limitOrder ? { limit: shownParts(contract, limitOrder, auto) } : {}),
            ...(closeLots > 0 ? { close: shownParts(contract, { price_type: 'MKT', order_type: 'IOC', quantity: closeLots, entry: false }, auto) } : {}),
        };
    });
    const lineEl = (extra: string) => <span className={`${styles.line[line?.tone ?? 'muted']} ${extra}`} title={line?.text}>{line?.text}</span>;
    return (
        <div className={`${styles.row} ${inPanel ? styles.inPanel : ''} ${limit ? styles.withLimit : ''}`} data-testid='order-split-row' role='status'>
            {unfinished ? <span className={`${styles.lines} ${styles.line.warn} ${styles.single}`} title={splitRecordText(unfinished)}>{splitRecordShort(unfinished)}</span>
                : <span className={styles.lines}>{lineEl('')}</span>}
            {unfinished && (
                <button type='button' className={styles.dismiss} aria-label='知道了，收起這則拆單紀錄' title='知道了' onClick={() => dismissSplitRecord(unfinished.id)}>
                    <X className={icon.sm} aria-hidden />
                </button>
            )}
            <label className={styles.toggle}>
                自動拆單
                <Switch checked={auto} label='自動拆單' onChange={on => { void toggle(on); }}
                    title={auto ? '超過期交所每筆口數上限時，自動拆成幾筆依序送出；總口數、價別、價格都不變' : '關閉：超過期交所每筆口數上限的委託不送出'} />
            </label>
            {unfinished && line && lineEl(`${styles.single} ${styles.wide}`)}
            {limit && <span className={`${styles.line[limit.tone]} ${styles.single} ${styles.wide}`} title={limit.text}>{limit.text}</span>}
            {close && <span className={`${styles.line.info} ${styles.single} ${styles.wide}`} title={privMoney ? undefined : close}>{maskMoney(close, privMoney)}</span>}
        </div>
    );
}

/** K 線圖點價：口數超過限價的上限時，在模式提示裡寫出會拆成哪幾筆 */
export function LimitSplitNote({ contract, order, className, shown }: { contract: ContractBase; order: SplitOrder; className?: string; shown: RefObject<ShownParts> }) {
    const auto = useAutoSplit();
    useSessionClock();
    useLayoutEffect(() => { shown.current = { limit: shownParts(contract, order, auto) }; });
    useLayoutEffect(() => () => { shown.current = {}; }, [shown]);
    const line = order.quantity > partLimit(contract, 'LMT') ? splitLine(contract, order, { auto }) : null;
    return line ? <span className={className} data-testid='limit-split-note'>{line.text}</span> : null;
}

/** 持倉列「平」旁邊：沒有開下單確認時，先寫出會拆成哪幾筆。 */
export function CloseSplitNote({ code, quantity, batch }: { code: string; quantity: number; batch?: boolean }) {
    useAutoSplit();
    useSessionClock();
    const contract = useContract(code);
    const privMoney = usePrivacyMoney();
    const text = contract && closeSplitLine(contract, quantity);
    return text ? <span className={batch ? styles.ownLine : styles.beside} data-testid='close-split-note'>{batch ? `${code} ` : ''}{maskMoney(text, privMoney)}</span> : null;
}
