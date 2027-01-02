// src/test/grid-main-judgement.ts — 只給測試用：#798 之前（main 3d89d058）的網格判斷，照抄不改。
// 同一個狀態下，新版的跟隨與全撤不能比它多送或多刪（grid-ticket-vs-main.test.tsx）。

import { knownServerInfo } from '../lib/server-info-store';
import { sessionStart } from '../lib/limit-state';
import { getAliasFor } from '../lib/stream';
import { mayBeWorking } from '../lib/order-refusal';
import { hasBookNo } from '../lib/shared-order';
import { taipeiParts } from '../lib/conditional/session';
import { isOddLot } from '../lib/odd-lot';
import { accountMatches } from '../lib/flash-account';
import { unconfirmedOver } from '../lib/working-order-quantity';
import type { Account } from '../lib/types/portfolio';
import type { Trade } from '../lib/types/order';

// ── src/lib/grid-own-orders.ts ──
const OWNERS_KEY = 'sj-pro-grid-owners';
const OWNERS_TTL_MS = 3 * 24 * 3600 * 1000;
interface OwnerEntry {
    owner: string;
    at: number;
    // 以下舊版沒有記
    seqno?: string;
    ordno?: string;
    action?: string;
    code?: string; // 送出時面板的商品
    target?: string; // 連續月對應的實際合約
    sim?: boolean;
}
/** account key → order id（同一個 id 又用到時再加 `#n`）→ entry */
type OwnerStore = Record<string, Record<string, OwnerEntry>>;
export type MainRecord = OwnerEntry & { key: string; id: string; unclear?: boolean };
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
function isOrderOf(e: MainRecord, t: Trade): boolean | 'unclear' {
    if (!sameNumbers(e, t)) return false;
    if (orderDay(e.at) === orderDay(Date.now())) return true;
    // 期貨列表的日期是查詢當下的 UTC 日期補的：前一晚或 08:00 前的單，08:00 後查會多一天，
    // 變成還沒到的時間。只有這時退一天；不能只比時分秒，今天同一時間別人的單會被當成昨天那筆
    const ts = (t.status.order_ts ?? 0) * 1000;
    const orderedAt = ts > Date.now() + RESERVED_LAG_MS ? ts - 86_400_000 : ts;
    if (Math.abs(orderedAt - e.at) < RESERVED_LAG_MS) return true;
    return mayBeWorking(t) && 'unclear';
}
function sameNumbers(e: MainRecord, t: Trade): boolean {
    if (e.action && t.order.action !== e.action) return false;
    const { code, target_code } = t.contract;
    if (e.code && ![e.code, e.target].some(c => c && (c === code || c === target_code)) && getAliasFor(code) !== e.code) return false;
    const seqno = agree(e.seqno, t.order.seqno);
    const ordno = agree(bookNo(e.ordno, e.id), bookNo(t.order.ordno, t.order.id));
    if (ordno === false || seqno === false) return false;
    // id 換掉時只認書號；序號不夠
    return ordno === true || (t.order.id === e.id && !zeros(t.order.seqno) && !zeros(e.seqno));
}

interface GridMatch {
    owned: Map<Trade, MainRecord>;
    /** 記錄了、這個時段應該在列表上，卻找不到（或分不出是哪一筆）的 */
    missing: (account: AccountRef, owner: string, product: Product) => MainRecord[];
}

