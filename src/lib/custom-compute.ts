// src/lib/custom-compute.ts — 自訂指標的計算：一律在隔離的背景執行緒（isolated-worker.ts），
// 主執行緒不執行使用者的程式碼。每份程式碼各用一個 worker，互相影響不到，也能單獨中止。

import workerCode from './custom-worker.ts?isolated-worker';
import type { BarsInput, CustomRunResult } from './custom-runtime';
import type { IndicatorDef } from './indicator-defs';
import type { IndicatorPoint } from './indicators';
import { createIsolatedWorker, type IsolatedWorker } from './isolated-worker';
import type { Candle } from './types/market';

export const COMPUTE_TIMEOUT_MS = 2000;
const IDLE_MS = 5 * 60_000;

/** 隔離環境裡沒有的東西：引擎的英文訊息改成使用者看得懂的說明。 */
export function readableScriptError(message: string): string {
    const missing = /(?:^|\s)([A-Za-z_$][\w$]*) is not defined/.exec(message)?.[1]
        ?? /Can't find variable: ([A-Za-z_$][\w$]*)/.exec(message)?.[1];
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

const failed = (error: string): CustomRunResult => ({ outputs: {}, order: [], hints: {}, levels: [], error });
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const KINDS: readonly unknown[] = ['line', 'dashed', 'histogram', 'points', 'band'];

/** worker 回來的資料當成外來資料：只留下符合格式的部分。 */
export function checkedResult(raw: unknown, count: number): CustomRunResult {
    const r = raw as Partial<CustomRunResult> | null;
    if (!r || typeof r !== 'object') return failed('程式碼執行錯誤');
    if (r.error !== undefined) return failed(readableScriptError(String(r.error).slice(0, 2000)));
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

interface Job { bars: BarsInput; params: Record<string, number>; done: (result: CustomRunResult) => void }

/** 一份程式碼的 worker：一次算一件，超時就中止，下一件重開。 */
class ComputeSlot {
    private worker: IsolatedWorker | null = null;
    private ready = false;
    private queue: Job[] = [];
    private current: Job | null = null;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly source: string, private readonly onIdle: () => void) {}

    run(bars: BarsInput, params: Record<string, number>): Promise<CustomRunResult> {
        return new Promise((done) => {
            this.queue.push({ bars, params, done });
            this.next();
        });
    }

    stop() {
        clearTimeout(this.timer);
        this.worker?.terminate();
        this.worker = null;
        this.ready = false;
    }

    private next() {
        if (this.current) return;
        clearTimeout(this.timer);
        const job = this.queue.shift();
        if (!job) {
            this.timer = setTimeout(this.onIdle, IDLE_MS);
            return;
        }
        this.current = job;
        if (this.worker) {
            if (this.ready) this.send(job);
            return;
        }
        const worker = createIsolatedWorker(workerCode);
        this.worker = worker;
        worker.onready = () => {
            this.ready = true;
            if (this.current) this.send(this.current);
        };
        worker.onmessage = (e) => {
            if (this.current) this.finish(checkedResult(e.data, this.current.bars.close.length));
        };
        worker.onerror = (e) => {
            this.stop();
            this.finish(failed(readableScriptError(e.message) || '程式碼執行錯誤'));
        };
    }

    private send(job: Job) {
        this.timer = setTimeout(() => {
            this.stop();
            this.finish(failed(`執行超過 ${COMPUTE_TIMEOUT_MS / 1000} 秒 — 檢查是否有無窮迴圈`));
        }, COMPUTE_TIMEOUT_MS);
        this.worker!.postMessage({ source: this.source, bars: job.bars, params: job.params });
    }

    private finish(result: CustomRunResult) {
        const job = this.current;
        if (!job) return;
        clearTimeout(this.timer);
        this.current = null;
        job.done(result);
        this.next();
    }
}

/** 驗證用：每次開新的 worker，算完就關。 */
export async function runCustomOnce(source: string, bars: BarsInput, params: Record<string, number>): Promise<CustomRunResult> {
    const slot = new ComputeSlot(source, () => slot.stop());
    try {
        return await slot.run(bars, params);
    } finally {
        slot.stop();
    }
}

const slots = new Map<string, ComputeSlot>();
export function runCustomInBackground(source: string, bars: BarsInput, params: Record<string, number>): Promise<CustomRunResult> {
    let slot = slots.get(source);
    if (!slot) {
        slot = new ComputeSlot(source, () => {
            slots.get(source)?.stop();
            slots.delete(source);
        });
        slots.set(source, slot);
    }
    return slot.run(bars, params);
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
interface Entry { asked: Request; next: Request | null; from: Request | null; result: CustomRunResult | null }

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
        private readonly run = runCustomInBackground) {}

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
                entry = { asked: probe, next: null, from: entry?.from ?? null, result: entry?.result ?? null };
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
        for (const id of this.entries.keys()) if (!ids.has(id)) this.entries.delete(id);
    }

    close() {
        this.closed = true;
        clearTimeout(this.notifyTimer);
        this.entries.clear();
    }

    private start(id: string, entry: Entry) {
        const request = entry.asked;
        void this.run(request.source, request.bars, request.params).then((result) => {
            if (this.closed || this.entries.get(id) !== entry) return;
            entry.from = request;
            entry.result = result;
            if (entry.next) {
                entry.asked = entry.next;
                entry.next = null;
                this.start(id, entry);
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
