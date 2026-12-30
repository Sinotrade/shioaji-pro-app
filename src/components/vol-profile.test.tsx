// 分價量：當天的逐筆留在記憶體，再打開只補之後的成交；不漏算也不重複算（#706）
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractBase } from '../lib/types/contract';

type Row = [time: string, price: number, vol: number];
const m = vi.hoisted(() => ({
    posts: [] as any[],
    days: {} as Record<string, [string, number, number][]>,
    gate: null as Promise<void> | null,
    onTick: null as ((t: any) => void) | null,
    epoch: 1,
    status: 'live',
    statusListeners: new Set<() => void>(),
    base: 'http://a',
}));
const ticks = (rows: Row[]) => ({
    datetime: rows.map((r) => r[0]), close: rows.map((r) => r[1]), volume: rows.map((r) => r[2]), tick_type: rows.map(() => 1),
    bid_price: [], bid_volume: [], ask_price: [], ask_volume: [],
});
vi.mock('../lib/api', async (orig) => ({
    ...(await orig<object>()),
    apiPost: async (_path: string, body: any) => {
        m.posts.push(body);
        const rows = (m.days[body.date] ?? []).filter(([t]) => !body.time_start
            || (t.slice(11, 19) >= body.time_start && t.slice(11, 19) <= body.time_end));
        await m.gate;
        return ticks(rows);
    },
}));
vi.mock('../lib/runtime', async (orig) => ({ ...(await orig<object>()), getApiBase: () => m.base }));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => {} }));
vi.mock('../lib/quote-quota', async (orig) => ({ ...(await orig<object>()), checkQuoteQuota: async () => 'left' }));
vi.mock('../lib/stream', async (orig) => ({
    ...(await orig<object>()),
    onAnyTick: (l: any) => { m.onTick = l; return () => { m.onTick = null; }; },
    streamConnectionEpoch: () => (m.status === 'live' ? m.epoch : -1),
    getStreamStatus: () => m.status,
    subscribeStatusStore: (l: () => void) => { m.statusListeners.add(l); return () => m.statusListeners.delete(l); },
}));

import { loadDayProfile } from '../lib/day-profile';
import { VolProfile } from './vol-profile';

let n = 0;
let stk: ContractBase;
let fut: ContractBase;
let r: ReactTestRenderer | null = null;
const now = (iso: string) => vi.setSystemTime(new Date(`${iso}+08:00`));
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
async function open(c: ContractBase) {
    await act(async () => { r = create(createElement(VolProfile, { contract: c })); });
    await flush();
}
const close = () => { act(() => r?.unmount()); r = null; };
/** 每個價位一列：價格與量 */
const levels = () => Object.fromEntries((r!.toJSON() as any).children[1].children
    .map((row: any) => [Number(row.children[0].children[0].replace(/,/g, '')), Number(row.children[2].children[0].replace(/,/g, ''))]));
