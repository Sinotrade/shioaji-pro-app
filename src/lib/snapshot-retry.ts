// 自選列的快照沒有回來（例如流量用完，#650）：缺的合成一批，每檔只再查一次；
// 節流見 history-retry。流量用完就等恢復後再查。本來就沒有快照的商品查過一次就停。
import { scheduleRetry } from './history-retry';
import { onQuotaReset } from './quote-quota';
import type { ContractInfo } from './types/contract';
import type { Snapshot } from './types/market';

export type SnapshotRetry = ReturnType<typeof createSnapshotRetry>;
let ids = 0;

/** needed：這一列還在畫面上、還沒有快照；ask：送出一批（回來時一樣呼叫 answered） */
export function createSnapshotRetry(needed: (contract: ContractInfo) => boolean, ask: (contracts: ContractInfo[]) => void) {
    const key = `snapshots|${++ids}`;
    const waiting = new Set<ContractInfo>();
    const retried = new WeakSet<ContractInfo>();
    let cancel: (() => void) | undefined;
    let on = false;
    const send = () => {
        cancel = undefined;
        const batch = [...waiting].filter(needed);
        waiting.clear();
        batch.forEach(contract => retried.add(contract));
        if (batch.length) ask(batch);
    };
    return {
        start() { on = true; },
        answered(asked: readonly ContractInfo[], rows: readonly Pick<Snapshot, 'code'>[]) {
            if (!on) return; // 面板關閉後才回來的
            const codes = new Set(rows.map(row => row.code));
            for (const contract of asked) {
                if (codes.has(contract.code) || (contract.target_code && codes.has(contract.target_code))) {
                    waiting.delete(contract);
                    retried.delete(contract);
                } else if (!retried.has(contract)) waiting.add(contract);
            }
            if (!waiting.size) { cancel?.(); cancel = undefined; }
            else cancel ??= scheduleRetry(key, send, () => { cancel = onQuotaReset(send); });
        },
        stop() { on = false; cancel?.(); cancel = undefined; waiting.clear(); },
    };
}
