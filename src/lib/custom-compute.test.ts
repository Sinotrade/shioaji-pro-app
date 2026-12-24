import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkedResult, CustomFeed, readableScriptError, runCustomIsolated, toBarsInput, type ComputeResult } from './custom-compute';
import type { CustomRunResult } from './custom-runtime';
import { ISOLATED_START_ERROR, whenOverdue } from './isolated-worker';
import { DEF_BY_TYPE, type IndicatorDef } from './indicator-defs';
import type { Candle } from './types/market';

class FakeWorker {
    static all: FakeWorker[] = [];
    ontimeout: (() => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    terminated = false;
    jobs: { source: string; bars: { close: number[] } }[] = [];
    constructor() { FakeWorker.all.push(this); }
    postMessage(m: never) { this.jobs.push(m); }
    terminate() { this.terminated = true; }
}
vi.mock('./isolated-worker', async (original) => ({ ...await original<object>(), createIsolatedWorker: () => new FakeWorker() }));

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

    it('每次計算用新的 worker，拿到結果就關；同時最多四個，其餘排隊', async () => {
        const runs = Array.from({ length: 5 }, () => runCustomIsolated('s', bars, {}));
        expect(FakeWorker.all).toHaveLength(4);
        FakeWorker.all[0]!.onmessage!({ data: result([1, null]) });
        expect((await runs[0]!).outputs.a).toEqual([1, null]);
        expect(FakeWorker.all[0]!.terminated).toBe(true);
        expect(FakeWorker.all).toHaveLength(5);
        for (const w of FakeWorker.all.slice(1)) w.onmessage!({ data: result([1, 2]) });
        await Promise.all(runs);
    });

    it('超時或沒啟動標成沒算完，程式碼自己的錯誤不標', async () => {
        const [slow, start, bug] = [1, 2, 3].map(() => runCustomIsolated('s', bars, {}));
        FakeWorker.all[0]!.ontimeout!();
        FakeWorker.all[1]!.onerror!({ message: ISOLATED_START_ERROR });
        FakeWorker.all[2]!.onerror!({ message: 'boom' });
        expect(await slow).toMatchObject({ unfinished: true, error: expect.stringContaining('2 秒') });
        expect(await start).toMatchObject({ unfinished: true, error: ISOLATED_START_ERROR });
        expect((await bug)!.unfinished).toBeUndefined();
    });

    it.each([['轉不成文字的物件', { toString: 1, valueOf: 1 }], ['一般物件', { a: 1 }], ['空字串', '']])('錯誤內容格式不對時也會結束，並讓出名額：%s', async (_name, error) => {
        const runs = Array.from({ length: 5 }, () => runCustomIsolated('s', bars, {}));
        const first = FakeWorker.all[0]!;
        try { first.onmessage!({ data: { error } }); } catch { /* 由下面的檢查判定 */ }
        expect(first.terminated).toBe(true);
        expect(FakeWorker.all).toHaveLength(5);
        expect((await runs[0]!).error).toBe('程式碼執行錯誤');
        for (const w of FakeWorker.all.slice(1)) w.onmessage!({ data: result([1, 2]) });
        await Promise.all(runs);
    });

    it('主視窗忙碌或睡眠讓計時器晚觸發時，重新計時而不判定超時', async () => {
        const overdue = vi.fn();
        const cancel = whenOverdue(2000, overdue);
        vi.setSystemTime(Date.now() + 5000); // 計時器觸發時已經晚了 5 秒
        await vi.advanceTimersByTimeAsync(2000);
        await vi.advanceTimersByTimeAsync(1000);
        expect(overdue).not.toHaveBeenCalled(); // 重新計時中
        cancel(); // 排隊的結果進來了
        await vi.advanceTimersByTimeAsync(10_000);
        expect(overdue).not.toHaveBeenCalled();
        whenOverdue(2000, overdue);
        await vi.advanceTimersByTimeAsync(2100);
        expect(overdue).not.toHaveBeenCalled(); // 先讓排隊的訊息進來
        await vi.advanceTimersByTimeAsync(400);
        expect(overdue).toHaveBeenCalledTimes(1);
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
        expect(readableScriptError('globalThis.fetch is not a function')).toContain('不能連線');
        expect(readableScriptError('foo is not defined')).toBe('foo is not defined');
    });
});

describe('CustomFeed', () => {
    function setup() {
        const runs: { bars: number[]; done: (r: ComputeResult) => void }[] = [];
        const onChange = vi.fn();
        const feed = new CustomFeed(onChange, (_s, bars) => new Promise((done) => runs.push({ bars: bars.time, done })));
        const settle = async (i: number, r: ComputeResult) => { runs[i]!.done(r); await vi.advanceTimersByTimeAsync(60); };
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

    it('沒算完時先自己再試一次；還是不行才顯示原因，之後定時再試，好了就清掉', async () => {
        const { feed, settle, runs, onChange } = setup();
        const stuck: ComputeResult = { ...result([]), error: '超時', unfinished: true };
        const read = () => feed.read('i', def(), two, {}, 'TXF', 1);
        read();
        await settle(0, stuck);
        expect(runs).toHaveLength(2);
        expect(onChange).not.toHaveBeenCalled();
        await settle(1, stuck);
        expect(read().error).toBe('超時');
        await vi.advanceTimersByTimeAsync(60_000); // 沒有新 K 棒（例如日 K）也會再試
        expect(runs).toHaveLength(3);
        await settle(2, result([1, 2]));
        expect(read()).toEqual({ points: { a: [{ time: 1, value: 1 }, { time: 2, value: 2 }] } });
        await vi.advanceTimersByTimeAsync(3600_000);
        expect(runs).toHaveLength(3);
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
