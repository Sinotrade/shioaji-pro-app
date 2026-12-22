// src/lib/credit-close.ts — 了結信用部位（#263）：融資持倉以「融資賣出」、
// 融券持倉以「融券買進（回補）」平倉，條件一律沿用那本帳，絕不換成現股。
//
// 只有兩個手動入口會用到：持倉面板的「平」（placeStockExitByShares 帶
// creditCond）與下單面板的「融券回補」。兩者都由 placeStockOrder 的
// `creditClose` 送出（sendCreditClose：互斥、檢查、保留數量）；沒有帶的
// 「買進＋融券」照舊擋下（odd-lot 的 stockOrderProblem）。
//
// 當天新增的部位不能這樣平：《證券商辦理有價證券買賣融資融券業務操作辦法》
// 第 62 條規定償還委託要與原買賣紀錄相符，融資融券餘額是每日收市後才核算
// （第 48 條）；同日了結是「融資買進＋融券賣出」相抵（第 70 條）。所以可平量
// 只算昨日留下的，今天新增的不算。

import { SHARES_PER_LOT, isOddLot } from './odd-lot';
import { getApiBase } from './runtime';
import { knownServerInfo } from './server-info-store';
import { stockDayStart } from './stock-order-conditions';
import type { TradingState } from './trading-state';
import type { AccountedTrade, Action, StockOrderCond } from './types/order';
import { remainingWorkingOrderQuantity } from './working-order-quantity';

export type CreditCloseCond = 'MarginTrading' | 'ShortSelling';

export interface CreditCloseShape {
    account: { account_type: string; broker_id: string; account_id: string } | null | undefined;
    /** 持倉與委託的代碼 */
    code: string;
    cond: CreditCloseCond;
    /** 張 */
    lots: number;
}

export const CREDIT_NAME: Record<CreditCloseCond, string> = { MarginTrading: '融資', ShortSelling: '融券' };

/** 模擬環境的持倉與委託都不分信用別（後端負責人確認，2026-12-22） */
export const SIM_CREDIT_HINT = '模擬環境不區分現股、融資、融券，結果和正式環境不同';

export const CREDIT_CLOSE_TEXT = {
    simulation: `${SIM_CREDIT_HINT}，不能以融資、融券條件平倉；請先更新持倉，再以現股平倉`,
    shortSimulation: '模擬環境不區分融券，沒有融券持倉可以回補；融券買進會變成一般買進，未送出',
    mode: '伺服器模式（模擬／正式）尚未確認，暫不能了結融資、融券部位，請稍後再試',
    unknown: '持倉尚未確認或待對帳，無法確認融資、融券持倉；請先更新持倉',
    orders: '委託清單尚未確認或待對帳，無法確認是否已有平倉委託；請先更新委託',
    unsure: '今天已平過一部分，無法確認其餘是不是昨日留下的，請更新持倉後再試',
    busy: '同一個信用部位已有平倉委託正在送出，請等待結果；未送出',
    noLock: '此環境不支援跨視窗委託互斥（Web Locks），不能送出融資、融券平倉',
} as const;

/** 今天新增的部位為什麼不能平 */
export const creditSameDayText = (cond: CreditCloseCond) => cond === 'MarginTrading'
    ? '今天融資買進的部分，當天只能用融券賣出沖銷（資券相抵），或下一個交易日再以融資賣出平倉'
    : '今天融券賣出的部分，當天只能用融資買進沖銷（資券相抵），或下一個交易日再以融券買進回補';

/** 了結這個信用條件要用的買賣方向 */
export const creditCloseAction = (cond: CreditCloseCond): Action => (cond === 'MarginTrading' ? 'Sell' : 'Buy');

/** 這個方向＋條件是不是了結信用部位；是就回傳條件 */
export function creditCloseCond(action: Action | string | undefined, cond: StockOrderCond | string | undefined): CreditCloseCond | null {
    return (cond === 'MarginTrading' || cond === 'ShortSelling') && creditCloseAction(cond) === action ? cond : null;
}

export interface CreditCloseRoom {
    /** 持倉是確認過的快照，而且這本帳沒有待對帳 */
    known: boolean;
    /** 委託清單是確認過的快照（不知道有沒有平倉委託時不能送） */
    ordersKnown: boolean;
    /** 這本帳的股數（不含其他信用條件、其他帳戶） */
    heldShares: number;
    /** 其中昨日留下、今天可以用同一信用條件了結的股數 */
    closableShares: number;
    /** 今天已平過一部分，扣掉後無法確認是不是昨日留下的股數（不算在可了結） */
    unsureShares: number;
    /** 已被佔用的股數：在場上同方向、同條件（或條件不明）的委託，加上已送出、
     * 委託清單或持倉還沒反映的平倉 */
    workingShares: number;
}

