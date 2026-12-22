// src/lib/side-price.ts — 判斷「價位在現價的哪一邊」用的現價：圖表停損停利／警示、進場附停損停利的觸價（#677）
import { matchesSnapshot } from './display-book';
import { lastOpen } from './limit-state';
import { getMarketSnapshot, pendingMarketSnapshot } from './market-snapshot-store';
import { beforeOpen, sessionOpened, sessionPrices } from './session-price';
import { fetchSnapshots } from './shioaji';
import { isTrialFrame } from './trial-frame';
import type { ContractBase } from './types/contract';
import type { Snapshot } from './types/market';

type Quote = Parameters<typeof sessionPrices>[0];
type SideContract = ContractBase & Parameters<typeof lastOpen>[0];
/** noTrade：已經開盤，還沒有這個時段的成交。unread：快照查不到，不知道有沒有成交 */
export type SidePrice = number | 'noTrade' | 'unread';

export const SNAPSHOT_WAIT_MS = 3000;
/** 手上的快照不是這個時段的就重查一次；查不到（read false）就給手上的 */
async function freshSnapshot(contract: ContractBase, opened: number): Promise<{ snapshot: Snapshot | undefined; read: boolean }> {
    const held = getMarketSnapshot(contract);
    if (held && !beforeOpen({ date: held.datetime }, opened)) return { snapshot: held, read: true };
    try {
        const rows = await Promise.race([pendingMarketSnapshot(contract) ?? fetchSnapshots([contract]),
            new Promise<Snapshot[]>(r => setTimeout(() => r([]), SNAPSHOT_WAIT_MS))]);
        const row = rows.find(s => matchesSnapshot(s, contract.code, contract.target_code));
        return { snapshot: row ?? held, read: !!row };
    } catch {
        return { snapshot: held, read: false };
    }
}

/** 整股、期貨選擇權：這個時段的即時價優先，沒有才查快照；沒有開盤的跡象（含國定假日）用
 * 最近一個時段的價；試撮中還沒有成交時用試撮價（和原來一樣）。 */
export async function sidePrice(contract: SideContract, quote: () => Quote): Promise<SidePrice> {
    const opened = lastOpen(contract);
    const tick = quote()?.tick;
    const { snapshot, read } = tick && !beforeOpen(tick, opened) ? { snapshot: undefined, read: true } : await freshSnapshot(contract, opened);
    const q = quote();
    const { last, traded } = sessionPrices(q, snapshot, opened);
    return traded ?? (isTrialFrame(q?.tick) ? last : null) ?? (read ? 'noTrade' : 'unread');
}

/** 盤中零股只看零股成交。手上的是上一個時段的，就用整股行情確認今天有沒有開盤：開了就不能用 */
export async function sideOddPrice(contract: SideContract, odd: () => Quote, round: () => Quote): Promise<SidePrice> {
    const opened = lastOpen(contract);
    const now = () => sessionPrices(odd(), undefined, opened).traded ?? 'noTrade';
    const old = () => { const t = odd()?.tick; return !!t && beforeOpen(t, opened); };
    if (!old() || now() === 'noTrade') return now();
    if (sessionOpened(round(), undefined, opened)) return 'noTrade';
    const { snapshot } = await freshSnapshot(contract, opened);
    return old() && sessionOpened(round(), snapshot, opened) ? 'noTrade' : now();
}
