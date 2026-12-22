// #650 查詢被限流或流量用完時回空的、沒有錯誤：歷史只回得到本機存過的那幾天，自選列沒有快照。
// 缺了資料的畫面隔一段時間各自再查，次數有限（ADR 0002），而且整個 App 共用一個節流：
// - 每分鐘最多送一批（所有視窗合計，靠 Web Lock），一批最多 RETRY_BATCH_MAX 份、錯開送出。
// - 送出前先看流量：用完了一份都不送，改等 08:00 重置。
// - 同一份歷史的多張圖共用一個 revision，只查一次。
import { nextChartHistoryRevision } from './chart-history';
import { CLOSE_GRACE, sessionWindowFor, type SessionKind } from './intraday-session';
import { checkQuoteQuota } from './quote-quota';

export const PARTIAL_HISTORY_TEXT = '部分歷史沒有查到，請更新歷史';
/** 第 1、2、3 次重查各等多久；都沒查到就停 */
export const RETRY_DELAYS_MS: readonly number[] = [60_000, 120_000, 240_000];
/** 各畫面再錯開一點，不同時到期 */
export const RETRY_JITTER_MS = 15_000;
export const RETRY_BATCH_GAP_MS = 60_000;
export const RETRY_BATCH_MAX = 10;
const SPACING_MS = 500;
const LOCK = 'sj-pro-history-retry';

interface Job {
    key: string;
    due: number;
    run: (revision: number) => void;
    used: () => void;
}
const jobs = new Set<Job>();
let timer: ReturnType<typeof setTimeout> | undefined;
let busy = false;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
// 快到期的一起送：同時缺資料的畫面不用因為錯開的幾秒多等一分鐘
const isDue = (job: Job) => job.due <= Date.now() + RETRY_JITTER_MS;

async function batch() {
    if (![...jobs].some(isDue)) return; // 等鎖的期間都取消了
    const started = Date.now();
    const used = await checkQuoteQuota(true) === 'used';
    if (used) {
        for (const job of [...jobs].filter(isDue)) if (jobs.delete(job)) job.used();
        return;
    }
    const keys = [...new Set([...jobs].filter(isDue).sort((a, b) => a.due - b.due).map(job => job.key))].slice(0, RETRY_BATCH_MAX);
    for (const [i, key] of keys.entries()) {
        if (i) await sleep(SPACING_MS);
        const group = [...jobs].filter(job => job.key === key); // 等的期間取消的不算
        if (!group.length) continue;
        const revision = nextChartHistoryRevision();
        for (const job of group) if (jobs.delete(job)) job.run(revision);
    }
    // 鎖留到這一分鐘過完，其他視窗也不能再送
    await sleep(started + RETRY_BATCH_GAP_MS - Date.now());
}

async function pump() {
    if (busy) return;
    busy = true;
    try {
        const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
        await (locks ? locks.request(LOCK, batch) : batch());
    } catch {
        await sleep(RETRY_BATCH_GAP_MS); // 拿不到鎖：這一分鐘不送
    } finally {
        busy = false;
        arm();
    }
}

function arm() {
    clearTimeout(timer);
    if (busy || !jobs.size) return;
    timer = setTimeout(() => void pump(), Math.max(0, Math.min(...[...jobs].map(job => job.due)) - Date.now()));
}

/**
 * 排第 tries+1 次重查（tries 從 0 起，次數用完由呼叫端停）。run 收到這一批的 revision；
 * 到期時流量已用完就改呼叫 used，不送查詢。傳回取消：畫面關閉、換商品、手動更新時一定要取消。
 */
export function scheduleRetry(key: string, tries: number, run: (revision: number) => void, used: () => void): () => void {
    const job: Job = { key, due: Date.now() + RETRY_DELAYS_MS[tries]! + Math.random() * RETRY_JITTER_MS, run, used };
    jobs.add(job);
    arm();
    return () => { if (jobs.delete(job)) arm(); };
}

/**
 * 這筆行情證明它所在的盤已經有成交，歷史（最後一根的時間 last）卻一根都沒有。
 * 看交易所的累計量，不看日曆：冷門商品的第一筆、休市後、當天上市都不會誤判。
 * 指數沒有累計量，但開盤後一直在發布：開盤 5 分鐘後還沒有才算。
 */
export function sessionHistoryMissing(kind: SessionKind, last: number, quote: { time: number; volume?: number; total?: number }): boolean {
    const win = sessionWindowFor(kind, quote.time);
    if (!(quote.time >= win.start && quote.time <= win.end + CLOSE_GRACE) || last > win.start) return false;
    if (kind === 'IND') return quote.time - win.start > 300;
    return (quote.total ?? 0) > (quote.volume ?? 0);
}
