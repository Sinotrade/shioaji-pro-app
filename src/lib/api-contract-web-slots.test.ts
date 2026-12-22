// The web build: a browser opens six connections to one server, and contract
// reads are never aborted once sent. An order must always find one free.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const BASE = 'http://127.0.0.1:19999';
vi.mock('./runtime', async original => ({ ...await original<object>(), getApiBase: () => 'http://127.0.0.1:19999', isTauri: false }));

let live: string[];
let queued: Array<() => void>;
let sent: string[];
let finish: Map<string, () => void>;
beforeEach(() => {
    vi.resetModules();
    [live, queued, sent, finish] = [[], [], [], new Map()];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
        const path = url.replace(BASE, '');
        const release = () => { live = live.filter(p => p !== path); queued.shift()?.(); };
        const done = () => { release(); resolve(new Response('[]')); };
        const start = () => { live.push(path); sent.push(path); finish.set(path, done); if (path.includes('/order/')) setTimeout(done, 1); };
        init?.signal?.addEventListener('abort', () => {
            const i = queued.indexOf(start);
            if (i >= 0) queued.splice(i, 1); else release();
            reject(new DOMException('aborted', 'AbortError'));
        });
        if (live.length < 6) start(); else queued.push(start);
    }));
});
afterEach(() => { vi.unstubAllGlobals(); });
const pause = (ms: number) => new Promise(done => { setTimeout(done, ms); });

it('typing searches while the server loads leaves a connection for an order, next to three streams', async () => {
    const { searchProducts } = await import('./product-search');
    const { apiPost } = await import('./api');
    for (const stream of ['tw', 'us-tick', 'us-bidask']) void fetch(`${BASE}/api/v1/stream/${stream}`);
    for (const q of ['2', '23', '233', '2330', '2330 ', '233', '23']) {
        const typed = new AbortController();
        void searchProducts(q, 8, { includeWarrants: true, signal: typed.signal }).catch(() => undefined);
        await pause(20);
        typed.abort();
        await pause(5);
    }
    expect(live).toHaveLength(5);
    expect(queued).toHaveLength(0);
    await expect(apiPost('/api/v1/order/place_order', {})).resolves.toEqual([]);
    expect(new Set(sent).size).toBe(sent.length); // no URL twice
});

const url = (code: string) => `/api/v1/data/contracts/${code}?region=TW`;

it('the third read waits unsent: given up it never leaves, else it follows the first answer', async () => {
    const { apiGet } = await import('./api');
    const reads = ['1', '2'].map(code => apiGet(url(code)));
    const typed = new AbortController();
    const dropped = apiGet(url('3'), { signal: typed.signal });
    const last = apiGet(url('4'));
    await pause(5);
    expect(sent).toEqual(['1', '2'].map(url));
    typed.abort();
    await expect(dropped).rejects.toMatchObject({ name: 'AbortError' });
    finish.get(url('1'))!();
    await pause(5);
    expect(sent).toEqual(['1', '2', '4'].map(url));
    for (const code of ['2', '4']) finish.get(url(code))!();
    await Promise.all([...reads, last]);
});

it('a slow start fails nobody: 12 reads, the first answer after 10 s, all succeed', async () => {
    vi.useFakeTimers();
    try {
        const { apiGet } = await import('./api');
        const codes = Array.from({ length: 12 }, (_, i) => String(i + 1));
        const all = Promise.all(codes.map(code => apiGet(url(code))));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(sent).toHaveLength(2);
        for (let i = 0; i < codes.length; i++) {
            finish.get(sent[i]!)!();
            await vi.advanceTimersByTimeAsync(10);
        }
        await expect(all).resolves.toHaveLength(12);
    } finally { vi.useRealTimers(); }
});

it('a read without an answer is closed after 60 s and frees its connection for the next one', async () => {
    vi.useFakeTimers();
    try {
        const { apiGet } = await import('./api');
        const ended: string[] = [];
        const read = (code: string) => void apiGet(url(code)).catch(e => { ended.push(`${code}: ${(e as Error).message}`); });
        read('1'); read('2'); read('3');
        await vi.advanceTimersByTimeAsync(59_900);
        expect(ended).toEqual([]);
        expect(live).toHaveLength(2); // never closed earlier
        await vi.advanceTimersByTimeAsync(200);
        expect(ended).toEqual([expect.stringMatching(/^1: .*逾時/), expect.stringMatching(/^2: .*逾時/)]);
        expect(sent).toEqual(['1', '2', '3'].map(url));
        expect(live).toHaveLength(1);
    } finally { vi.useRealTimers(); }
});

it('asking again after 9 s sends a new request instead of joining the hung one', async () => {
    vi.useFakeTimers();
    try {
        const { apiGet } = await import('./api');
        void apiGet(url('1')).catch(() => undefined);
        await vi.advanceTimersByTimeAsync(8_900);
        void apiGet(url('1')).catch(() => undefined);
        await vi.advanceTimersByTimeAsync(200);
        expect(sent).toHaveLength(1);
        void apiGet(url('1')).catch(() => undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toHaveLength(2);
    } finally { vi.useRealTimers(); }
});
