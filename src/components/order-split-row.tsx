// src/components/order-split-row.tsx — 數量下方固定一行：期交所每筆口數上限、收單時段，與「自動拆單」開關
//
// 下單面板與閃電下單共用，開關是整個 App 一個。這一行一直占位，文字改變不會移動按鈕。

import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getCachedContract } from '../lib/contracts-cache';
import { dismissSplitRecord, mayNeedSplit, setAutoSplit, splitInterrupted, splitLine, splitRecordText, unsentOf, useAutoSplit, useSplitRecords,
    type SplitOrder } from '../lib/order-split';
import { notify } from '../lib/trade';
import { getTriggers } from '../lib/trigger-engine';
import type { ContractBase } from '../lib/types/contract';
import * as styles from './order-split-row.css';

/** 換盤、開始收單都跟時間有關：定時重算 */
const TICK_MS = 5_000;

/** 關掉以後觸發時不會自動送出的停損停利張數。 */
const affectedConditions = () => getTriggers().filter(t => {
    const c = t.kind !== 'alert' && t.role !== 'entry' && !t.time && t.account?.account_type === 'F' ? getCachedContract(t.code) : undefined;
    return !!c && mayNeedSplit(c, { quantity: t.quantity, market: (t.send?.type ?? 'MKT') === 'MKT' });
}).length;

function toggle(on: boolean) {
    setAutoSplit(on);
    const n = on ? 0 : affectedConditions();
    if (n > 0) notify({ kind: 'warn', title: '自動拆單已關閉',
        body: `有 ${n} 張停損停利的口數可能超過每筆上限。觸發時若超過就不會自動送出，部位會留著，並列為待確認讓你決定` });
}

export function OrderSplitRow({ contract, order, inPanel }: { contract: ContractBase; order: SplitOrder; inPanel?: boolean }) {
    const auto = useAutoSplit();
    const records = useSplitRecords();
    const [, tick] = useState(0);
    useEffect(() => {
        const id = setInterval(() => tick(n => n + 1), TICK_MS);
        return () => clearInterval(id);
    }, []);
    const code = contract.target_code || contract.code;
    const last = records.filter(r => r.code === code).at(-1);
    const unfinished = last && (last.state === 'stopped' || splitInterrupted(last)) && (unsentOf(last) > 0 || last.unknown > 0) ? last : null;
    const line = unfinished ? { text: splitRecordText(unfinished), tone: 'warn' as const } : splitLine(contract, order, { auto });
    return (
        <div className={`${styles.row} ${inPanel ? styles.inPanel : ''}`} data-testid='order-split-row'>
            <span className={styles.line[line?.tone ?? 'muted']} title={line?.text} role='status'>{line?.text}</span>
            {unfinished && (
                <button type='button' className={styles.dismiss} aria-label='知道了，收起這則拆單紀錄' title='知道了' onClick={() => dismissSplitRecord(unfinished.id)}>
                    <X size={11} aria-hidden />
                </button>
            )}
            <button type='button' role='switch' aria-checked={auto} aria-label='自動拆單' className={styles.toggle}
                title={auto ? '超過期交所每筆口數上限時，自動拆成幾筆依序送出；總口數、價別、價格都不變' : '關閉：超過期交所每筆口數上限的委託不送出'}
                onClick={() => toggle(!auto)}>
                自動拆單
                <span className={styles.trackState[auto ? 'on' : 'off']} aria-hidden />
            </button>
        </div>
    );
}
