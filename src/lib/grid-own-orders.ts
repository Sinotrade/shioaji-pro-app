// src/lib/grid-own-orders.ts — 哪些委託是哪個鋪單面板送的（#204、#688）。
//
// 每個面板（workspace block id）記下自己送出的委託，存在 localStorage（依帳戶分組），
// 重新整理與其他視窗都看得到。不能靠 custom_field：正式環境的期貨、選擇權在委託列表與
// 回報都不帶回這個欄位（股票與模擬環境會），更新一次就認不出來。
//
// 以帳戶、交易日、商品、買賣方向加委託 id 與書號認單。id 與序號隔天會重複；序號同一天也
// 可能重複，不能單獨用；序號全是 0 的期貨單共用同一個 id，要書號也相同才算。
// 對不上、或對到不只一筆，就當作找不到。列表可能少列委託，找不到不代表委託不存在。

import { knownServerInfo } from './server-info-store';
import { sessionStart } from './limit-state';
import { getAliasFor } from './stream';
import { maySameContract, maySameSim, type Maybe, type Sure } from './grid-order-scope';
import { isOddLot } from './odd-lot';
import { mayBeWorking } from './order-refusal';
import { hasBookNo } from './shared-order';
import { taipeiParts } from './conditional/session';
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
    target?: string; // 連續月對應的實際合約
    sim?: boolean; // 送出時的環境；當時不知道就不記
    odd?: boolean;
    price?: number; // 送出時的價格
}
/** account key → order id（同一個 id 又用到時再加 `#n`）→ entry */
export type OwnerStore = Record<string, Record<string, OwnerEntry>>;
export type OwnedOrder = OwnerEntry & { key: string; id: string; unclear?: boolean };
type AccountRef = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;
type Product = { code: string; target_code?: string | null };

const accountKeyOf = (a: AccountRef | undefined | null) => a ? `${a.account_type}:${a.broker_id}:${a.account_id}` : '';
const accountOf = (t: Trade) => (t as Trade & { account?: Account }).account ?? t.order.account;

function readOwners(): OwnerStore {
    try {
        const raw = JSON.parse(globalThis.localStorage?.getItem(OWNERS_KEY) ?? '{}') as unknown;
        return raw && typeof raw === 'object' ? raw as OwnerStore : {};
    } catch {
        return {};
    }
}

function writeOwners(change: OwnerStore): void {
    try {
        const store = readOwners();
        const now = Date.now();
        for (const [key, entries] of Object.entries(change)) {
            store[key] = Object.fromEntries(Object.entries({ ...store[key], ...entries })
                .filter(([, e]) => e && now - Number(e.at) < OWNERS_TTL_MS)
                .sort((a, b) => Number(b[1].at) - Number(a[1].at))
                .slice(0, OWNERS_MAX));
        }
        globalThis.localStorage?.setItem(OWNERS_KEY, JSON.stringify(store));
    } catch { /* quota / private mode: the panel remembers its own (`sent`) */ }
}

/** `order.sim`：送出時的環境。回應可能在切換模擬／正式之後才到，不能用現在的；沒給才用現在的。
 * `sent`：面板自己也記一份，存不進去或被另一個視窗蓋掉時還在 */
export function recordGridOwner(account: AccountRef, orderId: string, owner: string,
    order?: { code: string; action: string; seqno?: string; ordno?: string; target?: string; odd?: boolean; sim?: boolean; price?: number }, sent?: OwnerStore): void {
    const sim = order && 'sim' in order ? order.sim : knownServerInfo()?.simulation;
    const accountKey = accountKeyOf(account);
    const entry: OwnerEntry = { owner, at: Date.now(), ...order, ...(typeof sim === 'boolean' ? { sim } : {}) };
    // 序號全是 0 或盤中重編時，不同委託的 id 會相同：各記一筆
    const known = { ...readOwners()[accountKey], ...sent?.[accountKey] };
    let key = orderId;
    for (let n = 1; known[key]; n += 1) key = `${orderId}#${n}`;
    writeOwners({ [accountKey]: { [key]: entry } });
    if (sent) sent[accountKey] = { ...sent[accountKey], [key]: entry };
}

/** Owner (panel id) recorded for an order id, or undefined when no panel claims it. */
export function gridOwnerOf(account: AccountRef | undefined | null, orderId: string): string | undefined {
    const e = readOwners()[accountKeyOf(account)]?.[orderId];
    return e && typeof e.owner === 'string' ? e.owner : undefined;
}

