// src/lib/stock-order-conditions.ts — 本 App 送出的股票委託的信用條件與
// 現股當沖先賣旗標（PR #400 review）。
//
// 委託回報（StockOrderEvent）只帶 order_cond，不帶 daytrade_short；sw relay
// 的 place_order／update_status 回應也不回填 daytrade_short（rshioaji
// types.rs：「None for every server-sourced Trade」）。所以「這筆賣出是不是
// 現沖先賣」只能從送單當下的請求得知：送單成功後在這裡記下，委託合計
// （lib/flash-order-totals）用它判斷先賣與回補。
// 不是本 App 送的委託（其他下單軟體、別台電腦）查不到 → 呼叫端視為「條件未知」，
// 不猜成現股。
//
// 識別：帳戶＋委託 id 或委託書號 ordno。seqno 在 VPN 通道會重複（#561），不能
// 單獨認委託，只用來核對：seqno 或 ordno 兩邊都有而不同 → 不是同一筆（id 在
// sidecar 重啟後可能變或被重用），當成條件未知。
//
// 存在 localStorage，主視窗與彈出視窗共用：寫入前重讀並合併（不整包覆寫別的
// 視窗寫的紀錄），storage 事件時丟掉快取。只保留股票的今日（台北時間當日
// 00:00 起），讀與寫時都修剪，常駐視窗跨日也不會用到昨天的紀錄。
import { useSyncExternalStore } from 'react';
import { taipeiInstant, taipeiParts } from './conditional/session';
import type { Account } from './types/portfolio';

export interface StockOrderConditions {
    /** Cash／MarginTrading／ShortSelling／… */
    cond: string;
    daytradeShort: boolean;
}
interface Entry extends StockOrderConditions { at: number; id?: string; seqno?: string; ordno?: string }
type Entries = Record<string, Entry>;
type AccountRef = Pick<Account, 'broker_id' | 'account_id'> | undefined;
/** 委託識別：id 或 ordno 相同才是同一筆，seqno 只核對 */
export interface BrokerOrderRef { id?: string; seqno?: string; ordno?: string }

const KEY = 'sj-pro-stock-order-conds';
const prefixOf = (account: AccountRef) => `${account?.broker_id ?? ''}:${account?.account_id ?? ''}:`;

/** 股票的今日起點（台北時間當日 00:00，epoch 秒） */
export function stockDayStart(nowMs = Date.now()): number {
    const p = taipeiParts(nowMs);
    return taipeiInstant(p.y, p.mo, p.d, 0, 0) / 1000;
}

let cache: Entries | null = null;
let version = 0;
const listeners = new Set<() => void>();

function valid(v: unknown): v is Entry {
    const e = v as Partial<Entry> | null;
    return !!e && typeof e.cond === 'string' && typeof e.daytradeShort === 'boolean' && typeof e.at === 'number'
        && [e.id, e.seqno, e.ordno].every(x => x === undefined || typeof x === 'string');
}

const refOf = ({ id, seqno, ordno }: BrokerOrderRef): BrokerOrderRef => ({ ...(id ? { id } : {}), ...(seqno ? { seqno } : {}), ...(ordno ? { ordno } : {}) });

/** 只留今日、格式正確的紀錄 */
function prune(raw: unknown, since: number): Entries {
    const out: Entries = {};
    if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            if (valid(v) && v.at >= since) out[k] = { cond: v.cond, daytradeShort: v.daytradeShort, at: v.at, ...refOf(v) };
        }
    }
    return out;
}

function readStorage(since: number): Entries | null {
    try {
        const text = globalThis.localStorage?.getItem(KEY);
        return prune(text ? JSON.parse(text) : null, since);
    } catch {
        return null; // unreadable / unavailable: callers keep what this window has
    }
}

function current(since: number): Entries {
    cache = prune(cache ?? readStorage(since) ?? {}, since);
    return cache;
}

function changed() {
    version++;
    listeners.forEach(l => l());
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    // 另一個視窗寫入：丟掉快取，下次讀取時重讀
    window.addEventListener('storage', e => { if (e.key === KEY || e.key === null) { cache = null; changed(); } });
}

