// src/lib/close-guard.ts — a position is closed or reversed once. Shared by
// every 平倉／反手 button (持倉 平／反, 批次平倉, 閃電 平倉), across windows:
// - from the press until its orders are answered, a second press of the same
//   account + product does nothing (`lockClose`);
// - after that, closes the App sent, working or of unknown result keep their quantity
//   (`closesOut`): 反手 waits for them, 平倉 sends only what they leave.
// Other working orders (ladder, ticket, a take-profit limit) never stop a
// close: they are only named in its notice.

import type { Account } from './types/portfolio';
import type { AccountedTrade, Action, StockOrderLot } from './types/order';
import type { CloseGuard } from './trade';
import type { ClosesOut, SentExit } from './conditional/exit-intent';
import type { OrderProgram } from './execution/model';
import { betweenCloses, withFlattenLock } from './flash-flatten-restore';
import { isOddLot, SHARES_PER_LOT } from './odd-lot';
import { isOrderRefused } from './order-refusal';
import { orderNumber } from './order-status-label';
import { secretMoney } from './privacy';
import { fmtPrice, fmtStockLots } from './utils/format';
import { remainingWorkingOrderQuantity } from './working-order-quantity';
import type { ExitRecord } from './trigger-engine';
import { closeDoubtKey, RECLOSE_LABEL } from './close-doubt';
import { sessionOver } from './conditional/session';

type AccountRef = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;

export const CLOSE_BUSY = '這個商品前一次平倉或反手還在處理中（可能在其他視窗），這次沒有送出；等它有結果後再按';

/** 帳戶＋商品的平倉鎖（`code` 為可下單的代碼） */
export const closeLockKey = (a: AccountRef, code: string) => `${a.account_type}:${a.broker_id}:${a.account_id}:${code}`;

/** Takes the product's lock at the press; the result ends it. `null`: another
 * 平倉／反手 of it is still being handled, here or in another window. A window
 * that closes gives its locks back. */
export function lockClose(a: AccountRef, code: string): Promise<(() => void) | null> {
    return new Promise((resolve, reject) => {
        withFlattenLock(closeLockKey(a, code), () => new Promise<void>(release => resolve(release)))
            .then(ran => { if (!ran) resolve(null); }, reject);
    });
}

const perOf = (account_type: string, lot: string | undefined) =>
    account_type === 'S' && !isOddLot(lot as StockOrderLot | undefined) ? SHARES_PER_LOT : 1;

/** Reads the protections' exits; loaded at the press (the engines are running already). */
async function protectionExits(): Promise<() => SentExit[]> {
    const [{ getExits, holdsLots }, { getBackgroundPrograms }, { currentProtectionEnv }] = await Promise.all([
        import('./trigger-engine'), import('./execution/background'), import('./protection-env')]);
    // every exit is IOC or a day order: one of an ended session is over
    return () => sentExits(getExits().filter(holdsLots), getBackgroundPrograms(), currentProtectionEnv());
}

/** Stop／take orders the protections sent and that may still fill. */
function sentExits(exits: readonly ExitRecord[], programs: readonly OrderProgram[], env: string | null): SentExit[] {
    const out: SentExit[] = [];
    for (const e of exits) {
        if ((env && e.env !== env) || !(e.status === 'sending' || e.status === 'working' || (e.status === 'unknown' && !e.acknowledged))) continue;
        out.push({ id: e.id, at: e.at, account: e.account, orderCode: e.orderCode, action: e.action, orderId: e.orderId, unknown: e.status === 'unknown',
            units: Math.max(0, e.quantity - e.filled) * perOf(e.account.account_type, e.orderLot) });
    }
    for (const p of programs) {
        const { account: a, contract } = p.binding;
        if (env && `${p.binding.serverId}|${p.binding.env}` !== env) continue;
        // an order slot has no time of its own; the program changed when it was sent or later
        if (sessionOver(p.updatedAt, Date.now(), a.accountType === 'F' ? 'futures' : 'stock', true)) continue;
        const account = { account_type: a.accountType, broker_id: a.brokerId, account_id: a.accountId };
        for (const lv of p.levels) {
            for (const o of lv.orders) {
                // a plain 停損／停利 trigger is a level without an exit; what opens a position is no close
                if (o.role === 'entry' && (p.opens || p.kind === 'bracket' || p.kind === 'grid')) continue;
                if (!(o.status === 'pendingSubmit' || o.status === 'working' || (o.status === 'unknown' && !o.acknowledged)) || o.closed) continue;
                const spec = o.role === 'exit' ? lv.exit?.order : 'order' in lv.entry ? lv.entry.order : undefined;
                out.push({ id: `${p.id}|${o.key}`, at: p.updatedAt, account, orderCode: contract.orderCode, orderId: o.orderId ?? undefined, unknown: o.status === 'unknown',
                    action: o.role === 'entry' ? lv.side : lv.side === 'Buy' ? 'Sell' : 'Buy',
                    units: Math.max(0, o.qty - o.filled) * perOf(a.accountType, spec?.stockLot) });
            }
        }
    }
    return out;
}

