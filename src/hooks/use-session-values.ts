import { useEffect, useReducer } from 'react';
import { lastOpen, nextOpen, nextSessionValuesChange, sessionLimits, sessionReference, sessionValuesKnown } from '../lib/limit-state';
import type { ContractInfo } from '../lib/types/contract';

/** 這個時段的漲跌停（不知道是 0）與參考價（不知道是 null）；選擇權在 15:00、07:45 自動重算，不必等報價（#659） */
export function useSessionValues(contract: Pick<ContractInfo, 'security_type' | 'update_date' | 'limit_up' | 'limit_down' | 'reference'>) {
    const [tick, rerender] = useReducer((n: number) => n + 1, 0);
    const { security_type: type } = contract;
    useEffect(() => {
        const at = nextSessionValuesChange({ security_type: type });
        if (at === null) return;
        const timer = setTimeout(rerender, Math.max(1, at - Date.now()));
        return () => clearTimeout(timer);
    }, [type, tick]);
    const now = Date.now();
    return { known: sessionValuesKnown(contract, now), ...sessionLimits(contract, now), reference: sessionReference(contract, now) };
}

/** 這個商品最近一次開盤；開盤時自動重算，不必等報價 */
export function useLastOpen(type: ContractInfo['security_type'], stockFuture: boolean): number {
    const [tick, rerender] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        const timer = setTimeout(rerender, Math.max(1, nextOpen(type, stockFuture) - Date.now()));
        return () => clearTimeout(timer);
    }, [type, stockFuture, tick]);
    return lastOpen(type, stockFuture);
}