/** 送單成功時記下這筆股票委託的條件。只是顯示用，失敗不影響送單。id 與 ordno 都沒有就不記。 */
export function noteStockOrderConditions(account: Account | undefined, ref: BrokerOrderRef, order: { order_cond?: string; daytrade_short?: boolean }, nowMs = Date.now()) {
    if (!ref.id && !ref.ordno) return;
    const since = stockDayStart(nowMs);
    const entry: Entry = { cond: order.order_cond ?? 'Cash', daytradeShort: order.daytrade_short === true, at: nowMs / 1000, ...refOf(ref) };
    const key = prefixOf(account) + (ref.id || ref.ordno);
    // merge-on-write：以 storage 現況（其他視窗剛寫的）為底，加上這個視窗的與這一筆
    const stored = readStorage(since);
    cache = { ...current(since), ...(stored ?? {}), [key]: entry };
    try { globalThis.localStorage?.setItem(KEY, JSON.stringify(cache)); } catch { /* storage full or unavailable: this window still has it in memory */ }
    changed();
}

/** 本 App 送出時記下的條件；查不到、不是今日、或 seqno／ordno 對不上＝undefined（條件未知） */
export function stockOrderConditions(account: AccountRef, ref: BrokerOrderRef, nowMs = Date.now()): StockOrderConditions | undefined {
    const prefix = prefixOf(account);
    const differ = (a?: string, b?: string) => !!a && !!b && a !== b;
    const same = (a?: string, b?: string) => !!a && a === b;
    const found = Object.entries(current(stockDayStart(nowMs))).filter(([k, e]) => k.startsWith(prefix)
        && (same(e.id, ref.id) || same(e.ordno, ref.ordno)) && !differ(e.ordno, ref.ordno) && !differ(e.seqno, ref.seqno));
    const e = found[0]?.[1];
    // 兩筆都對得上而條件不同：不猜
    if (!e || found.some(([, o]) => o.cond !== e.cond || o.daytradeShort !== e.daytradeShort)) return undefined;
    return { cond: e.cond, daytradeShort: e.daytradeShort };
}

/** 有新紀錄時讓畫面重算 */
export function useStockOrderConditionsVersion(): number {
    return useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, () => version);
}

/** tests only: forget this window's memory (as if another window had written) */
export function resetStockOrderConditionsForTest() {
    cache = null;
    changed();
}

// Stock place_order requests whose response (and so the flags above) has not
// arrived yet, per account. A cash sell fill reported before its response may
// still turn out to be a 當沖先賣; only while such a request is pending does
// trading-state keep waiting instead of adopting the broker snapshot (QA 12/03:
// a fill no window waits for stayed 待對帳). Shared with the other windows
// through localStorage (a popout's request is answered there, and the flags
// reach the main window afterwards); an entry left by a closed or crashed
// window expires after REQUEST_TTL_MS.
// One storage key per request: windows never read-modify-write a shared map,
// so concurrent requests cannot drop each other's marker.
const REQUEST_PREFIX = 'sj-pro-stock-order-request:';
export const REQUEST_TTL_MS = 60_000;
interface RequestEntry { account: string; at: number }
const ownRequests = new Map<string, RequestEntry>();
let requestSeq = 0;

/** Live entries other windows (and this one) stored; expired ones are removed. */
function storedRequests(nowMs: number): RequestEntry[] {
    const out: RequestEntry[] = [];
    try {
        const ls = globalThis.localStorage;
        if (!ls) return out;
        const keys: string[] = [];
        for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k?.startsWith(REQUEST_PREFIX)) keys.push(k); }
        for (const k of keys) {
            let e: Partial<RequestEntry> | null = null;
            try { e = JSON.parse(ls.getItem(k) ?? 'null') as Partial<RequestEntry> | null; } catch { /* malformed: dropped below */ }
            if (e && typeof e.account === 'string' && typeof e.at === 'number' && nowMs - e.at < REQUEST_TTL_MS) out.push({ account: e.account, at: e.at });
            else ls.removeItem(k);
        }
    } catch { /* unreadable / unavailable: this window still knows its own */ }
    return out;
}

/** A stock place_order request is about to be sent; call the returned
 * function once it settled (after its flags were noted). */
export function beginStockOrderRequest(account: AccountRef, nowMs = Date.now()): () => void {
    const id = `${nowMs}:${++requestSeq}:${Math.random().toString(36).slice(2)}`;
    const entry = { account: prefixOf(account), at: nowMs };
    ownRequests.set(id, entry);
    try { globalThis.localStorage?.setItem(REQUEST_PREFIX + id, JSON.stringify(entry)); } catch { /* storage full or unavailable */ }
    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        ownRequests.delete(id);
        try { globalThis.localStorage?.removeItem(REQUEST_PREFIX + id); } catch { /* unavailable: the entry expires */ }
    };
}

/** Some App window still waits for a stock place_order response of the account. */
export function stockOrderRequestPending(account: AccountRef, nowMs = Date.now()): boolean {
    const key = prefixOf(account);
    for (const e of ownRequests.values()) if (e.account === key) return true;
    return storedRequests(nowMs).some(e => e.account === key);
}
