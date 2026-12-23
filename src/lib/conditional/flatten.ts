// src/lib/conditional/flatten.ts — 全平並取消 (#226). In this order, for a
// chosen scope (此商品／此帳戶／全部帳戶):
// 1. stop the conditional orders (nothing new can be sent by them);
// 2. cancel the working orders (authoritative order listing) and wait for
//    each to be confirmed cancelled or (single futures/options) gone;
// 3. read the positions again (fills that happened meanwhile count) and close
//    exactly what is held: futures with 範圍市價 + 平倉 (Cover), stocks (現股
//    only) with market lots and a limit-price odd remainder; in the closing
//    call auction whole lots go as a limit at the price limit too.
// It never opens a position: every order closes a position that was just
// read, never more; a product whose cancel is not confirmed is not closed.
// 改這裡之前，先讀 docs/design/ux-guidelines.md〈交易安全〉。

import { isSharedOrder, otherBookNo, SharedOrderError, SHARED_ORDER_REASON } from '../shared-order';
import { createAccountQuery } from '../account-query';
import { readWithin } from '../cancel-verification';
import { canTrade } from '../account-tradable';
import { getAccountState } from '../account-store';
import { reportAccountMatches, reportCode, type AccountRef } from '../bracket-core';
import { isOddLot } from '../odd-lot';
import { reportBody } from '../portfolio-projection';
import { orderLookupOrdno } from '../order-report';
import { onOrderEvent } from '../stream';
import { ensureContract, getCachedContract } from '../contracts-cache';
import { secretAccount } from '../privacy';
import { cancelVerifiedOrder, fetchPositions, fetchTrades, fetchWarrants, resolveContract } from '../shioaji';
import { hasNoDailyLimits, matchIntervalMin } from '../no-limit';
import { type NoLimitPrice, noLimitOrderType, readNoLimitPrice } from '../no-limit-price';
import { todaysContract } from '../todays-contract';
import { oddLotMarketablePrice } from '../odd-lot';
import type { ContractInfo } from '../types/contract';
import { taipeiParts } from './session';
import { captureServerMode, type ServerModeGuard } from '../server-info-store';
import { placeQuickOrder } from '../trade';
import type { AccountedPosition, Account } from '../types/portfolio';
import type { Trade } from '../types/order';
import { remainingWorkingOrderQuantity } from '../working-order-quantity';
import { inStockClosingAuction } from './flatten-text';

export { closeHowText, quantityText } from './flatten-text';

export type FlattenScope =
    | { type: 'code'; codes: string[]; account: AccountRef | null }
    | { type: 'account'; account: AccountRef }
    | { type: 'all' };

export interface FlattenOrder {
    account: AccountRef;
    code: string;
    action: 'Buy' | 'Sell';
    /** contracts (futures) or shares (stocks) */
    quantity: number;
    market: 'stock' | 'futures';
}

export interface FlattenPlan {
    orders: FlattenOrder[];
    skipped: { code: string; account: AccountRef; reason: string }[];
}

const sameAccount = (a: Pick<AccountRef, 'account_type' | 'broker_id' | 'account_id'> | null | undefined, b: AccountRef | null | undefined) =>
    !!a && !!b && a.account_type === b.account_type && a.broker_id === b.broker_id && a.account_id === b.account_id;

export function inScope(scope: FlattenScope, account: AccountRef | null | undefined, code: string | null | undefined): boolean {
    if (scope.type === 'all') return true;
    if (scope.type === 'account') return sameAccount(account, scope.account);
    return (!scope.account || sameAccount(account, scope.account)) && !!code && scope.codes.includes(code);
}

/** What closing the positions in scope takes. Pure: one order per held
 * position, the exact held quantity, the opposite side. */
export function planFlatten(positions: readonly AccountedPosition[], scope: FlattenScope): FlattenPlan {
    const plan: FlattenPlan = { orders: [], skipped: [] };
    const groups = new Map<string, { account: AccountRef; code: string; market: 'stock' | 'futures'; buy: number; sell: number; credit: boolean; bad: boolean }>();
    for (const p of positions) {
        const a = p.account;
        if (!a || (a.account_type !== 'S' && a.account_type !== 'F') || !a.broker_id || !a.account_id) continue;
        const account: AccountRef = { account_type: a.account_type, broker_id: a.broker_id, account_id: a.account_id };
        if (!inScope(scope, account, p.code)) continue;
        const key = `${a.account_type}:${a.broker_id}:${a.account_id}:${p.code}`;
        const g = groups.get(key) ?? { account, code: p.code, market: a.account_type === 'S' ? 'stock' as const : 'futures' as const,
            buy: 0, sell: 0, credit: false, bad: false };
        if (!Number.isSafeInteger(p.quantity) || p.quantity < 0 || (p.direction !== 'Buy' && p.direction !== 'Sell')) g.bad = true;
        else if (p.direction === 'Buy') g.buy += p.quantity;
        else g.sell += p.quantity;
        if (g.market === 'stock' && 'cond' in p && p.cond && p.cond !== 'Cash') g.credit = true;
        groups.set(key, g);
    }
    for (const g of groups.values()) {
        if (g.bad) { plan.skipped.push({ code: g.code, account: g.account, reason: '持倉數量或方向不明，未平倉' }); continue; }
        if (g.credit) { plan.skipped.push({ code: g.code, account: g.account, reason: '信用部位（融資券）請在持倉分開處理' }); continue; }
        if (g.buy > 0 && g.sell > 0) { plan.skipped.push({ code: g.code, account: g.account, reason: '同商品同時有多空部位，請手動處理' }); continue; }
        const held = g.buy || g.sell;
        if (held <= 0) continue;
        plan.orders.push({ account: g.account, code: g.code, action: g.buy > 0 ? 'Sell' : 'Buy', quantity: held, market: g.market });
    }
    return plan;
}