const lotUnit = (t: AccountedTrade) => (t.account?.account_type === 'F' ? '口' : isOddLot(t.order.order_lot as StockOrderLot | undefined) ? '股' : '張');

/** Why a close or reverse is not sent, and what to do about it. */
function blockText(out: ClosesOut, reverse: boolean): string {
    const tail = reverse ? '，現在反手可能多送' : '，已經包含這次要平的數量';
    if (out.doubt) return `上一筆平倉結果不明，可能已經送出，這次沒有送出。${!out.doubt.ready ? `正在重新查詢委託與持倉，幾秒後可以按「${RECLOSE_LABEL}」`
        : `請先核對委託與持倉；確認沒有成立，按「${RECLOSE_LABEL}」`}${reverse ? '。反手要等它有結果' : ''}`;
    if (out.unknown) return `前面有平倉單的結果還沒確認${tail}，這次沒有送出。請到委託或條件單面板核對，確認沒有成立就按「我已核對」`;
    if (!out.order && out.protection) return `停損停利的出場單已經送出${tail}，這次沒有送出。等它有結果後再按`;
    if (out.order) {
        const t = out.order;
        const no = orderNumber(t);
        const word = out.protection ? '停損停利的出場委託' : '前一次的平倉委託';
        return `${word}還掛著：${t.contract.code} ${t.order.action === 'Buy' ? '買進' : '賣出'} ${secretMoney(`${remainingWorkingOrderQuantity(t)} ${lotUnit(t)}`)} @ ${fmtPrice(t.order.price)}${
            no ? `，委託 #${no}` : ''}。這次沒有送出；先刪除這張${out.protection ? '' : '平倉'}委託再${reverse ? '反手' : '平倉'}`;
    }
    return `前一筆平倉單還沒反映到持倉${tail}，這次沒有送出。等成交或刪單後再按`;
}

/** Said with a close that was sent while other orders of its side still rest. */
export function restingText(units: number, account_type: string, reverse: boolean): string {
    if (units <= 0) return '';
    const qty = secretMoney(account_type === 'S' ? fmtStockLots(units) : `${units} 口`);
    return `；場上還有 ${qty}同方向的委託沒成交，${reverse ? '之後成交會再加大反手後的部位'
        : account_type === 'S' ? '之後可能因庫存不足被拒' : '之後成交可能反向開新倉'}，不需要請刪單`;
}

export interface CloseUnits extends CloseGuard {
    /** How much of `units` may go out now; 0 with the reason. */
    room: (units: number) => { units: number; reason: string | null };
    /** What to say about other working orders of this side ('' when none). */
    resting: () => string;
}

/** How long a sent close is watched for a refusal that arrives after the answer. */
const REFUSAL_WATCH_MS = 120_000;

interface SentLeg { orderId: string; units: number; per: number }

/** Futures: a close above what can be closed is accepted first and refused by
 * a later report (99Q1), for the whole order. Say that the close failed; the
 * general order notice does not tell that the position is still held.
 * `legs`: the orders of this one press (stocks: whole lots and odd shares go
 * out apart), `whole` what they close together. */
function watchRefusal(leg: SentLeg, legs: readonly SentLeg[], whole: () => number, account_type: string, code: string, word: string, deps: {
    getTradingState: typeof import('./trading-state').getTradingState; subscribeTradingState: typeof import('./trading-state').subscribeTradingState;
    notify: typeof import('./trade').notify }) {
    let off = () => { /* not subscribed yet */ };
    let done = false;
    const rowOf = (id: string) => deps.getTradingState().trades.find(x => x.order.id === id);
    const refused = (id: string) => { const t = rowOf(id); return !!t && isOrderRefused(t) && !(t.status.deal_quantity > 0); };
    const qty = (units: number) => secretMoney(account_type === 'S' ? fmtStockLots(units) : `${units} 口`);
    const look = () => {
        const t = rowOf(leg.orderId);
        if (done || !t || !refused(leg.orderId)) return;
        done = true;
        off();
        const why = t.status.msg?.trim() || `代碼 ${t.status.status_code}`;
        const rest = whole() - leg.units;
        const others = legs.filter(l => l.orderId !== leg.orderId);
        if (rest > 0 && !(others.length && others.every(l => refused(l.orderId)))) {
            const filled = others.reduce((n, l) => n + (rowOf(l.orderId)?.status.deal_quantity ?? 0) * l.per, 0);
            deps.notify({ kind: 'err', title: `${word}有一部分失敗 ${code}`, body: `${qty(leg.units)} 沒有成立：${why}。這部分還沒平掉；另外 ${qty(rest)} ${
                filled >= rest ? '已成交' : '請看委託與成交回報'}。請核對持倉後再處理` });
            return;
        }
        deps.notify({ kind: 'err', title: `${word}失敗，部位沒有平掉 ${code}`,
            body: `這筆${word}單沒有成立：${why}。完全沒有成交，部位還在；請核對持倉後再處理` });
    };
    off = deps.subscribeTradingState(look);
    look();
    if (done) off(); else setTimeout(() => off(), REFUSAL_WATCH_MS);
}

