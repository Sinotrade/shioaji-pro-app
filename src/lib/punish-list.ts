// src/lib/punish-list.ts — 今天的處置名單（/data/regulatory_punish，含權證），一天讀一次、
// 整個 App 共用。股票的撮合間隔在商品資料裡就有；權證的商品資料沒有這個欄位，由
// no-limit.ts 以代號在這裡查。
//
// 伺服器只列它當天有效的項目。電腦時鐘快一點，午夜讀到的就是昨天的名單，所以 08:00
// （台北）之後一定再讀一次；之前讀到的先用著，並一律看今天是否在起訖日之間。讀不到時
// 等於不知道：不擋單、也不說它是處置或正常。

import { useSyncExternalStore } from 'react';
import { apiGet } from './api';
import { subscribeProductCatalog } from './product-catalog-version';
import { todayStr, twTimeHM } from './utils/date';

interface PunishResponse {
    code: string[];
    start_date?: string[];
    end_date?: string[];
    /** 「2分鐘」 */
    interval?: (string | null)[];
}
interface Period { start: string; end: string; min: number }

let codes: { slot: string; all: string[] } | null = null;
// 讀不到新的名單時沿用上一份：仍以起訖日判斷，過期的不會算
let periods = new Map<string, Period[]>();
let version = 0;
let reading: { slot: string; at: number; task: Promise<string[]> } | null = null;
const listeners = new Set<() => void>();

const isoDate = (v: unknown) => {
    const d = typeof v === 'string' ? v.replaceAll('/', '-').slice(0, 10) : '';
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};
const minutes = (v: unknown) => Number(/(\d+)\s*分/.exec(String(v ?? '').normalize('NFKC'))?.[1]) || null;

function parse(r: PunishResponse): Map<string, Period[]> {
    const out = new Map<string, Period[]>();
    r.code.forEach((code, i) => {
        const [start, end, min] = [isoDate(r.start_date?.[i]), isoDate(r.end_date?.[i]), minutes(r.interval?.[i])];
        if (start && end && min) out.set(code, [...(out.get(code) ?? []), { start, end, min }]);
    });
    return out;
}

const SETTLED = '08:00';
/** 名單的有效範圍：一天分 08:00 前、後兩段，各讀一次 */
const slotNow = () => `${todayStr()} ${twTimeHM(Date.now()) >= SETTLED ? 'day' : 'early'}`;

/** 失敗後這段時間內不重送：同一筆單會問兩次（觸價引擎、下單函式） */
const RETRY_MS = 5_000;

/** 名單裡所有代號。這一段（08:00 前或後）讀過就不再讀，讀取中的共用同一個請求；讀不到就 reject。
 * 空的名單也算讀不到：每天都有處置中的商品，行情流量用完時伺服器也是回空的（#650） */
export function loadPunishList(): Promise<string[]> {
    const slot = slotNow();
    if (codes?.slot === slot) return Promise.resolve(codes.all);
    const now = Date.now();
    if (reading?.slot === slot && now >= reading.at) return reading.task;
    const task = Promise.resolve().then(() => apiGet<PunishResponse>('/api/v1/data/regulatory_punish')).then(r => {
        if (!Array.isArray(r?.code) || !r.code.length) throw new Error('處置名單讀不到');
        codes = { slot, all: r.code };
        periods = parse(r);
        version++;
        for (const l of [...listeners]) l();
        return r.code;
    });
    const entry = { slot, at: now, task };
    reading = entry;
    task.catch(() => { setTimeout(() => { if (reading === entry) reading = null; }, RETRY_MS); });
    return task;
}

/** 下單前等名單，從那次讀取開始算最多 `ms`；讀不到就照不知道處理 */
export async function waitPunishList(ms: number): Promise<void> {
    const task = loadPunishList();
    if (codes?.slot === slotNow()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
        task.then(() => undefined, () => undefined),
        new Promise<void>(done => { timer = setTimeout(done, Math.max(0, (reading?.at ?? 0) + ms - Date.now())); }),
    ]).finally(() => clearTimeout(timer));
}

/** 今天在處置期間、約每幾分鐘撮合一次；不在名單、不在期間或名單沒讀到回 null */
export function punishIntervalMin(code: string | undefined): number | null {
    const rows = code ? periods.get(code) : undefined;
    if (!rows) return null;
    const today = todayStr();
    return rows.find(r => r.start <= today && today <= r.end)?.min ?? null;
}

function subscribe(l: () => void) {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
const getVersion = () => version;

/** 名單讀到時重畫（商品沒有報價在跳時，下單畫面也會更新） */
export function usePunishList(): number {
    return useSyncExternalStore(subscribe, getVersion, getVersion);
}

const FIRST_RETRY_MS = 10_000;
const MAX_RETRY_MS = 5 * 60_000;

const DAY_MS = 86_400_000;
/** 到下一個台北 08:00（UTC 00:00）還有多久 */
const untilSettled = () => DAY_MS - Date.now() % DAY_MS;

/** App 啟動時讀一次，換日、每天 08:00、換伺服器時再看一次；失敗隔久一點再試 */
export function startPunishList(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY_MS;
    let reads = 0;
    const read = () => {
        clearTimeout(timer);
        const turn = ++reads;
        loadPunishList().then(() => { delay = FIRST_RETRY_MS; }, () => {
            // 期間又要求讀一次（換伺服器、換日）：由後面那次安排重試
            if (turn !== reads) return;
            timer = setTimeout(read, delay);
            delay = Math.min(MAX_RETRY_MS, delay * 2);
        });
    };
    let daily: ReturnType<typeof setTimeout>;
    const atSettled = () => { daily = setTimeout(() => { read(); atSettled(); }, untilSettled()); };
    const stop = subscribeProductCatalog(read);
    read();
    atSettled();
    return () => { reads++; stop(); clearTimeout(timer); clearTimeout(daily); };
}

// 測試用
export function resetPunishListForTest() {
    codes = null;
    periods = new Map();
    reading = null;
}