/** Working orders in scope (orders not yet filled or cancelled). */
export function workingInScope(trades: readonly Trade[], scope: FlattenScope): Trade[] {
    return trades.filter(t => {
        if (remainingWorkingOrderQuantity(t) <= 0) return false;
        const a = t.order.account;
        const account = a && (a.account_type === 'S' || a.account_type === 'F')
            ? { account_type: a.account_type as 'S' | 'F', broker_id: a.broker_id ?? '', account_id: a.account_id } : null;
        const code = t.contract.target_code || t.contract.code;
        return inScope(scope, account, code) || inScope(scope, account, t.contract.code);
    });
}

/** 範圍內的帳戶有共用 id 的委託（#563，哪個商品、什麼狀態都算）：可能還有沒查到的 */
export function ordersMayBePartial(trades: readonly Trade[], scope: FlattenScope): boolean {
    return trades.some(t => isSharedOrder(t)
        && (scope.type === 'all' || !scope.account || sameAccount(t.order.account as AccountRef | undefined, scope.account)));
}

export interface FlattenHooks {
    /** step 1: stop the conditional orders in scope; returns how many. Those of
     * an account `canClose` refuses stay: its positions are not closed either */
    stopConditional(canClose: (account: AccountRef) => boolean): Promise<{ stopped: number; failed: string[] }>;
    /** wait until no conditional order in scope is still sending; false: still sending */
    waitInFlight?(): Promise<boolean>;
    /** tests: the wait before each read-back */
    sleep?(ms: number): Promise<void>;
    /** right before each cancel / close: this run still holds 全平並取消
     * (shared with the background engine); false stops it, nothing more is sent */
    stillOwned?(): Promise<boolean>;
    /** 收盤前平倉: the market closed; nothing more is sent (#571) */
    closed?(): boolean;
    /** 收盤前平倉 that waited: the run before it does not know whether its close
     * of this product went out — its orders are not cancelled, nothing is closed */
    unsettled?(account: AccountRef, code: string): boolean;
}

/** The orders that close one product, to learn what became of them. */
export interface FlattenClose extends FlattenOrder {
    /** `unit`: shares (contracts) of one unit of the order */
    orders: { id: string; unit: number }[];
    /** waits for a match: the whole lots, in the closing call auction the odd
     * remainder too (at other times 再平倉 deletes and replaces that one) */
    rests: boolean;
    /** sent into the closing call auction: matched at 13:30 */
    auction: boolean;
    /** more may be held than was closed */
    doubt?: boolean;
}

export interface FlattenResult {
    stopped: number;
    /** a conditional order in scope was not stopped (or none was asked to: no account): nothing was cancelled or closed */
    stopFailed?: boolean;
    cancelled: number;
    /** cancels answered by an order no longer in the market (filled or cancelled, not known which) */
    gone?: number;
    cancelFailed: string[];
    sent: { code: string; action: 'Buy' | 'Sell'; quantity: number; market: 'stock' | 'futures'; account: AccountRef }[];
    notSent: string[];
    /** closes that may have gone out and whose result is not known (no answer, or the read-back failed) */
    unsettled?: { account: AccountRef; code: string }[];
    skipped: string[];
    /** accounts in scope that cannot trade: nothing of theirs was touched (their conditional orders stay) */
    noTrade?: string[];
    /** the closes whose orders are all known */
    closes?: FlattenClose[];
    /** Read back after sending: what is still held of a product a close was
     * sent for (an IOC market order may fill only partly). */
    remaining: RemainingOrder[];
    /** 有帳戶的委託可能不完整（ordersMayBePartial），請使用者到原下單通路核對 */
    ordersMayBePartial?: boolean;
}

/** `unconfirmed`: the read-back failed — treat as still held until checked. */
export type RemainingOrder = FlattenOrder & { unconfirmed?: boolean };

export interface FlattenPreviewData {
    positions: AccountedPosition[];
    trades: Trade[];
    /** accounts whose query failed (their part falls back to nothing) */
    failed: string[];
    /** stocks without daily limits: the limit each close would go at now
     * (null: no price), by `code:action` */
    noLimit?: Record<string, NoLimitPrice | null>;
}

/** The 全平並取消 preview's data, read fresh from the broker for every
 * account in scope (the window's positions may be stale: QA 10/12 showed
 * 2 lots held when the account held 1). Execution reads again anyway. */
export async function loadFlattenPreview(scope: FlattenScope): Promise<FlattenPreviewData> {
    const out: FlattenPreviewData = { positions: [], trades: [], failed: [] };
    const query = createAccountQuery();
    await Promise.all(accountsFor(scope).map(async account => {
        const type = account.account_type as 'S' | 'F';
        const label = type === 'F' ? '期貨' : '證券';
        try {
            const [rows, trades] = await Promise.all([
                query.read(type, account, current => fetchPositions(type, current)),
                query.read(type, account, current => fetchTrades(type, current, { refresh: true })),
            ]);
            out.positions.push(...rows.map(r => ({ ...r, account })));
            out.trades.push(...trades.map(t => ({ ...t, order: { ...t.order, account: t.order.account ?? account } })));
            // how each is closed depends on the product (no daily limits: never at market)
            if (type === 'S') await Promise.allSettled(rows.map(async r => {
                const contract = await bounded(ensureContract(r.code));
                if (!hasNoDailyLimits(contract)) return;
                const action = r.direction === 'Buy' ? 'Sell' : 'Buy';
                (out.noLimit ??= {})[`${r.code}:${action}`] = await readNoLimitPrice(contract, action, r.last_price).catch(() => null);
            }));
        } catch (e) {
            out.failed.push(`${label}帳戶查詢失敗：${e instanceof Error ? e.message : String(e)}`);
        }
    }));
    return out;
}

