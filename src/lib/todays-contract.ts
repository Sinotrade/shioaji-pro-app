// src/lib/todays-contract.ts — the App's copy of a stock may be yesterday's
// (the computer slept through the day's update): its price limits, and whether
// it is matched by periodic call auction, may have changed overnight. Read
// again right before an order that depends on them.

import { taipeiParts } from './conditional/session';
import { isWarrantContract } from './contract-market';
import { primeContract } from './contracts-cache';
import { matchIntervalMin } from './no-limit';
import { waitPunishList } from './punish-list';
import { fetchWarrants, resolveContract } from './shioaji';
import type { ContractBase, ContractInfo } from './types/contract';

/** An exit does not wait longer for it: then the copy is used. */
export const CONTRACT_WAIT_MS = 1000;

export function isTodays(date: string): boolean {
    const p = taipeiParts(Date.now());
    return date.replaceAll('/', '-') === `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** Reads by code. One order asks more than once (the engine, then the order
 * helper): it waits once, and a read that did not help is not repeated at
 * once. An answer after the wait still updates the App's copy. */
const reads = new Map<string, { at: number; until: number; read: Promise<ContractInfo | null> }>();
const RETRY_MS = 5000;

function readContract(code: string, lookup: () => Promise<ContractInfo | undefined> = () => resolveContract(code, 'STK')): { until: number; read: Promise<ContractInfo | null> } {
    const now = Date.now();
    const known = reads.get(code);
    // (a clock set back does not keep an old read)
    if (known && now >= known.at && now < known.at + RETRY_MS) return known;
    const read = Promise.resolve().then(lookup).then(fresh => {
        if (!fresh || fresh.code !== code || !fresh.update_date) return null;
        try { primeContract(fresh); } catch { /* the copy in the App stays as it is */ }
        return fresh;
    }).catch(() => null);
    const entry = { at: now, until: now + CONTRACT_WAIT_MS, read };
    reads.set(code, entry);
    return entry;
}

export async function todaysContract<T extends ContractBase>(contract: T): Promise<T> {
    if (contract.region !== 'US' && isWarrantContract(contract)) return todaysWarrant(contract);
    const date = (contract as Partial<ContractInfo>).update_date;
    if (contract.security_type !== 'STK' || contract.region === 'US' || !date || isTodays(date)) return contract;
    return freshOr(contract, readContract(contract.code));
}

/** A warrant: whether it is matched by periodic call auction is in today's
 * list of 處置, not in its contract. Only then its limits are needed, and only
 * the list of its underlying states them. */
async function todaysWarrant<T extends ContractBase>(contract: T): Promise<T> {
    await waitPunishList(CONTRACT_WAIT_MS);
    const { limit_up, update_date: date, underlying_code: underlying } = contract as Partial<ContractInfo>;
    if (matchIntervalMin(contract) === null || (date && isTodays(date) && Number(limit_up) > 0)) return contract;
    // limits of another day are not used: without any it is priced by its quotes
    const unlimited = Number(limit_up) > 0 ? { ...contract, limit_up: 0, limit_down: 0 } : contract;
    if (!underlying) return unlimited;
    return freshOr(unlimited, readContract(contract.code,
        () => fetchWarrants(underlying, { code: contract.code }).then(rows => rows.find(w => w.code === contract.code))));
}

async function freshOr<T extends ContractBase>(contract: T, { until, read }: ReturnType<typeof readContract>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fresh = await Promise.race([
        read,
        new Promise<null>(done => { timer = setTimeout(() => done(null), Math.max(0, until - Date.now())); }),
    ]).finally(() => clearTimeout(timer));
    return fresh ? { ...contract, ...fresh } : contract;
}
