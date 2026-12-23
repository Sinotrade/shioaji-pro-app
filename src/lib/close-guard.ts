// src/lib/close-guard.ts — a position is reversed once (#722). A 反手 is an
// Auto order: sent on top of a close that is still out, it opens the other
// side. Shared by 持倉 平／反, 批次平倉 and (tracking only) 閃電 平倉:
// - `lockClose`: from the press until its orders are answered, a second press
//   of the same account + product does nothing, in any window;
// - `trackClose`: a close sent is remembered until the positions show it, at
//   most 2 minutes. Only 反手 waits for it (`reverseBlock`). A 平倉 is never
//   refused or made smaller here: the broker refuses closing more than is open.
// Nothing is stored; windows tell each other over a BroadcastChannel.

import type { Account } from './types/portfolio';
import type { Action } from './types/order';
import { SHARES_PER_LOT } from './odd-lot';
import { isOrderRefused } from './order-refusal';
import { secretMoney } from './privacy';
import { fmtStockLots } from './utils/format';
import { notify } from './trade';
import { remainingWorkingOrderQuantity } from './working-order-quantity';

type AccountRef = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;

const keyOf = (a: AccountRef, code: string) => `${a.account_type}:${a.broker_id}:${a.account_id}:${code}`;

export const CLOSE_BUSY = '這個商品前一次平倉或反手還在送出（可能在其他視窗）；等它送出後再按';

// ---- the press ----

const localHeld = new Set<string>();
/** Takes the product's lock at the press; the result gives it back. `null`:
 * another 平／反／批次平倉 of it is being sent, here or in another window. A
 * window that closes gives its locks back. */
export async function lockClose(a: AccountRef, code: string): Promise<(() => void) | null> {
    const key = keyOf(a, code);
    if (localHeld.has(key)) return null;
    localHeld.add(key);
    const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
    if (!locks?.request) return () => { localHeld.delete(key); };
    return new Promise(resolve => {
        locks.request(`sj-position-close:${key}`, { ifAvailable: true }, lock => {
            if (!lock) { localHeld.delete(key); resolve(null); return undefined; }
            return new Promise<void>(free => resolve(() => { localHeld.delete(key); free(); }));
        // no lock service answer: this window's own lock still holds, a close is not stopped
        }).catch(() => resolve(() => { localHeld.delete(key); }));
    });
}

// ---- closes that are out ----

const TRACK_MS = 120_000;
/** id → the product and until when it counts at most */
const out = new Map<string, { key: string; until: number }>();
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-closes-out') : null;
channel?.addEventListener('message', ({ data }: MessageEvent<{ ask?: true; id?: string; close?: { key: string; until: number } | null }>) => {
    // a window just opened: tell it what is out
    if (data?.ask) { for (const [id, close] of out) channel.postMessage({ id, close }); return; }
    if (typeof data?.id !== 'string') return;
    if (data.close) out.set(data.id, data.close); else out.delete(data.id);
});
channel?.postMessage({ ask: true });
import.meta.hot?.dispose(() => channel?.close());
function mark(id: string, close: { key: string; until: number } | null) {
    if (close) out.set(id, close); else out.delete(id);
    try { channel?.postMessage({ id, close }); } catch { /* a closed channel cannot fail an order */ }
}

/** A 平倉 or 反手 of this product is out: not answered, still open, of unknown
 * result, or filled and not in the positions yet. */
export function closeIsOut(a: AccountRef, code: string): boolean {
    const key = keyOf(a, code);
    for (const [id, c] of out) if (c.until <= Date.now()) out.delete(id);
    return [...out.values()].some(c => c.key === key);
}

/** One order of a close; `units`: shares or contracts, `per`: of one lot. */
export interface CloseLeg { orderId: string; units: number; per: number }
/** The orders `placeStockExitByShares` makes of `shares`: whole lots, then odd shares. */
export function stockLegs(shares: number, trades: readonly { order: { id: string } }[]): CloseLeg[] {
    const odd = shares % SHARES_PER_LOT;
    return [{ units: shares - odd, per: SHARES_PER_LOT }, { units: odd, per: 1 }].filter(l => l.units > 0)
        .flatMap((l, i) => (trades[i]?.order?.id ? [{ ...l, orderId: trades[i]!.order.id }] : []));
}

export interface TrackedClose {
    /** right before the order goes out */
    sending: () => void;
    /** its orders once answered; null: nothing was sent; undefined: not known */
    sent: (legs: readonly CloseLeg[] | null | undefined) => void;
}

/** Follows one 平倉／反手 for `units` shares or contracts, and says so when it
 * is refused after it was accepted (futures 99Q1: more than can be closed).
 * Never fails: what goes wrong here must not stop a close. */
