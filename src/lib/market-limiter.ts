// src/lib/market-limiter.ts — 行情查詢（kbars／ticks／snapshots）的集中限流器
//
// 券商限制：行情查詢合計 50 次／5 秒，超過要等至少一分鐘。這裡取每秒 9 次、任意連續 5 秒 45 次，
// 並保守計次：kbars 每 30 個日曆日算 1 次（台股 90 天一段算 3 次）。
//
// 只管「本視窗」：彈出視窗、系統匣面板各自執行、各算各的，其他程式的用量也看不到。
// 跨視窗協調留待後續。帳務與下單是另外的額度，不經過這裡。

/** chart＝使用者正在看的圖表；background＝走勢縮圖、多圖牆 */
export type MarketPriority = 'chart' | 'normal' | 'background';

export interface MarketLimitOptions {
    /** 佔幾次額度（預設 1） */
    cost?: number;
    priority?: MarketPriority;
    /** 還在排隊時取消；已送出的不中斷 */
    signal?: AbortSignal;
    /** 相同 key 的請求還沒完成時共用同一個結果，不重送 */
    key?: string;
}

export const PER_SECOND = 9;
export const PER_FIVE_SECONDS = 45;
export const COOLDOWN_MS = 60_000;
/** 連續冷卻這麼多次後仍被擋：視為額度用盡，把錯誤交回呼叫端 */
export const MAX_COOLDOWNS = 3;

const RANK: Record<MarketPriority, number> = { chart: 0, normal: 1, background: 2 };

export class MarketCancelled extends Error {
    constructor() {
        super('行情請求已取消');
        this.name = 'MarketCancelled';
    }
}
export const isMarketCancelled = (e: unknown) => e instanceof MarketCancelled;

/** 超限回應：429，或訊息含「操作異常」「1分鐘」 */
export function isRateLimitError(e: unknown): boolean {
    const msg = e instanceof Error ? e.message : String(e);
    return (e as { status?: unknown } | null)?.status === 429
        || /^429( |$)/.test(msg)
        || msg.includes('操作異常')
        || msg.includes('1分鐘');
}

/** 「upstream returned no …」：這一段請求最多送 3 次，仍失敗就不再往後送 */
export const UPSTREAM_ATTEMPTS = 3;
export const UPSTREAM_RETRY_DELAYS = [2_000, 4_000];
export const isUpstreamError = (e: unknown) => (e instanceof Error ? e.message : String(e)).includes('upstream returned no');

export async function retryUpstream<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await run();
        } catch (e) {
            if (!isUpstreamError(e) || attempt >= UPSTREAM_ATTEMPTS) throw e;
            await new Promise((r) => setTimeout(r, UPSTREAM_RETRY_DELAYS[attempt - 1]));
        }
    }
}

/** 日曆日區間（含兩端）佔幾次額度 */
export function kbarsCost(start: string, end: string): number {
    const days = (Date.parse(`${end.slice(0, 10)}T00:00:00Z`) - Date.parse(`${start.slice(0, 10)}T00:00:00Z`)) / 86_400_000 + 1;
    return Number.isFinite(days) ? Math.max(1, Math.ceil(days / 30)) : 1;
}

/**
 * 幾個呼叫端共用一件工作時的取消：全部帶 signal 的呼叫端都取消了才真的取消；
 * 只要有一個沒帶 signal，就不取消。
 */
export function sharedAbort(onAbandoned: () => void) {
    let waiting = 0;
    let permanent = false;
    return {
        join(signal?: AbortSignal) {
            if (!signal) {
                permanent = true;
                return;
            }
            waiting++;
            const leave = () => {
                waiting--;
                if (!permanent && waiting === 0) onAbandoned();
            };
            if (signal.aborted) leave();
            else signal.addEventListener('abort', leave, { once: true });
        },
        abandoned: () => !permanent && waiting === 0,
    };
}

interface Job {
    key?: string;
    cost: number;
    rank: number;
    seq: number;
    run: () => Promise<unknown>;
    promise: Promise<unknown>;
    resolve: (value: unknown) => void;
    reject: (reason: unknown) => void;
    abort: ReturnType<typeof sharedAbort>;
}

export interface MarketLimiterState {
    /** 本視窗本次工作階段送出的請求數 */
    requests: number;
    /** 折算的額度次數 */
    units: number;
    /** 冷卻結束時間（epoch ms）；0＝沒有冷卻 */
    cooldownUntil: number;
}

