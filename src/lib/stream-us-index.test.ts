// 美股指數（SDK 1.8.1）的 quote_idx：exchange NASDAQ → store key US:IND:CODE，時間拆掉時區，不存台股收盤備援
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    options: null as null | { onOwn: () => void; onWire: (wire: { kind: 'event'; name: string; raw: string }) => void },
    remember: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://fixture.invalid', getStreamBase: () => 'http://fixture.invalid' }));
vi.mock('./api', () => ({ apiPost: vi.fn(async () => ({ success: true })) }));
vi.mock('./server-info-store', () => ({ forgetServerInfo: vi.fn(), knownServerInfo: () => undefined }));
vi.mock('./index-close-quote', () => ({ rememberIndexClose: (...args: unknown[]) => (m.remember as (...a: unknown[]) => unknown)(...args) }));
vi.mock('./shared-stream', () => ({
    createSharedStream: (options: typeof m.options) => {
        m.options = options;
        return { isOwner: () => true, publish: () => undefined, close: () => undefined };
    },
}));

type Listener = (event: { data: string }) => void;
class FakeEventSource {
    static last: FakeEventSource | null = null;
    listeners = new Map<string, Listener[]>();
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) { FakeEventSource.last = this; }
    addEventListener(name: string, listener: Listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]); }
    close() {}
    emit(name: string, data: unknown) { for (const l of this.listeners.get(name) ?? []) l({ data: JSON.stringify(data) }); }
}

// Shioaji Server 1.7 送上游 QuoteIdxV1 的欄位名稱（Raise、Fall、RaiseStop…）
const raw = { Code: 'IX0001', Exchange: 'TSE', Date: '2026/10/19', Time: '13:33:00.000000', Reference: '47111.26', Open: '46844.64', High: '46844.64', Low: '46170.0', Close: '46822.08', Raise: 160, Flat: 72, Fall: 862, RaiseStop: 7, FallStop: 2 };

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    m.options = null;
    m.remember = vi.fn();
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

// 1.8.1 sidecar 的美股指數 quote_idx（Time 帶美東時區）
const usRaw = { Code: 'COMP', Exchange: 'NASDAQ', Date: '2026/12/09', Time: '09:47:22.115000-05:00', Reference: '24026.1049', Open: '23920.4392', High: '24159.4284', Low: '23674.9772', Close: '24063.3819', VolSum: 7913897831 };

it('美股指數進 US:IND:COMP，不佔台股裸代碼，也不存收盤備援', async () => {
    const stream = await import('./stream');
    stream.ensureStream();
    m.options!.onOwn();
    FakeEventSource.last!.emit('quote_idx', usRaw);
    const q = stream.getQuote('US:IND:COMP');
    expect(q?.index).toMatchObject({ code: 'US:IND:COMP', exchange: 'NASDAQ', time: '09:47:22.115000', close: '24063.3819' });
    expect(stream.getQuote('COMP')).toBeUndefined();
    expect(stream.getQuote('US:COMP')).toBeUndefined();
    expect(m.remember).not.toHaveBeenCalled();
});

it('台股指數照舊用裸代碼', async () => {
    const stream = await import('./stream');
    stream.ensureStream();
    m.options!.onOwn();
    FakeEventSource.last!.emit('quote_idx', raw);
    expect(stream.getQuote('IX0001')?.index?.code).toBe('IX0001');
    expect(stream.indexQuoteKey({ code: 'IX0001', exchange: 'TSE' })).toBe('IX0001');
    expect(stream.indexQuoteKey({ code: 'COMP', exchange: 'NASDAQ' })).toBe('US:IND:COMP');
    expect(m.remember).toHaveBeenCalledTimes(1);
});