/** After sending: wait for the broker to settle the closes (an IOC market
 * order ends within moments), then read the positions again. */
export const READBACK_DELAYS_MS = [1500, 2500, 4000];

function accountsFor(scope: FlattenScope): Account[] {
    const all = getAccountState().accounts.filter(a => canTrade(a) && (a.account_type === 'S' || a.account_type === 'F'));
    if (scope.type === 'all') return all;
    if (scope.account) return all.filter(a => sameAccount(a as AccountRef, scope.account));
    return all;
}

/** Longest wait for one position / contract read: a read that never
 * answers must not keep every other 全平並取消 waiting. */
export const FLATTEN_READ_TIMEOUT_MS = 10_000;
const bounded = <T>(read: Promise<T>) => readWithin(read, FLATTEN_READ_TIMEOUT_MS);
const NO_ACCOUNT = '帳戶不存在或不能交易，沒有刪單也沒有平倉；請確認帳戶後手動處理';

/** The order listing is slower with many orders, and giving it up leaves the
 * account unclosed with its stops already removed: it may take longer. */
export const FLATTEN_LISTING_TIMEOUT_MS = 15_000;

type ScopedAccount = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;
const has = (accounts: readonly ScopedAccount[], a: AccountRef) => accounts.some(x => sameAccount(x as AccountRef, a));
const accountName = (a: ScopedAccount) => `${a.account_type === 'F' ? '期貨' : '證券'}帳戶 ${secretAccount(a.account_id)}`;

/** Accounts in scope that cannot trade (此商品: only of the product's market). */
export function noTradeAccounts(scope: FlattenScope): Account[] {
    const types = scope.type === 'code' ? new Set(scope.codes.map(c => getCachedContract(c)?.security_type)
        .map(t => !t ? null : t === 'FUT' || t === 'OPT' ? 'F' : 'S')) : null;
    return getAccountState().accounts.filter(a => (a.account_type === 'S' || a.account_type === 'F') && !canTrade(a)
        && (scope.type === 'all' || !scope.account || sameAccount(a as AccountRef, scope.account))
        && (!types || types.has(null) || types.has(a.account_type)));
}

/** A fill just reported: the position is read again this long after it. */
const REREAD_DELAY_MS = 1000;

/** `fills` / `late` / `blocked`: account:code — a fill, a 9910, a refused cancel of a product this run closes.
 * `cancelled`: products with a confirmed cancel; `partial`: one of those futures orders filled in part meanwhile.
 * `stock`: fills that a stock position may not show yet; `now`: the clock (ms). */
type Observation = { fills: Set<string>; late: Set<string>; blocked: Set<string>; cancelled: Set<string>; partial: boolean; stock: Map<string, Doubt>; now: () => number; release: (() => void)[] };

/** A stock position shows a fill at most this long after it (5.3 s measured at the open). */
const STOCK_LAG_MS = 6000;
/** The clock of this computer may be off by this much. */
const CLOCK_ERROR_MS = 5000;
/** Longest wait for the stock positions read before the cancels. */
const BASELINE_TIMEOUT_MS = 3000;

/** Shares filled that the position may lag: `during` the cancels (not in the
 * read before them) and `recent` ones, listed right after that read, which may
 * be in it or not. From `until` on (ms) a read is taken as it is. */
type Doubt = { during: Fills; recent: Fills; until: number };
type Fills = { bought: number; sold: number };
const net = (f: Fills) => f.bought - f.sold;

/** Lots or odd shares of a stock order, in shares: bought +, sold -. */
const sharesOf = (t: Trade, quantity: number) =>
    (t.order.action === 'Buy' ? 1 : -1) * Math.max(0, quantity) * (isOddLot(t.order.order_lot) ? 1 : 1000);

function noteStock(watch: Observation, t: Trade, account: Account, fill: { shares: number; age: number; listed?: boolean }) {
    if (!fill.shares) return;
    const key = `S:${account.broker_id}:${account.account_id}:${t.contract.target_code || t.contract.code}`;
    const d = watch.stock.get(key) ?? { during: { bought: 0, sold: 0 }, recent: { bought: 0, sold: 0 }, until: 0 };
    d[fill.listed ? 'recent' : 'during'][fill.shares > 0 ? 'bought' : 'sold'] += Math.abs(fill.shares);
    d.until = Math.max(d.until, watch.now() + STOCK_LAG_MS - fill.age);
    watch.stock.set(key, d);
}

/** Notes the listed fills that a position read at `readAt` may not show, and those listed without their detail. */
function noteListed(watch: Observation, t: Trade, account: Account, readAt: number) {
    let detailed = 0;
    for (const d of t.status.deals ?? []) {
        detailed += d.quantity;
        // seconds or ms; the latest it may have been, a clock ahead of this one (simulation) is just now
        const at = Math.min(watch.now(), (d.ts > 1e12 ? d.ts : d.ts * 1000) + CLOCK_ERROR_MS);
        const age = watch.now() - at;
        if (at > readAt - STOCK_LAG_MS) noteStock(watch, t, account, { shares: sharesOf(t, d.quantity), age, listed: true });
    }
    noteStock(watch, t, account, { shares: sharesOf(t, t.status.deal_quantity - detailed), age: 0, listed: true });
}