type AccountKey = { account_type: string; broker_id: string; account_id: string };
type Book = Omit<CreditCloseShape, 'lots'>;
const same = (x: Partial<AccountKey> | null | undefined, a: AccountKey) => !!x && x.broker_id === a.broker_id
    && x.account_id === a.account_id && (x.account_type === undefined || x.account_type === a.account_type);
const confirmed = (q: TradingState['queries'][keyof TradingState['queries']] | undefined) => !!q && q.updatedAt !== null && !q.needsReconcile;

// ---- 已送出、還沒反映的平倉 ----
//
// 平倉送出前先保留數量，直到持倉反映成交、委託清單說明沒有成交，或確定沒有
// 送出。結果不明（逾時）時留著：至少 HOLD_MS，而且要在送出之後重新確認過
// 持倉與委託才放掉。各視窗用 BroadcastChannel 互相告知。

interface Hold { id: string; key: string; units: number; used: number; orderId: string | null; at: number }
const HOLD_MS = 60_000;
let holds: Hold[] = [];
/** 每本帳上次看到的股數：減少的部分是已反映的成交，從保留量扣掉 */
const lastHeld = new Map<string, number>();
let holdSeq = 0;
const windowId = Math.random().toString(36).slice(2);
const bookKey = (o: Book) => `${getApiBase()}|${o.account?.broker_id}|${o.account?.account_id}|${o.code}|${o.cond}`;

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-credit-close') : null;
const post = (m: unknown) => { try { channel?.postMessage(m); } catch { /* closed window */ } };
const validHold = (h: unknown): h is Hold => {
    const v = h as Partial<Record<keyof Hold, unknown>> | null;
    return !!v && typeof v.id === 'string' && typeof v.key === 'string' && Number.isSafeInteger(v.units) && Number.isSafeInteger(v.used)
        && (v.orderId === null || typeof v.orderId === 'string') && typeof v.at === 'number' && Number.isFinite(v.at);
};
const putHold = (h: Hold) => {
    if (!holds.some(x => x.key === h.key)) lastHeld.delete(h.key);
    const old = holds.find(x => x.id === h.id);
    // 已反映的部分各視窗自己算
    holds = old ? holds.map(x => x === old ? { ...x, orderId: h.orderId, at: h.at } : x) : [...holds, h];
};
channel?.addEventListener('message', event => {
    const d = event.data as { hold?: unknown; drop?: unknown; sync?: unknown } | null;
    if (validHold(d?.hold)) putHold(d.hold);
    else if (typeof d?.drop === 'string') holds = holds.filter(h => h.id !== d.drop);
    else if (d?.sync === true) for (const h of holds) post({ hold: h });
});
// 剛開的視窗：跟其他視窗要目前的保留量
post({ sync: true });
import.meta.hot?.dispose(() => channel?.close());

/** 保留一筆平倉的數量。回傳的函式：給委託編號＝已送出；null＝沒有送出；
 * undefined＝結果不明（留著） */
export function holdCreditClose(o: CreditCloseShape): (orderId: string | null | undefined) => void {
    const h: Hold = { id: `${windowId}-${++holdSeq}`, key: bookKey(o), units: o.lots * SHARES_PER_LOT, used: 0, orderId: null, at: Date.now() };
    putHold(h);
    post({ hold: h });
    return orderId => {
        if (orderId === null) {
            holds = holds.filter(x => x.id !== h.id);
            post({ drop: h.id });
            return;
        }
        const next = { ...h, orderId: orderId ?? null, at: Date.now() };
        putHold(next);
        post({ hold: next });
    };
}

/** Test hook */
export function resetCreditCloseHolds() { holds = []; lastHeld.clear(); }

