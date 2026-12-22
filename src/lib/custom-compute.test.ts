import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkedResult, COMPUTE_TIMEOUT_MS, CustomFeed, readableScriptError, runCustomInBackground, runCustomOnce, toBarsInput } from './custom-compute';
import type { CustomRunResult } from './custom-runtime';
import { DEF_BY_TYPE, type IndicatorDef } from './indicator-defs';
import type { Candle } from './types/market';

class FakeWorker {
    static all: FakeWorker[] = [];
    onready: (() => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    terminated = false;
    jobs: { source: string; bars: { close: number[] } }[] = [];
    constructor() { FakeWorker.all.push(this); }
    postMessage(m: never) { this.jobs.push(m); }
    terminate() { this.terminated = true; }
}
vi.mock('./isolated-worker', () => ({ createIsolatedWorker: () => new FakeWorker() }));

const candle = (time: number, close = time): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 }) as Candle;
const result = (values: (number | null)[]): CustomRunResult => ({ outputs: { a: values }, order: ['a'], hints: {}, levels: [] });
const def = (source = 's', kind: 'line' | 'band' = 'line') => ({
    type: 'custom:x', label: 'x', short: 'x', desc: '', aliases: [], category: 'pane', params: [], customSource: source,
    outputs: [{ key: 'a', label: 'a', kind, color: '#000000' }], compute: () => ({}),
}) as IndicatorDef;

beforeEach(() => { vi.useFakeTimers(); FakeWorker.all = []; });
afterEach(() => vi.useRealTimers());

describe('背景計算', () => {
    const bars = toBarsInput([candle(1), candle(2)]);

    it('自訂指標的程式碼不在主視窗執行', async () => {
        const { saveCustom, deleteCustom } = await import('./custom-indicators');
        saveCustom({ id: 'main', name: 'n', short: 'n', desc: '', category: 'pane', params: [], updatedAt: 0,
            outputs: [{ key: 'a', label: 'a', kind: 'line', color: '#000000' }], source: `globalThis.ranInMainWindow = true; plot('a', close)` });
        try { DEF_BY_TYPE.get('custom:main')!.compute([candle(1)], {}); } catch { /* 改由 CustomFeed 計算 */ }
        deleteCustom('main');
        expect((globalThis as { ranInMainWindow?: boolean }).ranInMainWindow).toBeUndefined();
    });

    it('同一份程式碼沿用同一個 worker；2 秒沒算完就中止並重開', async () => {
        const first = runCustomInBackground('same', bars, {});
        const w = FakeWorker.all[0]!;
        await vi.advanceTimersByTimeAsync(COMPUTE_TIMEOUT_MS * 2); // 還在啟動，不算進時限
        expect(w.terminated).toBe(false);
        w.onready!();
        w.onmessage!({ data: result([1, 2]) });
        expect((await first).outputs.a).toEqual([1, 2]);
        const second = runCustomInBackground('same', bars, {});
        const third = runCustomInBackground('same', bars, {});
        expect(FakeWorker.all).toHaveLength(1);
        expect(w.jobs).toHaveLength(2); // 一次一件
        await vi.advanceTimersByTimeAsync(COMPUTE_TIMEOUT_MS);
        expect((await second).error).toContain('無窮迴圈');
        expect(w.terminated).toBe(true);
        const next = FakeWorker.all[1]!;
        next.onready!();
        next.onmessage!({ data: result([3, 4]) });
        expect((await third).outputs.a).toEqual([3, 4]);
    });

    it('驗證用的 worker 算完就關；啟動失敗回報原因，不改在主執行緒跑', async () => {
        const ok = runCustomOnce('v', bars, {});
        FakeWorker.all[0]!.onready!();
        FakeWorker.all[0]!.onmessage!({ data: result([1, null]) });
        await ok;
        expect(FakeWorker.all[0]!.terminated).toBe(true);
        const bad = runCustomOnce('v', bars, {});
        FakeWorker.all[1]!.onerror!({ message: '沒有啟動' });
        expect(await bad).toMatchObject({ error: '沒有啟動', order: [] });
    });

    it('worker 回傳的資料不符格式就不用', () => {
        expect(checkedResult(null, 2).error).toBeTruthy();
        expect(checkedResult({ outputs: { a: [1] }, order: ['a'] }, 2).error).toBeTruthy();
        expect(checkedResult(JSON.parse('{"outputs":{"__proto__":[1,2]}}'), 2).error).toBeTruthy();
        expect(checkedResult({ outputs: { a: [1, 'x'] }, order: ['a', 'toString', 3], hints: { a: { kind: 'evil' }, b: {} }, levels: [1, 'y'] }, 2))
            .toEqual({ outputs: { a: [1, null] }, order: ['a'], hints: { a: {} }, levels: [1] });
    });

    it('用到隔離環境沒有的功能時說明原因，其他錯誤照原文', () => {
        expect(readableScriptError('fetch is not defined')).toContain('不能連線');
        expect(readableScriptError("Can't find variable: window")).toContain('window');
        expect(readableScriptError('foo is not defined')).toBe('foo is not defined');
    });
});