const zeros = (n: string | undefined) => !!n && !hasBookNo(n);
/** 兩邊都有才比；任一邊沒有（空白、全 0）是 undefined。成交來的書號是 5 碼加 3 碼尾碼 */
function agree(a: string | undefined, b: string | undefined): boolean | undefined {
    if (!a || !b || !hasBookNo(a) || !hasBookNo(b)) return undefined;
    return a === b || (a.length === 5 && b.length === 8 && b.startsWith(a)) || (a.length === 8 && b.length === 5 && a.startsWith(b));
}
/** 預約中的書號可能先填 id，不是真的書號 */
const bookNo = (ordno: string | undefined, id: string) => ordno === id ? undefined : ordno;

/** 送單的日子：06:40 換日，週末算到星期一 */
function orderDay(ms: number): number {
    const at = ms - 400 * 60_000;
    const { dow } = taipeiParts(at);
    return Math.floor((at + 8 * 3600_000) / 86_400_000) + (dow === 6 ? 2 : dow === 0 ? 1 : 0);
}
const RESERVED_LAG_MS = 5 * 60_000;

/** 'unclear'：編號都符合，但送單的日子不同，也對不上委託時間。可能是放單後時間變了的
 * 預約單，也可能是重複的編號：不動它，但要當作有單沒認出來 */
function isOrderOf(e: OwnedOrder, t: Trade): boolean | 'unclear' {
    if (!sameNumbers(e, t)) return false;
    if (orderDay(e.at) === orderDay(Date.now())) return true;
    // 期貨列表的日期是查詢當下的 UTC 日期補的：前一晚或 08:00 前的單，08:00 後查會多一天，
    // 變成還沒到的時間。只有這時退一天；不能只比時分秒，今天同一時間別人的單會被當成昨天那筆
    const ts = (t.status.order_ts ?? 0) * 1000;
    const orderedAt = ts > Date.now() + RESERVED_LAG_MS ? ts - 86_400_000 : ts;
    if (Math.abs(orderedAt - e.at) < RESERVED_LAG_MS) return true;
    return mayBeWorking(t) && 'unclear';
}
const listedAsSent = (e: OwnedOrder, { code, target_code }: Trade['contract']) =>
    !e.code || [e.code, e.target].some(c => !!c && (c === code || c === target_code)) || getAliasFor(code) === e.code;
function sameNumbers(e: OwnedOrder, t: Trade): boolean {
    if (e.action && t.order.action !== e.action) return false;
    if (e.odd !== undefined && t.order.order_lot && isOddLot(t.order.order_lot) !== e.odd) return false;
    if (e.code && !maySameContract({ code: e.code, target_code: e.target }, t.contract)) return false;
    const seqno = agree(e.seqno, t.order.seqno);
    const ordno = agree(bookNo(e.ordno, e.id), bookNo(t.order.ordno, t.order.id));
    if (ordno === false || seqno === false) return false;
    // id 換掉時只認書號；序號不夠
    return ordno === true || (t.order.id === e.id && !zeros(t.order.seqno) && !zeros(e.seqno));
}

export interface GridMatch {
    /** 確定是哪一筆 */
    owned: Map<Trade, Sure<OwnedOrder>>;
    /** 只是可能是哪一筆 */
    maybe: Map<Trade, Maybe<OwnedOrder>>;
    /** 列表上只有「可能」的那一列、還要核對的：原價位繼續擋 */
    unsettled: (account: AccountRef, owner: string, product: Product) => Maybe<OwnedOrder>[];
    /** 記錄了、這個時段應該在列表上，卻找不到（或分不出是哪一筆）的 */
    missing: (account: AccountRef, owner: string, product: Product) => OwnedOrder[];
}

