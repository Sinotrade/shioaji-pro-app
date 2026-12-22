// src/lib/punish-list.ts — 今天的處置名單（/data/regulatory_punish，含權證），一天讀一次、
// 整個 App 共用。股票的撮合間隔在商品資料裡就有；權證的商品資料沒有這個欄位，由
// no-limit.ts 以代號在這裡查。
//
// 名單隔天才生效的公告前一晚就在裡面，所以一律看今天是否在起訖日之間。讀不到時等於
// 不知道：不擋單、也不說它是處置或正常。

import { useSyncExternalStore } from 'react';
import { apiGet } from './api';
import { subscribeProductCatalog } from './product-catalog-version';
import { todayStr } from './utils/date';

interface PunishResponse {
    code: string[];
    start_date?: string[];
    end_date?: string[];
    /** 「2分鐘」 */
    interval?: (string | null)[];
}
interface Period { start: string; end: string; min: number }

let codes: { day: string; all: string[] } | null = null;
// 讀不到新的一天時沿用上一份：仍以起訖日判斷，過期的不會算
let periods = new Map<string, Period[]>();
let version = 0;
let reading: { day: string; at: number; task: Promise<string[]> } | null = null;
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

/** 失敗後這段時間內不重送：同一筆單會問兩次（觸價引擎、下單函式） */
const RETRY_MS = 5_000;

/** 名單裡所有代號。今天讀過就不再讀，讀取中的共用同一個請求；讀不到就 reject。
 * 空的名單也算讀不到：每天都有處置中的商品，行情流量用完時伺服器也是回空的（#650） */
export function loadPunishList(): Promise<string[]> {
    const day = todayStr();
    if (codes?.day === day) return Promise.resolve(codes.all);
    const now = Date.now();
    if (reading?.day === day && now >= reading.at) return reading.task;
    const task = Promise.resolve().then(() => apiGet<PunishResponse>('/api/v1/data/regulatory_punish')).then(r => {
        if (!Array.isArray(r?.code) || !r.code.length) throw new Error('處置名單讀不到');
        codes = { day, all: r.code };
        periods = parse(r);
        version++;
        for (const l of [...listeners]) l();
        return r.code;
    });
    const entry = { day, at: now, task };
    reading = entry;
    task.catch(() => { setTimeout(() => { if (reading === entry) reading = null; }, RETRY_MS); });
    return task;
}

/** 下單前等名單，從那次讀取開始算最多 `ms`；讀不到就照不知道處理 */
export async function waitPunishList(ms: number): Promise<void> {
    const task = loadPunishList();
    if (codes?.day === todayStr()) return;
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

/** App 啟動時讀一次，換日或換伺服器時再看一次；失敗隔久一點再試 */
export function startPunishList(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY_MS;
    const read = () => {
        clearTimeout(timer);
        loadPunishList().then(() => { delay = FIRST_RETRY_MS; }, () => {
            clearTimeout(timer);
            timer = setTimeout(read, delay);
            delay = Math.min(MAX_RETRY_MS, delay * 2);
        });
    };
    const stop = subscribeProductCatalog(read);
    read();
    return () => { stop(); clearTimeout(timer); };
}

// 測試用
export function resetPunishListForTest() {
    codes = null;
    periods = new Map();
    reading = null;
}
