// 成交明細：一個畫面更新內的成交合併成一次重畫，筆數、順序不變
import { createElement, Profiler, StrictMode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractBase } from '../lib/types/contract';

vi.hoisted(() => { (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }; });
const m = vi.hoisted(() => ({ ticks: new Set<(t: object) => void>(), history: vi.fn(), frames: new Map<number, () => void>(), id: 0 }));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => {} }));
vi.mock('../lib/shioaji', () => ({ fetchLastTicks: m.history }));
vi.mock('../lib/stream', () => ({ onAnyTick: (l: (t: object) => void) => { m.ticks.add(l); return () => { m.ticks.delete(l); }; } }));

import { TickTape } from './tick-tape';

const stock = (code: string) => ({ region: 'TW', exchange: 'TSE', code, security_type: 'STK', target_code: null }) as unknown as ContractBase;
const NONE = { datetime: [], close: [], volume: [], tick_type: [] };
const A = stock('2330'), B = stock('2317');
let r: ReactTestRenderer | null = null, commits = 0;
// StrictMode runs state updaters twice, as the App does in dev
const view = (contract: ContractBase) => createElement(StrictMode, null, createElement(Profiler, { id: 't', onRender: () => { commits += 1; } }, createElement(TickTape, { contract })));
const trade = (volume: number, code = '2330') => m.ticks.forEach(l => l({ code, time: '09:00:00.1', close: '100', volume, tick_type: 1 }));
const frame = () => act(() => { const due = [...m.frames.values()]; m.frames.clear(); due.forEach(f => f()); });
const volumes = () => r!.root.findAll(n => n.type === 'div' && n.children.length === 3 && n.children.every(c => typeof c !== 'string' && c.type === 'span'))
    .map(n => Number(((n.children[2] as { children: string[] }).children[0] ?? '').replaceAll(',', '')));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => { m.frames.set(++m.id, f); return m.id; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { m.frames.delete(id); });
    m.history.mockReset().mockResolvedValue(NONE);
});
afterEach(() => { act(() => r?.unmount()); r = null; m.frames.clear(); vi.unstubAllGlobals(); });
const mount = async () => { await act(async () => { r = create(view(A)); }); commits = 0; };

it('100 trades in one frame: one redraw, every trade listed, newest first', async () => {
    await mount();
    act(() => { for (let i = 1; i <= 100; i++) trade(i); });
    expect(commits).toBe(0);
    expect(m.frames.size).toBe(1);
    frame();
    expect(commits).toBe(1);
    expect(volumes()).toEqual(Array.from({ length: 100 }, (_, i) => 100 - i));
    act(() => trade(101));
    frame();
    expect(volumes().slice(0, 2)).toEqual([101, 100]);
});

it('hidden page (no frames): keeps the newest 120 only', async () => {
    await mount();
    for (let i = 1; i <= 5000; i++) trade(i);
    frame();
    expect(volumes()).toHaveLength(120);
    expect(volumes()[0]).toBe(5000);
});

it('a trade waiting for its frame while the history arrives stays on top of it', async () => {
    let done!: (v: object) => void;
    m.history.mockReturnValue(new Promise(res => { done = res; }));
    await act(async () => { r = create(view(A)); });
    trade(7);
    await act(async () => { done({ datetime: ['2026-12-22T09:00:00.0'], close: [99], volume: [3], tick_type: [1] }); });
    expect(volumes()).toEqual([7, 3]);
    frame();
    expect(volumes()).toEqual([7, 3]);
});

it('a trade waiting when the product changes never shows under the new one', async () => {
    await mount();
    trade(7);
    await act(async () => { r!.update(view(B)); });
    frame();
    expect(volumes()).toEqual([]);
    trade(8);
    trade(9, '2317');
    frame();
    expect(volumes()).toEqual([9]);
});
