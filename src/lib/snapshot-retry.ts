// 自選列的快照沒有回來（查詢太密集或流量用完，#650）：缺的合成一批再查，每檔最多三次；
// 次數與節流見 history-retry。本來就沒有快照的商品查完三次就停。
import { RETRY_DELAYS_MS, scheduleRetry } from './history-retry';
import { onQuotaReset } from './quote-quota';
import type { ContractInfo } from './types/contract';
import type { Snapshot } from './types/market';

export type SnapshotRetry = ReturnType<typeof createSnapshotRetry>;
let ids = 0;

/** needed：這一列還在畫面上、還沒有快照；ask：送出一批（回來時一樣呼叫 answered） */
export function createSnapshotRetry(needed: (contract: ContractInfo) => boolean, ask: (contracts: ContractInfo[]) => void) {
    const key = `snapshots|${++ids}`;
    const missing = new Map<ContractInfo, number>();
    let cancel: (() => void) | undefined;
    let on = false;
    const send = (count: boolean) => {
        cancel = undefined;
        const batch: ContractInfo[] = [];
        for (const [contract, tries] of missing) {
            if (!needed(contract)) missing.delete(contract);
            else if (tries < RETRY_DELAYS_MS.length) {
                if (count) missing.set(contract, tries + 1);
                batch.push(contract);
            }
        }
        if (batch.length) ask(batch);
    };
    const arm = () => {
        const left = [...missing.values()].filter(tries => tries < RETRY_DELAYS_MS.length);
        if (cancel || !left.length) return;
        cancel = scheduleRetry(key, Math.min(...left), () => send(true), () => { cancel = onQuotaReset(() => send(false)); });
    };
    return {
        start() { on = true; },
        answered(asked: readonly ContractInfo[], rows: readonly Pick<Snapshot, 'code'>[]) {
            if (!on) return; // 面板關閉後才回來的
            const codes = new Set(rows.map(row => row.code));
            for (const contract of asked) {
                if (codes.has(contract.code) || (contract.target_code && codes.has(contract.target_code))) missing.delete(contract);
                else if (!missing.has(contract)) missing.set(contract, 0);
            }
            if (!missing.size) { cancel?.(); cancel = undefined; }
            arm();
        },
        stop() { on = false; cancel?.(); cancel = undefined; missing.clear(); },
    };
}