/** Shares held per product: long +, short -. */
const heldShares = (plan: FlattenPlan) => new Map(plan.orders.map(o => [o.code, o.action === 'Sell' ? o.quantity : -o.quantity]));

/** The read shows every fill in doubt. */
const showsAll = (d: Doubt, base: number | undefined, held: number) =>
    base !== undefined && held === base + net(d.during) + net(d.recent) && (!net(d.recent) || held !== base);

/** What of a product read as `held` is closed for certain, and whether more may
 * be held: a sale not shown yet is never sold again, a buy not shown is told. */
function certain(d: Doubt, base: number | undefined, held: number): { shares: number; more: boolean } {
    const side = held < 0 ? -1 : 1;
    const [added, reduced] = side > 0 ? ['bought', 'sold'] as const : ['sold', 'bought'] as const;
    const most = base === undefined ? Math.abs(held) - d.during[reduced]
        : side * base + d.during[added] + d.recent[added] - d.during[reduced];
    const shares = Math.max(0, Math.min(Math.abs(held), most));
    const before = base === undefined ? undefined : base + net(d.during);
    const matches = before !== undefined ? held === before || held === before + net(d.recent) : !net(d.during);
    return { shares: side * shares, more: !matches || Math.abs(held) > shares || (held === 0 && net(d.recent) > 0) };
}

/** Filled since its position was read. A report without the full code names the product by its root. */
const filled = (watch: Observation, key: string) => [...watch.fills].some(f => key.startsWith(f));

/** The watch outlives cancel verification, through the last close dispatch. */
export async function executeFlatten(scope: FlattenScope, hooks: FlattenHooks): Promise<FlattenResult> {
    const watch: Observation = { fills: new Set(), late: new Set(), blocked: new Set(), cancelled: new Set(), partial: false, stock: new Map(), now: Date.now, release: [] };
    watch.release.push(onOrderEvent(r => {
        if (r.market !== 'futures' || r.kind !== 'deal' || r.quantity <= 0) return;
        for (const a of accountsFor(scope)) {
            if (a.account_type === 'F' && reportAccountMatches(r, a as AccountRef) !== false)
                watch.fills.add(`F:${a.broker_id}:${a.account_id}:${reportCode(r)}`);
        }
    }));
    try { return await flatten(scope, hooks, watch); } finally { watch.release.forEach(off => off()); }
}

// Observe only this attempt. Never project a 9910 onto the order row.
async function cancelForFlatten(t: Trade, account: Account, sameServer: ServerModeGuard, unique: boolean, watch: Observation) {
    const { order, contract, status } = t;
    const key = `F:${account.broker_id}:${account.account_id}:${contract.target_code || contract.code}`;
    const eligible = unique && account.account_type === 'F' && !isSharedOrder(t)
        && sameAccount(order.account as AccountRef, account as AccountRef) && !('combo' in order && order.combo) && !('subaccount' in order && order.subaccount)
        && (contract.security_type === 'FUT' || contract.security_type === 'OPT')
        && !('legs' in contract || 'combo' in contract || 'combo_type' in contract)
        && ['Submitted', 'PartFilled'].includes(status.status) && !['8014', '53'].includes(status.status_code)
        && status.msg?.trim() !== '預約完成';
    // `ended`: known filled or cancelled — the answer to another cancel of it changes nothing
    let gone = false, failed = false, ended = false, settled = false;
    // The listing may already include a delayed deal in its total but omit its detail.
    const seen = new Map(status.deals?.map(d => [d.seq, d.quantity]));
    let remaining = order.quantity - status.cancel_quantity;
    for (const [seq, q] of seen) if (seq && Number.isSafeInteger(q) && q > 0) remaining -= q;
    let off: (() => void) | undefined;
    try {
        const row = await cancelVerifiedOrder(t, account, { readTimeoutMs: FLATTEN_LISTING_TIMEOUT_MS, beforeSend: () => {
            if (!sameServer()) throw new Error('伺服器或模擬／正式模式已切換，未刪單');
            if (!eligible || off) return;
            off = onOrderEvent(r => {
                const body = reportBody(r);
                const detail = (r.kind === 'deal' ? body : body?.order) as { combo?: boolean; subaccount?: string } | undefined;
                if (r.market !== 'futures' || !reportAccountMatches(r, account as AccountRef)
                    || (r.kind === 'order' ? r.id : r.tradeId) !== order.id || r.seqno === '000000'
                    || (r.seqno && order.seqno && r.seqno !== order.seqno)
                    || (otherBookNo(order, r.ordno) && otherBookNo(order, orderLookupOrdno(r)))
                    || detail?.combo || detail?.subaccount) return;
                if (r.kind === 'order') {
                    if (r.opType !== 'Cancel') return;
                    if (r.opCode === '9910') { gone = true; watch.late.add(key); }
                    else if (r.opCode !== '00') { failed = true; if (settled && !ended) watch.blocked.add(key); }
                } else {
                    const seq = body?.exchange_seq;
                    if (!seq || typeof seq !== 'string' || seen.has(seq) || !Number.isSafeInteger(r.quantity) || r.quantity <= 0
                        || r.action !== order.action || !reportCode(r) || !(contract.target_code || contract.code).startsWith(reportCode(r))) return;
                    seen.set(seq, r.quantity);
                    remaining -= r.quantity;
                    if (remaining === 0) gone = ended = true;
                }
            });
        } });
        if (account.account_type === 'F' && row.status.deal_quantity > status.deal_quantity) watch.partial = true;
        if (account.account_type === 'S') noteStock(watch, t, account, { shares: sharesOf(t, row.status.deal_quantity - status.deal_quantity), age: 0 });
        if (off && row.status.status === 'Filled' && row.status.deal_quantity > 0
            && row.status.deal_quantity + row.status.cancel_quantity === order.quantity) gone = ended = true;
        // the read-back is the authority on a cancel, whatever else was answered
        if (!gone && row.status.status === 'Cancelled') return 'cancelled';
        if (row.status.status === 'Cancelled') ended = true;
        // Filled only says nothing is left: a delete after a partial fill is listed so too (stocks)
        if (!gone && row.status.status === 'Filled' && row.order.id === order.id && !otherBookNo(order, row.order.ordno)
            && row.order.quantity === order.quantity && row.status.cancel_quantity > 0
            && row.status.deal_quantity + row.status.cancel_quantity === order.quantity) {
            // none added by this cancel: reduced earlier, the rest filled first
            return row.status.cancel_quantity > status.cancel_quantity ? 'cancelled' : 'gone';
        }
    } catch (e) {
        if (!gone || (e as { mutationNotStarted?: boolean })?.mutationNotStarted) throw e;
    } finally {
        settled = true;
        if (gone && off) watch.release.push(off);
        else off?.();
    }
    return gone && (ended || !failed) ? 'gone' : 'blocked';
}

