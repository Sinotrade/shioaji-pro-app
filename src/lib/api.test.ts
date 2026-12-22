import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiGetWithStatus, apiPost, shouldProxyAgentHarnessMutation } from './api';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('agent harness mutation routing', () => {
    it('keeps normal UI orders on the direct HTTP path while disabled', () => {
        expect(
            shouldProxyAgentHarnessMutation(
                true,
                false,
                '/api/v1/order/place_order',
            ),
        ).toBe(false);
    });

    it('uses the native capability proxy only for enabled desktop mutations', () => {
        expect(
            shouldProxyAgentHarnessMutation(
                true,
                true,
                '/api/v1/order/place_order',
            ),
        ).toBe(true);
        expect(
            shouldProxyAgentHarnessMutation(
                true,
                true,
                '/api/v1/data/snapshots',
            ),
        ).toBe(false);
        expect(
            shouldProxyAgentHarnessMutation(
                false,
                true,
                '/api/v1/order/place_order',
            ),
        ).toBe(false);
    });
});

const TIMED = ['place_order', 'cancel_order', 'update_price', 'update_qty'].map(p => `/api/v1/order/${p}`);
it.each(TIMED)('aborts a queued %s request after three seconds and never sends it later', async path => {
    vi.useFakeTimers();
    let sent = false;
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        setTimeout(() => { if (!init.signal?.aborted) sent = true; resolve(new Response('{}')); }, 5000);
    }));
    vi.stubGlobal('fetch', fetchMock);
    const pending = apiPost(path, {});
    const failure = expect(pending).rejects.toMatchObject({ requestTimedOut: true });
    await vi.advanceTimersByTimeAsync(3000);
    await failure;
    await vi.advanceTimersByTimeAsync(3000);
    expect(sent).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each(TIMED)('times out %s even when response headers arrive but the body stalls', async path => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return Promise.resolve({ ok: true, json: () => new Promise(() => undefined) } as Response);
    }));
    const pending = apiPost(path, {});
    const failure = expect(pending).rejects.toMatchObject({ requestTimedOut: true });
    await vi.advanceTimersByTimeAsync(3000);
    await failure;
    expect(signal?.aborted).toBe(true);
});

it.each([['update_price', '改單結果未確認'], ['update_qty', '改單結果未確認'], ['cancel_order', '委託送出結果未確認']])('%s without an answer is an unknown outcome: %s', async (path, text) => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    const failure = expect(apiPost(`/api/v1/order/${path}`, {})).rejects.toMatchObject({ mutationOutcomeUnknown: true, message: expect.stringContaining(text) });
    await vi.advanceTimersByTimeAsync(3000);
    await failure;
});

it('apiPost rechecks before dispatch and hands raw response headers to onResponse before parsing', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{"ok":1}', { headers: { 'X-Shioaji-Instance': 'inst-A' } }))));
    const seen: (string | null)[] = [];
    const out = await apiPost<{ ok: number }>('/api/v1/order/place_order', {}, {
        beforeDispatch: () => { seen.push('dispatch'); },
        onResponse: r => { seen.push(r.headers.get('X-Shioaji-Instance')); },
    });
    expect(out).toEqual({ ok: 1 });
    expect(seen).toEqual(['dispatch', 'inst-A']);
});

it('apiPost hands beforeDispatch the exact URL fetch is called with', async () => {
    const fetchMock = vi.fn((_url: string) => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetchMock);
    let dispatched: string | undefined;
    await apiPost('/api/v1/data/snapshots', {}, { beforeDispatch: (url) => { dispatched = url; } });
    expect(dispatched).toBe(fetchMock.mock.calls[0]![0]);
    expect(dispatched).toMatch(/\/api\/v1\/data\/snapshots$/);
});

// /health answers 503 with its report while the session is down (SDK 1.8.1:
// also after a 401 disconnect); the caller reads that report.
describe('apiGetWithStatus', () => {
    const isReport = (b: unknown): b is { status: string } => typeof (b as { status?: unknown })?.status === 'string';
    const respond = (status: number, body: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } })));
    it('returns the body of a listed status', async () => {
        respond(503, JSON.stringify({ status: 'unhealthy', session_recovering: false }));
        await expect(apiGetWithStatus('/api/v1/health', [503], isReport)).resolves.toEqual({ status: 503, body: { status: 'unhealthy', session_recovering: false } });
    });
    it('throws like apiGet for other statuses or a body that is not the expected answer', async () => {
        respond(500, JSON.stringify({ code: 500, message: 'boom' }));
        await expect(apiGetWithStatus('/api/v1/health', [503], isReport)).rejects.toThrow('500 boom');
        respond(503, JSON.stringify({ code: 503, message: 'Service Unavailable' }));
        await expect(apiGetWithStatus('/api/v1/health', [503], isReport)).rejects.toThrow('503 Service Unavailable');
        respond(503, 'not json');
        await expect(apiGetWithStatus('/api/v1/health', [503], isReport)).rejects.toThrow(/^503/);
    });
});
