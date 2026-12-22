// src/lib/grid-own-orders.ts — 哪些委託是哪個鋪單面板送的（#204）。
//
// 每個面板（workspace block id）記下自己送出的委託，存在 localStorage（依帳戶分組），
// 重新整理與其他視窗都看得到。不能靠 custom_field：正式環境的期貨、選擇權在委託列表與
// 回報都不帶回這個欄位（股票與模擬環境會），更新一次就認不出來。
//
// 委託 id 在同一個伺服器程序內不變；伺服器重新啟動後可能換 id，舊 id 也可能是別筆委託。
// 所以有序號（seqno）或委託書號（ordno）時以它們為準，對不上或對到不只一筆就當作找不到。

import { knownServerInfo } from './server-info-store';
import { sessionStart } from './limit-state';
import { hasBookNo } from './shared-order';
import type { Account } from './types/portfolio';
import type { Trade } from './types/order';

const OWNERS_KEY = 'sj-pro-grid-owners';
const OWNERS_TTL_MS = 3 * 24 * 3600 * 1000;
const OWNERS_MAX = 2000;
interface OwnerEntry {
    owner: string;
    at: number;
    // 以下舊版沒有記
    seqno?: string;
    ordno?: string;
    action?: string;
    code?: string; // 送出時面板的商品
    sim?: boolean;
}
type OwnerStore = Record<string, Record<string, OwnerEntry>>; // account key → order id → entry
export type OwnedOrder = OwnerEntry & { id: string };
type AccountRef = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;

const accountKeyOf = (a: AccountRef | undefined | null) => a ? `${a.account_type}:${a.broker_id}:${a.account_id}` : '';
const accountOf = (t: Trade) => (t as Trade & { account?: Account }).account ?? t.order.account;

/** 存不進 localStorage（額度滿、私密模式）時，至少這個視窗記得 */
let unsaved: OwnerStore = {};

function readOwners(): OwnerStore {
    let stored: OwnerStore = {};
    try {
        const raw = JSON.parse(globalThis.localStorage?.getItem(OWNERS_KEY) ?? '{}') as unknown;
        if (raw && typeof raw === 'object') stored = raw as OwnerStore;
    } catch { /* unreadable: only what this window remembers */ }
    const out = { ...stored };
    for (const [key, entries] of Object.entries(unsaved)) out[key] = { ...entries, ...stored[key] };
    return out;
}

function writeEntry(key: string, id: string, entry: OwnerEntry): void {
    try {
        const store = readOwners();
        const now = Date.now();
        const kept = Object.entries({ ...(store[key] ?? {}), [id]: entry })
            .filter(([, e]) => e && now - Number(e.at) < OWNERS_TTL_MS)
            .sort((a, b) => Number(b[1].at) - Number(a[1].at))
            .slice(0, OWNERS_MAX);
        if (!globalThis.localStorage) throw new Error('no storage');
        globalThis.localStorage.setItem(OWNERS_KEY, JSON.stringify({ ...store, [key]: Object.fromEntries(kept) }));
        if (unsaved[key]?.[id]) delete unsaved[key][id];
    } catch {
        unsaved = { ...unsaved, [key]: { ...unsaved[key], [id]: entry } };
    }
}

export function recordGridOwner(account: AccountRef, orderId: string, owner: string,
    order?: { code: string; action: string; seqno?: string; ordno?: string }): void {
    const sim = knownServerInfo()?.simulation;
    writeEntry(accountKeyOf(account), orderId, { owner, at: Date.now(), ...order, ...(typeof sim === 'boolean' ? { sim } : {}) });
}

/** Owner (panel id) recorded for an order id, or undefined when no panel claims it. */
export function gridOwnerOf(account: AccountRef | undefined | null, orderId: string): string | undefined {
    const e = readOwners()[accountKeyOf(account)]?.[orderId];
    return e && typeof e.owner === 'string' ? e.owner : undefined;
}

/** 兩邊都有才比；任一邊沒有（空白、全 0）是 undefined */
const agree = (a: string | undefined, b: string | undefined) => hasBookNo(a) && hasBookNo(b) ? a === b : undefined;

function isOrderOf(e: OwnedOrder, t: Trade): boolean {
    if (e.action && t.order.action !== e.action) return false;
    const seqno = agree(e.seqno, t.order.seqno), ordno = agree(e.ordno, t.order.ordno);
    // 同一個 id：改價後序號可能換掉，書號還在就算；兩個都對不上就是別筆
    if (t.order.id === e.id) return seqno === true || ordno === true || (seqno === undefined && ordno === undefined);
    return (seqno === true && ordno !== false) || (ordno === true && seqno !== false);
}

/** 委託列裡每一筆屬於哪個面板；`missing` 是記錄了卻找不到（或分不出是哪一筆）的 */
export function matchGridOrders(trades: readonly Trade[]): { owned: Map<Trade, OwnedOrder>; missing: (account: AccountRef, owner: string, code: string) => OwnedOrder[] } {
    const store = readOwners();
    const sim = knownServerInfo()?.simulation;
    const owned = new Map<Trade, OwnedOrder>();
    const lost = new Map<string, OwnedOrder[]>();
    const rows = new Map<string, Trade[]>(); // account + number → rows
    const add = (key: string, t: Trade) => { const at = rows.get(key); if (at) at.push(t); else rows.set(key, [t]); };
    for (const t of trades) {
        const key = accountKeyOf(accountOf(t));
        if (!store[key]) continue;
        add(`${key}|i${t.order.id}`, t);
        if (hasBookNo(t.order.seqno)) add(`${key}|s${t.order.seqno}`, t);
        if (hasBookNo(t.order.ordno)) add(`${key}|o${t.order.ordno}`, t);
    }
    for (const [key, entries] of Object.entries(store)) {
        const none: OwnedOrder[] = [];
        for (const [id, entry] of Object.entries(entries ?? {})) {
            if (!entry || typeof entry.owner !== 'string') continue;
            // 模擬與正式的委託互不相干
            if (entry.sim !== undefined && sim !== undefined && entry.sim !== sim) continue;
            const e = { ...entry, id };
            const found = new Set([`i${id}`, `s${e.seqno}`, `o${e.ordno}`]
                .flatMap(k => rows.get(`${key}|${k}`) ?? []).filter(t => isOrderOf(e, t)));
            const [row] = found;
            if (row && found.size === 1 && !owned.has(row)) owned.set(row, e);
            else none.push(e);
        }
        lost.set(key, none);
    }
    // 委託列表只有這個時段的委託；更早的不在列表上是正常的
    const since = sessionStart();
    return { owned, missing: (account, owner, code) =>
        (lost.get(accountKeyOf(account)) ?? []).filter(e => e.owner === owner && e.code === code && e.at >= since) };
}

/** 送單的回應多半還沒有書號：列表有了就補記，序號之後換掉仍認得 */
export function noteGridOrderNumbers(owned: ReadonlyMap<Trade, OwnedOrder>): void {
    for (const [t, e] of owned) {
        if (e.code && !hasBookNo(e.ordno) && hasBookNo(t.order.ordno)) {
            const { id, ...entry } = e;
            writeEntry(accountKeyOf(accountOf(t)), id, { ...entry, ordno: t.order.ordno });
        }
    }
}
