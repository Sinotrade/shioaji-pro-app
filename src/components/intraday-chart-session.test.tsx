// intraday-chart 日盤/夜盤手動切換（issue #73）元件層測試
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { created, emitTick, kbars, T, tickTap } from './chart-session.test-harness';

vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => ({
    ...(await import('./chart-session.test-harness')).streamMock(await orig<object>()),
    streamConnectionEpoch: () => epoch,
}));
let epoch = 1;

let quote: any = undefined;
const listeners = new Set<() => void>();
vi.mock('../hooks/use-stream', async () => {
    const React = await import('react');
    return {
        useQuote: () =>
            React.useSyncExternalStore(
                (l: () => void) => {
                    listeners.add(l);
                    return () => listeners.delete(l);
                },
                () => quote,
            ),
    };
});
const fetchMock = vi.fn();
let historyRevision = 0;
vi.mock('../lib/chart-history', () => ({
    fetchChartHistory: (...a: unknown[]) => fetchMock(...a),
    nextChartHistoryRevision: () => ++historyRevision,
}));

const snapshots = vi.fn(async (): Promise<unknown[]> => []);
vi.mock('../lib/shioaji', async (orig) => ({ ...(await orig<object>()), fetchSnapshots: () => snapshots() }));

import { observeMarketSnapshots } from '../lib/market-snapshot-store';
import { IntradayChart } from './intraday-chart';
import * as styles from './intraday-chart.css';

const fut = {
    code: 'TXFR1',
    security_type: 'FUT',
    exchange: 'TAIFEX',
    target_code: 'TXFJ6',
    name: '台指期近月',
    currency: 'TWD',
    limit_up: 25000,
    limit_down: 20000,
    reference: 22500,
    day_trade: 'Yes',
    update_date: '',
    category: 'TXF',
    margin_trading_balance: 0,
    short_selling_balance: 0,
} as any;
const stk = { ...fut, code: '2330', security_type: 'STK', exchange: 'TSE', reference: 1000, limit_up: 1100, limit_down: 900 };

type Trade = [date: string, time: string, close: number, extra?: any];
// 真的 stream：每筆先寫進 store、再逐筆通知（onAnyTick）；store 每 50ms 才通知一次 React
function receive(trades: Trade[]) {
    for (const [date, time, close, extra] of trades) {
        const tick = { code: 'TXFR1', date, time, close, volume: 1, total_volume: 999999, price_chg: 0, ...extra };
        quote = { tick, seq: Math.random(), lastDir: 0, flashSeq: 0 };
        emitTick(tick);
    }
}
const notifyStore = () => act(() => listeners.forEach((l) => l()));
function pushBatch(trades: Trade[]) {
    act(() => receive(trades));
    notifyStore();
}
const pushTick = (date: string, time: string, close: number, extra: any = {}) => pushBatch([[date, time, close, extra]]);

const flush = async () => {
    for (let i = 0; i < 5; i++) await act(async () => {});
};

const mounted: ReactTestRenderer[] = [];
function mount(props: any) {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(IntradayChart, props), {
            createNodeMock: () => ({ clientWidth: 500, clientHeight: 300, getBoundingClientRect: () => ({ width: 500, height: 300, left: 0, top: 0 }), addEventListener() {}, removeEventListener() {} }),
        });
    });
    mounted.push(r);
    return r;
}
const price = () => {
    const s = created.filter((c) => c.kind === 'Baseline');
    return s[s.length - 1]!;
};
const labelsOf = (d: any[]) => d.map((x) => x.time);
const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 16);

