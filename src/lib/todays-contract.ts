// src/lib/todays-contract.ts — the App's copy of a stock may be yesterday's
// (the computer slept through the day's update): its price limits, and whether
// it is matched by periodic call auction, may have changed overnight. Read
// again right before an order that depends on them.

import { taipeiParts } from './conditional/session';
import { primeContract } from './contracts-cache';
import { resolveContract } from './shioaji';
import type { ContractBase, ContractInfo } from './types/contract';

/** An exit does not wait longer for it: then the copy is used. */
export const CONTRACT_WAIT_MS = 1000;

export function isTodays(date: string): boolean {
    const p = taipeiParts(Date.now());
    return date.replaceAll('/', '-') === `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

export async function todaysContract<T extends ContractBase>(contract: T): Promise<T> {
    const date = (contract as Partial<ContractInfo>).update_date;
    if (contract.security_type !== 'STK' || contract.region === 'US' || !date || isTodays(date)) return contract;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const fresh = await Promise.race([
            resolveContract(contract.code, 'STK'),
            new Promise<null>(done => { timer = setTimeout(() => done(null), CONTRACT_WAIT_MS); }),
        ]);
        if (!fresh || fresh.code !== contract.code || !fresh.update_date) return contract;
        try { primeContract(fresh); } catch { /* the copy in the App stays as it is */ }
        return { ...contract, ...fresh };
    } catch {
        return contract;
    } finally {
        clearTimeout(timer);
    }
}
