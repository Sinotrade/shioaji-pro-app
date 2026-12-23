// src/lib/close-doubt.ts — products whose last 平倉 has no known result after
// orders and positions were read again: their row and the 閃電 panel offer
// 「我已核對，重新平倉」. Written by lib/conditional/exit-intent.

import { useSyncExternalStore } from 'react';
import type { Account } from './types/portfolio';

export const RECLOSE_LABEL = '我已核對，重新平倉';

export const closeDoubtKey = (a: Pick<Account, 'account_type' | 'broker_id' | 'account_id'>, code: string, action: 'Buy' | 'Sell') =>
    `${a.account_type}|${a.broker_id}|${a.account_id}|${code}|${action}`;

let doubts: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
export function setCloseDoubts(next: ReadonlySet<string>) {
    if (next.size === doubts.size && [...next].every(k => doubts.has(k))) return;
    doubts = next;
    listeners.forEach(l => l());
}
const read = () => doubts;
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useCloseDoubts = (): ReadonlySet<string> => useSyncExternalStore(subscribe, read, read);
