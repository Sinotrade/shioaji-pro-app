// #94：彈出視窗當掉或被強制結束時沒有 pagehide，主視窗要自己發現並退掉它留下的訂閱。
// 同一個模組載入多次當成多個視窗；BroadcastChannel 與 Web Locks 用會跨「視窗」的假實作。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn() }));
vi.mock('./runtime', () => ({ getApiBase: () => 'test-api' }));
vi.mock('./shioaji', () => ({ subscribeQuote: mocks.subscribe, unsubscribeQuote: mocks.unsubscribe }));

const at = (code: string) => ({ code, security_type: 'STK' as const, exchange: 'TSE' as const, target_code: null });
type Fn = (e: { data: unknown }) => void;
class Win {
    dead = false;
    owner = false;
    ownerChanged = () => {};
    listeners = new Set<Fn>();
    handlers: Record<string, () => void> = {};
    constructor(readonly search: string) {}
}
let windows: Win[] = [];
let current: Win;
type Request = { win: Win; run: () => Promise<unknown>; signal?: AbortSignal };
let locks: Map<string, { holder?: Win; queue: Request[] }>;
function grant(name: string) {
    const lock = locks.get(name)!;
    if (lock.holder) return;
    const next = lock.queue.shift();
    if (!next) return;
    if (next.win.dead || next.signal?.aborted) return grant(name);
    lock.holder = next.win;
    void Promise.resolve().then(next.run).finally(() => {
        if (lock.holder !== next.win) return;
        lock.holder = undefined;
        grant(name);
    });
}
/** 視窗程序直接消失：不跑 pagehide，瀏覽器釋放它持有的鎖 */
function kill(win: Win) {
    win.dead = true;
    for (const [name, lock] of locks) if (lock.holder === win) { lock.holder = undefined; grant(name); }
}
async function open(search = '', { withLocks = true } = {}) {
    const win = current = new Win(search);
    windows.push(win);
    vi.resetModules();
    vi.doMock('./stream', () => ({ getStreamStatus: () => 'live', setQuoteWanted: () => {}, subscribeStatusStore: () => () => {},
        isStreamOwner: () => win.owner, subscribeStreamOwner: (fn: () => void) => { win.ownerChanged = fn; return () => {}; } }));
    vi.stubGlobal('location', { search });
    vi.stubGlobal('window', { addEventListener: (name: string, fn: () => void) => { win.handlers[name] = fn; } });
    vi.stubGlobal('BroadcastChannel', class {
        win = current;
        addEventListener(_: string, fn: Fn) { this.win.listeners.add(fn); }
        postMessage(data: unknown) {
            if (this.win.dead) return;
            const copy = structuredClone(data);
            for (const w of windows) if (w !== this.win) queueMicrotask(() => { if (!w.dead) w.listeners.forEach(fn => fn({ data: copy })); });
        }
        close() { this.win.listeners.clear(); }
    });
    vi.stubGlobal('navigator', withLocks ? { locks: { request: (name: string, a: unknown, b?: () => Promise<unknown>) => {
        const run = (b ?? a) as () => Promise<unknown>;
        const signal = b ? (a as { signal?: AbortSignal }).signal : undefined;
        if (!locks.has(name)) locks.set(name, { queue: [] });
        locks.get(name)!.queue.push({ win, run, signal });
        grant(name);
        return new Promise(() => {});
    } } } : {});
    const mod = await import('./quote-ownership');
    return { win, ...mod };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const released = () => mocks.unsubscribe.mock.calls.map(([c, type]) => `${c.code}:${type}`).sort();

describe('quotes held by a popout that died (#94)', () => {
    beforeEach(() => {
        vi.useFakeTimers(); vi.clearAllMocks();
        windows = []; locks = new Map();
        mocks.subscribe.mockResolvedValue({ success: true }); mocks.unsubscribe.mockResolvedValue({ success: true });
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

    it('releases them once the window is gone', async () => {
        await open();
        const popout = await open('?popout=flash');
        popout.retainContractQuotes(at('2330'));
        await wait(10);
        expect(mocks.subscribe).toHaveBeenCalledTimes(2);
        await wait(600_000); // 活著但閒置多久都不算不見
        expect(mocks.unsubscribe).not.toHaveBeenCalled();
        kill(popout.win);
        await wait(5000);
        expect(released()).toEqual(['2330:BidAsk', '2330:Tick']);
        await wait(60_000);
        expect(mocks.unsubscribe).toHaveBeenCalledTimes(2);
    });
    it('keeps what a panel, trigger, bracket, background execution or another popout still uses', async () => {
        const main = await open();
        const dying = await open('?popout=flash');
        const alive = await open('?popout=chart');
        for (const code of ['panel', 'engine', 'other', 'alone']) dying.retainQuote(at(code), 'Tick');
        main.retainQuote(at('panel'), 'Tick'); // 面板、觸價單、括號單都走 retainQuote
        main.pinQuote(at('engine'), 'Tick'); // 背景執行
        alive.retainQuote(at('other'), 'Tick');
        await wait(10);
        kill(dying.win);
        await wait(5000);
        expect(released()).toEqual(['alone:Tick']);
    });
    it('keeps a quote another window asks for while the release is pending', async () => {
        const main = await open();
        const popout = await open('?popout=flash');
        popout.retainQuote(at('2330'), 'Tick');
        await wait(10);
        kill(popout.win);
        await wait(1000);
        main.retainQuote(at('2330'), 'Tick');
        await wait(5000);
        expect(mocks.unsubscribe).not.toHaveBeenCalled();
    });
    it('leaves a quote that another main tab uses to that tab', async () => {
        await open();
        const tab = await open();
        const popout = await open('?popout=flash');
        const use = tab.retainQuote(at('2330'), 'Tick');
        popout.retainQuote(at('2330'), 'Tick');
        await wait(10);
        kill(popout.win);
        await wait(5000);
        expect(mocks.unsubscribe).not.toHaveBeenCalled();
        use();
        await wait(5000);
        expect(released()).toEqual(['2330:Tick']);
    });
    it('a window closed normally is released once, by its own message', async () => {
        await open();
        const popout = await open('?popout=flash');
        popout.retainQuote(at('2330'), 'Tick');
        await wait(10);
        popout.win.handlers.pagehide!();
        await wait(0);
        kill(popout.win);
        await wait(5000);
        expect(released()).toEqual(['2330:Tick']);
    });
    it('is still released when the main window was reloaded in between', async () => {
        const first = await open();
        const popout = await open('?popout=flash');
        popout.retainQuote(at('2330'), 'Tick');
        await wait(10);
        kill(first.win);
        await open();
        await wait(10);
        kill(popout.win);
        await wait(5000);
        expect(released()).toEqual(['2330:Tick']);
    });
    // 主視窗不見後由一個彈出視窗接手串流：背景執行釘住哪些行情只有主視窗知道
    it.each([[true, []], [false, ['pinned:Tick']]] as const)('a popout that owns the stream releases only if a main window answers (main dead=%s)', async (dead, expected) => {
        const main = await open();
        main.pinQuote(at('other'), 'Tick');
        const owner = await open('?popout=chart');
        const dying = await open('?popout=flash');
        dying.retainQuote(at('pinned'), 'Tick');
        await wait(10);
        if (dead) kill(main.win);
        owner.win.owner = true;
        owner.win.ownerChanged();
        await wait(10);
        kill(dying.win);
        await wait(20_000);
        expect([...new Set(released())]).toEqual(expected);
    });
    it('never guesses without Web Locks: the subscription stays', async () => {
        await open('', { withLocks: false });
        const popout = await open('?popout=flash', { withLocks: false });
        popout.retainQuote(at('2330'), 'Tick');
        await wait(10);
        kill(popout.win);
        await wait(600_000);
        expect(mocks.unsubscribe).not.toHaveBeenCalled();
    });
});