export interface CloseGuardOptions {
    reverse?: boolean;
    /** the caller ends the protections itself and stops at an exit that is out (閃電) */
    protectionsHandled?: boolean;
    /** 「我已核對，重新平倉」: the close of unknown result no longer counts */
    recheck?: boolean;
}

/** The guard of one 平倉／反手. `held` reads the position being closed from the
 * newest rows (shares or contracts; 0 when it is gone or turned round). */
export async function closeGuard(account: AccountRef, code: string, action: Action, held: () => number,
    { reverse = false, protectionsHandled = false, recheck = false }: CloseGuardOptions = {}): Promise<CloseUnits> {
    const [{ closesOut, holdManualExit, holdsReady, liftDoubts, readAgain }, { getTradingState, subscribeTradingState }, { notify }, exits] = await Promise.all([
        import('./conditional/exit-intent'), import('./trading-state'), import('./trade'), protectionsHandled ? () => [] : protectionExits()]);
    await holdsReady;
    if (recheck) {
        const { doubt } = closesOut(account, code, action, exits());
        if (doubt?.ready) liftDoubts(doubt.ids);
    }
    const refuse = (o: ClosesOut) => {
        if (o.doubt && !o.doubt.ready) readAgain(account, o.doubt.ids, closeDoubtKey(account, code, action));
        return { units: 0, reason: blockText(o, reverse) };
    };
    /** the orders of this press, and how much they close together */
    const legs: SentLeg[] = [];
    let whole = 0;
    const room = (units: number) => {
        const now = held();
        if (now <= 0) return { units: 0, reason: '這個部位已經平掉或方向已變，這次沒有送出；請看最新的持倉' };
        const o = closesOut(account, code, action, exits());
        if (reverse) {
            if (o.units > 0) return refuse(o);
            return now * 2 === units ? { units, reason: null } : { units: 0, reason: '持倉數量剛剛變了，這次反手沒有送出；請看最新的持倉再按' };
        }
        const left = Math.min(units, now - o.units);
        return left > 0 ? { units: left, reason: null } : refuse(o);
    };
    return {
        room,
        resting: () => restingText(closesOut(account, code, action, exits()).resting, account.account_type, reverse),
        check: units => {
            const r = room(units);
            if (!legs.length) whole = Math.max(whole, units);
            return r.reason ?? (r.units < units ? '持倉或在途的平倉單剛剛變了，這次沒有送出；請再按一次' : null);
        },
        hold: order => {
            const settle = holdManualExit(order);
            return orderId => {
                settle(orderId);
                if (!orderId) return;
                const per = perOf(account.account_type, order.orderLot);
                const leg = { orderId, per, units: order.quantity * per };
                legs.push(leg);
                watchRefusal(leg, legs, () => whole, account.account_type, code, reverse ? '反手' : '平倉', { getTradingState, subscribeTradingState, notify });
            };
        },
    };
}

/** For a stop restore after an unfilled 平倉 (`closeId`): what tells it that a
 * newer close is out, and keeps it from running together with one. */
export async function restoreGuard(account: AccountRef, code: string, action: Action, closeId: () => string | null) {
    const { closedSince, closesOut, closesSent } = await import('./conditional/exit-intent');
    const from = closesSent(account, code);
    return {
        newerCloses: () => ({ sent: closesSent(account, code), filled: closedSince(account, code, action, from),
            out: (['Buy', 'Sell'] as const).some(side => closesOut(account, code, side, [], closeId()).units > 0) }),
        exclusive: <T>(fn: (taken: () => boolean) => Promise<T>) => betweenCloses(closeLockKey(account, code), fn),
    };
}
