// src/lib/order-split.ts — 期貨、選擇權超過期交所每筆口數上限時，拆成幾筆送出
//
// 原則：單別、價格、總口數照使用者的設定，只拆筆數。
// - 整個 App 一個開關（自動拆單），預設開啟。
// - 一筆一筆送：前一筆被接受才送下一筆，不等成交（和鋪單、批次平倉一樣，不另外設間隔）。
// - 任何一筆被退、結果不明、使用者刪單：停止送後面的，不重送。
// - 每次拆單留下當天的紀錄（口數與委託編號，沒有價格與金額），App 關閉後仍看得到送了幾口；
//   沒有送的之後不會自動送出。
// 這裡不送單：`send` 由呼叫端提供。

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AccountRef } from './bracket-core';
import { sameTradingDay, taipeiParts } from './conditional/session';
import { getApiBase } from './runtime';
import { knownServerInfo } from './server-info-store';
import { exchangeNow } from './exchange-clock';
import { futuresGap, futuresGapNotice } from './futures-gap';
import { classifyOrderError } from './order-outcome';
import { unknownOrderId } from './order-refusal';
import { trackSplit, type RunningSplit } from './order-split-stop';
import { conditionLimitProblem, LOT_BOUND, lotBound, MARKET_LIMIT, taifexSession } from './taifex-order-limit';
import type { ContractBase } from './types/contract';
import type { Action, FuturesPriceType, OrderType, Trade } from './types/order';

// ---- 開關 ----

const SETTING_KEY = 'sj-pro-order-auto-split';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

