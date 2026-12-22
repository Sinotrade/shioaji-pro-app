// 伺服器端落後丟掉的事件（SDK 1.8.1 起：`<事件>_gap`，{"type":"lagged","dropped":N}）要記下來（#555）。
// 美股成交在獨立的 SSE；彙總串流上的 kbar、scanner 等也會送。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    options: null as null | { onOwn: () => void },
}));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://fixture.invalid', getStreamBase: () => 'http://fixture.invalid' }));
vi.mock('./api', () => ({ apiPost: vi.fn(async () => ({ success: true })), apiGet: vi.fn() }));
vi.mock('./server-info-store', () => ({ forgetServerInfo: vi.fn(), knownServerInfo: () => undefined }));
vi.mock('./shared-stream', () => ({
    createSharedStream: (options: typeof m.options) => {
        m.options = options;
        return { isOwner: () => true, publish: () => undefined, want: () => undefined, close: () => undefined };
    },
}));

type Listener = (event: { data: string }) => void;
class FakeEventSource {
    static all: FakeEventSource[] = [];
    listeners = new Map<string, Listener[]>();
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) { FakeEventSource.all.push(this); }
    addEventListener(name: string, listener: Listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]); }
    close() {}
    emit(name: string, data: string) { for (const l of this.listeners.get(name) ?? []) l({ data }); }
}

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    m.options = null;
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function owner() {
    const stream = await import('./stream');
    stream.ensureStream();
    m.options!.onOwn();
    stream.retainUsQuoteStreams();
    const usTick = FakeEventSource.all.find(s => s.url.includes('tick_stk_us'))!;
    const main = FakeEventSource.all.find(s => !/_us|us_/.test(s.url))!;
    return { usTick, main };
}

it('logs a US tick gap event with the dropped count', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { usTick } = await owner();
    usTick.emit('tick_stk_us_gap', '{"type":"lagged","dropped":3}');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('tick_stk_us_gap');
    expect(warn.mock.calls[0]!.join(' ')).toContain('"dropped":3');
});

it('logs gap events on the aggregate stream (kbar, scanner, ticks)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { main } = await owner();
    main.emit('kbar_gap', '{"type":"lagged","dropped":1}');
    main.emit('tick_fop_gap', '{"type":"lagged","dropped":2}');
    expect(warn.mock.calls.map(c => String(c[0]))).toEqual([
        expect.stringContaining('kbar_gap'),
        expect.stringContaining('tick_fop_gap'),
    ]);
});
