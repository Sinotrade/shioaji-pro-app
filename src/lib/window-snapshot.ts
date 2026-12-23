// src/lib/window-snapshot.ts — 手上的快照比圖上的時段還舊（App 從前一天開著）時，補查一次（#707）。
// 走勢牆一次會有很多格，合併成一個請求；同一個商品同一個時段只查一次，查詢失敗才能再查。

import { marketTime } from './display-book';
import { getMarketSnapshot } from './market-snapshot-store';
import { getApiBase } from './runtime';
import { fetchSnapshots } from './shioaji';
import type { ContractBase } from './types/contract';

const MERGE_MS = 50;
const asked = new Set<string>();
let queue = new Map<string, ContractBase>();

/** start：時段開始（台北牆鐘秒數）。結果進共用的快照 store，畫面自己會更新 */
export function requestWindowSnapshot(contract: ContractBase, start: number): void {
    const from = start * 1000 - 8 * 3600_000;
    const held = getMarketSnapshot(contract);
    // 沒有的由 useSnapshotBaseline 查；時段還沒開始，或已經有這個時段以後的，再查也沒用
    if (!held || marketTime(held.datetime) >= from || Date.now() < from) return;
    const key = [getApiBase(), contract.security_type, contract.exchange, contract.target_code || contract.code, start].join('|');
    if (asked.has(key)) return;
    asked.add(key);
    if (queue.size === 0) {
        setTimeout(() => {
            const batch = queue;
            queue = new Map();
            fetchSnapshots([...batch.values()]).catch(() => batch.forEach((_, k) => asked.delete(k)));
        }, MERGE_MS);
    }
    queue.set(key, contract);
}
