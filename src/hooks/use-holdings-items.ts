import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { contractLinkKey } from '../lib/contract-key';
import { ensureContract } from '../lib/contracts-cache';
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
        const byKey = new Map(items.map(item => [contractLinkKey(item.contract), item]));
        return (JSON.parse(signature) as string[]).flatMap(key => byKey.get(key) ?? []);
    }, [items, signature]);

    // Batch the additions of each render. A slow lookup for another member
    // must not delay snapshots or lose them when that member disappears.
    const shown = useRef(new Set<string>());
    useEffect(() => {
        if (!signature) { shown.current.clear(); return; }
        const fresh = visible.filter(i => !shown.current.has(contractLinkKey(i.contract)));
        shown.current = new Set(visible.map(i => contractLinkKey(i.contract)));
        if (fresh.length) attachSnapshots(fresh.map(i => i.contract));
    }, [signature, visible, attachSnapshots]);

    useEffect(() => {
        setFailure(undefined);
        if (!keys) return;
        let current = true;
        const retained = new Set(visible.map(item => contractLinkKey(item.contract)));
        const missing = keys.filter(key => !retained.has(key));
        setItems(visible);
        if (!missing.length) return;
        const pending = missing.map(async key => {
            const contract = await ensureContract(key);
            if (contractLinkKey(contract) !== key) throw new Error('庫存商品代碼不符');
            if (current) setItems(prev => [...prev, { contract }]);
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
    const error = !!signature && failure === signature;
    return { visible, error, loading: !!keys && !error && visible.length < keys.length, retry: () => setAttempt(n => n + 1) };
}