const live = (dt: string, price: number, volume: number, code: string) =>
    act(() => m.onTick!({ code, date: dt.slice(0, 10), time: dt.slice(11), close: String(price), volume, tick_type: 1 }));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    n += 1;
    stk = { security_type: 'STK', exchange: 'TSE', code: `S${n}`, target_code: null } as ContractBase;
    fut = { security_type: 'FUT', exchange: 'TAIFEX', code: `F${n}R1`, target_code: `F${n}A7` } as ContractBase;
    Object.assign(m, { posts: [], days: {}, gate: null, epoch: 1, status: 'live', base: 'http://a' });
});
afterEach(() => { close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('reopening fetches only the new part and counts every trade once', async () => {
    now('2026-12-23T10:00:00');
    m.days['2026-12-23'] = [['2026-12-23T09:00:01.5', 100, 5], ['2026-12-23T09:59:58.1', 101, 7]];
    await open(stk);
    expect(levels()).toEqual({ 100: 5, 101: 7 });
    close();
    now('2026-12-23T10:05:00');
    // 同一秒晚到的一筆，和之後的成交
    m.days['2026-12-23'].push(['2026-12-23T09:59:58.9', 101, 1], ['2026-12-23T10:04:00.0', 102, 2]);
    await open(stk);
    expect(levels()).toEqual({ 100: 5, 101: 8, 102: 2 });
    close();
    await open(stk);
    expect(levels()).toEqual({ 100: 5, 101: 8, 102: 2 });
    expect(m.posts.map((p) => p.query_type ?? 'AllDay')).toEqual(['AllDay', 'RangeTime', 'RangeTime']);
    expect(m.posts[1].time_start >= '09:59:00').toBe(true);
});

it('a trade that arrives while history loads is counted once', async () => {
    now('2026-12-23T10:00:00');
    m.days['2026-12-23'] = [['2026-12-23T09:59:58.100000', 101, 7]];
    let release = () => {};
    m.gate = new Promise((done) => { release = done; });
    await open(stk);
    live('2026-12-23T09:59:58.1', 101, 7, stk.code); // 歷史已經有
    live('2026-12-23T09:59:59.2', 102, 3, stk.code); // 歷史還沒有
    release();
    await flush();
    expect(levels()).toEqual({ 101: 7, 102: 3 });
});

it('futures: the night part of the trading day stays, only the day part is added', async () => {
    now('2026-12-23T09:00:00');
    m.days['2026-12-23'] = [['2026-12-22T15:00:01', 100, 5], ['2026-12-23T01:00:00', 101, 4], ['2026-12-23T08:59:59', 102, 1]];
    await open(fut);
    close();
    now('2026-12-23T09:10:00');
    m.days['2026-12-23'].push(['2026-12-23T09:09:00', 103, 2]);
    await open(fut);
    expect(levels()).toEqual({ 100: 5, 101: 4, 102: 1, 103: 2 });
    expect(m.posts.at(-1)).toMatchObject({ date: '2026-12-23', query_type: 'RangeTime' });
});

it('futures: past midnight a clock range cannot cover the rest, so the day is fetched whole', async () => {
    now('2026-12-22T23:59:00');
    m.days['2026-12-23'] = [['2026-12-22T15:00:01', 100, 5], ['2026-12-22T23:58:00', 101, 4]];
    await open(fut);
    close();
    now('2026-12-23T00:10:00');
    m.days['2026-12-23'].push(['2026-12-22T23:59:59.9', 102, 1], ['2026-12-23T00:05:00', 103, 2]);
    await open(fut);
    expect(levels()).toEqual({ 100: 5, 101: 4, 102: 1, 103: 2 });
    expect(m.posts.at(-1).query_type).toBeUndefined();
});

it('contract roll, another server and a new day do not reuse the kept trades', async () => {
    now('2026-12-23T10:00:00');
    m.days['2026-12-23'] = [['2026-12-23T09:59:58', 101, 7]];
    await open(fut);
    close();
    const whole = () => m.posts.at(-1).query_type === undefined;
    await open({ ...fut, target_code: 'NEXT' });
    expect(whole()).toBe(true);
    close();
    m.base = 'http://b';
    await open(fut);
    expect(whole()).toBe(true);
    close();
    now('2026-12-24T10:00:00');
    m.days['2026-12-24'] = [['2026-12-24T09:59:58', 90, 1]];
    await open(fut);
    expect(levels()).toEqual({ 90: 1 });
    expect(whole()).toBe(true);
});

it('after a reconnect the trades missed meanwhile are added', async () => {
    now('2026-12-23T10:00:00');
    m.days['2026-12-23'] = [['2026-12-23T09:59:58', 101, 7]];
    await open(stk);
    const set = async (s: string) => {
        m.status = s;
        if (s === 'live') m.epoch += 1;
        await act(async () => { m.statusListeners.forEach((l) => l()); });
        await flush();
    };
    await set('stale');
    now('2026-12-23T10:03:00');
    m.days['2026-12-23'].push(['2026-12-23T10:01:00', 102, 3]);
    await set('live');
    expect(levels()).toEqual({ 101: 7, 102: 3 });
    expect(m.posts.at(-1).query_type).toBe('RangeTime');
});

it('a range without the trades already known (e.g. quota used up) is not taken as complete', async () => {
    now('2026-12-23T10:00:00');
    m.days['2026-12-23'] = [['2026-12-23T09:59:58', 101, 7]];
    await open(stk);
    close();
    m.days['2026-12-23'] = [];
    await open(stk);
    expect(JSON.stringify(r!.toJSON())).not.toContain('101');
});

it('futures: left open into the next trading day, it starts over with that day', async () => {
    now('2026-12-23T13:44:00');
    m.days['2026-12-23'] = [['2026-12-22T15:00:01', 100, 5], ['2026-12-23T13:43:00', 101, 4]];
    await open(fut);
    live('2026-12-23T13:44:30', 101, 1, fut.code);
    now('2026-12-23T15:00:01');
    live('2026-12-23T15:00:01', 90, 2, fut.code);
    m.days['2026-12-24'] = [['2026-12-23T15:00:01', 90, 2], ['2026-12-23T15:00:20', 91, 1]];
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    await flush();
    expect(levels()).toEqual({ 90: 2, 91: 1 });
    // 過了午夜還是同一個交易日，不重抓
    const asked = m.posts.length;
    live('2026-12-24T00:00:05', 92, 1, fut.code);
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(m.posts.length).toBe(asked);
    expect(levels()).toEqual({ 90: 2, 91: 1, 92: 1 });
});

it('connection comes up while the first load is under way: the whole day is downloaded once', async () => {
    now('2026-12-23T10:00:00');
    m.status = 'connecting';
    m.days['2026-12-23'] = [['2026-12-23T09:59:58', 101, 7]];
    let release = () => {};
    m.gate = new Promise((done) => { release = done; });
    await open(stk);
    m.status = 'live';
    await act(async () => { m.statusListeners.forEach((l) => l()); });
    live('2026-12-23T10:00:00.5', 102, 3, stk.code);
    m.days['2026-12-23'].push(['2026-12-23T09:59:59.5', 103, 1]);
    release();
    await flush();
    expect(levels()).toEqual({ 101: 7, 102: 3, 103: 1 });
    expect(m.posts.map((p) => p.query_type ?? 'AllDay')).toEqual(['AllDay', 'RangeTime']);
});

it('two loads that start at the same moment download the whole day once', async () => {
    now('2026-12-23T10:00:00');
    m.days['2026-12-23'] = [['2026-12-23T09:59:58', 101, 7]];
    const both = await Promise.all([loadDayProfile(stk, '2026-12-23'), loadDayProfile(stk, '2026-12-23')]);
    expect(both.map((b) => b!.profile.get(101)!.buy)).toEqual([7, 7]);
    expect(m.posts.filter((p) => !p.query_type)).toHaveLength(1);
});
