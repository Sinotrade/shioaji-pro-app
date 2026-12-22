import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { hasMarketLevel } from '../lib/contract-market';
import { useContract } from '../lib/contracts-cache';
import { displayBook, marketTime, matchesSnapshot } from '../lib/display-book';
import { getMarketSnapshot, pendingMarketSnapshot, subscribeMarketSnapshots } from '../lib/market-snapshot-store';
import { fetchSnapshots } from '../lib/shioaji';
import type { ContractBase } from '../lib/types/contract';
import type { Snapshot } from '../lib/types/market';
import { useQuery } from './use-query';
import { useQuote } from './use-stream';
import { useUsSnapshot } from './use-us-snapshot';
import { usSnapshotToTw } from '../lib/us/us-adapter';

const NO_CONTRACT = { code: '', exchange: '' } as unknown as ContractBase;

/**
 * 報價板／五檔的快照墊底。美股（region US）改抓美股快照（SDK 1.8.0b1，
 * fetchSnapshots 不收美股）並轉成台股 Snapshot 形狀，code 是 US:CODE。
 * since：只要這個時刻之後的台股快照；存著的比較舊就重查一次（每個 since 一次）。
 */
export function useSnapshotBaseline(code: string, supplied?: Snapshot, suppliedContract?: ContractBase, since?: number) {
    const cachedContract = useContract(code);
    const contract = suppliedContract ?? cachedContract;
    const isUs = contract?.region === 'US';
    const usSnap = useUsSnapshot(contract ?? NO_CONTRACT, isUs);
    const usBaseline = useMemo(() => (usSnap ? usSnapshotToTw(usSnap) : undefined), [usSnap]);
    const cached = useSyncExternalStore(subscribeMarketSnapshots, () => contract ? getMarketSnapshot(contract) : undefined);
    const suppliedSnapshot = matchesSnapshot(supplied, code, contract?.target_code) ? supplied : undefined;
    // Parent watchlist snapshots may carry a newer Tick timestamp while their
    // L1 still comes from an older BidAsk. Compare depth against raw HTTP time.
    const recent = (s: Snapshot | undefined) => s && (since === undefined || marketTime(s.datetime) >= since) ? s : undefined;
    const latest = cached ?? suppliedSnapshot;
    const snapshot = recent(latest);
    const key = JSON.stringify([contract?.security_type, contract?.exchange, contract?.target_code || code, ...(since === undefined ? [] : [since])]);
    const query = useQuery(useCallback(async () => {
        if (!contract) return [];
        // Another panel/watchlist batch may have filled the store since render.
        const existing = recent(getMarketSnapshot(contract));
        return existing ? [existing] : pendingMarketSnapshot(contract) ?? fetchSnapshots([contract]);
    }, [key, contract]), `display-snapshot:${key}`, !!contract && !snapshot && !isUs);
    const baseline = isUs ? usBaseline : snapshot ?? recent(query.data?.find(s => matchesSnapshot(s, code, contract?.target_code)));
    return { snapshot: baseline, contract, latest };
}

/** since：見 useSnapshotBaseline。latest：手上最近的快照，不管 since（可能是上一個時段的） */
export function useDisplayBook(code: string, supplied?: Snapshot, suppliedContract?: ContractBase, since?: number) {
    const quote = useQuote(code);
    const { snapshot: baseline, contract, latest } = useSnapshotBaseline(code, supplied, suppliedContract, since);
    const allowSigned = !!(contract && 'combo' in contract && contract.combo);
    // 市價檔只有上市櫃整股股票：權證、興櫃、期權、美股、組合商品價格 0 的檔位不算市價
    const marketLevels = hasMarketLevel(contract);
    const book = useMemo(() => displayBook(code, baseline, quote?.bidask, contract?.target_code, allowSigned, marketLevels), [code, baseline, quote?.bidask, contract?.target_code, allowSigned, marketLevels]);
    return { quote, snapshot: baseline, latest, book };
}

/** 盤中零股的五檔（量以股計）：另一個撮合市場，沒有零股行情就是空的，不用整股或快照墊底；
 * 零股不收市價單，價格 0 的檔位不算市價量。code 是 null 時不訂閱 */
export function useOddLotBook(code: string | null, targetCode?: string | null) {
    const quote = useQuote(code, { oddLot: true });
    return useMemo(() => (code ? displayBook(code, undefined, quote?.bidask, targetCode) : undefined), [code, targetCode, quote?.bidask]);
}