let queue: Job[] = [];
let sent: { at: number; cost: number }[] = [];
const pending = new Map<string, Job>();
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
let cooldowns = 0;
let cooldownStartedSeq = 0;
let state: MarketLimiterState = { requests: 0, units: 0, cooldownUntil: 0 };
const listeners = new Set<() => void>();

function setState(patch: Partial<MarketLimiterState>) {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
}
export const getMarketLimiterState = () => state;
export function subscribeMarketLimiter(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** 還要等多久才能送出這個成本的請求 */
function waitFor(cost: number, now: number): number {
    // 系統時間往回調時，丟掉「未來」的紀錄，避免卡住
    sent = sent.filter((s) => s.at <= now && now - s.at < 5_000);
    const fits = (at: number) => {
        const used = (ms: number) => sent.reduce((n, s) => (at - s.at < ms ? n + s.cost : n), 0);
        // 一次就超過每秒上限的大區間：等前一秒清空再送，5 秒上限仍照實際次數算
        return used(1_000) + Math.min(cost, PER_SECOND) <= PER_SECOND && used(5_000) + cost <= PER_FIVE_SECONDS;
    };
    if (fits(now)) return 0;
    const moments = sent.flatMap((s) => [s.at + 1_000, s.at + 5_000]).filter((t) => t > now).sort((a, b) => a - b);
    return (moments.find(fits) ?? now + 5_000) - now;
}

function schedule(ms: number) {
    timer = setTimeout(pump, ms);
}

function pump() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    while (queue.length > 0) {
        const now = Date.now();
        if (state.cooldownUntil > now) return schedule(state.cooldownUntil - now);
        if (state.cooldownUntil) setState({ cooldownUntil: 0 });
        const job = queue.reduce((a, b) => (b.rank < a.rank || (b.rank === a.rank && b.seq < a.seq) ? b : a));
        const wait = waitFor(job.cost, now);
        if (wait > 0) return schedule(wait);
        queue.splice(queue.indexOf(job), 1);
        dispatch(job, now);
    }
}

function settle(job: Job) {
    if (job.key !== undefined && pending.get(job.key) === job) pending.delete(job.key);
}

function dispatch(job: Job, now: number) {
    sent.push({ at: now, cost: job.cost });
    setState({ requests: state.requests + 1, units: state.units + job.cost });
    // 這次送出的序號：冷卻開始前就送出的失敗，不重複累計冷卻次數
    const dispatched = ++seq;
    let result: Promise<unknown>;
    try {
        result = job.run();
    } catch (e) {
        result = Promise.reject(e);
    }
    result.then(
        (value) => {
            cooldowns = 0;
            settle(job);
            job.resolve(value);
        },
        (e) => {
            const stale = dispatched < cooldownStartedSeq;
            const limited = isRateLimitError(e);
            if (limited && (stale || cooldowns < MAX_COOLDOWNS)) {
                if (!stale && state.cooldownUntil <= Date.now()) {
                    cooldowns++;
                    cooldownStartedSeq = ++seq;
                    setState({ cooldownUntil: Date.now() + COOLDOWN_MS });
                }
                if (job.abort.abandoned()) {
                    settle(job);
                    job.reject(new MarketCancelled());
                } else queue.push(job);
                pump();
                return;
            }
            settle(job);
            job.reject(e);
        },
    );
}

export function limitMarket<T>(run: () => Promise<T>, opts: MarketLimitOptions = {}): Promise<T> {
    const { key, signal } = opts;
    if (signal?.aborted) return Promise.reject(new MarketCancelled());
    const rank = RANK[opts.priority ?? 'normal'];
    const same = key === undefined ? undefined : pending.get(key);
    if (same) {
        same.rank = Math.min(same.rank, rank);
        same.abort.join(signal);
        return same.promise as Promise<T>;
    }
    const job = { key, cost: Math.min(PER_FIVE_SECONDS, Math.max(1, opts.cost ?? 1)), rank, seq: ++seq, run } as Job;
    job.promise = new Promise((resolve, reject) => {
        job.resolve = resolve;
        job.reject = reject;
    });
    job.abort = sharedAbort(() => {
        const at = queue.indexOf(job);
        if (at < 0) return;
        queue.splice(at, 1);
        settle(job);
        job.reject(new MarketCancelled());
    });
    if (key !== undefined) pending.set(key, job);
    queue.push(job);
    job.abort.join(signal);
    pump();
    return job.promise as Promise<T>;
}

export function resetMarketLimiter() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    queue = [];
    sent = [];
    pending.clear();
    seq = 0;
    cooldowns = 0;
    cooldownStartedSeq = 0;
    setState({ requests: 0, units: 0, cooldownUntil: 0 });
}
