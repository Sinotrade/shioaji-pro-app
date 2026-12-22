import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn(), status: 'live', changed: undefined as (() => void) | undefined, owner: false, ownerChanged: undefined as (() => void) | undefined }));
vi.mock('./runtime', () => ({ getApiBase: () => 'test-api' }));
vi.mock('./shioaji', () => ({ subscribeQuote: mocks.subscribe, unsubscribeQuote: mocks.unsubscribe }));
vi.mock('./stream', () => ({ getStreamStatus: () => mocks.status, subscribeStatusStore: (fn: () => void) => { mocks.changed = fn; return () => {}; }, isStreamOwner: () => mocks.owner, setQuoteWanted: () => undefined, subscribeStreamOwner: (fn: () => void) => { mocks.ownerChanged = fn; return () => {}; } }));
const contract = { code: '2330', security_type: 'STK' as const, exchange: 'TSE' as const, target_code: null };

describe('quote ownership shared consumers', () => {
    beforeEach(() => {
        vi.resetModules(); vi.clearAllMocks(); vi.stubGlobal('BroadcastChannel', undefined);
        mocks.status = 'live'; mocks.changed = undefined; mocks.owner = false; mocks.ownerChanged = undefined;
        mocks.subscribe.mockResolvedValue({ success: true }); mocks.unsubscribe.mockResolvedValue({ success: true });
    });
    afterEach(() => vi.unstubAllGlobals());
    it('shares alias and physical-contract ownership in one broker subscription', async () => {
        const { retainQuote } = await import('./quote-ownership');
        const physical = { ...contract, code: 'TXFI6', security_type: 'FUT' as const, exchange: 'TAIFEX' as const };
        const alias = { ...physical, code: 'TXFR1', target_code: 'TXFI6' };
        const a = retainQuote(alias, 'Tick');
        const b = retainQuote(physical, 'Tick');
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1));
        a(); await Promise.resolve(); await Promise.resolve();
        expect(mocks.unsubscribe).not.toHaveBeenCalled();
        b(); await vi.waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(1), { timeout: 4000 });
    });
    it('keeps a protection trigger Tick held by the main-window engine when the last panel closes (#102)', async () => {
        const { retainQuote } = await import('./quote-ownership');
        const engineHold = retainQuote(contract, 'Tick'); // trigger-engine syncQuotes()
        const tick = retainQuote(contract, 'Tick'); const book = retainQuote(contract, 'BidAsk');
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(2));
        tick(); book();
        await vi.waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(1), { timeout: 4000 });
        expect(mocks.unsubscribe).toHaveBeenCalledWith(contract, 'BidAsk');
        engineHold();
        await vi.waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(2), { timeout: 4000 });
        expect(mocks.unsubscribe).toHaveBeenLastCalledWith(contract, 'Tick');
    });
    it('a quote pinned for the background engine survives the page going away (#201)', async () => {
        const handlers: Record<string, () => void> = {};
        vi.stubGlobal('window', { addEventListener: (name: string, fn: () => void) => { handlers[name] = fn; } });
        const { pinQuote, retainQuote } = await import('./quote-ownership');
        pinQuote(contract, 'Tick');
        retainQuote(contract, 'BidAsk');
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(2));
        handlers.pagehide!();
        await vi.waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(1));
        expect(mocks.unsubscribe).toHaveBeenCalledWith(contract, 'BidAsk');
        await new Promise(r => setTimeout(r, 50));
        expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
    });
    it('subscribes once and releases only when the last local consumer leaves', async () => {
        const { retainQuote } = await import('./quote-ownership');
        const first = retainQuote(contract, 'Tick');
        const second = retainQuote(contract, 'Tick');
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1));
        first();
        await Promise.resolve(); await Promise.resolve();
        expect(mocks.unsubscribe).not.toHaveBeenCalled();
        second();
        await vi.waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(1), { timeout: 4000 });
        second();
        expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
    });
    it('retries a failed release by itself, unless someone wants the quote again', async () => {
        vi.useFakeTimers();
        try {
            const { retainQuote, RELEASE_GRACE_MS, RELEASE_RETRY_MS } = await import('./quote-ownership');
            const release = retainQuote(contract, 'Tick');
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.subscribe).toHaveBeenCalledTimes(1);
            mocks.unsubscribe.mockRejectedValueOnce(Object.assign(new Error('429'), { status: 429 }));
            release();
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
            // 沒有任何面板開關，也會自己再退一次
            await vi.advanceTimersByTimeAsync(RELEASE_RETRY_MS);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(RELEASE_RETRY_MS * 2);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(2);

            // 失敗後又有人要：重試時不退
            const again = retainQuote(contract, 'BidAsk');
            await vi.advanceTimersByTimeAsync(0);
            mocks.unsubscribe.mockRejectedValueOnce(new Error('503'));
            again();
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(3);
            retainQuote(contract, 'BidAsk');
            await vi.advanceTimersByTimeAsync(RELEASE_RETRY_MS);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(3);
        } finally {
            vi.useRealTimers();
        }
    });
    it('retries an initially failed subscription when the stream becomes live', async () => {
        mocks.subscribe.mockRejectedValueOnce(new Error('temporary unavailable'));
        const { retainQuote } = await import('./quote-ownership');
        const release = retainQuote(contract, 'Tick');
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(1));
        mocks.changed?.();
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledTimes(2));
        release();
        await vi.waitFor(() => expect(mocks.unsubscribe).toHaveBeenCalledTimes(1), { timeout: 4000 });
    });
    it('does not churn unsubscribe+subscribe when a consumer re-retains within the grace (reconnect remount)', async () => {
        vi.useFakeTimers();
        try {
            const { retainQuote, RELEASE_GRACE_MS } = await import('./quote-ownership');
            const first = retainQuote(contract, 'Tick');
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.subscribe).toHaveBeenCalledTimes(1);
            first(); // remount: release now, re-retain after an async lookup
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS / 3);
            const again = retainQuote(contract, 'Tick');
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS * 2);
            expect(mocks.unsubscribe).not.toHaveBeenCalled();
            expect(mocks.subscribe).toHaveBeenCalledTimes(1);
            again();
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS + 10);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
        } finally { vi.useRealTimers(); }
    });
    // 桌面版一次訂閱或退訂約 80ms：離開 217 檔的清單要退 434 筆，新清單不能等整批退完
    describe('一筆 80ms，退訂到一半', () => {
        const slow = () => new Promise(resolve => setTimeout(() => resolve({ success: true }), 80));
        const at = (code: string) => ({ ...contract, code });
        const retainAll = async (prefix: string, n: number) => {
            const { retainQuote } = await import('./quote-ownership');
            const releases = Array.from({ length: n }, (_, i) => retainQuote(at(`${prefix}${i}`), 'Tick'));
            return () => releases.forEach(release => release());
        };
        const count = (mock: typeof mocks.subscribe, prefix: string) => mock.mock.calls.filter(([c]) => c.code.startsWith(prefix)).length;
        const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
        let held = 0, peak = 0;
        beforeEach(() => {
            vi.useFakeTimers(); held = peak = 0;
            mocks.subscribe.mockImplementation(() => slow().then(() => { peak = Math.max(peak, ++held); }));
            mocks.unsubscribe.mockImplementation(() => slow().then(() => { held--; }));
        });
        afterEach(() => { vi.useRealTimers(); });

        it('a new list takes turns with the releases, one subscribe per unsubscribe', async () => {
            const { retainContractQuotes, RELEASE_GRACE_MS } = await import('./quote-ownership');
            const retain = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => retainContractQuotes(at(`${prefix}${i}`)));
            const old = retain('old', 217);
            await wait(434 * 80);
            old.forEach(release => release());
            await wait(RELEASE_GRACE_MS + 10 * 80);
            const released = count(mocks.unsubscribe, 'old');
            retain('new', 12);
            await wait(49 * 80); // 24 筆訂閱、24 筆退訂，加正在送的那一筆
            expect(count(mocks.subscribe, 'new')).toBe(24);
            expect(count(mocks.unsubscribe, 'old') - released).toBeLessThanOrEqual(25);
            await wait(434 * 80);
            expect(count(mocks.unsubscribe, 'old')).toBe(434);
            expect(peak).toBeLessThanOrEqual(435);
            expect(held).toBe(24);
        });
        // 長清單 217 檔、新清單 12 檔（各兩筆）；新清單的商品查到才開始訂，晚 300ms
        const quotes = async () => {
            const { retainContractQuotes } = await import('./quote-ownership');
            const on = new Set<string>();
            mocks.subscribe.mockImplementation((c: typeof contract, type: string) => slow().then(() => { on.add(`${c.code}:${type}`); peak = Math.max(peak, on.size); }));
            mocks.unsubscribe.mockImplementation((c: typeof contract, type: string) => slow().then(() => { on.delete(`${c.code}:${type}`); }));
            return { on, open: (prefix: string, n: number) => {
                const releases = Array.from({ length: n }, (_, i) => retainContractQuotes(at(`${prefix}${i}`)));
                return () => releases.forEach(release => release());
            } };
        };
        const only = (on: Set<string>, prefix: string, n: number) =>
            expect([...on].sort()).toEqual(Array.from({ length: n }, (_, i) => [`${prefix}${i}:Tick`, `${prefix}${i}:BidAsk`]).flat().sort());
        it('leaving a long list that is still subscribing does not finish it first', async () => {
            const { on, open } = await quotes();
            const leave = open('long', 217);
            await wait(20_000);
            leave(); await wait(300); open('new', 12);
            await wait(6000);
            expect([...on].filter(k => k.startsWith('new'))).toHaveLength(24);
            await wait(120_000);
            only(on, 'new', 12);
            expect(peak).toBeLessThanOrEqual(252); // 20 秒約訂 250 筆；main 會把 434 筆訂完
        });
        it('five quick switches: the last list is complete within seconds, nothing left over', async () => {
            const { on, open } = await quotes();
            let leave = open('new', 12);
            await wait(3000);
            for (let i = 0; i < 5; i++) {
                leave(); await wait(800); leave = open('long', 217); await wait(3000);
                leave(); await wait(800); leave = open('new', 12); if (i < 4) await wait(3000);
            }
            await wait(6000);
            expect([...on].filter(k => k.startsWith('new'))).toHaveLength(24);
            await wait(120_000);
            only(on, 'new', 12);
        });
        it('a symbol already released is subscribed again promptly, one not yet released is kept', async () => {
            const { retainQuote, RELEASE_GRACE_MS } = await import('./quote-ownership');
            const leave = await retainAll('old', 50);
            await wait(50 * 80);
            leave();
            await wait(RELEASE_GRACE_MS + 2 * 80);
            retainQuote(at('old0'), 'Tick'); retainQuote(at('old40'), 'Tick');
            await wait(2 * 80);
            expect(count(mocks.subscribe, 'old0')).toBe(2);
            await wait(200 * 80);
            expect(count(mocks.unsubscribe, 'old40')).toBe(0);
            expect(held).toBe(2);
        });
        it('switching again while the second list is subscribing peaks one above main (192)', async () => {
            const { RELEASE_GRACE_MS } = await import('./quote-ownership');
            const leaveA = await retainAll('a', 96);
            await wait(96 * 80);
            leaveA(); const leaveB = await retainAll('b', 96);
            await wait(90 * 80);
            leaveB(); await retainAll('c', 96);
            await wait(400 * 80 + RELEASE_GRACE_MS * 3);
            expect(peak).toBeLessThanOrEqual(193);
            expect(held).toBe(96);
        });
        it('a quote released while others are being unsubscribed keeps its own grace period', async () => {
            const { retainQuote, RELEASE_GRACE_MS } = await import('./quote-ownership');
            const [a, b] = ['A', 'B'].map(code => retainQuote(at(code), 'Tick'));
            await wait(2 * 80);
            a!();
            await wait(RELEASE_GRACE_MS + 20);
            expect(count(mocks.unsubscribe, 'A')).toBe(1);
            b!();
            await wait(200);
            retainQuote(at('B'), 'Tick');
            await wait(RELEASE_GRACE_MS * 3);
            expect(count(mocks.unsubscribe, 'B')).toBe(0);
        });
        it('releases that fail are not sent more often than on main', async () => {
            const { RELEASE_GRACE_MS } = await import('./quote-ownership');
            const leave = await retainAll('old', 20);
            await wait(20 * 80);
            mocks.unsubscribe.mockRejectedValue(new Error('429'));
            leave();
            await wait(RELEASE_GRACE_MS);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(20);
        });
        it('a symbol that always fails is tried once per pass and does not hold back the others', async () => {
            const { RELEASE_GRACE_MS } = await import('./quote-ownership');
            const leave = await retainAll('old', 50);
            await wait(50 * 80);
            leave();
            await wait(RELEASE_GRACE_MS + 80);
            mocks.subscribe.mockImplementation((c: typeof contract) => slow().then(() => { if (c.code.startsWith('dead')) throw new Error('404'); }));
            await retainAll('dead', 2); await retainAll('ok', 3);
            await wait(11 * 80);
            expect(count(mocks.subscribe, 'dead')).toBe(2);
            expect(count(mocks.subscribe, 'ok')).toBe(3);
        });
    });
    // 量做了多少事，不量時間：每個商品都重組一次整張表的話，這裡會到幾千萬次，畫面卡 1.4–2.3 秒
    it('switching between two lists sharing 217 symbols does not rebuild the wanted set per symbol', async () => {
        vi.useFakeTimers();
        const { retainQuote, RELEASE_GRACE_MS } = await import('./quote-ownership');
        const list = Array.from({ length: 217 }, (_, i) => ({ ...contract, code: `s${i}` }));
        const hold = () => list.flatMap(c => [retainQuote(c, 'Tick'), retainQuote(c, 'BidAsk')]);
        const shared = hold(); // 另一個面板也開著同一批
        const old = hold(); list.forEach(c => retainQuote({ ...c, code: `x${c.code}` }, 'Tick')());
        await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS * 2);
        const set = Map.prototype.set;
        let writes = 0;
        Map.prototype.set = function (key, value) { writes++; return set.call(this, key, value); };
        try {
            hold(); old.forEach(release => release());
            const queued = writes; // 每次 retain／release 記一份自己要的（原本就有）
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS * 2);
            // main 是 868 次同步各組一次，約 38 萬；留餘裕給測試框架自己的 Map
            expect(writes - queued).toBeLessThan(1_000_000);
            expect(mocks.unsubscribe.mock.calls.filter(([c]) => !c.code.startsWith('x'))).toEqual([]);
            shared.forEach(release => release());
        } finally {
            Map.prototype.set = set;
            vi.useRealTimers();
        }
    });
    it('lets a popout subscribe its quotes after it becomes the SSE owner', async () => {
        vi.stubGlobal('location', { search: '?popout=chart' });
        const { retainQuote } = await import('./quote-ownership');
        const release = retainQuote(contract, 'Tick');
        await Promise.resolve();
        expect(mocks.subscribe).not.toHaveBeenCalled();
        mocks.owner = true;
        mocks.ownerChanged?.();
        await vi.waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith(contract, 'Tick'));
        release();
    });
    it('counts 盤中零股 consumers apart from regular-lot ones of the same code (#204)', async () => {
        vi.useFakeTimers();
        try {
            const { retainQuote, retainContractQuotes, RELEASE_GRACE_MS } = await import('./quote-ownership');
            const round = retainQuote(contract, 'Tick');
            const oddA = retainQuote(contract, 'Tick', { oddLot: true });
            const oddB = retainQuote(contract, 'Tick', { oddLot: true });
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.subscribe.mock.calls).toEqual([[contract, 'Tick'], [contract, 'Tick', { oddLot: true }]]);
            oddA();
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS + 10);
            expect(mocks.unsubscribe).not.toHaveBeenCalled(); // oddB still holds the odd feed
            oddB();
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS + 10);
            // only the odd-lot feed goes; the round-lot panel keeps its feed
            expect(mocks.unsubscribe.mock.calls).toEqual([[contract, 'Tick', { oddLot: true }]]);
            round();
            await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS + 10);
            expect(mocks.unsubscribe.mock.calls.at(-1)).toEqual([contract, 'Tick']);
            // futures have no odd-lot feed
            retainContractQuotes({ ...contract, code: 'TXFJ6', security_type: 'FUT' as const, exchange: 'TAIFEX' as const }, { oddLot: true })();
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.subscribe).toHaveBeenCalledTimes(2);
        } finally { vi.useRealTimers(); }
    });
    describe('subscriptions left behind by a reload (#386)', () => {
        let session: Map<string, string>;
        const other = { ...contract, code: '2317' };
        const reload = async () => { vi.resetModules(); return import('./quote-ownership'); };
        beforeEach(() => {
            session = new Map();
            vi.stubGlobal('sessionStorage', { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => { session.set(k, v); } });
            vi.useFakeTimers();
        });
        afterEach(() => { vi.useRealTimers(); });
        const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
        const subscribeOne = async (c: typeof contract) => {
            const mod = await import('./quote-ownership');
            mod.retainQuote(c, 'Tick');
            await flush();
            return mod;
        };
        it('after a reload, unsubscribes what the old page held and nobody wants now', async () => {
            await subscribeOne(contract);
            expect(mocks.unsubscribe).not.toHaveBeenCalled(); // the page unloaded before it could release
            const next = await reload();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS - 1);
            expect(mocks.unsubscribe).not.toHaveBeenCalled(); // consumers still mounting
            await vi.advanceTimersByTimeAsync(1);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
            expect(mocks.unsubscribe.mock.calls[0]!.slice(0, 2)).toEqual([expect.objectContaining({ code: '2330' }), 'Tick']);
            await reload();
            await vi.advanceTimersByTimeAsync(10_000);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(1); // cleared from the ledger, no repeat
        });
        it('keeps what the new page wants again', async () => {
            await subscribeOne(contract);
            const next = await reload();
            next.retainQuote(contract, 'Tick');
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).not.toHaveBeenCalled();
        });
        it('never touches a subscription this page did not make', async () => {
            await subscribeOne(contract);
            session.clear(); // a different tab or a fresh start has its own ledger
            const next = await reload();
            next.retainQuote(other, 'Tick');
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).not.toHaveBeenCalled();
        });
        it('leaves a quote pinned for the background engine', async () => {
            const handlers: Record<string, () => void> = {};
            vi.stubGlobal('window', { addEventListener: (name: string, fn: () => void) => { handlers[name] = fn; } });
            const { pinQuote } = await import('./quote-ownership');
            pinQuote(contract, 'Tick');
            await flush();
            handlers.pagehide!();
            await flush();
            const next = await reload();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).not.toHaveBeenCalled();
        });
        it('waits for the stream, and retries on a later load if the unsubscribe fails', async () => {
            await subscribeOne(contract);
            mocks.status = 'connecting';
            mocks.unsubscribe.mockRejectedValueOnce(new Error('down'));
            let next = await reload();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).not.toHaveBeenCalled();
            mocks.status = 'live'; mocks.changed!();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
            next = await reload();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(2);
        });
        it('keeps a quote another page still holds, and stops tracking it', async () => {
            await subscribeOne(contract);
            const key = (JSON.parse([...session.values()][0]!) as [string][])[0]![0];
            const sent: unknown[] = [];
            let listener: ((e: { data: unknown }) => void) | undefined;
            vi.stubGlobal('BroadcastChannel', class {
                addEventListener(_: string, fn: (e: { data: unknown }) => void) { listener = fn; }
                postMessage(data: { kind: string }) { sent.push(data); if (data.kind === 'held?') queueMicrotask(() => listener!({ data: { kind: 'held', keys: [key] } })); }
                close() {}
            });
            const next = await reload();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(sent).toContainEqual({ kind: 'held?' });
            expect(mocks.unsubscribe).not.toHaveBeenCalled();
            expect(JSON.parse([...session.values()][0]!)).toEqual([]);
        });
        it('answers another page that is about to sweep', async () => {
            const sent: { kind: string; keys?: string[] }[] = [];
            let listener: ((e: { data: unknown }) => void) | undefined;
            vi.stubGlobal('BroadcastChannel', class {
                addEventListener(_: string, fn: (e: { data: unknown }) => void) { listener = fn; }
                postMessage(data: { kind: string }) { sent.push(data); }
                close() {}
            });
            await subscribeOne(contract);
            listener!({ data: { kind: 'held?' } });
            expect(sent.find(m => m.kind === 'held')!.keys!.length).toBeGreaterThan(0);
        });
        it('announces a new subscription, so a sweep in progress elsewhere leaves it alone', async () => {
            const sent: { kind: string; keys?: string[] }[] = [];
            vi.stubGlobal('BroadcastChannel', class {
                addEventListener() {}
                postMessage(data: { kind: string }) { sent.push(data); }
                close() {}
            });
            await subscribeOne(contract);
            expect(sent.filter(m => m.kind === 'held').map(m => m.keys)).toHaveLength(1);
        });
        it('does not unsubscribe a quote wanted while the sweep is waiting on an earlier one', async () => {
            await subscribeOne(contract);
            await subscribeOne(other);
            let finish!: (v: unknown) => void;
            mocks.unsubscribe.mockImplementationOnce(() => new Promise(r => { finish = r; }));
            const next = await reload();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
            next.pinQuote(other, 'Tick');
            finish({ success: true });
            await flush();
            expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
        });
        it('a popout leaves the ledger alone', async () => {
            await subscribeOne(contract);
            vi.stubGlobal('location', { search: '?popout=1' });
            mocks.owner = true;
            const next = await reload();
            await vi.advanceTimersByTimeAsync(next.ORPHAN_SWEEP_DELAY_MS + 1);
            expect(mocks.unsubscribe).not.toHaveBeenCalled();
        });
    });
});
