// src/lib/custom-compute.ts — 自訂指標的計算：一律在隔離的背景執行緒（isolated-worker.ts），
// 主執行緒不執行使用者的程式碼。

import workerCode from './custom-worker.ts?isolated-worker';
import type { BarsInput, CustomRunResult } from './custom-runtime';
import type { IndicatorDef } from './indicator-defs';
import type { IndicatorPoint } from './indicators';
import { createIsolatedWorker, ISOLATED_START_ERROR } from './isolated-worker';
import type { Candle } from './types/market';

export const COMPUTE_TIMEOUT_MS = 2000;
export const TIMEOUT_MESSAGE = `計算超過 ${COMPUTE_TIMEOUT_MS / 1000} 秒，已停止 — 計算量太大，或有不會結束的迴圈`;
// 沒算完就再試：第一次馬上，之後隔 1 分鐘起逐次加倍，最多 15 分鐘
const RETRY_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;

/** 隔離環境裡沒有的東西：引擎的英文訊息改成使用者看得懂的說明。 */
export function readableScriptError(message: string): string {
    const missing = /(?:^|\s)([A-Za-z_$][\w$]*) is not defined/.exec(message)?.[1]
        ?? /Can't find variable: ([A-Za-z_$][\w$]*)/.exec(message)?.[1]
        ?? /(?:globalThis|self)\.([A-Za-z_$][\w$]*) is (?:not a|undefined)/.exec(message)?.[1];
    if (missing && UNAVAILABLE.has(missing)) {
        return `這段程式碼用到 ${missing}，但程式碼只能做計算，不能連線、讀寫資料或操作 App`;
    }
    return message;
}
const UNAVAILABLE = new Set([
    'window', 'document', 'location', 'navigator', 'parent', 'top', 'localStorage', 'sessionStorage', 'indexedDB', 'caches',
    'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'BroadcastChannel', 'MessageChannel',
    'Worker', 'SharedWorker', 'importScripts', 'postMessage', 'addEventListener', 'URL', 'Blob', 'Notification',
]);

/** worker 回來的錯誤內容可能不是文字，不直接轉換或顯示。 */
export function scriptErrorText(raw: unknown): string {
    return (typeof raw === 'string' && readableScriptError(raw.slice(0, 2000))) || '程式碼執行錯誤';
}

const failed = (error: string): CustomRunResult => ({ outputs: {}, order: [], hints: {}, levels: [], error });
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const KINDS: readonly unknown[] = ['line', 'dashed', 'histogram', 'points', 'band'];

/** worker 回來的資料當成外來資料：只留下符合格式的部分。 */
export function checkedResult(raw: unknown, count: number): CustomRunResult {
    const r = raw as Partial<CustomRunResult> | null;
    if (!r || typeof r !== 'object') return failed('程式碼執行錯誤');
    if (r.error !== undefined) return failed(scriptErrorText(r.error));
    const outputs: CustomRunResult['outputs'] = {};
    for (const [key, ser] of Object.entries(r.outputs ?? {})) {
        if (key === '__proto__' || !Array.isArray(ser) || ser.length !== count) return failed('輸出格式不正確');
        outputs[key] = ser.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null));
    }
    const hints: CustomRunResult['hints'] = {};
    for (const [key, h] of Object.entries(r.hints ?? {})) {
        if (!has(outputs, key) || !h || typeof h !== 'object') continue;
        hints[key] = { ...h };
        if (!KINDS.includes(h.kind)) delete hints[key]!.kind;
    }
    return {
        outputs,
        order: (Array.isArray(r.order) ? r.order : []).filter((k): k is string => typeof k === 'string' && has(outputs, k)),
        hints,
        levels: (Array.isArray(r.levels) ? r.levels : []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    };
}

export type ComputeResult = CustomRunResult & {
    /** 沒算完（超時或沒啟動），不是程式碼本身的錯誤：之後值得再試。 */
    unfinished?: true;
};

// 每次計算各用一個全新的 worker，拿到結果就關：程式碼留下的計時器或迴圈不會繼續跑，
// 上一次的狀態也不會影響下一次。同時最多 MAX_RUNNING 個，其餘排隊。
const MAX_RUNNING = 4;
let running = 0;
const waiting: (() => void)[] = [];

export function runCustomIsolated(source: string, bars: BarsInput, params: Record<string, number>): Promise<ComputeResult> {
    return new Promise((resolve) => {
        const start = () => {
            running++;
            const worker = createIsolatedWorker(workerCode, COMPUTE_TIMEOUT_MS);
            const finish = (read: () => ComputeResult) => {
                // 先關 worker、讓出名額，再看內容：內容有問題也不會佔住名額
                worker.terminate();
                running--;
                waiting.shift()?.();
                try {
                    resolve(read());
                } catch {
                    resolve(failed('程式碼執行錯誤'));
                }
            };
            worker.onmessage = (e) => finish(() => checkedResult(e.data, bars.close.length));
            worker.onerror = (e) => finish(() => ({
                ...failed(scriptErrorText(e.message)),
                ...(e.message === ISOLATED_START_ERROR ? { unfinished: true as const } : {}),
            }));
            worker.ontimeout = () => finish(() => ({ ...failed(TIMEOUT_MESSAGE), unfinished: true }));
            worker.postMessage({ source, bars, params });
        };
        if (running < MAX_RUNNING) start();
        else waiting.push(start);
    });
}