/** 委託列裡每一筆屬於哪個面板 */
export function matchGridOrders(trades: readonly Trade[], sent: OwnerStore = {}): GridMatch {
    const stored = readOwners();
    const sim = knownServerInfo()?.simulation;
    const owned: GridMatch['owned'] = new Map();
    const maybe: GridMatch['maybe'] = new Map();
    const open = new Map<string, Maybe<OwnedOrder>[]>();
    const lost = new Map<string, OwnedOrder[]>();
    const rows = new Map<string, Trade[]>(); // account + number → rows
    const add = (key: string, t: Trade) => { const at = rows.get(key); if (at) at.push(t); else rows.set(key, [t]); };
    for (const t of trades) {
        const key = accountKeyOf(accountOf(t));
        add(`${key}|i${t.order.id}`, t);
        if (hasBookNo(t.order.ordno)) add(`${key}|o${t.order.ordno!.slice(0, 5)}`, t);
    }
    for (const account of new Set([...Object.keys(stored), ...Object.keys(sent)])) {
        const pairs: [OwnedOrder, Trade][] = [];
        const loose = new Map<string, Trade[]>(); // entry key → 可能的列
        const none: OwnedOrder[] = [];
        const doubts: [OwnedOrder, Trade[]][] = [];
        const entries = { ...stored[account] };
        for (const [key, mine] of Object.entries(sent[account] ?? {})) {
            const other = entries[key];
            if (!other || other.at < mine.at || (other.at === mine.at && !hasBookNo(other.ordno))) entries[key] = mine;
        }
        for (const [key, entry] of Object.entries(entries)) {
            if (!entry || typeof entry.owner !== 'string' || !(Date.now() - entry.at < OWNERS_TTL_MS)) continue;
            // 模擬與正式的委託互不相干
            if (!maySameSim(entry.sim, sim)) continue;
            const e: OwnedOrder = { ...entry, key, id: key.split('#')[0]! };
            const matching = new Set([`i${e.id}`, ...(hasBookNo(e.ordno) ? [`o${e.ordno!.slice(0, 5)}`] : [])]
                .flatMap(k => rows.get(`${account}|${k}`) ?? []).filter(t => isOrderOf(e, t)));
            // 確定的先認；別的列只是可能，不影響它，也不能讓它變成找不到或找到
            const alike = new Set([...matching].filter(t => listedAsSent(e, t.contract)));
            loose.set(key, [...matching].filter(t => !alike.has(t) && isOrderOf(e, t) === true));
            const [row] = alike;
            const doubt = [...alike].filter(t => isOrderOf(e, t) === 'unclear');
            if (doubt.length) doubts.push([e, doubt]);
            if (row && alike.size === 1 && !doubt.length) pairs.push([e, row]); else none.push(e);
        }
        const claimed = (of: [OwnedOrder, Trade][]) => {
            const claims = new Map<Trade, number>();
            for (const [, row] of of) claims.set(row, (claims.get(row) ?? 0) + 1);
            return (row: Trade) => claims.get(row)!;
        };
        const sureClaims = claimed(pairs);
        for (const [e, row] of pairs) if (sureClaims(row) === 1) owned.set(row, { ...e, match: 'sure' }); else none.push(e);
        // 那一筆已經由別的紀錄認出來，就不是沒認出來的單
        for (const [e, rows] of doubts) e.unclear = rows.some(t => !owned.has(t));
        // 沒有確定的列：剛好一列可能是它，就是待核對；分不出是哪一列、或沒記價格（不知道要擋哪一檔）的算找不到
        const likely = none.flatMap((e): [OwnedOrder, Trade][] => {
            const at = loose.get(e.key)!.filter(t => !owned.has(t));
            return at.length === 1 && e.price !== undefined && !e.unclear ? [[e, at[0]!]] : [];
        });
        const maybeClaims = claimed(likely);
        const toCheck = likely.filter(([, row]) => maybeClaims(row) === 1).map(([e, row]) => {
            const m: Maybe<OwnedOrder> = { ...e, match: 'maybe' };
            maybe.set(row, m);
            return m;
        });
        open.set(account, toCheck);
        lost.set(account, none.filter(e => !toCheck.some(m => m.key === e.key)));
    }
    // 期貨的列表只看這個時段（開盤前就收單，提早 20 分鐘算），證券看當天；更早的不在列表上是正常的
    const since = sessionStart() - 20 * 60_000;
    const expected = (e: OwnedOrder, stock: boolean) => e.unclear || (stock ? orderDay(e.at) === orderDay(Date.now()) : e.at >= since);
    const of = <T extends OwnedOrder>(list: Map<string, T[]>) => (account: AccountRef, owner: string, product: Product) =>
        (list.get(accountKeyOf(account)) ?? []).filter(e => e.owner === owner && expected(e, account.account_type === 'S') && !!e.code
            && maySameContract({ code: e.code, target_code: e.target }, product));
    return { owned, maybe, unsettled: of(open), missing: of(lost) };
}

/** 送單的回應多半還沒有書號：列表有了就補記。只收確定的 */
export function noteGridOrderNumbers(owned: GridMatch['owned'], sent: OwnerStore = {}): void {
    const change: OwnerStore = {};
    for (const [t, { key, id, unclear: _, match: __, ...entry }] of owned) {
        if (!entry.code || hasBookNo(entry.ordno) || !hasBookNo(bookNo(t.order.ordno, t.order.id))) continue;
        const account = accountKeyOf(accountOf(t));
        const noted = { ...entry, ordno: t.order.ordno };
        (change[account] ??= {})[key] = noted;
        if (sent[account]?.[key]) sent[account][key] = noted;
    }
    if (Object.keys(change).length) writeOwners(change);
}
