// src/lib/conditional/flatten.ts — 全平並取消 (#226). In this order, for a
// chosen scope (此商品／此帳戶／全部帳戶):
// 1. stop the conditional orders (nothing new can be sent by them);
// 2. cancel the working orders (authoritative order listing) and wait for
//    each to be confirmed cancelled or (single futures/options) gone;
// 3. read the positions again (fills that happened meanwhile count) and close
//    exactly what is held: futures with 範圍市價 + 平倉 (Cover), stocks (現股
//    only) with market lots and a limit-price odd remainder.
// It never opens a position: every order closes a position that was just
// read, never more; a product whose cancel is not confirmed is not closed.
// 改這裡之前，先讀 docs/design/ux-guidelines.md〈交易安全〉。

import { isSharedOrder, otherBookNo, SharedOrderError, SHARED_ORDER_REASON } from '../shared-order';
import { createAccountQuery } from '../account-query';
import { cancelledByQuantity, readWithin } from '../cancel-verification';
import { canTrade } from '../account-tradable';
import { getAccountState } from '../account-store';
import { reportAccountMatches, reportCode, type AccountRef } from '../bracket-core';
import { reportBody } from '../portfolio-projection';
import { orderLookupOrdno } from '../order-report';
import { onOrderEvent } from '../stream';
import { ensureContract, getCachedContract } from '../contracts-cache';
import { secretAccount, secretMoney } from '../privacy';
import { CONFIRM_DOUBTFUL_CLOSE, quantityText } from './flatten-text';
import { cancelVerifiedOrder, fetchPositions, fetchTrades } from '../shioaji';
import { captureServerMode, type ServerModeGuard } from '../server-info-store';
import { placeQuickOrder } from '../trade';
import type { AccountedPosition, Account } from '../types/portfolio';
import type { Trade } from '../types/order';
import { remainingWorkingOrderQuantity } from '../working-order-quantity';

import { accountKey, cashShares, dealtLots, heldByFills, noteListedDeals, productOf } from './position-reads';
import { noteStockRead } from '../stock-holdings';

export { CONFIRM_DOUBTFUL_CLOSE, closeHowText, quantityText } from './flatten-text';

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
    /** the user checked and confirmed these closes: what the positions show, though
     * the fills named by `doubt` may be missing from it */
    confirmed?: readonly RemainingOrder[];
    /** 收盤前平倉: the market closed; nothing more is sent (#571) */
    closed?(): boolean;
    /** 收盤前平倉 that waited: the run before it does not know whether its close
     * of this product went out — its orders are not cancelled, nothing is closed */
    unsettled?(account: AccountRef, code: string): boolean;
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
    /** Read back after sending: what is still held of a product a close was
     * sent for (an IOC market order may fill only partly). */
    remaining: RemainingOrder[];
    /** 有帳戶的委託可能不完整（ordersMayBePartial），請使用者到原下單通路核對 */
    ordersMayBePartial?: boolean;
}

/** `unconfirmed`: the read-back failed — treat as still held until checked.
 * `doubt`: shown as held, but the `fills` may be missing from that: closing it
 * could sell up to `over` too many, so the user has to confirm the quantity. */
export type RemainingOrder = FlattenOrder & { unconfirmed?: boolean; doubt?: { fills: string; over: number } };

