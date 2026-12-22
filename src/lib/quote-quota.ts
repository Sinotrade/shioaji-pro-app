// #650 帳號每日查詢流量（所有查詢都算）用完後，快照、逐筆、K 線、排行等行情查詢回空的結果、沒有錯誤；即時推送照常。
// 查到空的時先問流量：用完或查不到流量就丟 EmptyAnswerError（走各面板原本「查詢失敗」的路，
// 已有的資料不會被空的結果蓋掉），流量還有才算真的沒有資料。
import { useEffect, useRef } from 'react';
import { apiGet } from './api';
import { getApiBase } from './runtime';
import { parseUsage, quotaState, type Usage } from './server-monitor';

export type QuotaCheck = 'used' | 'left' | 'unknown';

/** 恢復的時刻（台北），只用在顯示；是否已恢復一律重新問流量，時刻改了也不影響 */
const QUOTA_RESET_HOUR = 8;
const USED_PREFIX = '今日 API 查詢流量已用完';
export function quotaUsedText(now = Date.now()): string {
    // 隔天才恢復的寫日期，不寫「明天」：說明會一直留在畫面上，過了午夜也要對
    const today = new Date(now + 8 * 3600_000);
    const next = new Date(now + 32 * 3600_000);
    const at = `${today.getUTCHours() >= QUOTA_RESET_HOUR ? `${next.getUTCMonth() + 1}/${next.getUTCDate()} ` : ''}${String(QUOTA_RESET_HOUR).padStart(2, '0')}:00`;
    return `${USED_PREFIX}（含委託、帳務查詢），${at} 恢復；即時推送不受影響`;
}
export const QUOTA_UNKNOWN_TEXT = '沒有查到資料，流量狀態也查不到，無法確認是否真的沒有資料';

export class EmptyAnswerError extends Error {
    constructor(readonly quota: 'used' | 'unknown') {
        super(quota === 'used' ? quotaUsedText() : QUOTA_UNKNOWN_TEXT);
        this.name = 'EmptyAnswerError';
    }
}

/** 是流量造成的（或無法確認的）空結果就回說明文字，其他錯誤回 null */
export function quotaMessage(error: unknown): string | null {
    const text = error instanceof Error ? error.message : error;
    return typeof text === 'string' && (text.startsWith(USED_PREFIX) || text === QUOTA_UNKNOWN_TEXT) ? text : null;
}
export const isQuotaUsedText = (error: unknown) => !!quotaMessage(error)?.startsWith(USED_PREFIX);

/** 空的結果、流量也查不到：可能真的沒有資料，圖表之後收到成交時照空結果的規則再查 */
export const emptyUnconfirmed = (error: unknown) => error instanceof EmptyAnswerError && error.quota === 'unknown';

/** 同一段時間內的多個空結果共用一次流量查詢 */
export const QUOTA_CHECK_TTL_MS = 60_000;
/** 「還有」只共用幾秒：流量可能剛用完，拿舊的答案會把空的結果當成真的沒有資料 */
export const QUOTA_LEFT_TTL_MS = 5_000;
const QUOTA_TIMEOUT_MS = 10_000;
let last: { base: string; at: number; check: Promise<QuotaCheck>; left?: boolean } | undefined;

export function checkQuoteQuota(fresh = false): Promise<QuotaCheck> {
    const base = getApiBase();
    if (!fresh && last?.base === base && Date.now() - last.at < (last.left ? QUOTA_LEFT_TTL_MS : QUOTA_CHECK_TTL_MS)) return last.check;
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
    const entry: NonNullable<typeof last> = { base, at: Date.now(), check };
    last = entry;
    void check.then(result => { entry.left = result === 'left'; });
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

/** 用完後每隔這段時間才再看一次流量（重置時刻伺服器會調整，不寫死） */
export const QUOTA_RECHECK_MS = 10 * 60_000;

const waiters = new Set<() => void>();
const SPACING_MS = 500;
let timer: ReturnType<typeof setInterval> | undefined;
let checking = false;

async function tick() {
    if (checking || !waiters.size) return;
    checking = true;
    try {
        if (await checkQuoteQuota(true) !== 'left') return;
        for (const run of [...waiters]) {
            if (!waiters.delete(run)) continue; // 等的期間取消了
            run();
            await new Promise(resolve => setTimeout(resolve, SPACING_MS));
        }
    } finally {
        checking = false;
        if (!waiters.size) { clearInterval(timer); timer = undefined; }
    }
}

/** 流量恢復後呼叫一次 run（錯開送出）；傳回取消 */
export function onQuotaReset(run: () => void): () => void {
    const waiter = () => run();
    waiters.add(waiter);
    timer ??= setInterval(() => void tick(), QUOTA_RECHECK_MS);
    return () => {
        waiters.delete(waiter);
        if (!waiters.size && !checking) { clearInterval(timer); timer = undefined; }
    };
}

/** 面板因流量用完沒查到資料（error 是說明文字或錯誤）：重置後重查一次 */
export function useReloadAfterQuotaReset(error: unknown, reload: () => void) {
    const used = isQuotaUsedText(error);
    const latest = useRef(reload);
    latest.current = reload;
    useEffect(() => used ? onQuotaReset(() => latest.current()) : undefined, [used]);
}
