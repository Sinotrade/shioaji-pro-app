// #650 帳號每日行情流量用完後，快照、逐筆、K 線、排行等查詢回空的結果、沒有錯誤；即時行情照常。
// 查到空的時先問流量：用完或查不到流量就丟 EmptyAnswerError（走各面板原本「查詢失敗」的路，
// 已有的資料不會被空的結果蓋掉），流量還有才算真的沒有資料。
import { useEffect, useRef } from 'react';
import { apiGet } from './api';
import { getApiBase } from './runtime';
import { parseUsage, quotaState, type Usage } from './server-monitor';

export type QuotaCheck = 'used' | 'left' | 'unknown';

export const QUOTA_USED_TEXT = '今日行情流量已用完，08:00 恢復；即時行情不受影響';
export const QUOTA_UNKNOWN_TEXT = '沒有查到資料，流量狀態也查不到，無法確認是否真的沒有資料';

export class EmptyAnswerError extends Error {
    constructor(readonly quota: 'used' | 'unknown') {
        super(quota === 'used' ? QUOTA_USED_TEXT : QUOTA_UNKNOWN_TEXT);
        this.name = 'EmptyAnswerError';
    }
}

/** 是流量造成的（或無法確認的）空結果就回說明文字，其他錯誤回 null */
export function quotaMessage(error: unknown): string | null {
    const text = error instanceof Error ? error.message : error;
    return text === QUOTA_USED_TEXT || text === QUOTA_UNKNOWN_TEXT ? text : null;
}

/** 空的結果、流量也查不到：可能真的沒有資料，圖表之後收到成交時照空結果的規則再查 */
export const emptyUnconfirmed = (error: unknown) => error instanceof EmptyAnswerError && error.quota === 'unknown';

/** 同一段時間內的多個空結果共用一次流量查詢 */
export const QUOTA_CHECK_TTL_MS = 60_000;
const QUOTA_TIMEOUT_MS = 10_000;
let last: { base: string; at: number; check: Promise<QuotaCheck> } | undefined;

export function checkQuoteQuota(fresh = false): Promise<QuotaCheck> {
    const base = getApiBase();
    if (!fresh && last?.base === base && Date.now() - last.at < QUOTA_CHECK_TTL_MS) return last.check;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { abort.abort(); reject(new Error('timeout')); }, QUOTA_TIMEOUT_MS);
    });
    const check = Promise.race([apiGet<Usage>('/api/v1/auth/usage', { signal: abort.signal }), timeout])
        .then((value): QuotaCheck => {
            const state = quotaState(parseUsage(value));
            return state.percent === null ? 'unknown' : state.tone === 'danger' ? 'used' : 'left';
        })
        .catch((): QuotaCheck => 'unknown')
        .finally(() => clearTimeout(timer));
    last = { base, at: Date.now(), check };
    return check;
}

/** 空的結果只有在流量還有時才照原樣回傳 */
export async function confirmEmpty<T>(answer: Promise<T>, isEmpty: (value: T) => boolean): Promise<T> {
    const value = await answer;
    if (!isEmpty(value)) return value;
    const quota = await checkQuoteQuota();
    if (quota !== 'left') throw new EmptyAnswerError(quota);
    return value;
}
export const noRows = (rows: readonly unknown[]) => rows.length === 0;
export const noTimes = (answer: { datetime: readonly unknown[] }) => !answer.datetime.length;

const DAY_MS = 86_400_000;
/** 08:00 後這段時間內流量可能還沒歸零：仍等同一天的重置 */
const RESET_GRACE_MS = 30 * 60_000;
/** 下一次重置（台北 08:00＝UTC 0 點） */
export function nextQuotaReset(now = Date.now()): number {
    return (Math.floor((now - RESET_GRACE_MS) / DAY_MS) + 1) * DAY_MS;
}

interface Waiter { resetAt: number; run: () => void }
const waiters = new Set<Waiter>();
const SPACING_MS = 500;
let timer: ReturnType<typeof setInterval> | undefined;
let checking = false;

// 每分鐘看一次時鐘（電腦睡眠過也對）；過了 08:00 才問流量，歸零了才通知
async function tick() {
    const due = () => [...waiters].filter(w => Date.now() >= w.resetAt);
    if (checking || !due().length) return;
    checking = true;
    try {
        if (await checkQuoteQuota(true) === 'left') {
            for (const w of due()) {
                if (!waiters.delete(w)) continue; // 等的期間取消了
                w.run();
                await new Promise(resolve => setTimeout(resolve, SPACING_MS));
            }
        } else {
            // 過了寬限還沒歸零：改等隔天，不整天追著問
            for (const w of due()) w.resetAt = nextQuotaReset();
        }
    } finally {
        checking = false;
        if (!waiters.size) { clearInterval(timer); timer = undefined; }
    }
}

/** 流量重置後呼叫一次 run（錯開送出）；傳回取消 */
export function onQuotaReset(run: () => void): () => void {
    const waiter: Waiter = { resetAt: nextQuotaReset(), run };
    waiters.add(waiter);
    timer ??= setInterval(() => void tick(), 60_000);
    return () => {
        waiters.delete(waiter);
        if (!waiters.size && !checking) { clearInterval(timer); timer = undefined; }
    };
}

/** 面板因流量用完沒查到資料（error 是說明文字或錯誤）：重置後重查一次 */
export function useReloadAfterQuotaReset(error: unknown, reload: () => void) {
    const used = quotaMessage(error) === QUOTA_USED_TEXT;
    const latest = useRef(reload);
    latest.current = reload;
    useEffect(() => used ? onQuotaReset(() => latest.current()) : undefined, [used]);
}