export function toBarsInput(bars: readonly Candle[]): BarsInput {
    return {
        time: bars.map((b) => b.time),
        open: bars.map((b) => b.open),
        high: bars.map((b) => b.high),
        low: bars.map((b) => b.low),
        close: bars.map((b) => b.close),
        volume: bars.map((b) => b.volume),
    };
}

interface Request { source: string; params: Record<string, number>; paramsKey: string; dataKey: string; version: unknown; bars: BarsInput }
interface Entry {
    asked: Request;
    next: Request | null;
    from: Request | null;
    result: ComputeResult | null;
    tries: number;
    retry?: ReturnType<typeof setTimeout>;
}

const sameSeries = (a: Request, b: Request) => a.source === b.source && a.paramsKey === b.paramsKey && a.dataKey === b.dataKey;

/**
 * 一張圖的自訂指標讀數。read() 立刻回傳目前有的值，需要重算時在背景算，算好呼叫 onChange 再讀一次。
 * 等待期間同一組 K 棒沿用上一次的值（圖不會閃）；換商品或週期則先留空，不畫別檔的線。
 */
export class CustomFeed {
    private entries = new Map<string, Entry>();
    private notifyTimer: ReturnType<typeof setTimeout> | undefined;
    private closed = false;

    constructor(private readonly onChange: () => void,
        private readonly run: typeof runCustomIsolated = runCustomIsolated) {}

    read(id: string, def: IndicatorDef, bars: readonly Candle[], params: Record<string, number>, dataKey: string, version: unknown): {
        points: Record<string, IndicatorPoint[]>;
        error?: string;
    } {
        const source = def.customSource ?? '';
        const paramsKey = JSON.stringify(params);
        let entry = this.entries.get(id);
        const last = entry?.next ?? entry?.asked;
        const probe = { source, params, paramsKey, dataKey, version } as Request;
        if (!last || !sameSeries(last, probe) || last.version !== version) {
            probe.bars = toBarsInput(bars);
            if (entry && entry.from !== entry.asked) entry.next = probe; // 還在算：只留最新一次
            else {
                clearTimeout(entry?.retry);
                entry = { asked: probe, next: null, from: entry?.from ?? null, result: entry?.result ?? null, tries: 0 };
                this.entries.set(id, entry);
                this.start(id, entry);
            }
        }
        const usable = entry!.from && sameSeries(entry!.from, probe) ? entry!.result : null;
        return {
            points: alignedPoints(def, bars, entry!.from?.bars.time ?? [], usable),
            ...(usable?.error ? { error: usable.error } : {}),
        };
    }

    /** 只保留還在圖上的指標。 */
    retain(ids: ReadonlySet<string>) {
        for (const [id, entry] of this.entries) {
            if (ids.has(id)) continue;
            clearTimeout(entry.retry);
            this.entries.delete(id);
        }
    }

    close() {
        this.closed = true;
        clearTimeout(this.notifyTimer);
        this.retain(new Set());
    }

    private start(id: string, entry: Entry) {
        const request = entry.asked;
        void this.run(request.source, request.bars, request.params).then((result) => {
            if (this.closed || this.entries.get(id) !== entry) return;
            entry.tries++;
            if (result.unfinished && !entry.next && entry.tries === 1) {
                this.start(id, entry); // 先自己再試一次，還不算出錯
                return;
            }
            entry.from = request;
            entry.result = result;
            if (entry.next) {
                entry.asked = entry.next;
                entry.next = null;
                entry.tries = 0;
                this.start(id, entry);
            } else if (result.unfinished) {
                entry.retry = setTimeout(() => this.start(id, entry), Math.min(RETRY_MS * 2 ** (entry.tries - 2), RETRY_MAX_MS));
            }
            this.notifySoon();
        });
    }

    // 幾個指標接連算好只重畫一次：全部到齊就畫，有人慢最多等 50 ms
    private notifySoon() {
        const waiting = [...this.entries.values()].some((e) => e.from !== e.asked);
        clearTimeout(waiting ? undefined : this.notifyTimer);
        if (waiting && this.notifyTimer !== undefined) return;
        this.notifyTimer = setTimeout(() => {
            this.notifyTimer = undefined;
            this.onChange();
        }, waiting ? 50 : 0);
    }
}

/** 依 K 棒時間對齊；沒有值的地方留白，指標的副圖因此一直在。 */
function alignedPoints(def: IndicatorDef, bars: readonly Candle[], time: readonly number[], result: CustomRunResult | null) {
    const out: Record<string, IndicatorPoint[]> = {};
    const ok = result && !result.error ? result : null;
    const at = new Map<number, number>();
    if (ok && (time.length !== bars.length || bars.some((b, i) => b.time !== time[i]))) time.forEach((t, i) => at.set(t, i));
    for (const o of def.outputs) {
        // band 輸出多帶一條下緣序列 `<key>_lo`
        for (const key of o.kind === 'band' ? [o.key, `${o.key}_lo`] : [o.key]) {
            const ser = ok ? ok.outputs[key] : undefined;
            if (!ser) {
                // 還沒算好或出錯：主序列留白；算好了卻沒有這條，就跟以前一樣不畫
                if (!ok && key === o.key) out[key] = bars.map((b) => ({ time: b.time }));
                continue;
            }
            out[key] = bars.map((b, i) => {
                const v = ser[at.size ? at.get(b.time) ?? -1 : i];
                return v === null || v === undefined ? { time: b.time } : { time: b.time, value: v };
            });
        }
    }
    return out;
}
