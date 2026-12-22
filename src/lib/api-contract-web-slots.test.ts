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

it('typing searches while the server loads leaves a connection for an order', async () => {
    const { searchProducts } = await import('./product-search');
    const { apiPost } = await import('./api');
    for (const q of ['2', '23', '233', '2330', '2330 ', '233', '23']) {
        const typed = new AbortController();
        void searchProducts(q, 8, { includeWarrants: true, signal: typed.signal }).catch(() => undefined);
        await pause(20);
        typed.abort();
        await pause(5);
    }
    expect(live.length).toBeLessThanOrEqual(3);
    expect(queued).toHaveLength(0);
    await expect(apiPost('/api/v1/order/place_order', {})).resolves.toEqual([]);
    expect(new Set(sent).size).toBe(sent.length); // no URL twice
});

it('the fourth read waits unsent: given up it never leaves, else it follows the first answer', async () => {
    const { apiGet } = await import('./api');
    const url = (code: string) => `/api/v1/data/contracts/${code}?region=TW`;
    const reads = ['1', '2', '3'].map(code => apiGet(url(code)));
    const typed = new AbortController();
    const dropped = apiGet(url('4'), { signal: typed.signal });
    const last = apiGet(url('5'));
    await pause(5);
    expect(sent).toEqual(['1', '2', '3'].map(url));
    typed.abort();
    await expect(dropped).rejects.toMatchObject({ name: 'AbortError' });
    finish.get(url('1'))!();
    await pause(5);
    expect(sent.at(-1)).toBe(url('5'));
    expect(sent).toHaveLength(4);
    for (const code of ['2', '3', '5']) finish.get(url(code))!();
    await Promise.all([...reads, last]);
});