export interface FlattenPreviewData {
    positions: AccountedPosition[];
    trades: Trade[];
    /** accounts whose query failed (their part falls back to nothing) */
    failed: string[];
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
        const asked = performance.now();
        try {
            const [rows, trades] = await Promise.all([
                query.read(type, account, current => fetchPositions(type, current)).then(rows => { noteStockRead(account, rows, asked); return rows; }),
                query.read(type, account, current => fetchTrades(type, current, { refresh: true })),
            ]);
            out.positions.push(...rows.map(r => ({ ...r, account })));
            if (type === 'S') noteListedDeals(account, trades);
            out.trades.push(...trades.map(t => ({ ...t, order: { ...t.order, account: t.order.account ?? account } })));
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
/** The positions show a fill within 5.3 s as measured: read again this often for it. */
const FILL_REREADS = 6;
/** All those reads together: slow answers do not add up. */
const FILL_WAIT_MS = 10_000;
/** A buy listed this recently may not be shown yet; the computer's clock may be
 * off by 5 s. Only decides whether to wait for it and name it, never what is sold. */
const YOUNG_BUY_MS = 11_000;
/** Longest wait for the stock positions read before the cancels. */
const BASELINE_TIMEOUT_MS = 3000;
/** Waiting for a second read, when only that is missing. */
const SECOND_READ_MS = 7_000;

/** `fills` / `late` / `blocked`: account:code — a fill, a 9910, a refused cancel of a product this run closes.
 * `seen`: every stock fill since the start, never cleared: the orders are listed again for it.
 * `cancelled`: products with a confirmed cancel; `partial`: one of those orders filled in part meanwhile.
 * `stock`: shares (bought +, sold -) a cancelled stock order filled since it was listed. */
type Observation = { fills: Set<string>; seen: Set<string>; late: Set<string>; blocked: Set<string>; cancelled: Set<string>; partial: boolean; stock: { key: string; id: string; shares: () => number }[]; release: (() => void)[] };

/** Filled since its position was read. A futures report without the full code names the product by its root. */
const filled = (watch: Observation, key: string) => [...watch.fills].some(f => sameProduct(key, f));
const sameProduct = (key: string, fill: string) => fill.startsWith('S:') ? key === fill : key.startsWith(fill);

/** The watch outlives cancel verification, through the last close dispatch. */
export async function executeFlatten(scope: FlattenScope, hooks: FlattenHooks): Promise<FlattenResult> {
    const watch: Observation = { fills: new Set(), seen: new Set(), late: new Set(), blocked: new Set(), cancelled: new Set(), partial: false, stock: [], release: [] };
    watch.release.push(onOrderEvent(r => {
        if ((r.market !== 'futures' && r.market !== 'stock') || r.kind !== 'deal' || r.quantity <= 0) return;
        const type = r.market === 'futures' ? 'F' : 'S';
        for (const a of accountsFor(scope)) {
            if (a.account_type === type && reportAccountMatches(r, a as AccountRef) !== false)
                for (const to of type === 'S' ? [watch.fills, watch.seen] : [watch.fills]) to.add(`${type}:${a.broker_id}:${a.account_id}:${reportCode(r)}`);
        }
    }));
    try { return await flatten(scope, hooks, watch); } finally { watch.release.forEach(off => off()); }
}

const sendCancel = (t: Trade, account: Account, sameServer: ServerModeGuard, onSend?: () => void) =>
    cancelVerifiedOrder(t, account, { readTimeoutMs: FLATTEN_LISTING_TIMEOUT_MS, beforeSend: () => {
        if (!sameServer()) throw new Error('伺服器或模擬／正式模式已切換，未刪單');
        onSend?.();
    } });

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
        const row = await sendCancel(t, account, sameServer, () => {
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
        });
        if (row.status.deal_quantity > status.deal_quantity) watch.partial = true;
        if (off && row.status.status === 'Filled' && row.status.deal_quantity > 0
            && row.status.deal_quantity + row.status.cancel_quantity === order.quantity) gone = ended = true;
        // the read-back is the authority on a cancel, whatever else was answered
        if (!gone && row.status.status === 'Cancelled') return 'cancelled';
        if (row.status.status === 'Cancelled') ended = true;
    } catch (e) {
        if (!gone || (e as { mutationNotStarted?: boolean })?.mutationNotStarted) throw e;
    } finally {
        settled = true;
        if (gone && off) watch.release.push(off);
        else off?.();
    }
    return gone && (ended || !failed) ? 'gone' : 'blocked';
}

/** The same for a stock order: gone only when it is read back, or reported, as
 * filled in full. What it filled meanwhile is counted: the position may lag it. */
