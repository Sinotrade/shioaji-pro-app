// 隔離 worker：既有指標的數值不變；使用者程式碼拿不到網路、頻道、儲存空間與送訊息的能力。
// 這裡在 node 的獨立環境模擬瀏覽器的全域物件；import() 與連線由 iframe 的 CSP 擋，只能在真的瀏覽器驗證。
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import workerCode from './custom-worker.ts?isolated-worker';
import { checkedResult } from './custom-compute';
import { GOLDEN_PARAMS, GOLDEN_SOURCES } from './custom-golden-cases';
import { sampleBars } from './custom-indicators';
import { runCustom, type CustomRunResult } from './custom-runtime';
import { isolatedWorkerSource } from './isolated-worker';

const OUTSIDE = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'BroadcastChannel', 'MessageChannel', 'importScripts',
    'Worker', 'SharedWorker', 'indexedDB', 'caches', 'navigator', 'location', 'URL', 'Blob', 'Request', 'postMessage', 'onmessage',
    'addEventListener', 'someFutureApi'];

function start(code = workerCode) {
    const sent: { ready?: true; message?: CustomRunResult }[] = [];
    const reached = vi.fn();
    let listener: ((e: { data: unknown }) => void) | undefined;
    const context = vm.createContext({});
    // 瀏覽器把這些放在全域物件自己或原型鏈上，兩種都模擬
    const names = vm.runInContext(`(names, reached) => {
        const proto = Object.create(Object.prototype);
        Object.setPrototypeOf(globalThis, proto);
        globalThis.self = globalThis;
        names.forEach((n, i) => Object.defineProperty(i % 2 ? proto : globalThis, n, { value: reached, configurable: true, writable: true }));
    }`, context) as (names: string[], reached: unknown) => void;
    names(OUTSIDE, reached);
    vm.runInContext(`(post, listen) => { self.postMessage = post; self.addEventListener = listen; }`, context)(
        (m: never) => sent.push(structuredClone(m)),
        (_: string, f: typeof listener) => { listener = f; },
    );
    vm.runInContext(isolatedWorkerSource(code), context);
    return {
        sent, reached,
        run(source: string, bars = sampleBars(400), params: Record<string, number> = GOLDEN_PARAMS) {
            sent.length = 0;
            listener!({ data: structuredClone({ source, bars, params }) });
            return sent.find((m) => m.message)!.message!;
        },
    };
}

describe('隔離 worker', () => {
    it.each(Object.entries(GOLDEN_SOURCES))('與原本的計算逐值相同：%s', (_name, source) => {
        const bars = sampleBars(400);
        const direct = runCustom(source, bars, GOLDEN_PARAMS);
        const isolated = start().run(source, bars);
        expect(isolated).toEqual(direct);
        if (!direct.error) expect(checkedResult(isolated, 400)).toEqual(direct);
    });

    it.each([
        ['直接取用', (n: string) => `typeof ${n}`],
        ['globalThis', (n: string) => `typeof globalThis['${n}']`],
        ['self', (n: string) => `typeof self['${n}']`],
        ['原型鏈', (n: string) => `(() => { for (let o = globalThis; o; o = Object.getPrototypeOf(o)) if (Object.getOwnPropertyDescriptor(o, '${n}')) return 'found'; return 'undefined' })()`],
        ['間接 eval', (n: string) => `(0, eval)('typeof ${n}')`],
        ['Function 建構子', (n: string) => `(() => {}).constructor('return typeof ${n}')()`],
        ['generator 建構子', (n: string) => `(function* () {}).constructor('yield typeof ${n}')().next().value`],
        ['內建函式的建構子', (n: string) => `ta.sma.constructor('return typeof ${n}')()`],
        ['this', (n: string) => `typeof (function () { return this })()?.['${n}']`],
    ])('拿不到外部功能：%s', (_how, expression) => {
        const worker = start();
        const res = worker.run(OUTSIDE.map((n) => `if (${expression(n)} !== 'undefined') throw new Error('${n}')`).join('\n') + `\nplot('ok', close)`);
        expect(res.error).toBeUndefined();
        expect(res.order).toEqual(['ok']);
        expect(worker.reached).not.toHaveBeenCalled();
    });

    it('async 建構子裡也沒有', async () => {
        const worker = start();
        const res = worker.run(`const f = (async () => {}).constructor; globalThis.seen = []; f('seen', 'seen.push(typeof fetch, typeof postMessage)')(seen); plot('n', seen.map((s) => s === 'undefined' ? 1 : 0))`);
        expect(res.outputs.n?.slice(0, 2)).toEqual([1, 1]);
    });

    it('有刪不掉的全域變數時不啟動', () => {
        const context = vm.createContext({});
        vm.runInContext(`globalThis.self = globalThis; self.postMessage = () => {}; self.addEventListener = () => {}; Object.defineProperty(globalThis, 'fetch', { value: () => 1 }); Object.defineProperty(globalThis, 'TEMPORARY', { value: 0 })`, context);
        expect(() => vm.runInContext(isolatedWorkerSource(workerCode), context)).toThrow('fetch');
    });
});