async function flatten(scope: FlattenScope, hooks: FlattenHooks, watch: Observation): Promise<FlattenResult> {
    const result: FlattenResult = { stopped: 0, cancelled: 0, cancelFailed: [], sent: [], notSent: [], skipped: [], remaining: [] };
    // bound to the server / mode it started on: any switch stops it before the next request
    const sameServer = captureServerMode();
    const halted = () => {
        if (sameServer() && !hooks.closed?.()) return false;
        result.notSent.push(sameServer() ? '已過收盤，已停止（未再刪單或平倉）' : '伺服器或模擬／正式模式已切換，已停止（未再刪單或平倉）');
        return true;
    };
    const unsettled = (account: Account, code: string) => !!hooks.unsettled?.(account as AccountRef, code);
    // decided before anything is touched: the stops of an account it cannot close stay
    const usable = accountsFor(scope);
    if (!usable.length) {
        result.stopFailed = true;
        result.skipped.push(NO_ACCOUNT);
        return result;
    }
    const kept = new Map(noTradeAccounts(scope).map(a => [`${a.account_type}:${a.broker_id}:${a.account_id}`, a as ScopedAccount]));
    const nameKept = () => {
        if (kept.size) result.noTrade = [...kept.values()].map(a => `${accountName(a)} 不能交易，條件單保留，沒有刪單也沒有平倉`);
    };
    nameKept();
    const canClose = (a: AccountRef) => {
        if (has(usable, a)) return true;
        kept.set(`${a.account_type}:${a.broker_id}:${a.account_id}`, a);
        nameKept();
        return false;
    };
    const stop = await hooks.stopConditional(canClose);
    result.stopped = stop.stopped;
    if (stop.failed.length) {
        // one still armed could fire after the close: stop here
        result.stopFailed = true;
        result.notSent.push(...stop.failed, '條件單沒有全部停止，未刪單也未平倉；請處理後再試');
        return result;
    }
    if (hooks.waitInFlight && !(await hooks.waitInFlight())) {
        result.notSent.push('有條件單剛觸發、委託仍在送出中，未刪單也未平倉；請稍後再試');
        return result;
    }
    if (hooks.waitInFlight) {
        // an order that just went out may have armed new protection: stop again
        const again = await hooks.stopConditional(canClose);
        result.stopped += again.stopped;
        if (again.failed.length) {
            result.stopFailed = true;
            result.notSent.push(...again.failed, '條件單沒有全部停止，未刪單也未平倉；請處理後再試');
            return result;
        }
    }
    if (halted()) return result;
    const now = accountsFor(scope);
    const accounts = usable.filter(a => has(now, a as AccountRef));
    result.skipped.push(...usable.filter(a => !accounts.includes(a)).map(a => `${accountName(a)}：${NO_ACCOUNT}`));
    if (!accounts.length) return result;
    const query = createAccountQuery();
    const started = Date.now();
    let slept = 0;
    const pause = (ms: number) => { slept += ms; return (hooks.sleep ?? sleep)(ms); };
    watch.now = () => Math.max(Date.now(), started + slept);
    /** stock accounts: shares held right before the listing */
    const held = new Map<Account, Map<string, number>>();
    // 2. cancel working orders, per account, and wait for each answer
    const { blocked } = watch;
    for (const account of accounts) {
        const type = account.account_type as 'S' | 'F';
        const readAt = watch.now();
        if (type === 'S') {
            // A later read may not show what fills from here on: it is compared with
            // this one. Before the listing, so that no fill counted since is in it.
            const rows = await readWithin(query.read(type, account, a => fetchPositions(type, a, BASELINE_TIMEOUT_MS)), BASELINE_TIMEOUT_MS).catch(() => null);
            if (rows) held.set(account, heldShares(planFlatten(rows.map(p => ({ ...p, account })), scope)));
        }
        let trades: Trade[];
        try {
            trades = await readWithin(query.read(type, account, current => fetchTrades(type, current, { refresh: true, waitWarrants: false })), FLATTEN_LISTING_TIMEOUT_MS);
        } catch (e) {
            result.cancelFailed.push(`${account.account_type === 'F' ? '期貨' : '證券'}帳戶委託查詢失敗：${e instanceof Error ? e.message : String(e)}`);
            blocked.add(`${type}:${account.broker_id}:${account.account_id}:*`);
            continue;
        }
        const owned = trades.map(t => ({ ...t, order: { ...t.order, account: t.order.account ?? account } }));
        if (ordersMayBePartial(owned, scope)) result.ordersMayBePartial = true;
        const working = workingInScope(owned, scope).filter(t => !unsettled(account, t.contract.target_code || t.contract.code));
        if (type === 'S') {
            for (const t of owned) if (inScope(scope, account as AccountRef, t.contract.target_code || t.contract.code)) noteListed(watch, t, account, readAt);
        }
        if (!working.length) continue;
        if (halted()) return result;
        if (hooks.stillOwned && !(await hooks.stillOwned())) return lost(result);
        // each cancel targets the row just read (verified, not resolved by id from older state)
        const counts = new Map<string, number>();
        for (const { order } of owned) counts.set(order.id, (counts.get(order.id) ?? 0) + 1);
        const answers = await Promise.allSettled(working.map(t => cancelForFlatten(t, account, sameServer, counts.get(t.order.id) === 1, watch)));
        const skipped: string[] = [];
        answers.forEach((r, i) => {
            const t = working[i]!;
            const code = t.contract.target_code || t.contract.code;
            if (r.status === 'fulfilled' && r.value === 'cancelled') {
                result.cancelled += 1;
                watch.cancelled.add(`${type}:${account.broker_id}:${account.account_id}:${code}`);
            }
            else if (r.status === 'fulfilled' && r.value === 'gone') result.gone = (result.gone ?? 0) + 1;
            else {
                blocked.add(`${type}:${account.broker_id}:${account.account_id}:${code}`);
                if (r.status === 'rejected' && r.reason instanceof SharedOrderError) { skipped.push(code); return; }
                result.cancelFailed.push(`${code} 刪單未確認${r.status === 'rejected' ? `（${r.reason instanceof Error ? r.reason.message : String(r.reason)}）` : ''}`);
            }
        });
        if (skipped.length) result.cancelFailed.push(`${[...new Set(skipped)].join('、')} 未刪單 ${skipped.length} 筆（${SHARED_ORDER_REASON}）`);
    }
    // 3. read positions again and close exactly what is held
    // The fill of a 9910 comes up to 1 s after it, the position may lag the fill:
    // 2 s of quiet, once more if either still came. The same when an order
    // filled in part before its cancel took effect.
    const settle = !!result.gone || watch.partial || [...watch.cancelled].some(key => filled(watch, key));
    for (let i = 0; settle && i < 2; i++) {
        watch.late.clear();
        watch.fills.clear();
        await pause(2000);
        if (!watch.late.size && !watch.fills.size) break;
    }
    if (halted()) return result;
    const sentFor: { account: Account; order: FlattenOrder }[] = [];
    /** stocks of which more may be held than was closed */
    const unsure: RemainingOrder[] = [];
    for (const account of accounts) {
        const type = account.account_type as 'S' | 'F';
        const prefix = `${type}:${account.broker_id}:${account.account_id}:`;
        if (blocked.has(prefix + '*')) continue;
        watch.fills.clear();
        const doubts = type === 'S' ? [...watch.stock].filter(([key]) => key.startsWith(prefix) && !blocked.has(key))
            .map(([key, d]) => ({ code: key.slice(prefix.length), d })).filter(x => !unsettled(account, x.code)) : [];
        const base = held.get(account);
        let plan: FlattenPlan;
        let rows: Awaited<ReturnType<typeof fetchPositions>>;
        try {
            for (;;) {
                const asked = watch.now();
                rows = await bounded(query.read(type, account, current => fetchPositions(type, current)));
                plan = planFlatten(rows.map(r => ({ ...r, account })), scope);
                const now = heldShares(plan);
                if (doubts.every(({ code, d }) => asked >= d.until || plan.skipped.some(x => x.code === code)
                    || showsAll(d, base && (base.get(code) ?? 0), now.get(code) ?? 0))) break;
                await pause(1000);
                if (halted()) return result;
            }
        } catch (e) {
            result.notSent.push(`${type === 'F' ? '期貨' : '證券'}帳戶持倉查詢失敗，未平倉：${e instanceof Error ? e.message : String(e)}`);
            continue;
        }
        result.skipped.push(...plan.skipped.map(s => `${s.code}：${s.reason}`));
        for (const { code, d } of doubts) {
            if (plan.skipped.some(x => x.code === code)) continue;
            const o = plan.orders.find(x => x.code === code);
            const before = base && (base.get(code) ?? 0), now = heldShares(plan).get(code) ?? 0;
            const { shares, more } = certain(d, before, now);
            if (o) o.quantity = Math.abs(shares);
            if (!more) continue;
            const rest = Math.max(Math.abs(now), Math.abs((before ?? now) + net(d.during))) - Math.abs(shares);
            unsure.push({ account: account as AccountRef, code, action: o?.action ?? (net(d.during) + net(d.recent) < 0 ? 'Buy' : 'Sell'),
                quantity: rest || Math.abs(net(d.recent)), market: 'stock', unconfirmed: true });
            result.notSent.push(`${code}：剛成交的股數和持倉對不上，${shares ? '只平倉確定的部分' : '未平倉'}；請核對持倉`);
        }
        plan.orders = plan.orders.filter(o => o.quantity > 0);
        for (let o of plan.orders) {
            const key = prefix + o.code;
            if (unsettled(account, o.code)) {
                result.notSent.push(`${o.code}：前一張平倉的委託結果不明，未再平倉；請核對委託與持倉`);
                continue;
            }
            if (blocked.has(key)) {
                result.notSent.push(`${o.code}：刪單未確認，未平倉；請核對委託後再試`);
                continue;
            }
            if (hooks.stillOwned && !(await hooks.stillOwned())) return lost(result);
            try {
                let stale = false;
                let close: SentClose;
                const guard = () => {
                    if (hooks.closed?.()) throw Object.assign(new Error('已過收盤'), { mutationNotStarted: true });
                    if (blocked.has(key)) throw Object.assign(new Error('刪單回報有變動，未平倉'), { mutationNotStarted: true });
                    stale = filled(watch, key);
                    if (stale) throw Object.assign(new Error('持倉又有成交，請核對持倉'), { mutationNotStarted: true });
                };
                try {
                    guard();
                    close = await sendClose(o, account, sameServer, guard, lastPriceOf(rows, o.code));
                } catch (e) {
                    // Only our own pre-dispatch veto permits a second sizing attempt.
                    if (!stale || !(e as { mutationNotStarted?: boolean })?.mutationNotStarted) throw e;
                    await pause(REREAD_DELAY_MS);
                    for (const f of [...watch.fills]) if (key.startsWith(f)) watch.fills.delete(f);
                    const fresh = await bounded(query.read(type, account, a => fetchPositions(type, a, 3000)))
                        .catch(() => { throw Object.assign(new Error('持倉查詢失敗，未平倉'), { mutationNotStarted: true }); });
                    const next = planFlatten(fresh.map(p => ({ ...p, account })), { type: 'code', codes: [o.code], account: o.account });
                    result.skipped.push(...next.skipped.map(s => `${s.code}：${s.reason}`));
                    guard();
                    if (!next.orders[0]) continue;
                    o = next.orders[0];
                    if (hooks.stillOwned && !(await hooks.stillOwned())) return lost(result);
                    close = await sendClose(o, account, sameServer, guard, lastPriceOf(fresh, o.code));
                }
                if (close.orders.every(x => x.id)) (result.closes ??= []).push({ ...o, ...close, ...(unsure.some(u => u.code === o.code && sameAccount(u.account, o.account)) ? { doubt: true } : {}) });
                result.sent.push({ code: o.code, action: o.action, quantity: o.quantity, market: o.market, account: o.account });
                sentFor.push({ account, order: o });
            } catch (e) {
                const notStarted = (e as { mutationNotStarted?: boolean })?.mutationNotStarted;
                const partial = (e as { partialSent?: number })?.partialSent;
                if (partial) result.sent.push({ code: o.code, action: o.action, quantity: partial, market: o.market, account: o.account });
                // anything that may have gone out is read back too
                if (!notStarted || partial) sentFor.push({ account, order: o });
                if (!notStarted) {
                    (result.unsettled ??= []).push({ account: o.account, code: o.code });
                }
                result.notSent.push(`${o.code}${partial ? ' 零股' : ''}：${notStarted ? '未送出' : '結果不明，請核對委託，勿直接重送'}（${e instanceof Error ? e.message : String(e)}）`);
            }
        }
    }
    // 4. read back: what of each product sent for is still held
    if (sentFor.length) {
        const back = await readBack(sentFor, query, pause);
        result.remaining = back.left;
        // sent, but what became of it could not be read: unknown, so a 收盤前平倉
        // waiting behind this one does not close it again
        for (const { account, code } of back.unread) {
            if (!result.unsettled?.some(u => u.code === code && sameAccount(u.account, account))) (result.unsettled ??= []).push({ account, code });
        }
    }
    for (const o of unsure) if (!result.remaining.some(x => x.code === o.code && sameAccount(x.account, o.account))) result.remaining.push(o);
    return result;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** The hold was lost (another 全平並取消 may run now): stop sending. */
function lost(result: FlattenResult): FlattenResult {
    result.notSent.push('全平並取消的執行權已失效（可能由背景執行接手），已停止，未再刪單或平倉；請核對委託與持倉');
    return result;
}

async function readBack(sentFor: { account: Account; order: FlattenOrder }[], query: ReturnType<typeof createAccountQuery>,
    wait: (ms: number) => Promise<void>): Promise<{ left: RemainingOrder[]; unread: FlattenOrder[] }> {
    const byAccount = new Map<Account, FlattenOrder[]>();
    for (const s of sentFor) byAccount.set(s.account, [...(byAccount.get(s.account) ?? []), s.order]);
    let left: RemainingOrder[] = [];
    let unread: FlattenOrder[] = [];
    for (const delay of READBACK_DELAYS_MS) {
        await wait(delay);
        left = [];
        unread = [];
        for (const [account, orders] of byAccount) {
            const type = account.account_type as 'S' | 'F';
            try {
                const raw = await bounded(query.read(type, account, current => fetchPositions(type, current)));
                const codes = orders.map(o => o.code);
                const plan = planFlatten(raw.map(r => ({ ...r, account })), { type: 'code', codes, account: account as AccountRef });
                left.push(...plan.orders);
                // a holding the plan cannot read (direction / quantity unclear,
                // both sides): never reported as closed
                for (const s of plan.skipped) {
                    const sent = orders.find(o => o.code === s.code);
                    if (sent && !plan.orders.some(o => o.code === s.code)) left.push({ ...sent, unconfirmed: true });
                }
            } catch {
                // unknown: everything sent for this account stays to be checked
                left.push(...orders.map(o => ({ ...o, unconfirmed: true })));
                unread.push(...orders);
            }
        }
        if (!left.length) break;
    }
    return { left, unread };
}

const lastPriceOf = (rows: readonly { code: string; last_price?: number }[], code: string) => Number(rows.find(r => r.code === code)?.last_price) || 0;

/** The limit that closes a stock like a market order: today's price limit
 * (sell 跌停, buy 漲停). Read now: the App's copy of a contract may be
 * yesterday's (the Mac slept through the day's update), whose limit the
 * exchange refuses. null: not known — nothing is sent at it. */
async function stockClosePrice(contract: ContractInfo, action: 'Buy' | 'Sell', last: number): Promise<number | null> {
    const today = (c: ContractInfo) => {
        const p = taipeiParts(Date.now());
        return c.update_date?.replaceAll('/', '-') === `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
    };
    const warrant = contract.security_type === 'WRT';
    const lookup = async () => {
        const c = await resolveContract(contract.code, contract.security_type ?? undefined);
        const underlying = c.underlying_code ?? contract.underlying_code;
        // a warrant's own lookup states no limits: its underlying's list does
        return warrant && underlying ? (await fetchWarrants(underlying, { code: contract.code })).find(w => w.code === contract.code) : c;
    };
    const fresh = await bounded(lookup()).catch(() => null);
    // not read: the App's copy, when it is today's
    const c = fresh && oddLotMarketablePrice(fresh, action) !== null ? fresh
        // without daily limits it is priced by a quote read now, not by the copy
        : today(contract) || hasNoDailyLimits(contract) ? contract : null;
    if (c && hasNoDailyLimits(c)) return readNoLimitPrice(c, action, last).then(p => p.price, () => null);
    // a warrant without limits takes no market order either: left to the user (權證規則)
    return c && Number(c.limit_up) < 99_000 ? oddLotMarketablePrice(c, action) : null;
}

type SentClose = Pick<FlattenClose, 'orders' | 'rests' | 'auction'>;
/** `last`: the last price in the position row just read (0: not known). */
async function sendClose(o: FlattenOrder, account: Account, serverMode: ServerModeGuard, beforeSend: () => void, last: number): Promise<SentClose> {
    const sent: SentClose = { orders: [], rests: false, auction: false };
    const note = (trade: Trade | null | undefined, unit: number, rests = inStockClosingAuction()) => {
        sent.orders.push({ id: trade?.order?.id ?? '', unit });
        if (rests) sent.rests = true;
        if (rests && inStockClosingAuction()) sent.auction = true;
    };
    const contract = await bounded(ensureContract(o.code).then(todaysContract)).catch(e => {
        throw Object.assign(new Error(`商品資料查詢失敗：${e instanceof Error ? e.message : String(e)}`), { mutationNotStarted: true });
    });
    if (o.market === 'futures') {
        beforeSend();
        if (!['FUT', 'OPT'].includes(contract.security_type ?? '') || (contract.target_code || contract.code) !== o.code)
            throw Object.assign(new Error('平倉商品不符'), { mutationNotStarted: true });
        // 範圍市價 + 平倉: the broker refuses closing more than is open
        note(await placeQuickOrder(contract, o.action, null, o.quantity, {
            source: 'auto', bypassRisk: true, account, ocType: 'Cover', serverMode, beforeSend,
            futuresPriceType: 'MKP',
        }), 1, false);
        return sent;
    }
    // stocks (現股): whole lots at market, the odd remainder as an
    // IntradayOdd limit at the price limit (零股沒有市價)
    const lots = Math.floor(o.quantity / 1000);
    const odd = o.quantity % 1000;
    // the price is read once, now, and only when one is needed
    let read: Promise<number | null> | undefined;
    const price = () => read ??= stockClosePrice(contract, o.action, last);
    // no market order in the closing call auction (a limit at the price limit
    // takes part in the 13:30 match instead), nor without daily limits
    const auction = inStockClosingAuction();
    const unlimited = hasNoDailyLimits(contract);
    const periodic = matchIntervalMin(contract) !== null;
    const lotPrice = lots > 0 && (auction || unlimited || periodic) ? await price() : null;
    if (lots > 0 && lotPrice === null && (unlimited || periodic || inStockClosingAuction(Date.now(), 0)))
        throw Object.assign(new Error(unlimited ? '沒有漲跌幅限制的商品不收市價單，又查不到報價、成交價或參考價，未送出' : `${periodic ? '分盤' : '收盤'}集合競價不收市價單，又查不到今天的漲跌停價，未送出`), { mutationNotStarted: true });
    if (lots > 0) {
        // like a market order it does not rest, except into the auction
        const orderType = lotPrice === null ? undefined : noLimitOrderType(contract);
        note(await placeQuickOrder(contract, o.action, lotPrice, lots, { source: 'auto', bypassRisk: true, account, serverMode, beforeSend,
            ...(orderType ? { orderType } : {}) }), 1000, orderType === 'ROD');
    }
    if (odd > 0) {
        // the whole lots already went out: say so (they are read back)
        const partial = lots > 0 ? { partialSent: lots * 1000 } : {};
        const limit = await price();
        if (limit === null) throw Object.assign(new Error(`零股 ${odd} 股需要漲跌停價，未送出`), { mutationNotStarted: true, ...partial });
        try {
            note(await placeQuickOrder(contract, o.action, limit, odd, { source: 'auto', bypassRisk: true, account, orderLot: 'IntradayOdd', serverMode, beforeSend }), 1);
        } catch (e) {
            throw Object.assign(e instanceof Error ? e : new Error(String(e)), partial);
        }
    }
    return sent;
}