async function cancelStockForFlatten(t: Trade, account: Account, sameServer: ServerModeGuard, watch: Observation): Promise<'cancelled' | 'gone' | 'blocked'> {
    const { order, contract, status } = t;
    const listed = new Map((status.deals ?? []).map(d => [d.seq, d.quantity]));
    const detailed = [...listed.values()].reduce((a, q) => a + q, 0);
    const before = Math.max(status.deal_quantity || 0, detailed);
    let reported = detailed;
    const off = onOrderEvent(r => {
        const seq = r.kind === 'deal' ? reportBody(r)?.exchange_seq : undefined;
        if (r.kind !== 'deal' || r.market !== 'stock' || r.tradeId !== order.id || !reportAccountMatches(r, account as AccountRef)
            || r.action !== order.action || typeof seq !== 'string' || !seq || listed.has(seq) || !Number.isSafeInteger(r.quantity) || r.quantity <= 0) return;
        listed.set(seq, r.quantity);
        reported += r.quantity;
    });
    watch.release.push(off); // a report may still come after the answer
    let row: Trade | null = null, failure: unknown = null;
    try {
        row = await sendCancel(t, account, sameServer);
    } catch (e) {
        const { mutationNotStarted, code } = (e ?? {}) as { mutationNotStarted?: boolean; code?: string };
        if (mutationNotStarted || e instanceof SharedOrderError) throw e;
        failure = e;
        // refused (its read-back did not run): it may have ended before the cancel
        if (code !== 'CANCEL_UNCONFIRMED') {
            const rows = await readWithin(fetchTrades('S', account, { refresh: true, waitWarrants: false }), FLATTEN_LISTING_TIMEOUT_MS).catch(() => []);
            const same = rows.filter(x => x.order.id === order.id);
            if (same.length === 1) row = same[0]!;
        }
    }
    // read back as another order: it says nothing of this one
    if (row && (row.order.id !== order.id || row.order.quantity !== order.quantity || otherBookNo(order, row.order.ordno))) row = null;
    const dealtNow = () => Math.max(before, reported, row?.status.deal_quantity || 0);
    const dealt = dealtNow();
    watch.stock.push({ key: `S:${account.broker_id}:${account.account_id}:${contract.target_code || contract.code}`,
        id: order.id, shares: () => cashShares(t, dealtNow() - before) });
    const cancelled = Math.max(status.cancel_quantity || 0, row?.status.cancel_quantity || 0);
    const all = dealt + cancelled >= order.quantity;
    // filled in part, the rest cancelled: listed as Filled
    if (all && cancelled > (status.cancel_quantity || 0)) return 'cancelled';
    if (row && (row.status.status === 'Cancelled' || cancelledByQuantity(row)) && (all || !failure)) return 'cancelled';
    if (dealt > 0 && all && (reported + cancelled >= order.quantity || row?.status.status === 'Filled')) return 'gone';
    if (failure) throw failure;
    return 'blocked';
}

/** Today's fills per product, which the positions may miss: order and lots. */
function recentFills(trades: Trade[], scope: FlattenScope, account: Account): Map<string, string[]> {
    const recent = new Map<string, string[]>();
    for (const t of trades) {
        const code = productOf(t);
        if (!inScope(scope, account as AccountRef, code) || !cashShares(t, 1) || !dealtLots(t)) continue;
        recent.set(code, [...recent.get(code) ?? [], `${t.order.id}:${dealtLots(t)}`].sort());
    }
    return recent;
}

/** Shares bought moments ago per product: the positions may not show them yet. */
function youngBuys(rows: Trade[], recent: Map<string, string[]>): Map<string, number> {
    const bought = new Map<string, number>();
    for (const t of rows) for (const d of t.status.deals ?? []) {
        const n = cashShares(t, d.quantity);
        if (n > 0 && recent.has(productOf(t)) && Date.now() - d.ts * 1000 < YOUNG_BUY_MS) bought.set(productOf(t), (bought.get(productOf(t)) ?? 0) + n);
    }
    return bought;
}

/** What the shares held before the cancels leave open: `recent` fills they may
 * not have had yet; `rows`: the listing they were read with. */
type Doubt = { recent: Map<string, string[]>; rows: Trade[] };

/** Shares per product filled since `rows` were listed, by the cancelled orders
 * (their reports count too) and by any other. */
function filledSince(rows: Trade[], now: Trade[], cancelled: Observation['stock'], prefix: string): Map<string, number> {
    const per = new Map<string, { code: string; n: number }>();
    for (const { key, id, shares } of cancelled) if (key.startsWith(prefix)) per.set(id, { code: key.slice(prefix.length), n: shares() });
    const before = new Map(rows.map(t => [t.order.id, dealtLots(t)]));
    for (const t of now) {
        const n = cashShares(t, Math.max(0, dealtLots(t) - (before.get(t.order.id) ?? 0)));
        if (Math.abs(n) > Math.abs(per.get(t.order.id)?.n ?? 0)) per.set(t.order.id, { code: productOf(t), n });
    }
    const out = new Map<string, number>();
    for (const { code, n } of per.values()) if (n) out.set(code, (out.get(code) ?? 0) + n);
    return out;
}