/** 這本帳還保留著的股數與對應的委託編號；`held` 是目前已確認的持倉 */
function heldBack(key: string, held: number, trades: readonly AccountedTrade[], state: TradingState): { shares: number; ids: Set<string> } {
    const before = lastHeld.get(key);
    let filled = before === undefined ? 0 : Math.max(0, before - held);
    if (holds.some(h => h.key === key)) lastHeld.set(key, held); else lastHeld.delete(key);
    const ids = new Set<string>();
    let shares = 0;
    const now = Date.now();
    holds = holds.flatMap(h => {
        if (h.key !== key) return [h];
        const take = Math.min(filled, h.units - h.used);
        filled -= take;
        const used = h.used + take;
        const t = h.orderId ? trades.find(x => x.order.id === h.orderId) : undefined;
        const working = t ? remainingWorkingOrderQuantity(t) * SHARES_PER_LOT : 0;
        // 已結束又沒有全部成交的委託，只有成交的部分還要等持倉反映
        const ended = t && ['Cancelled', 'Failed', 'Inactive'].includes(t.status.status);
        const unreflected = Math.max(working, (ended ? Math.min(h.units, t.status.deal_quantity * SHARES_PER_LOT) : h.units) - used, 0);
        const reread = (state.queries.positions.updatedAt ?? 0) > h.at && (state.queries.orders.updatedAt ?? 0) > h.at;
        // 重新確認過之後，只剩仍在場上的量算數（例如已減量的限價單）
        const left = now - h.at > HOLD_MS && reread ? working : unreflected;
        if (left === 0) return [];
        shares += left;
        if (h.orderId) ids.add(h.orderId);
        return [{ ...h, used }];
    });
    return { shares, ids };
}

export function creditCloseRoom(o: Book, state: TradingState, nowMs = Date.now()): CreditCloseRoom {
    const a = o.account;
    const ordersKnown = confirmed(state.queries?.orders);
    if (!a || a.account_type !== 'S' || !o.code) return { known: false, ordersKnown, heldShares: 0, closableShares: 0, unsureShares: 0, workingShares: 0 };
    const rows = state.positions.filter(p => p.account && same(p.account, a) && p.code === o.code
        && 'cond' in p && p.cond === o.cond);
    const action = creditCloseAction(o.cond);
    const side: Action = action === 'Sell' ? 'Buy' : 'Sell';
    // quantity 是絕對值，昨餘不是（融券可能是負的）
    const yesterday = (p: object) => ('yd_quantity' in p ? Math.abs(p.yd_quantity as number) : NaN);
    const known = confirmed(state.queries?.positions)
        && !(state.positionIssues ?? []).some(i => i.code === o.code && (!i.account || same(i.account, a)) && (i.condition === undefined || i.condition === o.cond))
        && rows.every(p => !p.reconcileReason && p.direction === side && Number.isSafeInteger(p.quantity) && p.quantity > 0
            && Number.isSafeInteger(yesterday(p)));
    if (!known || !ordersKnown) return { known, ordersKnown, heldShares: 0, closableShares: 0, unsureShares: 0, workingShares: 0 };
    const orders = state.trades.filter(t => (t.account ? same(t.account, a) : same(t.order.account, a))
        && (t.contract.target_code || t.contract.code) === o.code && !isOddLot(t.order.order_lot)
        // 條件不明的委託也算（寧可少算可平量）
        && (!t.order.order_cond || t.order.order_cond === o.cond));
    const heldShares = rows.reduce((s, p) => s + p.quantity, 0);
    // 昨餘會不會隨今天的平倉減少沒有確認過：取「昨餘−今天已平的成交」與
    // 「持倉−今天新增的成交」較小的。寧可少平，差額列為無法確認
    const since = stockDayStart(nowMs);
    const filledToday = (way: Action) => orders.filter(t => t.order.action === way && !((t.status.order_ts ?? 0) > 0 && t.status.order_ts! < since))
        .reduce((s, t) => s + (t.status.deal_quantity || 0) * SHARES_PER_LOT, 0);
    const leftOver = rows.reduce((s, p) => s + yesterday(p), 0);
    const notNew = Math.max(0, Math.min(heldShares - filledToday(side), leftOver));
    const closableShares = Math.max(0, Math.min(notNew, leftOver - filledToday(action)));
    const pending = heldBack(bookKey(o), heldShares, state.trades, state);
    const workingShares = pending.shares + orders.filter(t => t.order.action === action && !pending.ids.has(t.order.id))
        .reduce((s, t) => s + remainingWorkingOrderQuantity(t) * SHARES_PER_LOT, 0);
    return { known, ordersKnown, heldShares, closableShares, unsureShares: notNew - closableShares, workingShares };
}

/** 這本信用帳現在還能了結的整張數（未確認回 null） */
export function creditCloseLots(o: Book, state: TradingState): number | null {
    const r = creditCloseRoom(o, state);
    return r.known && r.ordersKnown ? Math.max(0, Math.floor((r.closableShares - r.workingShares) / SHARES_PER_LOT)) : null;
}