export function getAutoSplit(): boolean {
    try { return globalThis.localStorage?.getItem(SETTING_KEY) !== '0'; } catch { return true; }
}
export function setAutoSplit(on: boolean): void {
    try { globalThis.localStorage?.setItem(SETTING_KEY, on ? '1' : '0'); } catch { /* 配額滿：維持原本的設定 */ }
    emit();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const subscribeAutoSplit = subscribe;
export const useAutoSplit = () => useSyncExternalStore(subscribe, getAutoSplit);

// ---- 怎麼拆 ----

/** 開倉最多拆幾筆；平倉以部位為限，不設筆數上限 */
export const MAX_ENTRY_PARTS = 20;

export interface SplitOrder {
    price_type: FuturesPriceType;
    order_type?: OrderType;
    quantity: number;
    /** 會增加部位的委託（含判斷不出來的）；平倉 false */
    entry: boolean;
}

const isTaifex = (c: ContractBase) => c.security_type === 'FUT' || c.security_type === 'OPT';
const SESSION = { day: '日盤', night: '盤後' } as const;
const KIND = { MKT: '市價', LMT: '限價', MKP: '範圍市價' } as const;

/** 上限看哪一盤：收盤後還不收單的時段照剛收的日盤（同 lotLimitProblem），不收單由 futures-gap 說明。 */
const limitSession = (c: ContractBase, now: number) => futuresGap(c, now, 0) ? 'day' as const : taifexSession(c, now).session;

/** 現在這個單別每筆最多幾口。 */
export function partLimit(c: ContractBase, price_type: FuturesPriceType, now = exchangeNow()): number {
    const bound = isTaifex(c) ? lotBound(c) : Number.POSITIVE_INFINITY;
    return price_type === 'MKT' && isTaifex(c) ? Math.min(bound, MARKET_LIMIT[limitSession(c, now)]) : bound;
}

/** 現在送的是預約單（週末、05:01–08:30、沒有夜盤的商品收盤後）：不拆。國定假日不知道。 */
export function reservationTime(c: ContractBase, now = exchangeNow()): boolean {
    const s = taifexSession(c, now);
    if (s.trading) return false;
    const p = taipeiParts(now);
    const m = p.h * 60 + p.mi;
    if (p.dow === 0 || p.dow === 6) return true;
    if (m >= 12 * 60) return s.session === 'day' && m >= 17 * 60 + 15;
    return m >= 5 * 60 + 1 && m < (c.code.startsWith('TJF') ? 465 : 510);
}

const limitText = (c: ContractBase, t: FuturesPriceType, now: number) =>
    `${t === 'MKT' ? SESSION[limitSession(c, now)] : ''}${KIND[t]}每筆最多 ${partLimit(c, t, now)} 口`;

/** 這筆委託怎麼送：每筆的口數，或不能送的原因。沒有超過上限就是原本的一筆。 */
export function splitParts(c: ContractBase, o: SplitOrder, opts: { auto?: boolean; now?: number } = {}): { parts: number[] } | { problem: string } {
    const now = opts.now ?? exchangeNow();
    const limit = partLimit(c, o.price_type, now);
    if (!isTaifex(c) || !(o.quantity > limit)) return { parts: [o.quantity] };
    const why = `${limitText(c, o.price_type, now)}（期交所規定），這筆 ${o.quantity} 口沒有送出`;
    if (o.order_type === 'FOK') return { problem: `${why}；FOK 要全部成交，不能拆單，請改用 ROD、IOC 或減少口數` };
    if (reservationTime(c, now)) return { problem: `${why}；現在送的是預約單，不自動拆單，請自己分幾張送` };
    if (!(opts.auto ?? getAutoSplit())) return { problem: `${why}；可以開啟「自動拆單」，或減少口數` };
    const n = Math.ceil(o.quantity / limit);
    if (o.entry && n > MAX_ENTRY_PARTS) return { problem: `${why}；要拆成 ${n} 筆，超過一次最多 ${MAX_ENTRY_PARTS} 筆，請減少口數` };
    return { parts: Array.from({ length: n }, (_, i) => i < n - 1 ? limit : o.quantity - limit * (n - 1)) };
}

const notSent = (message: string) => Object.assign(new Error(message), { mutationNotStarted: true as const });

// ---- 反手（送出在 reverse-split.ts） ----

export interface ReversePlan { close: number[]; open: number[] }

/** 這個反手要分開送時的各筆口數；不必分開（一筆 2 倍口數就好）回 null；不能送丟出原因。 */
export function reversePlan(contract: ContractBase, quantity: number): ReversePlan | null {
    const whole = splitParts(contract, { price_type: 'MKT', order_type: 'IOC', quantity: quantity * 2, entry: true });
    if ('problem' in whole) throw notSent(whole.problem);
    if (whole.parts.length === 1) return null;
    const part = (entry: boolean) => {
        const how = splitParts(contract, { price_type: 'MKT', order_type: 'IOC', quantity, entry });
        if ('problem' in how) throw notSent(how.problem);
        return how.parts;
    };
    return { close: part(false), open: part(true) };
}

/** 「5＋5＋2」；筆數多時「5×20＋2」 */
export function partsText(parts: readonly number[]): string {
    if (parts.length <= 4) return parts.join('＋');
    const last = parts.at(-1)!;
    const same = parts.filter(p => p === parts[0]).length;
    return `${parts[0]}×${same}${same < parts.length ? `＋${last}` : ''}`;
}

/** 依送出順序寫出每一筆：「5 口、3 口」；超過 3 筆時相同的合併：「5 口 × 6 筆、2 口 × 1 筆」 */
export function partsList(parts: readonly number[]): string {
    if (parts.length <= 3) return parts.map(p => `${p} 口`).join('、');
    const groups: [number, number][] = [];
    for (const p of parts) {
        const g = groups.at(-1);
        if (g?.[0] === p) g[1]++; else groups.push([p, 1]);
    }
    return groups.map(([p, n]) => `${p} 口 × ${n} 筆`).join('、');
}

/** 送出前給使用者看的內容。`steps` 的口數就是之後照著送的那一份，不另外算。 */
export interface SendPlan {
    steps: readonly { label: string; parts: readonly number[] }[];
    /** 單別：市價、範圍市價、限價 */
    type: string;
    note?: string;
}
/** 「平倉賣出」「開倉買進」；自動倉別只寫買賣 */
export const stepLabel = (action: Action, octype?: string) =>
    `${octype === 'Cover' ? '平倉' : octype === 'New' ? '開倉' : ''}${action === 'Buy' ? '買進' : '賣出'}`;
export const priceTypeText = (t: FuturesPriceType, order_type?: OrderType) => t === 'LMT' && order_type ? `${KIND.LMT} ${order_type}` : KIND[t];
export function planSummary(plan: SendPlan): string {
    const n = plan.steps.reduce((s, x) => s + x.parts.length, 0);
    return `共 ${n} 筆（${plan.type}），依序送出；各筆成交價可能不同${plan.note ? `。${plan.note}` : ''}`;
}
/** 同樣的內容寫成一段（沒有確認視窗的地方） */
export const planText = (plan: SendPlan) => `${plan.steps.map(s => `${s.label} ${partsList(s.parts)}`).join('，再')}，${planSummary(plan)}`;
export const REVERSE_NOTE = '平倉沒有全部完成就不會開倉';
export const PLAN_CHANGED = '已換盤或口數改變，拆單的筆數和剛才顯示的不同，沒有送出，請重新確認';

/** 平倉要拆成幾筆時，按鈕旁的那一行（沒有開下單確認時用）；不必拆回 null */
export function closeSplitLine(c: ContractBase, quantity: number): string | null {
    const how = splitParts(c, { price_type: 'MKT', order_type: 'IOC', quantity, entry: false });
    return 'parts' in how && how.parts.length > 1 ? `平倉市價拆 ${how.parts.length} 筆：${partsList(how.parts)}，成交價可能不同` : null;
}

/** 換盤、開始收單都在整分（或前後 5 秒）：對齊交易所時間每 5 秒重算一次，正好落在交界上。 */
const TICK_MS = 5_000;
export function useSessionClock(): void {
    const [, tick] = useState(0);
    useEffect(() => {
        let id: ReturnType<typeof setTimeout>;
        const next = () => { id = setTimeout(() => { tick(n => n + 1); next(); }, TICK_MS - exchangeNow() % TICK_MS); };
        next();
        return () => clearTimeout(id);
    }, []);
}

/** 畫面上寫的各筆口數；不能送時是空的。送出時帶回去核對，和要送的不同就不送。 */
export const shownParts = (c: ContractBase, o: SplitOrder, auto?: boolean): number[] => {
    const how = splitParts(c, o, { auto });
    return 'parts' in how ? how.parts : [];
};

/** 數量旁的那一行：時段優先，再來是口數。 */
export function splitLine(c: ContractBase, o: SplitOrder, opts: { auto?: boolean; now?: number } = {}): { text: string; tone: 'muted' | 'info' | 'warn' } | null {
    if (!isTaifex(c)) return null;
    const now = opts.now ?? exchangeNow();
    const gap = futuresGapNotice(c, { rangeMarket: o.price_type === 'MKP' }, now);
    if (gap?.blocks) return { text: gap.text, tone: 'warn' };
    const limit = limitText(c, o.price_type, now);
    if (o.quantity > partLimit(c, o.price_type, now)) {
        // 超過時省略時段：最窄的下單面板也要看得到後半句
        const over = `每筆最多 ${partLimit(c, o.price_type, now)} 口`;
        const how = splitParts(c, o, { ...opts, now });
        if ('parts' in how) return { text: `${KIND[o.price_type]}拆 ${how.parts.length} 筆：${partsList(how.parts)}，成交價可能不同`, tone: 'info' };
        const auto = opts.auto ?? getAutoSplit();
        const rest = o.order_type === 'FOK' ? 'FOK 不能拆單' : reservationTime(c, now) ? '預約單請分幾張送'
            : auto ? `一次最多拆 ${MAX_ENTRY_PARTS} 筆` : '不會送出';
        return { text: `${over}，${rest}`, tone: 'warn' };
    }
    if (gap) return { text: gap.text, tone: 'info' };
    return partLimit(c, o.price_type, now) >= LOT_BOUND.futures ? null : { text: limit, tone: 'muted' };
}

/** 條件單觸發時一定送不出去（建立、修改時就擋）。自動拆單開啟時改看筆數，
 * 用最小的上限（夜盤）算；附停損停利的進場單不拆，照舊整筆看。 */
export function conditionProblem(c: ContractBase, t: Parameters<typeof conditionLimitProblem>[1] & { bracket?: boolean }, auto = getAutoSplit()): string | null {
    const problem = conditionLimitProblem(c, t);
    if (!problem || t.bracket || !auto) return problem;
    const limit = t.market ? Math.min(MARKET_LIMIT.night, lotBound(c)) : lotBound(c);
    const n = Math.ceil(t.quantity / limit);
    return t.entry && n > MAX_ENTRY_PARTS ? `這張 ${t.quantity} 口觸發時最多要拆成 ${n} 筆，超過一次最多 ${MAX_ENTRY_PARTS} 筆；請減少口數` : null;
}

/** 觸發時可能超過每筆上限的條件單（市價用夜盤的上限算）：背景執行還不會拆單，留在這個視窗。 */
export const mayNeedSplit = (c: ContractBase, t: { quantity: number; market: boolean }) =>
    isTaifex(c) && t.quantity > (t.market ? Math.min(MARKET_LIMIT.night, lotBound(c)) : lotBound(c));

/** 背景持續執行開著、但這張留在本視窗時要先說清楚 */
export const STAYS_IN_WINDOW = '這筆超過單筆上限，需要拆單，請保持 App 開啟';
/** 已經在背景的條件單不能變成要拆單的口數 */
export const BACKGROUND_NO_SPLIT = '背景執行還不會拆單，這個口數觸發時可能超過期交所每筆上限而送不出去；請先取消背景的這張，再重新設定（由本視窗執行，需保持 App 開啟）';

// ---- 紀錄（當天） ----

const RECORDS_KEY = 'sj-pro-order-splits';
/** 送單最久等多久才有結果；超過就是 App 中途關閉 */
const STALE_MS = 60_000;

export interface SplitRecord {
    id: string;
    env: string;
    account: AccountRef;
    code: string;
    action: Action;
    total: number;
    /** 券商接受的口數 */
    sent: number;
    /** 送出後結果不明的口數 */
    unknown: number;
    orderIds: string[];
    state: 'sending' | 'done' | 'stopped';
    reason?: string;
    at: number;
}

export const unsentOf = (r: SplitRecord) => Math.max(0, r.total - r.sent - r.unknown);

let cachedRaw: string | null | undefined;
let cached: SplitRecord[] = [];
/** 今天的拆單，新的在後面。 */
export function getSplitRecords(now = Date.now()): SplitRecord[] {
    let raw: string | null = null;
    try { raw = globalThis.localStorage?.getItem(RECORDS_KEY) ?? null; } catch { /* 沒有儲存空間 */ }
    if (raw !== cachedRaw) {
        cachedRaw = raw;
        try {
            const list = JSON.parse(raw ?? '[]') as SplitRecord[];
            cached = Array.isArray(list) ? list.filter(r => r && typeof r.id === 'string' && typeof r.at === 'number' && Array.isArray(r.orderIds)) : [];
        } catch { cached = []; }
    }
    // 同一份資料回傳同一個陣列（useSyncExternalStore 靠這個判斷有沒有變）
    if (cached.some(r => !sameTradingDay(r.at, now))) cached = cached.filter(r => sameTradingDay(r.at, now));
    return cached;
}

/** 送到一半 App 就關閉了：正在送的那一筆結果不明，其餘沒有送。 */
export const splitInterrupted = (r: SplitRecord, now = Date.now()) => r.state === 'sending' && now - r.at > STALE_MS;

function save(r: SplitRecord) {
    const list = [...getSplitRecords().filter(x => x.id !== r.id), r].slice(-50);
    try { globalThis.localStorage?.setItem(RECORDS_KEY, JSON.stringify(list)); } catch { /* 配額滿：照送，只是沒有紀錄 */ }
    emit();
}

/** 使用者看過、收起這一筆。 */
export function dismissSplitRecord(id: string): void {
    try { globalThis.localStorage?.setItem(RECORDS_KEY, JSON.stringify(getSplitRecords().filter(r => r.id !== id))); } catch { /* 沒有儲存空間 */ }
    emit();
}

/** 沒有全部送完的拆單：已送、不明、沒送各幾口。 */
export function splitRecordText(r: SplitRecord): string {
    // App 中途關閉時，正在送的那一筆不知道結果，不能說「沒有送出」
    const cut = r.state === 'sending';
    return `拆單${cut ? '期間 App 關閉' : '中途停止'}：${r.action === 'Buy' ? '買' : '賣'} ${r.total} 口，已送 ${r.sent} 口${
        r.unknown ? `、${r.unknown} 口結果不明` : ''}、${unsentOf(r)} 口${cut ? '沒有確認送出' : '沒有送出'}，不會自動補送`;
}

/** 放在下一筆要送的內容旁邊：只寫送了幾口，全文在提示與通知 */
export const splitRecordShort = (r: SplitRecord) =>
    `上次只送 ${r.sent}／${r.total} 口${r.unknown ? `，${r.unknown} 口不明` : ''}，不會補送`;

export const useSplitRecords = () => useSyncExternalStore(subscribe, getSplitRecords);

if (typeof window !== 'undefined') {
    window.addEventListener('storage', e => { if (e.key === SETTING_KEY || e.key === RECORDS_KEY) emit(); });
}

export { splitRunning, stopSplits } from './order-split-stop';

// ---- 依序送出 ----

export interface SplitOutcome {
    trades: Trade[];
    parts: number;
    total: number;
    sent: number;
    unknown: number;
    /** 確定沒有送出、也不會再送的口數 */
    unsent: number;
    /** 中途停止的原因 */
    stopped?: string;
    /** 結果不明的那一筆的錯誤（可能帶委託編號、送出的內容），之後用來找到那筆委託 */
    unknownError?: unknown;
}

/** 確定沒有送出；其他錯誤（逾時、伺服器沒等到券商結果）都當成可能已經成立。 */
const notStarted = (e: unknown) => classifyOrderError(e) === 'not-sent' || (e as { tradingGateRejected?: boolean } | null)?.tradingGateRejected === true;
const textOf = (e: unknown) => e instanceof Error ? e.message : String(e);

/** 依序送出 `parts`。第一筆就沒有成功：原樣丟出那個錯誤（訊息補上其餘口數沒有送）。
 * 之後才停止：回傳已送、結果不明與未送的口數。
 * `check`：每一筆送出前用本機資料再看一次，回傳原因就停止。 */
export async function sendParts(job: { contract: ContractBase; account: AccountRef; action: Action; parts: readonly number[] },
    send: (quantity: number, index: number) => Promise<Trade>,
    check?: (quantity: number, sentIds: readonly string[]) => string | null | Promise<string | null>): Promise<SplitOutcome> {
    const { parts } = job;
    const total = parts.reduce((s, p) => s + p, 0);
    const { account_type, broker_id, account_id } = job.account;
    const run: RunningSplit & { record: SplitRecord } = { stop: null, record: {
        id: `sp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, env: `${getApiBase()}|${knownServerInfo()?.simulation ? 'simulation' : 'production'}`, account: { account_type, broker_id, account_id },
        code: job.contract.target_code || job.contract.code, action: job.action, total, sent: 0, unknown: 0, orderIds: [], state: 'sending', at: Date.now(),
    } };
    const note = (patch: Partial<SplitRecord>) => {
        run.record = { ...run.record, ...patch, at: Date.now() };
        if (parts.length > 1) save(run.record);
    };
    const trades: Trade[] = [];
    const stopped = (reason: string): SplitOutcome => {
        note({ state: 'stopped', reason });
        return { trades, parts: parts.length, total, sent: run.record.sent, unknown: run.record.unknown, unsent: unsentOf(run.record), stopped: reason };
    };
    const release = trackSplit(run);
    note({});
    try {
        for (const [i, quantity] of parts.entries()) {
            if (i > 0) {
                let why = run.stop;
                // 檢查本身出錯也停下：已經送出的口數要說得出來
                try { why ??= await check?.(quantity, run.record.orderIds) ?? run.stop; } catch (e) { why = textOf(e); }
                if (why) return stopped(why);
            }
            try {
                const trade = await send(quantity, i);
                trades.push(trade);
                note({ sent: run.record.sent + quantity, orderIds: [...run.record.orderIds, trade.order.id] });
            } catch (e) {
                // 逾時等：這一筆可能已經成立
                const unknown = !notStarted(e);
                if (unknown) {
                    const id = unknownOrderId(e);
                    note({ unknown: quantity, ...(id ? { orderIds: [...run.record.orderIds, id] } : {}) });
                }
                const out = stopped(textOf(e));
                if (i > 0) return unknown ? { ...out, unknownError: e } : out;
                if (parts.length > 1 && e instanceof Error) {
                    e.message += notStarted(e) ? `；拆單的 ${total} 口都沒有送出` : `；其餘 ${out.unsent} 口沒有送出，也不會自動補送`;
                }
                throw e;
            }
        }
        note({ state: 'done' });
        return { trades, parts: parts.length, total, sent: total, unknown: 0, unsent: 0 };
    } finally {
        release();
    }
}

/** 中途停止時給使用者看的話；全部送完回 null。`mask`：平倉口數遮金額時要遮。 */
export function splitStoppedText(o: SplitOutcome, mask: (s: string) => string = s => s): string | null {
    if (!o.stopped) return null;
    return `已送出 ${mask(`${o.sent} 口`)}${o.unknown ? `、${mask(`${o.unknown} 口`)}結果不明（請先核對委託，勿直接重送）` : ''}、${mask(`${o.unsent} 口`)}沒有送出，不會自動補送。原因：${o.stopped}`;
}