const sameFills = (a: Trade[], b: Trade[]) => {
    const lots = (rows: Trade[]) => JSON.stringify(rows.map(t => [t.order.id, dealtLots(t)]).filter(r => r[1]).sort());
    return lots(a) === lots(b);
};

/** Cash shares held per product of one stock account: long +, short -. */
function heldShares(plan: FlattenPlan): Map<string, number> {
    return new Map(plan.orders.map(o => [o.code, o.action === 'Sell' ? o.quantity : -o.quantity]));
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
    // 2. cancel working orders, per account, and wait for each answer
    const { blocked } = watch;
    /** cash shares per stock account right before its cancels; null: not read */
    const held = new Map<Account, Map<string, number> | null>();
    const doubts = new Map<Account, Doubt>();
    /** the listing before the cancels: what filled since is counted from it */
    const firstRows = new Map<Account, Trade[]>();
    const list = (account: Account, ms = FLATTEN_LISTING_TIMEOUT_MS) => readWithin(query.read(account.account_type as 'S' | 'F', account,
        current => fetchTrades(account.account_type as 'S' | 'F', current, { refresh: true, waitWarrants: false })), ms);
    for (const account of accounts) {
        const type = account.account_type as 'S' | 'F';
        let trades: Trade[];
        try {
            trades = await list(account);
        } catch (e) {
            result.cancelFailed.push(`${account.account_type === 'F' ? '期貨' : '證券'}帳戶委託查詢失敗：${e instanceof Error ? e.message : String(e)}`);
            blocked.add(`${type}:${account.broker_id}:${account.account_id}:*`);
            continue;
        }
        const withAccount = (rows: Trade[]) => rows.map(t => ({ ...t, order: { ...t.order, account: t.order.account ?? account } }));
        let owned = withAccount(trades);
        // stock: what fills from here on is counted against the shares held now, a
        // later read may not show it yet. Listed again after that read: a fill in
        // between would be in both.
        if (type === 'S' && (workingInScope(owned, scope).length || recentFills(owned, scope, account).size)) {
            held.set(account, null);
            for (let i = 0; i < 3; i++) {
                const asked = performance.now();
                const shares = await readWithin(query.read(type, account, a => fetchPositions(type, a, BASELINE_TIMEOUT_MS)), BASELINE_TIMEOUT_MS)
                    .then(rows => { noteStockRead(account, rows, asked); return heldShares(planFlatten(rows.map(r => ({ ...r, account })), scope)); }, () => null);
                const again = shares && await list(account).catch(() => null);
                if (!again) break;
                const same = sameFills(owned, again);
                owned = withAccount(again);
                if (same) { held.set(account, shares); break; }
            }
            const recent = recentFills(owned, scope, account);
            if (recent.size) doubts.set(account, { recent, rows: owned });
        }
        firstRows.set(account, owned);
        if (ordersMayBePartial(owned, scope)) result.ordersMayBePartial = true;
        const working = workingInScope(owned, scope).filter(t => !unsettled(account, t.contract.target_code || t.contract.code));
        if (!working.length) continue;
        if (halted()) return result;
        if (hooks.stillOwned && !(await hooks.stillOwned())) return lost(result);
        // each cancel targets the row just read (verified, not resolved by id from older state)
        const counts = new Map<string, number>();
        for (const { order } of owned) counts.set(order.id, (counts.get(order.id) ?? 0) + 1);
        const answers = await Promise.allSettled(working.map(t => type === 'S' && counts.get(t.order.id) === 1
            ? cancelStockForFlatten(t, account, sameServer, watch)
            : cancelForFlatten(t, account, sameServer, counts.get(t.order.id) === 1, watch)));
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
    const settle = !!result.gone || watch.partial || watch.stock.some(f => f.shares() !== 0) || [...watch.cancelled].some(key => key.startsWith('F:') && filled(watch, key));
    for (let i = 0; settle && i < 2; i++) {
        watch.late.clear();
        watch.fills.clear();
        await (hooks.sleep ?? sleep)(2000);
        if (!watch.late.size && !watch.fills.size) break;
    }
    if (halted()) return result;
    const sentFor: { account: Account; order: FlattenOrder }[] = [];
    for (const account of accounts) {
        const type = account.account_type as 'S' | 'F';
        const prefix = `${type}:${account.broker_id}:${account.account_id}:`;
        if (blocked.has(prefix + '*')) continue;
        watch.fills.clear();
        // stock: held before the cancels, and what those orders filled since
        const base = held.get(account);
        let expected = new Map<string, number | null>();
        // the shares held before may have had a fill from right before them, or
        // not: counted from an earlier read when there is one, else only what is
        // sure is closed. Never decided by the time.
        const doubt = doubts.get(account);
        const listedFirst = firstRows.get(account) ?? [];
        /** products of which more may be held than is closed for certain */
        const unsure = new Set<string>();
        const young = doubt ? youngBuys(doubt.rows, doubt.recent) : new Map<string, number>();
        /** bought moments ago and not shown (yet) */
        const missing = new Map<string, number>();
        let first: Map<string, number> | null = null;
        let plan: FlattenPlan;
        try {
            const started = performance.now();
            for (let i = 0; ; i++) {
                // counted from what is read below
                if (type === 'S') watch.fills.clear();
                const noted = [...watch.seen].filter(f => f.startsWith(prefix));
                const rows = (doubt && base) || noted.length ? await list(account, BASELINE_TIMEOUT_MS).catch(() => null) : null;
                // not counted: the close is stopped and counted again before it goes out
                if (!rows) noted.forEach(f => watch.fills.add(f));
                const asked = performance.now();
                const raw = await bounded(query.read(type, account, current => fetchPositions(type, current)));
                if (type === 'S') noteStockRead(account, raw, asked);
                plan = planFlatten(raw.map(r => ({ ...r, account })), scope);
                const now = heldShares(plan);
                const added = filledSince(listedFirst, rows ?? [], watch.stock, prefix);
                expected = new Map();
                unsure.clear();
                missing.clear();
                first ??= now;
                let open = false;
                const wait = i < FILL_REREADS && performance.now() - started < FILL_WAIT_MS;
                for (const code of new Set([...added.keys(), ...doubt?.recent.keys() ?? []])) {
                    const more = added.get(code) ?? 0, n = now.get(code) ?? 0;
                    // bought moments ago, or by an order while it was cancelled
                    const bought = (young.get(code) ?? 0) + Math.max(0, more);
                    const absent = () => {
                        if (!bought || n !== (first!.get(code) ?? 0) || n < 0) return;
                        missing.set(code, bought);
                        open ||= wait;
                    };
                    if (!base) {
                        // nothing to count from: what is shown, less what may be gone
                        const by = heldByFills(account, code, listedFirst, more);
                        expected.set(code, by && by.sure);
                        if (by && n) unsure.add(code);
                        // certain and shown: nothing is missing
                        if (by && !(by.certain && by.total === n)) absent();
                        continue;
                    }
                    const before = base.get(code) ?? 0;
                    const recent = doubt?.recent.get(code);
                    if (!recent) {
                        expected.set(code, before + more);
                        open ||= n !== before + more && wait;
                        continue;
                    }
                    const by = heldByFills(account, code, doubt!.rows, more);
                    if (!by) { expected.set(code, null); continue; }
                    // the sure part goes out first and alone: too many would be refused as a whole
                    const confirmed = CONFIRM_DOUBTFUL_CLOSE && !by.certain && !by.sure && !more && hooks.confirmed?.some(o => o.code === code
                        && o.doubt?.fills === recent.join(';') && sameAccount(o.account, account as AccountRef)
                        && o.quantity === Math.abs(n) && o.action === (n > 0 ? 'Sell' : 'Buy'));
                    expected.set(code, confirmed ? n : by.certain ? by.total : by.sure);
                    if (confirmed) continue;
                    if (by.certain) {
                        // bought, and not shown yet
                        open ||= Math.abs(n) < Math.abs(by.total!) && wait;
                    } else if (by.sure !== n) {
                        unsure.add(code);
                        open ||= !!by.settling && performance.now() - started < SECOND_READ_MS;
                    }
                    if (!by.certain) absent();
                }
                if (!open) break;
                await (hooks.sleep ?? sleep)(REREAD_DELAY_MS);
                if (halted()) return result;
            }
        } catch (e) {
            result.notSent.push(`${type === 'F' ? '期貨' : '證券'}帳戶持倉查詢失敗，未平倉：${e instanceof Error ? e.message : String(e)}`);
            continue;
        }
        result.skipped.push(...plan.skipped.map(s => `${s.code}：${s.reason}`));
        // filled meanwhile, but the positions do not show it (yet): never left unsaid
        const shown = heldShares(plan);
        for (const [code, n] of expected) {
            const now = shown.get(code) ?? 0;
            if (plan.skipped.some(s => s.code === code) || watch.blocked.has(prefix + code)) continue;
            const absent = n === null ? 0 : now * n >= 0 ? Math.max(Math.abs(n) - Math.abs(now), missing.get(code) ?? 0) : 0;
            if (n === null ? now : !absent) continue;
            result.notSent.push(n === null
                ? `${code}：刪單時有成交，剩餘股數無法核對；請核對持倉`
                : `${code}：可能還有 ${secretMoney(absent)} 股還沒出現在持倉，未平倉；請核對持倉`);
            if (!plan.orders.some(o => o.code === code)) result.remaining.push({ account: account as AccountRef, code,
                action: n !== null && n < 0 ? 'Buy' : 'Sell', quantity: absent, market: 'stock', unconfirmed: true });
        }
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
            const left = expected.get(o.code);
            if (left === null) {
                result.notSent.push(`${o.code}：刪單時有成交，剩餘股數無法核對，未平倉；請核對持倉`);
                result.remaining.push(o); // nothing sent: 再平倉 reads it all again
                continue;
            }
            if (left !== undefined) {
                // never more than was held less what is known to have filled
                const most = Math.max(0, o.action === 'Sell' ? left : -left);
                if (most < o.quantity) {
                    if (doubt?.recent.has(o.code) && !unsure.has(o.code) && most) {
                        o = { ...o, quantity: most }; // counted from an earlier read: certain
                    } else result.skipped.push(`${o.code}：無法確認持倉已扣掉剛才的成交，${most ? `只平倉 ${secretMoney(quantityText(o.market, most))}` : '未平倉'}；請核對持倉後再平倉`);
                    if (!most) {
                        result.remaining.push(o);
                        continue;
                    }
                    o = { ...o, quantity: most };
                }
            }
            if (hooks.stillOwned && !(await hooks.stillOwned())) return lost(result);
            try {
                let stale = false;
                const guard = (later = false) => {
                    if (hooks.closed?.()) throw Object.assign(new Error('已過收盤'), { mutationNotStarted: true });
                    if (blocked.has(key)) throw Object.assign(new Error('刪單回報有變動，未平倉'), { mutationNotStarted: true });
                    // the odd part after the whole lots: those are what filled
                    stale = !later && filled(watch, key);
                    if (stale) throw Object.assign(new Error('持倉又有成交，請核對持倉'), { mutationNotStarted: true });
                };
                try {
                    guard();
                    await sendClose(o, account, sameServer, () => guard(), () => guard(true));
                } catch (e) {
                    // Only our own pre-dispatch veto permits a second sizing attempt.
                    if (!stale || !(e as { mutationNotStarted?: boolean })?.mutationNotStarted) throw e;
                    await (hooks.sleep ?? sleep)(REREAD_DELAY_MS);
                    for (const f of [...watch.fills]) if (sameProduct(key, f)) watch.fills.delete(f);
                    const asked = performance.now();
                    const fresh = await bounded(query.read(type, account, a => fetchPositions(type, a, 3000)))
                        .then(rows => { if (type === 'S') noteStockRead(account, rows, asked); return rows; })
                        .catch(() => { throw Object.assign(new Error('持倉查詢失敗，未平倉'), { mutationNotStarted: true }); });
                    const next = planFlatten(fresh.map(p => ({ ...p, account })), { type: 'code', codes: [o.code], account: o.account });
                    result.skipped.push(...next.skipped.map(s => `${s.code}：${s.reason}`));
                    guard();
                    if (!next.orders[0]) continue;
                    let again: FlattenOrder = next.orders[0];
                    if (type === 'S') {
                        // this read may miss the fill it is for: only what is sure
                        const rows = await list(account, BASELINE_TIMEOUT_MS).catch(() => null);
                        const by = rows && heldByFills(account, o.code, rows);
                        const quantity = Math.min(again.quantity, Math.max(0, (by?.sure ?? 0) * (again.action === 'Sell' ? 1 : -1)));
                        if (!quantity) {
                            result.skipped.push(`${o.code}：持倉又有成交，未平倉；請核對持倉後再平倉`);
                            result.remaining.push(again);
                            continue;
                        }
                        again = { ...again, quantity };
                        guard();
                    }
                    o = again;
                    if (hooks.stillOwned && !(await hooks.stillOwned())) return lost(result);
                    await sendClose(o, account, sameServer, () => guard(), () => guard(true));
                }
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
        const back = await readBack(sentFor, query, hooks.sleep ?? sleep);
        result.remaining.push(...back.left);
        // sent, but what became of it could not be read: unknown, so a 收盤前平倉
        // waiting behind this one does not close it again
        for (const { account, code } of back.unread) {
            if (!result.unsettled?.some(u => u.code === code && sameAccount(u.account, account))) (result.unsettled ??= []).push({ account, code });
        }
    }
    // still held and in doubt: named with what to confirm, as listed now
    for (const account of accounts.filter(a => a.account_type === 'S')) {
        const mine = result.remaining.filter(o => !o.unconfirmed && sameAccount(o.account, account as AccountRef));
        const now = mine.length ? await list(account, BASELINE_TIMEOUT_MS).catch(() => null) : null;
        if (!now || !sameServer()) continue;
        const recent = recentFills(now, scope, account);
        for (const o of mine) {
            const r = recent.get(o.code);
            const by = r && heldByFills(account, o.code, now);
            if (!r || !by || by.certain) continue; // counted: no question
            const over = o.quantity - Math.min(o.quantity, Math.abs(by.sure));
            if (over) result.remaining[result.remaining.indexOf(o)] = { ...o, doubt: { fills: r.join(';'), over } };
        }
    }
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
                const asked = performance.now();
                const raw = await bounded(query.read(type, account, current => fetchPositions(type, current)));
                if (type === 'S') noteStockRead(account, raw, asked);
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

/** `afterLots`: checked before the odd part when whole lots went out first. */
async function sendClose(o: FlattenOrder, account: Account, serverMode: ServerModeGuard, beforeSend: () => void, afterLots: () => void) {
    const contract = await bounded(ensureContract(o.code)).catch(e => {
        throw Object.assign(new Error(`商品資料查詢失敗：${e instanceof Error ? e.message : String(e)}`), { mutationNotStarted: true });
    }) as Awaited<ReturnType<typeof ensureContract>> & { limit_up?: number; limit_down?: number };
    if (o.market === 'futures') {
        beforeSend();
        if (!['FUT', 'OPT'].includes(contract.security_type ?? '') || (contract.target_code || contract.code) !== o.code)
            throw Object.assign(new Error('平倉商品不符'), { mutationNotStarted: true });
        // 範圍市價 + 平倉: the broker refuses closing more than is open
        await placeQuickOrder(contract, o.action, null, o.quantity, {
            source: 'auto', bypassRisk: true, account, ocType: 'Cover', serverMode, beforeSend,
            futuresPriceType: 'MKP',
        });
        return;
    }
    // stocks (現股): whole lots at market, the odd remainder as an
    // IntradayOdd limit at the price limit (零股沒有市價)
    const lots = Math.floor(o.quantity / 1000);
    const odd = o.quantity % 1000;
    if (lots > 0) await placeQuickOrder(contract, o.action, null, lots, { source: 'auto', bypassRisk: true, account, serverMode, beforeSend });
    if (odd > 0) {
        // the whole lots already went out: say so (they are read back)
        const partial = lots > 0 ? { partialSent: lots * 1000 } : {};
        const limit = o.action === 'Sell' ? contract.limit_down : contract.limit_up;
        if (!limit || !(limit > 0)) throw Object.assign(new Error(`零股 ${odd} 股需要漲跌停價，未送出`), { mutationNotStarted: true, ...partial });
        try {
            await placeQuickOrder(contract, o.action, limit, odd, { source: 'auto', bypassRisk: true, account, orderLot: 'IntradayOdd', serverMode, beforeSend: lots > 0 ? afterLots : beforeSend });
        } catch (e) {
            throw Object.assign(e instanceof Error ? e : new Error(String(e)), partial);
        }
    }
}