/** 委託列裡每一筆屬於哪個面板 */
function matchGridOrders(trades: readonly Trade[], sent: OwnerStore = {}): GridMatch {
    const stored = readOwners();
    const sim = knownServerInfo()?.simulation;
    const owned = new Map<Trade, MainRecord>();
    const lost = new Map<string, MainRecord[]>();
    const rows = new Map<string, Trade[]>(); // account + number → rows
    const add = (key: string, t: Trade) => { const at = rows.get(key); if (at) at.push(t); else rows.set(key, [t]); };
    for (const t of trades) {
        const key = accountKeyOf(accountOf(t));
        add(`${key}|i${t.order.id}`, t);
        if (hasBookNo(t.order.ordno)) add(`${key}|o${t.order.ordno!.slice(0, 5)}`, t);
    }
    for (const account of new Set([...Object.keys(stored), ...Object.keys(sent)])) {
        const pairs: [MainRecord, Trade][] = [];
        const none: MainRecord[] = [];
        const doubts: [MainRecord, Trade[]][] = [];
        const entries = { ...stored[account] };
        for (const [key, mine] of Object.entries(sent[account] ?? {})) {
            const other = entries[key];
            if (!other || other.at < mine.at || (other.at === mine.at && !hasBookNo(other.ordno))) entries[key] = mine;
        }
        for (const [key, entry] of Object.entries(entries)) {
            if (!entry || typeof entry.owner !== 'string' || !(Date.now() - entry.at < OWNERS_TTL_MS)) continue;
            // 模擬與正式的委託互不相干
            if (entry.sim !== undefined && sim !== undefined && entry.sim !== sim) continue;
            const e: MainRecord = { ...entry, key, id: key.split('#')[0]! };
            const alike = new Set([`i${e.id}`, ...(hasBookNo(e.ordno) ? [`o${e.ordno!.slice(0, 5)}`] : [])]
                .flatMap(k => rows.get(`${account}|${k}`) ?? []).filter(t => isOrderOf(e, t)));
            const [row] = alike;
            const doubt = [...alike].filter(t => isOrderOf(e, t) === 'unclear');
            if (doubt.length) doubts.push([e, doubt]);
            if (row && alike.size === 1 && !doubt.length) pairs.push([e, row]); else none.push(e);
        }
        const claims = new Map<Trade, number>();
        for (const [, row] of pairs) claims.set(row, (claims.get(row) ?? 0) + 1);
        for (const [e, row] of pairs) if (claims.get(row) === 1) owned.set(row, e); else none.push(e);
        // 那一筆已經由別的紀錄認出來，就不是沒認出來的單
        for (const [e, rows] of doubts) e.unclear = rows.some(t => !owned.has(t));
        lost.set(account, none);
    }
    // 期貨的列表只看這個時段（開盤前就收單，提早 20 分鐘算），證券看當天；更早的不在列表上是正常的
    const since = sessionStart() - 20 * 60_000;
    const expected = (e: MainRecord, stock: boolean) => e.unclear || (stock ? orderDay(e.at) === orderDay(Date.now()) : e.at >= since);
    return { owned, missing: (account, owner, product) =>
        (lost.get(accountKeyOf(account)) ?? []).filter(e => e.owner === owner && expected(e, account.account_type === 'S') && !!e.code
            && [e.code, e.target].some(c => !!c && (c === product.code || c === product.target_code))) };
}

// ── src/components/grid-ticket.tsx ──
const keyOf = (p: number) => p.toFixed(2);
const priceOf = (t: Trade) => keyOf(t.status.modified_price || t.order.price);
export interface MainState {
    trades: Trade[]; account: Account; owner: string; contract: Product; futures: boolean; side: string; odd: boolean;
    desired: number[];
    /** 沒有編號可以認的不明單：main 只記商品代碼、買賣邊、價格 */
    unsure: { code: string; side: string; price: number }[];
}
/** 這一輪跟隨可以刪哪些、可以補哪幾檔；`lost`、`have`、`unsure` 是不能補的原因 */
export function mainFollow({ trades, account, owner, contract: c, futures, side, odd, desired, unsure }: MainState) {
    const { owned, missing } = matchGridOrders(trades);
    const lost = missing(account, owner, c);
    const looksLaid = (t: Trade) => futures && !t.order.custom_field;
    const same = trades.filter(t => mayBeWorking(t) && !unconfirmedOver(t)
        && (t.order.custom_field === 'sjgrid' || owned.has(t) || looksLaid(t))
        && t.order.action === side && isOddLot(t.order.order_lot) === odd && accountMatches(accountOf(t), account)
        && (t.contract.code === c.code || getAliasFor(t.contract.code) === c.code));
    const want = new Set(desired.map(keyOf));
    const mine = same.filter(t => owned.get(t)?.owner === owner);
    const counted = same.filter(t => { const o = owned.get(t)?.owner; return o === undefined || o === owner; });
    return {
        owned,
        cancel: mine.filter(t => !want.has(priceOf(t))).map(t => t.order.id),
        lost,
        have: (price: number) => counted.filter(t => priceOf(t) === keyOf(price)),
        unsure: (price: number) => unsure.filter(u => u.code === c.code && u.side === side && keyOf(u.price) === keyOf(price)),
    };
}
/** 全撤會刪哪些 */
export function mainCancelAll({ trades, account, owner, contract: c, odd }: MainState): string[] {
    const { owned } = matchGridOrders(trades);
    return trades.filter(t => mayBeWorking(t) && !unconfirmedOver(t) && owned.get(t)?.owner === owner
        && (t.contract.code === c.code || getAliasFor(t.contract.code) === c.code)
        && isOddLot(t.order.order_lot) === odd && accountMatches(accountOf(t), account)).map(t => t.order.id);
}
