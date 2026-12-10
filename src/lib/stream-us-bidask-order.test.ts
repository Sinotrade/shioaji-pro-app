// 美股 BidAsk 不得被「時間比目前更舊」的報價覆蓋（12/03 ICE 把當天的舊 BBO 當
// UPDATE 重送，報價板、下單匣、閃電都顯示 8 小時前的買賣價）。只比報價本身的
// datetime（epoch µs）；舊的丟掉、不通知 onAnyBidAsk；相同或更新照常採用。
// 台股（含連續月 alias）不受影響。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    owner: true,
    published: [] as { kind: string; name?: string; raw?: string }[],
    options: null as null | { onOwn: () => void; onWire: (wire: { kind: 'event'; name: string; raw: string }) => void },
}));
vi.mock('./runtime', () => ({ getApiBase: () => 'http://fixture.invalid', getStreamBase: () => 'http://fixture.invalid' }));
vi.mock('./api', () => ({ apiPost: vi.fn(async () => ({ success: true })), apiGet: vi.fn() }));
vi.mock('./server-info-store', () => ({ forgetServerInfo: vi.fn(), knownServerInfo: () => undefined }));
vi.mock('./shared-stream', () => ({
    createSharedStream: (options: typeof m.options) => {
        m.options = options;
        return { isOwner: () => m.owner, publish: (w: (typeof m.published)[number]) => m.published.push(w), want: () => undefined, close: () => undefined };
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
    emit(name: string, data: unknown) { for (const l of this.listeners.get(name) ?? []) l({ data: JSON.stringify(data) }); }
}

// 2026-12-03 14:14:00 ET 與 05:45:00 ET（epoch µs）
const NOW_US = Date.UTC(2026, 11, 3, 19, 14, 0) * 1000;
const OLD_US = Date.UTC(2026, 11, 3, 10, 45, 0) * 1000;
const usBidAsk = (datetime: number, bid: string, code = 'AAPL') => ({
    exchange: 'NASDAQ', code, datetime,
    bid_price: [bid], bid_volume: [100], ask_price: ['999'], ask_volume: [100],
});
const twBidAsk = (time: string, bid: number, code = 'TXFL6') => ({
    code, date: '2026/12/03', time, bid_price: [String(bid)], bid_volume: [1], ask_price: [String(bid + 1)], ask_volume: [1],
});

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    m.owner = true; m.published = []; m.options = null;
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function owner() {
    const stream = await import('./stream');
    stream.ensureStream();
    m.options!.onOwn();
    stream.retainUsQuoteStreams();
    const us = FakeEventSource.all.find(s => s.url.includes('bidask_stk_us'))!;
    const main = FakeEventSource.all.find(s => !/_us|us_/.test(s.url))!;
    return { stream, us, main };
}

it('drops a US BidAsk older than the one already shown and does not notify listeners', async () => {
    const { stream, us } = await owner();
    const seen = vi.fn();
    stream.onAnyBidAsk(seen);
    us.emit('bidask_stk_us', usBidAsk(NOW_US, '280.10'));
    us.emit('bidask_stk_us', usBidAsk(OLD_US, '275.00'));
    expect(stream.getQuote('US:AAPL')?.bidask?.bid_price).toEqual(['280.10']);
    expect(seen.mock.calls.map(c => c[0].bid_price[0])).toEqual(['280.10']);
});

it('takes a US BidAsk with the same or a newer datetime', async () => {
    const { stream, us } = await owner();
    const seen = vi.fn();
    stream.onAnyBidAsk(seen);
    us.emit('bidask_stk_us', usBidAsk(NOW_US, '280.10'));
    us.emit('bidask_stk_us', usBidAsk(NOW_US, '280.11'));
    us.emit('bidask_stk_us', usBidAsk(NOW_US + 1, '280.12'));
    expect(stream.getQuote('US:AAPL')?.bidask?.bid_price).toEqual(['280.12']);
    expect(seen).toHaveBeenCalledTimes(3);
});

it('compares per symbol: an older time on another symbol is still that symbol\'s first quote', async () => {
    const { stream, us } = await owner();
    us.emit('bidask_stk_us', usBidAsk(NOW_US, '280.10', 'AAPL'));
    us.emit('bidask_stk_us', usBidAsk(OLD_US, '410.00', 'MSFT'));
    expect(stream.getQuote('US:MSFT')?.bidask?.bid_price).toEqual(['410.00']);
});

it('applies the same rule on the legacy us_bidask name and in a popout fed over the shared wire', async () => {
    const { stream, us } = await owner();
    us.emit('bidask_stk_us', usBidAsk(NOW_US, '280.10'));
    us.emit('us_bidask', usBidAsk(OLD_US, '275.00'));
    expect(stream.getQuote('US:AAPL')?.bidask?.bid_price).toEqual(['280.10']);

    vi.resetModules();
    m.owner = false;
    const follower = await import('./stream');
    follower.ensureStream();
    const seen = vi.fn();
    follower.onAnyBidAsk(seen);
    m.options!.onWire({ kind: 'event', name: 'bidask_stk_us', raw: JSON.stringify(usBidAsk(NOW_US, '280.10')) });
    m.options!.onWire({ kind: 'event', name: 'bidask_stk_us', raw: JSON.stringify(usBidAsk(OLD_US, '275.00')) });
    expect(follower.getQuote('US:AAPL')?.bidask?.bid_price).toEqual(['280.10']);
    expect(seen).toHaveBeenCalledTimes(1);
});

it('leaves Taiwan books alone, including the continuous-month alias', async () => {
    const { stream, main } = await owner();
    stream.registerCodeAlias('TXFL6', 'TXFR1');
    main.emit('bidask_fop', twBidAsk('10:00:01.000000', 23000));
    main.emit('bidask_fop', twBidAsk('09:00:01.000000', 22900));
    expect(stream.getQuote('TXFL6')?.bidask?.bid_price).toEqual(['22900']);
    expect(stream.getQuote('TXFR1')?.bidask?.bid_price).toEqual(['22900']);
});
