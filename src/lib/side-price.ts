// src/lib/side-price.ts — 判斷「價位在現價的哪一邊」用的現價：圖表停損停利／警示、進場附停損停利的觸價（#677）
import { matchesSnapshot } from './display-book';
import { lastOpen } from './limit-state';
import { getMarketSnapshot, pendingMarketSnapshot } from './market-snapshot-store';
import { beforeOpen, sessionPrices } from './session-price';
import { fetchSnapshots } from './shioaji';
import { isTrialFrame } from './trial-frame';
import type { ContractBase } from './types/contract';
import type { Snapshot } from './types/market';

type Quote = Parameters<typeof sessionPrices>[0];

export const SNAPSHOT_WAIT_MS = 3000;
/** 手上的快照不是這個時段的就重查一次；查不到就用手上的 */
async function freshSnapshot(contract: ContractBase, opened: number): Promise<Snapshot | undefined> {
    const held = getMarketSnapshot(contract);
    if (held && !beforeOpen({ date: held.datetime }, opened)) return held;
    try {
        const rows = await Promise.race([pendingMarketSnapshot(contract) ?? fetchSnapshots([contract]),
            new Promise<Snapshot[]>(r => setTimeout(() => r([]), SNAPSHOT_WAIT_MS))]);
        return rows.find(s => matchesSnapshot(s, contract.code, contract.target_code)) ?? held;
    } catch {
        return held;
    }
}

/** null：已經開盤，但還沒有這個時段的成交。這個時段的即時價優先，沒有才查快照；
 * 還沒開盤（含國定假日）用最近一個時段的價；試撮中還沒有成交時用試撮價（和原來一樣）。 */
export async function sidePrice(contract: ContractBase & Parameters<typeof lastOpen>[0], quote: () => Quote): Promise<number | null> {
    const opened = lastOpen(contract);
    const tick = quote()?.tick;
    const snapshot = tick && !beforeOpen(tick, opened) ? undefined : await freshSnapshot(contract, opened);
    const q = quote();
    const { last, traded } = sessionPrices(q, snapshot, opened);
    return traded ?? (isTrialFrame(q?.tick) ? last : null);
}