export function trackClose(account: AccountRef, code: string, action: Action, units: number, word: '平倉' | '反手'): TrackedClose {
    const safe = <T>(fn: (x: T) => void) => (x: T) => { try { fn(x); } catch { /* the close goes on */ } };
    try {
        const t = follow(account, code, action, units, word);
        return { sending: safe<void>(t.sending), sent: safe(t.sent) };
    } catch { return { sending: () => undefined, sent: () => undefined }; }
}
function follow(account: AccountRef, code: string, action: Action, units: number, word: '平倉' | '反手'): TrackedClose {
    const id = `${Date.now()}-${Math.random()}`;
    // running already in the App: there long before the order goes out
    let store: typeof import('./trading-state') | null = null;
    const loaded = import('./trading-state').then(s => { store = s; }).catch(() => undefined);
    const state = () => store!.getTradingState();
    /** held in the direction this order takes away from */
    const held = () => state().positions.filter(p => p.account && keyOf(p.account, p.code) === keyOf(account, code)
        && (account.account_type !== 'S' || !('cond' in p) || !p.cond || p.cond === 'Cash'))
        .reduce((n, p) => n + (p.direction === action ? -p.quantity : p.quantity), 0);
    let before = 0;
    let shown = 0;
    let on = false;
    let off: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let legs: readonly CloseLeg[] | null = null;
    const told = new Set<string>();
    const end = () => { on = false; off?.(); off = null; clearTimeout(timer); mark(id, null); };
    const rowOf = (leg: CloseLeg) => state().trades.find(t => t.order.id === leg.orderId);
    const refused = (leg: CloseLeg) => { const t = rowOf(leg); return !!t && isOrderRefused(t) && !(t.status.deal_quantity > 0); };
    const filled = (leg: CloseLeg) => (rowOf(leg)?.status.deal_quantity ?? 0) * leg.per;
    const qty = (n: number) => secretMoney(account.account_type === 'S' ? fmtStockLots(n) : `${n} 口`);
    const look = () => {
        // closed, then opened again, must not look like a fill that is missing
        shown = Math.max(shown, before - held());
        if (!legs) return;
        for (const leg of legs) {
            if (told.has(leg.orderId) || !refused(leg)) continue;
            told.add(leg.orderId);
            const status = rowOf(leg)!.status;
            const why = status.msg?.trim() || `代碼 ${status.status_code}`;
            const others = legs.filter(l => l !== leg);
            const rest = units - leg.units;
            if (rest > 0 && !(others.length && others.every(refused))) {
                notify({ kind: 'err', title: `${word}有一部分失敗 ${code}`, body: `${qty(leg.units)} 沒有成立：${why}。這部分還沒平掉；另外 ${qty(rest)} ${
                    others.reduce((n, l) => n + filled(l), 0) >= rest ? '已成交' : '請看委託與成交回報'}。請核對持倉後再處理` });
            } else notify({ kind: 'err', title: `${word}失敗，部位還在 ${code}`,
                body: `這筆${word}單沒有成立：${why}。完全沒有成交，部位還在；請核對持倉後再處理` });
        }
        const over = legs.every(l => { const t = rowOf(l); return !!t && (refused(l) || (['Filled', 'Cancelled'].includes(t.status.status) && !remainingWorkingOrderQuantity(t))); });
        if (over && shown >= legs.reduce((n, l) => n + filled(l), 0)) end();
    };
    return {
        sending: () => {
            if (on) return; // the second order of a split stock close
            on = true;
            mark(id, { key: keyOf(account, code), until: Date.now() + TRACK_MS });
            timer = setTimeout(end, TRACK_MS);
            const watch = () => {
                if (!on || !store) return;
                before = held();
                off = store.subscribeTradingState(look);
                look();
            };
            if (store) watch(); else void loaded.then(watch).catch(() => undefined);
        },
        sent: answered => {
            if (answered === null) { end(); return; }
            if (!on || !answered?.length) return; // not known: counts until the time is up
            legs = answered;
            if (off) look();
        },
    };
}

/** For a 反手 with `action`: a check to run right before it is sent. It says why
 * the reverse must wait (an earlier close, or a stop／take exit of this
 * session that is out), or null. */
export async function reverseBlock(account: AccountRef, code: string, action: Action): Promise<() => string | null> {
    const [{ getExits, holdsLots }, { currentProtectionEnv }] = await Promise.all([import('./trigger-engine'), import('./protection-env')]);
    return () => {
        if (closeIsOut(account, code)) return '前一筆平倉或反手還沒有結果，或還沒反映到持倉，現在反手可能多送。請核對委託與持倉；最多約 2 分鐘後可以再按';
        const env = currentProtectionEnv();
        const exit = getExits().find(e => (!env || e.env === env) && keyOf(e.account, e.orderCode) === keyOf(account, code) && e.action === action && holdsLots(e));
        if (!exit) return null;
        return `停損停利的出場單已經送出，現在反手可能多送。${exit.status === 'unknown' ? '它的結果不明，請到條件單面板核對後按「我已核對」' : '等它有結果，或先刪除那張委託再反手'}`;
    };
}

/** Test hook. */
export function resetClosesOut() { out.clear(); localHeld.clear(); }