describe('CustomFeed', () => {
    function setup() {
        const runs: { bars: number[]; done: (r: CustomRunResult) => void }[] = [];
        const onChange = vi.fn();
        const feed = new CustomFeed(onChange, (_s, bars) => new Promise((done) => runs.push({ bars: bars.time, done })));
        const settle = async (i: number, r: CustomRunResult) => { runs[i]!.done(r); await vi.advanceTimersByTimeAsync(60); };
        return { runs, onChange, feed, settle };
    }
    const two = [candle(1), candle(2)];
    const three = [...two, candle(3)];

    it('新增一根 K 棒時沿用舊值，只有最新那根先留白，算好再補上', async () => {
        const { feed, settle, onChange, runs } = setup();
        expect(feed.read('i', def(), two, {}, 'TXF', 1).points.a).toEqual([{ time: 1 }, { time: 2 }]);
        await settle(0, result([10, 20]));
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(feed.read('i', def(), two, {}, 'TXF', 1).points.a).toEqual([{ time: 1, value: 10 }, { time: 2, value: 20 }]);
        expect(runs).toHaveLength(1); // 重畫不重算
        expect(feed.read('i', def(), three, {}, 'TXF', 2).points.a).toEqual([{ time: 1, value: 10 }, { time: 2, value: 20 }, { time: 3 }]);
        await settle(1, result([10, 20, 30]));
        expect(feed.read('i', def(), three, {}, 'TXF', 2).points.a?.[2]).toEqual({ time: 3, value: 30 });
    });

    it('換商品後不畫前一檔的線，晚到的舊結果也不用', async () => {
        const { feed, settle } = setup();
        feed.read('i', def(), two, {}, 'TXF', 1);
        await settle(0, result([10, 20]));
        expect(feed.read('i', def(), two, {}, '2330', 2).points.a).toEqual([{ time: 1 }, { time: 2 }]);
        feed.read('i', def(), two, {}, '2317', 3);
        await settle(1, result([7, 7])); // 2330 的結果
        expect(feed.read('i', def(), two, {}, '2317', 3).points.a).toEqual([{ time: 1 }, { time: 2 }]);
        await settle(2, result([8, 9]));
        expect(feed.read('i', def(), two, {}, '2317', 3).points.a?.[1]).toEqual({ time: 2, value: 9 });
    });

    it('改程式碼或參數要重算；計算中來了好幾次要求，只再算最新一次', async () => {
        const { feed, settle, runs } = setup();
        feed.read('i', def(), two, { n: 1 }, 'TXF', 1);
        feed.read('i', def(), two, { n: 2 }, 'TXF', 1);
        feed.read('i', def('other'), two, { n: 2 }, 'TXF', 1);
        await settle(0, result([1, 1]));
        expect(runs).toHaveLength(2);
        await settle(1, result([5, 6]));
        expect(feed.read('i', def('other'), two, { n: 2 }, 'TXF', 1).points.a?.[0]).toEqual({ time: 1, value: 5 });
        expect(runs).toHaveLength(2);
    });

    it('出錯時留白並帶出原因；歷史往前補時依時間對齊', async () => {
        const { feed, settle } = setup();
        feed.read('i', def(), two, {}, 'TXF', 1);
        await settle(0, { ...result([]), error: '壞了' });
        expect(feed.read('i', def(), two, {}, 'TXF', 1)).toEqual({ points: { a: [{ time: 1 }, { time: 2 }] }, error: '壞了' });
        feed.read('i', def(), two, {}, 'TXF', 2);
        await settle(1, result([10, 20]));
        expect(feed.read('i', def(), [candle(0), ...two], {}, 'TXF', 3).points.a).toEqual([{ time: 0 }, { time: 1, value: 10 }, { time: 2, value: 20 }]);
    });

    it('多個指標接連算好只通知一次；關閉後不再通知', async () => {
        const { feed, onChange, runs } = setup();
        feed.read('i', def(), two, {}, 'TXF', 1);
        feed.read('j', def('t'), two, {}, 'TXF', 1);
        runs[0]!.done(result([1, 2]));
        runs[1]!.done(result([1, 2]));
        await vi.advanceTimersByTimeAsync(60);
        expect(onChange).toHaveBeenCalledTimes(1);
        feed.read('i', def(), two, {}, 'TXF', 2);
        feed.close();
        runs[2]!.done(result([1, 2]));
        await vi.advanceTimersByTimeAsync(60);
        expect(onChange).toHaveBeenCalledTimes(1);
    });
});