export interface CreditClosePlan {
    /** 要送的整張數 */
    lots: number;
    /** 今天新增、不能這樣平的股數 */
    today: number;
    /** 今天已平過一部分，無法確認是不是昨日留下的股數 */
    unsure: number;
    /** 不足一張、不送的股數 */
    odd: number;
}
/** 「平」這一列要送多少：昨日留下的整張。已在途的委託不會讓張數自動變少（照樣擋下） */
export function creditClosePlan(o: Book, shares: number, state: TradingState): CreditClosePlan {
    const r = creditCloseRoom(o, state);
    const today = Math.min(shares, r.heldShares - r.closableShares - r.unsureShares);
    const unsure = Math.min(shares - today, r.unsureShares);
    const rest = shares - today - unsure;
    return { lots: Math.floor(rest / SHARES_PER_LOT), today, unsure, odd: rest % SHARES_PER_LOT };
}

/** 不能了結的白話原因；可以送回 null。送出前（確認之後）要再問一次。 */
export function creditCloseProblem(o: CreditCloseShape, state: TradingState,
    simulation: boolean | undefined = knownServerInfo()?.simulation): string | null {
    const name = CREDIT_NAME[o.cond];
    if (simulation === true) return o.cond === 'ShortSelling' ? CREDIT_CLOSE_TEXT.shortSimulation : CREDIT_CLOSE_TEXT.simulation;
    if (simulation !== false) return CREDIT_CLOSE_TEXT.mode;
    const r = creditCloseRoom(o, state);
    if (!r.known) return CREDIT_CLOSE_TEXT.unknown;
    if (!r.ordersKnown) return CREDIT_CLOSE_TEXT.orders;
    const verb = o.cond === 'ShortSelling' ? '回補' : '平倉';
    if (r.heldShares <= 0) return `這個帳戶沒有 ${o.code} 的${name}持倉，不能以${name}${o.cond === 'ShortSelling' ? '買進' : '賣出'}${verb}`;
    const sameDay = (r.closableShares + r.unsureShares < r.heldShares ? `；${creditSameDayText(o.cond)}` : '')
        + (r.unsureShares > 0 ? `；${CREDIT_CLOSE_TEXT.unsure}` : '');
    const taken = `${o.code} ${name}持倉已有同方向委託在場上或剛送出，扣掉後數量超過可${verb}的張數；請先核對委託與持倉，勿重複送出`;
    if (r.workingShares > 0 && r.closableShares < SHARES_PER_LOT && r.unsureShares > 0) return taken;
    if (!Number.isSafeInteger(o.lots) || o.lots <= 0) return `${name}部位只能以整張平倉${sameDay}`;
    const room = Math.max(0, Math.floor((r.closableShares - r.workingShares) / SHARES_PER_LOT));
    if (o.lots <= room) return null;
    if (o.lots * SHARES_PER_LOT > r.closableShares) return `${o.code} 的數量超過${name}持倉今天可${verb}的整張數${sameDay || '，請減少數量'}`;
    return taken;
}

const refused = (message: string) => Object.assign(new Error(message), { mutationNotStarted: true as const, tradingGateRejected: true as const });
const notSent = (e: unknown) => { const x = e as { mutationNotStarted?: boolean; tradingGateRejected?: boolean } | null; return !!(x?.mutationNotStarted || x?.tradingGateRejected); };

/** 送出一筆信用部位平倉。同一本帳一次只送一筆（跨視窗 Web Lock，同刪改單）；
 * `gate` 由呼叫端在請求離開前呼叫（可重複呼叫）：核對、執行呼叫端自己的檢查，
 * 再保留數量。 */
export async function sendCreditClose<T extends { order?: { id?: string } }>(o: CreditCloseShape, getState: () => TradingState,
    send: (gate: (callerCheck?: () => void) => void) => Promise<T>): Promise<T> {
    if (typeof navigator === 'undefined' || !navigator.locks) throw refused(CREDIT_CLOSE_TEXT.noLock);
    return await navigator.locks.request(`sj-credit-close:${bookKey(o)}`, { ifAvailable: true }, async lock => {
        if (!lock) throw refused(CREDIT_CLOSE_TEXT.busy);
        const check = () => {
            const problem = creditCloseProblem(o, getState());
            if (problem) throw refused(problem);
        };
        check();
        let settle: ReturnType<typeof holdCreditClose> | null = null;
        const gate = (callerCheck?: () => void) => {
            // 重複呼叫只換掉自己的保留，不會累加
            settle?.(null);
            settle = null;
            check();
            callerCheck?.();
            settle = holdCreditClose(o);
        };
        const done = (id: string | null | undefined) => (settle as ReturnType<typeof holdCreditClose> | null)?.(id);
        try {
            const trade = await send(gate);
            done(trade?.order?.id);
            return trade;
        } catch (e) {
            done(notSent(e) ? null : undefined);
            throw e;
        }
    });
}
