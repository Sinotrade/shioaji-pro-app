import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { contractLinkKey, isUsKey } from '../lib/contract-key';
import { ensureContract, primeContract } from '../lib/contracts-cache';
import { isExpiredMember } from '../lib/watchlist-expired';
import type { ContractInfo } from '../lib/types/contract';
import type { WatchItem } from './use-watchlist';

// Only a membership change needs a lookup. Keep existing WatchItems (including
// their snapshots) mounted while new contracts resolve, in the source order.
export function useHoldingsItems(keys: string[] | undefined, items: WatchItem[],
    setItems: Dispatch<SetStateAction<WatchItem[]>>, attachSnapshots: (contracts: ContractInfo[]) => void) {
    const signature = keys && JSON.stringify(keys);
    const [failure, setFailure] = useState<string>();
    const [attempt, setAttempt] = useState(0);
    const visible = useMemo(() => {
        if (!signature) return items;
        // 指數不會是持倉：同代碼的指數列（連動 key 相同）不能當成庫存
        const byKey = new Map(items.filter(item => item.contract.security_type !== 'IND').map(item => [contractLinkKey(item.contract), item]));
        return (JSON.parse(signature) as string[]).flatMap(key => byKey.get(key) ?? []);
    }, [items, signature]);

    // Batch the additions of each render. A slow lookup for another member
    // must not delay snapshots or lose them when that member disappears.
    const shown = useRef(new Set<string>());
    // generation: leaving the list drops a contract refresh still in flight.
    const latest = useRef({ visible, generation: 0 });
    useEffect(() => {
        if (!signature) { shown.current.clear(); latest.current.generation++; return; }
        const fresh = visible.filter(i => !shown.current.has(contractLinkKey(i.contract)));
        shown.current = new Set(visible.map(i => contractLinkKey(i.contract)));
        if (fresh.length) attachSnapshots(fresh.map(i => i.contract));
    }, [signature, visible, attachSnapshots]);

    useEffect(() => {
        setFailure(undefined);
        if (!keys) return;
        let current = true;
        const wanted = new Set(keys);
        const retained = new Set(visible.map(item => contractLinkKey(item.contract)));
        const missing = keys.filter(key => !retained.has(key));
        const held = (i: WatchItem) => i.contract.security_type !== 'IND' && wanted.has(contractLinkKey(i.contract));
        setItems(prev => prev.every(held) ? prev : prev.filter(held));
        if (!missing.length) return;
        const pending = missing.map(async key => {
            const found = await ensureContract(key);
            const swapped = found.security_type === 'IND' && !isUsKey(key);
            const contract = swapped ? await ensureContract(key, 'STK') : found;
            if (contractLinkKey(contract) !== key || contract.security_type === 'IND') throw new Error('庫存商品代碼不符');
            // 連動與報價訂閱依代碼查快取：指數留在快取會讓點選與訂閱變成指數
            if (swapped && current) primeContract(contract);
            if (current) setItems(prev => prev.some(i => contractLinkKey(i.contract) === key) ? prev : [...prev, { contract }]);
            return contract;
        });
        void Promise.allSettled(pending).then(results => {
            if (!current) return;
            if (results.some(r => r.status === 'rejected')) setFailure(signature);
        });
        return () => { current = false; };
        // Snapshot/tick changes must not restart in-flight contract resolution.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature, attempt]);
    // 合約資料換日更新：庫存沒有伺服器清單可以重讀，直接重查畫面上的商品。查不到就留著原本的列。
    latest.current.visible = visible;
    const refresh = async (read: (contract: ContractInfo) => Promise<ContractInfo>) => {
        const generation = ++latest.current.generation;
        const results = await Promise.allSettled(latest.current.visible.map(i => read(i.contract)));
        if (generation !== latest.current.generation) return;
        const fresh = new Map(results.flatMap(r => r.status === 'fulfilled' && !isExpiredMember(r.value)
            ? [[contractLinkKey(r.value), r.value] as const] : []));
        if (!fresh.size) return;
        fresh.forEach(contract => primeContract(contract));
        setItems(prev => prev.map(i => {
            const contract = fresh.get(contractLinkKey(i.contract));
            return contract ? { ...i, contract, snapshot: contract.reference === i.contract.reference ? i.snapshot : undefined } : i;
        }));
        attachSnapshots([...fresh.values()]);
    };
    const error = !!signature && failure === signature;
    return { visible, error, loading: !!keys && !error && visible.length < keys.length, refresh, retry: () => setAttempt(n => n + 1) };
}
