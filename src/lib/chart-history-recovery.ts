// #398：連線恢復中（SessionNotEstablished／NotReady）查歷史會失敗，恢復後圖表也不會自己
// 再查。這裡讓失敗的圖等到伺服器回報恢復，再各重抓一次：
// - 只看本機 /health，歷史本身不定時重試（ADR 0002）；沒有圖在等就不查。
// - 同一份歷史（同商品、同範圍）的多張圖共用一個 revision，只查一次；不同的錯開送出，
//   不撞行情查詢上限（10 秒 50 次，和快照等共用）。
// - 重抓後又失敗的，要再看到一次斷線、恢復才會再抓；/health 正常但查詢一直失敗
//   （例如金鑰沒有行情權限）時不會反覆重打。
import { nextChartHistoryRevision } from './chart-history';
import { EmptyAnswerError, onQuotaReset } from './quote-quota';
import { getApiBase } from './runtime';
import { serverHealthReady } from './server-health';
import { fetchHealth } from './shioaji';
import type { ContractBase } from './types/contract';

export const RECOVERY_POLL_MS = 5000;
export const RECOVERY_SPACING_MS = 500;
const TRIED_MAX = 100;

/** 伺服器與券商的 session 還沒接上（訊息帶 Solace 的 return code 或 subcode） */
export function isSessionDownError(error: unknown): boolean {
    const text = error instanceof Error ? error.message : String(error);
    return /session_?not_?established|not_?ready/i.test(text);
}

interface Waiter {
    key: string;
    /** 這份歷史上次重抓後又失敗：等到再看到一次斷線才算數 */
    needsDown: boolean;
    reload: (revision: number) => void;
}
const waiters = new Set<Waiter>();
/** 已確認恢復、排隊等送出的歷史 */
const due = new Set<string>();
/** 各份歷史最近一次因恢復而重抓的 revision */
const tried = new Map<string, number>();
let polling = false;
let draining = false;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function poll() {
    if (polling) return;
    polling = true;
    while (waiters.size) {
        const asked = [...waiters]; // 查詢途中才失敗的，等下一次的結果
        let ready = false;
        const abort = new AbortController();
        const timeout = setTimeout(() => abort.abort(), RECOVERY_POLL_MS);
        try { ready = serverHealthReady(await fetchHealth({ signal: abort.signal })); } catch { /* 連不上也算還沒恢復 */ }
        clearTimeout(timeout);
        if (ready) {
            for (const w of asked) if (waiters.has(w) && !w.needsDown) due.add(w.key);
            void drain();
        } else {
            due.clear();
            for (const w of asked) w.needsDown = false;
        }
        await sleep(RECOVERY_POLL_MS);
    }
    polling = false;
}

async function drain() {
    if (draining) return;
    draining = true;
    while (due.size) {
        const key = due.values().next().value!;
        due.delete(key);
        const group = [...waiters].filter(w => w.key === key);
        if (!group.length) continue; // 等的期間圖都關了或換商品了
        const revision = nextChartHistoryRevision();
        tried.delete(key);
        tried.set(key, revision);
        if (tried.size > TRIED_MAX) tried.delete(tried.keys().next().value!);
        for (const w of group) {
            waiters.delete(w);
            w.reload(revision);
        }
        await sleep(RECOVERY_SPACING_MS);
    }
    draining = false;
}

// 流量重置後同一批重抓的圖共用一個 revision，同一份歷史只查一次（#650）
let resetRevision = { day: 0, revision: 0 };
function revisionOfReset(after: number): number {
    const day = Math.floor(Date.now() / 86_400_000);
    if (resetRevision.day !== day || resetRevision.revision <= after) resetRevision = { day, revision: nextChartHistoryRevision() };
    return resetRevision.revision;
}

/**
 * 歷史查詢失敗時呼叫：是連線還沒接上造成的，就等恢復後用新的 revision 呼叫 reload 一次；
 * 是當日行情流量用完造成的，就等 08:00 重置後呼叫一次。
 * 傳回取消；圖換商品、換週期、關閉或使用者自己更新時一定要取消。
 */
export function reloadAfterRecovery(
    error: unknown,
    query: { contract: ContractBase; start: string; end: string; revision: number; usSessions?: readonly string[] },
    reload: (revision: number) => void,
): () => void {
    if (error instanceof EmptyAnswerError && error.quota === 'used') {
        return onQuotaReset(() => reload(revisionOfReset(query.revision)));
    }
    if (!isSessionDownError(error)) return () => undefined;
    const { contract, start, end, revision, usSessions } = query;
    const key = JSON.stringify([getApiBase(), contract, start, end, contract.region === 'US' ? usSessions ?? null : null]);
    const last = tried.get(key);
    // 別張圖已經重抓過這一份：直接沿用那次的結果，不再查一次
    if (last !== undefined && last > revision) {
        let on = true;
        queueMicrotask(() => { if (on) reload(last); });
        return () => { on = false; };
    }
    const waiter: Waiter = { key, needsDown: last === revision, reload };
    waiters.add(waiter);
    void poll();
    return () => { waiters.delete(waiter); };
}