// Fri 2026-09-25 day, Fri night (running), plus Thu day/night
const DATA = kbars([
    ['2026-09-24T08:45:00', '2026-09-24T13:45:00', () => 22400],
    ['2026-09-24T15:00:00', '2026-09-25T05:00:00', () => 22450],
    ['2026-09-25T08:45:00', '2026-09-25T13:45:00', (t) => 22500 + ((t / 60) % 50)],
    ['2026-09-25T15:00:00', '2026-09-25T20:00:00', () => 22800],
]);

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
    });
    vi.stubGlobal('requestAnimationFrame', (cb: any) => setTimeout(cb, 0));
    vi.stubGlobal('cancelAnimationFrame', (id: any) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    vi.useFakeTimers({ toFake: ['Date'] });
    created.length = 0;
    quote = undefined;
    epoch = 1;
    historyRevision = 0;
    fetchMock.mockReset();
    snapshots.mockReset().mockResolvedValue([]);
});
afterEach(() => {
    for (const m of mounted.splice(0)) act(() => m.unmount());
    expect(tickTap.size).toBe(0); // 卸載後不留逐筆 listener
    listeners.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const setNow = (s: string) => vi.setSystemTime(new Date(`${s}+08:00`));

describe('IntradayChart session toggle', () => {
    it('backfills the whole previous night after a long holiday', async () => {
        setNow('2026-09-29T10:12:00');
        const data = kbars([
            ['2026-09-24T15:00:00', '2026-09-25T05:00:00', (t) => t < T('2026-09-25T00:00:00') ? 22000 : 22500],
            ['2026-09-29T08:45:00', '2026-09-29T10:12:00', () => 22600],
        ]);
        fetchMock.mockImplementation(async (_contract: unknown, start: string, end: string) => {
            const indices = data.datetime.flatMap((dt, i) => dt.slice(0, 10) >= start && dt.slice(0, 10) <= end ? [i] : []);
            return Object.fromEntries(Object.entries(data).map(([key, values]) => [key, indices.map((i) => values[i]) ]));
        });
        const r = mount({ contract: fut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        const d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-09-24T15:01');
        expect(iso(d[d.length - 1].time)).toBe('2026-09-25T05:00');
        expect(d).toHaveLength(840);
        expect(d[0].value).toBe(22000);
        expect(created.filter((c) => c.kind === 'Histogram').at(-1)?.last).toHaveLength(840);
        const chip = r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        expect(chip.children.join('')).toBe('09/24 夜盤');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('finds the previous night across a Spring Festival length closure', async () => {
        setNow('2026-02-25T10:12:00');
        const data = kbars([
            ['2026-02-13T15:00:00', '2026-02-14T05:00:00', () => 22000],
            ['2026-02-25T08:45:00', '2026-02-25T10:12:00', () => 22600],
        ]);
        fetchMock.mockImplementation(async (_contract: unknown, start: string, end: string) => {
            const indices = data.datetime.flatMap((dt, i) => dt.slice(0, 10) >= start && dt.slice(0, 10) <= end ? [i] : []);
            return Object.fromEntries(Object.entries(data).map(([key, values]) => [key, indices.map((i) => values[i])]));
        });
        mount({ contract: fut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        const d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-02-13T15:01');
        expect(iso(d[d.length - 1].time)).toBe('2026-02-14T05:00');
        expect(d).toHaveLength(840);
    });

    it('switching back to the active day fetches fresh history, while past night stays cached', async () => {
        setNow('2026-09-29T10:08:00');
        const earlier = kbars([['2026-09-29T08:45:00', '2026-09-29T10:08:00', () => 22500]]);
        const later = kbars([['2026-09-29T08:45:00', '2026-09-29T10:12:00', () => 22500]]);
        const night = kbars([['2026-09-28T15:00:00', '2026-09-29T05:00:00', () => 22400]]);
        const cache = new Map<string, unknown>();
        fetchMock.mockImplementation(async (_contract: unknown, start: string, end: string, opts: { revision?: number }) => {
            const key = `${start}|${end}|${opts?.revision ?? 0}`;
            if (!cache.has(key)) {
                const day = Date.now() < Date.parse('2026-09-29T02:12:00Z') ? earlier : later;
                cache.set(key, Object.fromEntries(
                    Object.keys(day).map((field) => [field, [...(night as any)[field], ...(day as any)[field]]]),
                ));
            }
            return cache.get(key);
        });
        let mode: any = 'day';
        const onChange = (m: any) => (mode = m);
        const r = mount({ contract: fut, sessionMode: mode, onSessionModeChange: onChange });
        const rerender = (m: any) => act(() => r.update(createElement(IntradayChart, { contract: fut, sessionMode: m, onSessionModeChange: onChange } as any)));
        await flush();
        expect(iso((price().last as any[]).at(-1).time)).toBe('2026-09-29T10:08');
        setNow('2026-09-29T10:12:00');
        await switchTo(r, '夜盤', rerender);
        expect(fetchMock.mock.calls[1]?.[3]?.revision).toBe(fetchMock.mock.calls[0]?.[3]?.revision);
        await switchTo(r, '日盤', rerender);
        expect(iso((price().last as any[]).at(-1).time)).toBe('2026-09-29T10:12');
        expect(fetchMock.mock.calls[2]?.[3]?.revision).not.toBe(fetchMock.mock.calls[0]?.[3]?.revision);
        const settings = r.root.find((n) => n.type === 'button' && String(n.props.title ?? '').startsWith('顯示設定'));
        act(() => settings.props.onClick());
        const bars = r.root.find((n) => n.type === 'button' && n.props.title === '美國線 — 每分鐘開高低收，高低點不失真');
        act(() => bars.props.onClick());
        await flush();
        expect(fetchMock.mock.calls[3]?.[3]?.revision).toBe(fetchMock.mock.calls[2]?.[3]?.revision);
        expect(iso((price().last as any[]).at(-1).time)).toBe('2026-09-29T10:12');
    });

    it('evening 20:00, auto → night; locked day → today 08:46..13:45; night ticks ignored', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        const r = mount({ contract: fut });
        await flush();
        let d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-09-25T15:01');
        // chip button present, auto style
        const chip = () =>
            r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        expect(chip().props.className).toBe(styles.sessionChipBtn.auto);
        act(() => chip().props.onClick());
        const items = r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitemradio');
        expect(items.map((i) => i.children.join(''))).toEqual(['自動', '日盤', '夜盤']);
        const calls = fetchMock.mock.calls.length;
        act(() => items[1]!.props.onClick());
        await flush();
        expect(fetchMock.mock.calls.length).toBe(calls + 1);
        d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-09-25T08:46');
        expect(iso(d[d.length - 1].time)).toBe('2026-09-25T13:45');
        expect(chip().props.className).toBe(styles.sessionChipBtn.manual);
        expect(chip().children.join('')).toBe('日盤');
        // night tick: no draw, no reload
        const upd = price().update.mock.calls.length;
        const f2 = fetchMock.mock.calls.length;
        pushTick('2026-09-25', '20:01:05', 22810);
        pushTick('2026-09-25', '20:02:05', 22820);
        await flush();
        expect(price().update.mock.calls.length).toBe(upd);
        expect(fetchMock.mock.calls.length).toBe(f2);
    });

    it('locked night during the day session → last night; day ticks ignored', async () => {
        setNow('2026-09-25T10:00:30');
        const data = kbars([
            ['2026-09-24T15:00:00', '2026-09-25T05:00:00', () => 22450],
            ['2026-09-25T08:45:00', '2026-09-25T10:00:00', () => 22500],
        ]);
        fetchMock.mockResolvedValue(data);
        mount({ contract: fut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        const d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-09-24T15:01');
        expect(iso(d[d.length - 1].time)).toBe('2026-09-25T05:00');
        const upd = price().update.mock.calls.length;
        const f = fetchMock.mock.calls.length;
        pushTick('2026-09-25', '10:00:40', 22510);
        await flush();
        expect(price().update.mock.calls.length).toBe(upd);
        expect(fetchMock.mock.calls.length).toBe(f);
    });

    it('locked day, 13:45:00 closing print is drawn at 13:45; 15:00 night open ignored', async () => {
        setNow('2026-09-25T13:44:50');
        const data = kbars([['2026-09-25T08:45:00', '2026-09-25T13:44:00', () => 22500]]);
        fetchMock.mockResolvedValue(data);
        mount({ contract: fut, sessionMode: 'day', onSessionModeChange: () => {} });
        await flush();
        setNow('2026-09-25T13:45:01');
        pushTick('2026-09-25', '13:45:00', 22555);
        await flush();
        const last = price().update.mock.calls.at(-1)?.[0];
        expect(iso(last.time)).toBe('2026-09-25T13:45');
        expect(last.value).toBe(22555);
        const upd = price().update.mock.calls.length;
        const f = fetchMock.mock.calls.length;
        setNow('2026-09-25T15:00:01');
        pushTick('2026-09-25', '15:00:00', 22600);
        await flush();
        expect(price().update.mock.calls.length).toBe(upd);
        expect(fetchMock.mock.calls.length).toBe(f);
    });

    it('locked day overnight → next-morning 08:30 試撮 switches to the new day session', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        mount({ contract: fut, sessionMode: 'day', onSessionModeChange: () => {} });
        await flush();
        const f = fetchMock.mock.calls.length;
        setNow('2026-09-28T08:30:05'); // Monday
        pushTick('2026-09-28', '08:30:00', 22700, { simtrade: true });
        await flush();
        expect(fetchMock.mock.calls.length).toBe(f + 1);
        const d = price().last as any[];
        // new day session frame (empty) – price series should be empty
        expect(d.length).toBe(0);
    });

    it('weekend Saturday 11:00: locked day → Friday day session with date chip', async () => {
        setNow('2026-09-26T11:00:00');
        const data = kbars([
            ['2026-09-25T08:45:00', '2026-09-25T13:45:00', () => 22500],
            ['2026-09-25T15:00:00', '2026-09-26T05:00:00', () => 22800],
        ]);
        fetchMock.mockResolvedValue(data);
        const r = mount({ contract: fut, sessionMode: 'day', onSessionModeChange: () => {} });
        await flush();
        const d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-09-25T08:46');
        const chip = r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        expect(chip.children.join('')).toBe('09/25 日盤');
    });

    it('stocks: no session control', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(kbars([['2026-09-25T09:00:00', '2026-09-25T13:30:00', () => 1000]]));
        const r = mount({ contract: stk, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        expect(r.root.findAll((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu')).toHaveLength(0);
        const d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-09-25T09:01');
    });

    it('prop cleared (layout loaded without the field) → falls back to default auto', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        let mode: any = undefined;
        const onChange = (m: any) => (mode = m);
        const r = mount({ contract: fut, sessionMode: mode, onSessionModeChange: onChange });
        await flush();
        const chip = () => r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        act(() => chip().props.onClick());
        const items = r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitemradio');
        act(() => items[1]!.props.onClick());
        act(() => r.update(createElement(IntradayChart, { contract: fut, sessionMode: mode, onSessionModeChange: onChange } as any)));
        await flush();
        expect(chip().children.join('')).toBe('日盤');
        // load another layout whose same-id block has no intradaySession
        act(() => r.update(createElement(IntradayChart, { contract: fut, sessionMode: undefined, onSessionModeChange: onChange } as any)));
        await flush();
        expect(chip().props.className).toBe(styles.sessionChipBtn.auto);
    });

    // 個股期（underlying_kind S）預設停板模式 — 會畫漲跌停線
    const stkFut = { ...fut, code: 'CDFR1', underlying_kind: 'S', limit_up: 22300, limit_down: 20000 };
    const limitLines = () =>
        created.flatMap((c) => c.priceLines).filter((l) => l.price === 22300 || l.price === 20000);
    const lockedChip = (r: ReactTestRenderer) =>
        r.root.findAll((n) => typeof n.type === 'string' && (n.props.className === styles.lockPrice.up || n.props.className === styles.lockPrice.down));

    it('reviewing a past day session: reference from history, no limit lines / lock chip', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        const r = mount({ contract: stkFut, sessionMode: 'day', onSessionModeChange: () => {} });
        await flush();
        const d = price().last as any[];
        expect(iso(d[0].time)).toBe('2026-09-25T08:46');
        // 前一個日盤（09/24）收盤 22400，不是合約快取的 22500
        expect(price().options.baseValue?.price).toBe(22400);
        expect(limitLines()).toHaveLength(0);
        expect(lockedChip(r)).toHaveLength(0);
    });

    it('the live session keeps the contract reference and limit lines', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        const r = mount({ contract: stkFut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        expect(price().options.baseValue?.price).toBe(22500);
        expect(limitLines().length).toBeGreaterThan(0);
        expect(lockedChip(r)).toHaveLength(1); // 22800 ≥ 漲停 22300
    });

    describe('before the open the contract already carries the values of today (#707)', () => {
        // 12/22 closed at 2145, -50 from its own reference 2195; the contract now says 2145 (12/23)
        const DAY = kbars([['2026-12-22T09:00:00', '2026-12-22T13:30:00', () => 2145]]);
        const snap = (code: string) => ({ code, exchange: 'TSE', datetime: '2026-12-22T14:30:00', close: 2145, change_price: -50, change_rate: -2.28 });
        let seq = 0;
        const open = async (props: any = {}) => {
            setNow('2026-12-23T08:15:00');
            fetchMock.mockResolvedValue(DAY);
            const contract = { ...stk, code: `99${++seq}`, target_code: null, reference: 2145, limit_up: 2145, limit_down: 1935, update_date: '2026-12-23', ...props };
            return { contract, r: null as unknown as ReactTestRenderer };
        };
        it.each(['STK', 'IND'])('%s: change comes from the snapshot of the drawn day, no limits of today', async (security_type) => {
            const { contract } = await open({ security_type });
            snapshots.mockResolvedValue([snap(contract.code)]);
            const r = mount({ contract });
            await flush();
            await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); // legend 下一個 frame 才更新
            expect(text(r)).toContain('-50.00');
            expect(price().options.baseValue?.price).toBe(2195);
            expect(created.flatMap((c) => c.priceLines).filter((l) => l.price === 1935)).toHaveLength(0);
            expect(lockedChip(r)).toHaveLength(0);
        });
        it('a snapshot that arrives after the chart is drawn is applied', async () => {
            const { contract } = await open();
            let answer!: (v: unknown[]) => void;
            snapshots.mockReturnValue(new Promise((done) => { answer = done; }));
            const r = mount({ contract });
            await flush();
            expect(text(r)).not.toContain('%)');
            await act(async () => answer([snap(contract.code)]));
            await flush();
            await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
            expect(text(r)).toContain('-50.00');
        });
        it('no snapshot: no change instead of 0.00, no reference line and no percent scale', async () => {
            const { contract } = await open();
            const r = mount({ contract });
            await flush();
            expect(text(r)).toContain('2,145');
            expect(text(r)).not.toContain('%)');
            expect(created.flatMap((c) => c.priceLines).filter((l) => l.lineVisible !== false)).toHaveLength(0);
            const pct = created.filter((c) => c.options.priceScaleId === 'left').at(-1)!;
            expect(pct.options.priceFormat.formatter(2200)).toBe('');
        });
        it('contract without a reference (new listing): the close of the day before is not used', async () => {
            const { contract } = await open({ reference: 0, limit_up: 0, limit_down: 0 });
            fetchMock.mockResolvedValue(kbars([['2026-12-21T09:00:00', '2026-12-21T13:30:00', () => 2100], ['2026-12-22T09:00:00', '2026-12-22T13:30:00', () => 2145]]));
            const r = mount({ contract });
            await flush();
            expect(text(r)).toContain('2,145');
            expect(text(r)).not.toContain('%)');
        });
        it('snapshot kept from two days ago: asked again once, then shown', async () => {
            const { contract } = await open();
            setNow('2026-12-23T08:15:00');
            void observeMarketSnapshots([contract], Promise.resolve([{ ...snap(contract.code), datetime: '2026-12-21T14:30:00' }] as any));
            await flush();
            snapshots.mockClear();
            snapshots.mockImplementation(async () => {
                const row = [snap(contract.code)];
                void observeMarketSnapshots([contract], Promise.resolve(row as any));
                return row;
            });
            const r = mount({ contract });
            await flush();
            await act(async () => { await new Promise((done) => setTimeout(done, 80)); });
            expect(text(r)).toContain('-50.00');
            expect(snapshots).toHaveBeenCalledTimes(1);
        });
    });

    it('session chip stays usable while a reload is pending and after a failed load', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValueOnce(DATA);
        fetchMock.mockReturnValueOnce(new Promise(() => {})); // 卡住的重載
        let mode: any = 'auto';
        const onChange = (m: any) => (mode = m);
        const r = mount({ contract: fut, sessionMode: mode, onSessionModeChange: onChange });
        await flush();
        const chip = () => r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        act(() => chip().props.onClick());
        const items = r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitemradio');
        act(() => items[1]!.props.onClick());
        act(() => r.update(createElement(IntradayChart, { contract: fut, sessionMode: mode, onSessionModeChange: onChange } as any)));
        await flush();
        expect(chip().children.join('')).toBe('日盤');
        expect(chip().props.className).toBe(styles.sessionChipBtn.manual);
        // 失敗的載入：仍可切回自動
        fetchMock.mockRejectedValue(new Error('down'));
        const r2 = mount({ contract: fut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        expect(r2.root.findAll((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu')).toHaveLength(1);
    });

    it('long day-session products (gold, underlying C): the afternoon stays in the day session until 16:15', async () => {
        const gold = { ...fut, code: 'TGFR1', underlying_kind: 'C' };
        const day: Parameters<typeof kbars>[0][number] = ['2026-09-25T08:45:00', '2026-09-25T15:30:00', () => 22500];
        const span = () => [0, -1].map((i) => iso((price().last as any[]).at(i).time));
        setNow('2026-09-25T15:30:30');
        fetchMock.mockResolvedValue(kbars([day]));
        mount({ contract: gold });
        await flush();
        expect(span()).toEqual(['2026-09-25T08:46', '2026-09-25T15:30']);
        // 夜盤 17:25 開；晚上仍可鎖回日盤複盤
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(kbars([['2026-09-25T08:45:00', '2026-09-25T16:15:00', () => 22500], ['2026-09-25T17:25:00', '2026-09-25T20:00:00', () => 22800]]));
        mount({ contract: gold, sessionMode: 'day', onSessionModeChange: () => {} });
        await flush();
        expect(span()).toEqual(['2026-09-25T08:46', '2026-09-25T16:15']);
    });

    it('popout: the inherited session is only an initial value', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        const r = mount({ contract: fut, sessionMode: 'day' });
        await flush();
        expect(iso((price().last as any[])[0].time)).toBe('2026-09-25T08:46');
        const chip = () => r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        act(() => chip().props.onClick());
        const items = r.root.findAll((n) => n.type === 'button' && n.props.role === 'menuitemradio');
        act(() => items[0]!.props.onClick());
        await flush();
        expect(iso((price().last as any[])[0].time)).toBe('2026-09-25T15:01');
    });

    const text = (r: ReactTestRenderer) =>
        r.root
            .findAll((n) => typeof n.type === 'string')
            .flatMap((n) => n.children.filter((c) => typeof c === 'string'))
            .join('|');
    const openSettings = (r: ReactTestRenderer) =>
        act(() =>
            r.root
                .find((n) => n.type === 'button' && String(n.props.title ?? '').startsWith('顯示設定'))
                .props.onClick(),
        );

    it('past session: change is marked approximate and band mode explains auto-scale', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        const r = mount({ contract: stkFut, sessionMode: 'day', onSessionModeChange: () => {} });
        await flush();
        expect(text(r)).toContain('≈');
        openSettings(r);
        expect(r.root.findAll((n) => n.props.className === styles.settingsHint)).toHaveLength(1);
    });

    it('live session: no approximate marker, no band hint', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        const r = mount({ contract: stkFut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        expect(text(r)).not.toContain('≈');
        openSettings(r);
        expect(r.root.findAll((n) => n.props.className === styles.settingsHint)).toHaveLength(0);
    });

    it('unknown persisted value falls back to 自動', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValue(DATA);
        const r = mount({ contract: fut, sessionMode: 'foo', onSessionModeChange: () => {} });
        await flush();
        const chip = r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        expect(chip.props.className).toBe(styles.sessionChipBtn.auto);
        expect(iso((price().last as any[])[0].time)).toBe('2026-09-25T15:01');
    });

    it('manual lock without data on a weekend → latest real session, with its date', async () => {
        // 週六 11:00，範圍內只有夜盤資料 → 鎖日盤退到週五日盤並標日期
        setNow('2026-09-26T11:00:00');
        fetchMock.mockResolvedValue(kbars([['2026-09-25T15:00:00', '2026-09-26T05:00:00', () => 22800]]));
        const r = mount({ contract: fut, sessionMode: 'day', onSessionModeChange: () => {} });
        await flush();
        const chip = r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        expect(chip.children.join('')).toBe('09/25 日盤');
    });

    it('manual lock without data today still shows the date', async () => {
        // 週五 10:00 鎖夜盤、範圍內沒有夜盤資料 → 昨晚（週四）夜盤空框架＋日期
        setNow('2026-09-25T10:00:00');
        fetchMock.mockResolvedValue(kbars([['2026-09-25T08:45:00', '2026-09-25T10:00:00', () => 22500]]));
        const r = mount({ contract: fut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        const chip = r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        expect(chip.children.join('')).toBe('09/24 夜盤');
    });

    it('holiday: locking the same session 自動 shows keeps the official reference', async () => {
        // 週五假日 10:00：資料只到週四夜盤（凌晨 05:00 收）— 自動與鎖夜盤都是那段
        setNow('2026-09-25T10:00:00');
        const data = kbars([
            ['2026-09-24T08:45:00', '2026-09-24T13:45:00', () => 22400],
            ['2026-09-24T15:00:00', '2026-09-25T05:00:00', () => 22450],
        ]);
        fetchMock.mockResolvedValue(data);
        const r = mount({ contract: stkFut, sessionMode: 'night', onSessionModeChange: () => {} });
        await flush();
        expect(iso((price().last as any[])[0].time)).toBe('2026-09-24T15:01');
        expect(price().options.baseValue?.price).toBe(22500); // 合約官方參考價
        expect(text(r)).not.toContain('≈');
        expect(limitLines().length).toBeGreaterThan(0);
    });

    // 回歸：同一張已掛載的圖切時段後歷史失敗/空 → 不可殘留前一段走勢
    const seriesOf = (kind: string) => created.filter((c) => c.kind === kind);
    const dataPoints = () =>
        ['Baseline', 'Bar', 'Histogram'].flatMap((k) =>
            seriesOf(k).flatMap((c) => (c.last as any[]).filter((p) => p.value !== undefined || p.close !== undefined)),
        );
    const switchTo = async (r: ReactTestRenderer, label: string, rerender: (m: any) => void) => {
        const chip = r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
        act(() => chip.props.onClick());
        const item = r.root.find((n) => n.type === 'button' && n.props.role === 'menuitemradio' && n.children.join('') === label);
        act(() => item.props.onClick());
        rerender(label === '日盤' ? 'day' : label === '夜盤' ? 'night' : 'auto');
        await flush();
    };

    for (const [name, second] of [
        ['rejects', () => Promise.reject(new Error('403'))],
        // 暫時沒查到（5xx）時同一段的走勢會留著，換了時段就不能留
        ['fails with a server error', () => Promise.reject(Object.assign(new Error('500 Internal Server Error'), { status: 500 }))],
        ['returns empty', () => Promise.resolve(kbars([]))],
    ] as const) {
        it(`switching auto(night) → 日盤 when history ${name} leaves no night data`, async () => {
            setNow('2026-09-25T20:00:30');
            fetchMock.mockResolvedValueOnce(DATA);
            fetchMock.mockImplementation(second);
            let mode: any = 'auto';
            const onChange = (m: any) => (mode = m);
            const r = mount({ contract: fut, sessionMode: mode, onSessionModeChange: onChange });
            await flush();
            expect(iso((price().last as any[])[0].time)).toBe('2026-09-25T15:01');
            await switchTo(r, '日盤', (m) =>
                act(() => r.update(createElement(IntradayChart, { contract: fut, sessionMode: m, onSessionModeChange: onChange } as any))),
            );
            expect(fetchMock).toHaveBeenCalledTimes(2);
            const chip = r.root.find((n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu');
            expect(chip.children.join('')).toContain('日盤');
            expect(dataPoints()).toHaveLength(0);
        });
    }

    it('manual 更新歷史 failing (403) clears the stale curve', async () => {
        setNow('2026-09-25T20:00:30');
        fetchMock.mockResolvedValueOnce(DATA);
        // 實際的 API 錯誤：訊息以狀態碼開頭並帶 status（現在 4xx 才清空，要用實際的格式）
        fetchMock.mockRejectedValue(Object.assign(new Error('403 Forbidden'), { status: 403 }));
        const r = mount({ contract: fut, sessionMode: 'auto', onSessionModeChange: () => {} });
        await flush();
        expect(dataPoints().length).toBeGreaterThan(0);
        const refresh = r.root.find((n) => n.type === 'button' && n.props['aria-label'] === '更新歷史');
        act(() => refresh.props.onClick());
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(dataPoints()).toHaveLength(0);
    });

    it('same-session settings reload keeps the curve (no flash)', async () => {
        setNow('2026-09-25T20:00:30');
        let resolve!: (v: unknown) => void;
        fetchMock.mockResolvedValueOnce(DATA);
        fetchMock.mockReturnValueOnce(new Promise((res) => (resolve = res)));
        const r = mount({ contract: fut, sessionMode: 'auto', onSessionModeChange: () => {} });
        await flush();
        const refresh = r.root.find((n) => n.type === 'button' && n.props['aria-label'] === '更新歷史');
        act(() => refresh.props.onClick());
        await flush();
        // 重載進行中：同時段資料仍在
        expect(iso((price().last as any[])[0].time)).toBe('2026-09-25T15:01');
        resolve(DATA);
        await flush();
        expect(iso((price().last as any[])[0].time)).toBe('2026-09-25T15:01');
    });
});

describe('IntradayChart trades buffered during a load', () => {
    it('keeps a buffered trade that triggers a session switch and draws it after the reload (TXF day → night)', async () => {
        setNow('2026-09-25T15:00:40');
        const day = kbars([['2026-09-25T08:45:00', '2026-09-25T13:45:00', () => 22500]]);
        let resolveFirst!: (v: unknown) => void;
        fetchMock.mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }));
        fetchMock.mockResolvedValue(day);
        mount({ contract: fut });
        await flush();
        pushTick('2026-09-25', '13:44:30.000000', 22999); // 日盤 13:45 那根：歷史已含
        pushTick('2026-09-25', '15:00:20.500000', 22610); // 夜盤第一筆
        resolveFirst(day);
        await flush();
        // 補畫到夜盤那筆時排了重載；重載後（夜盤框架）照畫，不能丟
        expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
        const u = price().update.mock.calls.map((c) => c[0] as { time: number; value: number });
        expect(u.some((x) => x.value === 22999)).toBe(false);
        expect(u.at(-1)).toEqual({ time: T('2026-09-25T15:01:00'), value: 22610 });
    });

    it('TW keeps main: a trade stamped exactly at the session start is not drawn', async () => {
        setNow('2026-09-25T08:46:00');
        fetchMock.mockResolvedValue(kbars([]));
        mount({ contract: fut });
        await flush();
        const n = price().update.mock.calls.length;
        pushTick('2026-09-25', '08:45:00', 22500);
        expect(price().update.mock.calls.length).toBe(n);
        pushTick('2026-09-25', '08:45:00.200000', 22501);
        expect(price().update.mock.calls.at(-1)![0]).toEqual({ time: T('2026-09-25T08:46:00'), value: 22501 });
    });
});

// #557：行情 store 每 50ms 才通知一次、只看得到每批最後一筆；開高低與每分鐘的量要算到每一筆
describe('IntradayChart TW trades batched by the quote store (#557)', () => {
    const D = '2026-09-25';
    const last = (kind: string) => created.filter((c) => c.kind === kind).at(-1)!;
    const bar = () => last('Bar').update.mock.calls.at(-1)![0];
    const vol = () => last('Histogram').update.mock.calls.at(-1)![0];
    const at = (hm: string) => T(`${D}T${hm}:00`);
    // 歷史到 10:00；每分鐘量 10
    async function open(contract = fut) {
        setNow(`${D}T10:00:30`);
        fetchMock.mockResolvedValue(kbars([[`${D}T08:45:00`, `${D}T10:00:00`, () => 22500]]));
        const r = mount({ contract });
        await flush();
        return r;
    }

    it('three trades in one batch, the first opening a new minute: open, high, low and volume count all of them', async () => {
        await open();
        pushBatch([
            [D, '10:00:10.100000', 22510, { volume: 2, total_volume: 1002 }],
            [D, '10:00:10.110000', 22490, { volume: 3, total_volume: 1005 }],
            [D, '10:00:10.120000', 22505, { volume: 4, total_volume: 1009 }],
        ]);
        expect(bar()).toEqual({ time: at('10:01'), open: 22510, high: 22510, low: 22490, close: 22505 });
        expect(vol()).toMatchObject({ time: at('10:01'), value: 9 });
    });

    it('a batch across a minute boundary draws both minutes', async () => {
        await open();
        pushBatch([
            [D, '10:00:59.900000', 22510, { volume: 2, total_volume: 1002 }],
            [D, '10:01:00.100000', 22520, { volume: 3, total_volume: 1005 }],
            [D, '10:01:00.110000', 22515, { volume: 1, total_volume: 1006 }],
        ]);
        expect(last('Bar').update.mock.calls.map((c) => c[0])).toEqual([
            { time: at('10:01'), open: 22510, high: 22510, low: 22510, close: 22510 },
            { time: at('10:02'), open: 22520, high: 22520, low: 22515, close: 22515 },
        ]);
        expect(last('Histogram').update.mock.calls.map((c) => c[0].value)).toEqual([2, 4]);
    });

    it('volume comes from total_volume: a dropped trade is counted, a repeated one is not, a late one is ignored', async () => {
        await open();
        pushTick(D, '10:00:10.100000', 22510, { volume: 2, total_volume: 1002 });
        pushTick(D, '10:00:11.100000', 22511, { volume: 1, total_volume: 1008 }); // 中間 5 口沒收到
        expect(vol().value).toBe(8);
        pushTick(D, '10:00:11.100000', 22511, { volume: 1, total_volume: 1008 }); // 重複
        expect(vol().value).toBe(8);
        pushTick(D, '10:00:10.500000', 22400, { volume: 5, total_volume: 1007 }); // 亂序晚到
        expect(vol().value).toBe(8);
        expect(bar()).toMatchObject({ low: 22510, close: 22511 });
    });

    it('trades only touch memory: draws and React follow the store notification, not the number of trades', async () => {
        await open();
        // 載入時排的圖例更新（rAF＝setTimeout 0）先跑完，才不會把下面那次更新併掉
        await act(async () => { await new Promise((res) => setTimeout(res, 0)); });
        const raf = vi.fn();
        vi.stubGlobal('requestAnimationFrame', raf);
        act(() => receive(Array.from({ length: 200 }, (_, i): Trade => [D, `10:00:10.${String(i).padStart(6, '0')}`, 22500 + (i % 9), { volume: 1, total_volume: 1001 + i, price_chg: i % 9 }])));
        expect(last('Bar').update).not.toHaveBeenCalled();
        expect(price().update).not.toHaveBeenCalled();
        expect(raf).not.toHaveBeenCalled();
        notifyStore();
        expect(last('Bar').update).toHaveBeenCalledTimes(1);
        expect(price().update).toHaveBeenCalledTimes(1);
        expect(raf).toHaveBeenCalledTimes(1);
        expect(vol().value).toBe(200);
    });

    it('history load overlap: trades already in history are not added again', async () => {
        const r = await open();
        pushTick(D, '10:00:10.000000', 22510, { volume: 2, total_volume: 1002 });
        // 更新歷史：載入中又來兩筆；新歷史含 10:01 那一分
        setNow(`${D}T10:01:20`);
        let resolve!: (v: unknown) => void;
        fetchMock.mockReturnValueOnce(new Promise((res) => (resolve = res)));
        act(() => r.root.find((n) => n.type === 'button' && n.props['aria-label'] === '更新歷史').props.onClick());
        await flush();
        const n = last('Bar').update.mock.calls.length;
        pushBatch([
            [D, '10:00:50.000000', 22512, { volume: 3, total_volume: 1005 }],
            [D, '10:01:05.000000', 22520, { volume: 4, total_volume: 1009 }],
        ]);
        expect(last('Bar').update.mock.calls.length).toBe(n);
        resolve(kbars([[`${D}T08:45:00`, `${D}T10:01:00`, () => 22500]]));
        await flush();
        expect(last('Bar').update.mock.calls.slice(n).map((c) => c[0])).toEqual([{ time: at('10:02'), open: 22520, high: 22520, low: 22520, close: 22520 }]);
        expect(vol()).toMatchObject({ time: at('10:02'), value: 4 });
        pushTick(D, '10:01:06.000000', 22521, { volume: 1, total_volume: 1010 });
        expect(vol()).toMatchObject({ time: at('10:02'), value: 5 });
    });

    it('after a history reload the next trade does not add the volume history already has', async () => {
        const r = await open();
        pushTick(D, '10:00:10.000000', 22510, { volume: 2, total_volume: 1002 });
        fetchMock.mockResolvedValueOnce(kbars([[`${D}T08:45:00`, `${D}T10:01:00`, () => 22500]]));
        act(() => r.root.find((n) => n.type === 'button' && n.props['aria-label'] === '更新歷史').props.onClick());
        await flush();
        pushTick(D, '10:00:40.000000', 22511, { volume: 1, total_volume: 1050 }); // 漏收的 47 口已在歷史裡
        expect(vol()).toMatchObject({ time: at('10:01'), value: 11 });
    });

    it('a simulated match buffered during the reload is not taken as the volume base', async () => {
        const r = await open();
        pushTick(D, '10:00:10.000000', 22510, { volume: 2, total_volume: 1002 });
        let resolve!: (v: unknown) => void;
        fetchMock.mockReturnValueOnce(new Promise((res) => (resolve = res)));
        act(() => r.root.find((n) => n.type === 'button' && n.props['aria-label'] === '更新歷史').props.onClick());
        await flush();
        pushTick(D, '10:01:05.000000', 22600, { volume: 1, total_volume: 1002, simtrade: true });
        resolve(kbars([[`${D}T08:45:00`, `${D}T10:01:00`, () => 22500]]));
        await flush();
        pushTick(D, '10:01:08.000000', 22511, { volume: 1, total_volume: 1050 });
        expect(vol()).toMatchObject({ time: at('10:02'), value: 1 });
    });

    it('reconnect: the volume missed while disconnected is not put on the next trade', async () => {
        await open();
        pushTick(D, '10:00:10.000000', 22510, { volume: 2, total_volume: 1002 });
        epoch = 2;
        pushTick(D, '10:00:20.000000', 22511, { volume: 1, total_volume: 1500 });
        expect(vol().value).toBe(3);
        pushTick(D, '10:00:21.000000', 22511, { volume: 1, total_volume: 1504 });
        expect(vol().value).toBe(7);
    });

    it('switching symbols: one listener stays, the old symbol is ignored and its total is not carried over', async () => {
        const r = await open();
        pushTick(D, '10:00:10.000000', 22510, { volume: 2, total_volume: 1002 });
        quote = undefined;
        const mxf = { ...fut, code: 'MXFR1', target_code: 'MXFJ6' };
        act(() => r.update(createElement(IntradayChart, { contract: mxf } as any)));
        await flush();
        expect(tickTap.size).toBe(1);
        const n = last('Bar').update.mock.calls.length;
        act(() => receive([[D, '10:00:11.000000', 22400, { volume: 9, total_volume: 1011 }]]));
        quote = undefined;
        notifyStore();
        expect(last('Bar').update.mock.calls.length).toBe(n);
        pushTick(D, '10:00:12.000000', 22520, { code: 'MXFR1', volume: 1, total_volume: 5000 });
        expect(bar()).toEqual({ time: at('10:01'), open: 22520, high: 22520, low: 22520, close: 22520 });
        expect(vol().value).toBe(1);
    });

    it('the trade already in the store when the chart mounts is counted once', async () => {
        setNow(`${D}T10:00:30`);
        fetchMock.mockResolvedValue(kbars([[`${D}T08:45:00`, `${D}T10:00:00`, () => 22500]]));
        receive([[D, '10:00:10.000000', 22510, { volume: 2, total_volume: 1002 }]]);
        mount({ contract: fut });
        await flush();
        expect(vol().value).toBe(2);
        pushTick(D, '10:00:11.000000', 22511, { volume: 1, total_volume: 1006 });
        expect(bar()).toMatchObject({ open: 22510, close: 22511 });
        expect(vol().value).toBe(6);
    });

    it('simulated matches in the same batch stay off the chart and do not hide the real trades', async () => {
        await open();
        pushBatch([
            [D, '10:00:10.000000', 22510, { volume: 2, total_volume: 1002 }],
            [D, '10:00:10.010000', 25000, { volume: 50, total_volume: 1002, simtrade: true }],
        ]);
        expect(bar()).toEqual({ time: at('10:01'), open: 22510, high: 22510, low: 22510, close: 22510 });
        expect(vol().value).toBe(2);
    });
});
