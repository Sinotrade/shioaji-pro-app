// 走勢牆跟著改名後的清單；讀到空陣列時再讀，不當成沒有清單
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ lists: vi.fn(), ensure: vi.fn() }));
vi.mock('../lib/shioaji', async (orig) => ({ ...await orig<object>(), fetchWatchlists: mocks.lists, fetchSnapshots: async () => [] }));
vi.mock('../lib/contracts-cache', async (orig) => ({ ...await orig<object>(), ensureContract: mocks.ensure }));

import { emitListRenamed } from '../lib/watchlist-sync';
import { IntradayWallPanel } from './intraday-wall';

const list = (id: string, name: string, n: number) => ({
    id, name, contracts: Array.from({ length: n }, (_, i) => ({ code: `${name}${i}`, security_type: 'STK', exchange: 'TSE' })),
});
const ACTIVE = 'sj-pro-active-watchlist';
const data = new Map<string, string>();
let root: ReactTestRenderer;
const mount = async (initialList?: string) => {
    await act(async () => { root = create(createElement(IntradayWallPanel, { initialList, initialCols: 1, initialRows: 1 })); });
};
const select = () => root.root.findByType('select');
const names = () => select().findAllByType('option').map((o) => o.children[0]);

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k),
    });
    data.clear();
    data.set(ACTIVE, 'a');
    mocks.ensure.mockReset().mockImplementation(() => new Promise(() => undefined));
    mocks.lists.mockReset().mockResolvedValue([list('a', '甲', 1), list('b', '乙', 3)]);
});
afterEach(async () => {
    await act(async () => { root.unmount(); });
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
const next = () => root.root.findByProps({ title: '下一頁' });
const page = () => root.root.findAllByType('span').map((s) => s.children.join('')).find((t) => /^\d+\/\d+$/.test(t));

it('選的清單改名：留在同一份與同一頁，不退回使用中的清單，也不用重新讀取', async () => {
    await mount('b');
    await act(async () => { next().props.onClick(); });
    expect(page()).toBe('2/3');
    await act(async () => { emitListRenamed({ from: 'b', to: 'c', name: '丙' }); });
    expect(select().props.value).toBe('c');
    expect(names()).toEqual(['甲', '丙']);
    expect(page()).toBe('2/3');
    expect(mocks.lists).toHaveBeenCalledTimes(1);
});

it('沒選過清單的牆跟著使用中的清單：改名後仍是那一份', async () => {
    data.set(ACTIVE, 'b');
    await mount();
    data.set(ACTIVE, 'c');
    await act(async () => { emitListRenamed({ from: 'b', to: 'c', name: '丙' }); });
    expect(select().props.value).toBe('c');
});

it('舊清單還留著時兩份都列出；改回原名也跟得到', async () => {
    await mount('b');
    await act(async () => { emitListRenamed({ from: 'b', to: 'c', name: '丙', oldKept: true }); });
    expect(names()).toEqual(['甲', '乙', '丙']);
    await act(async () => { emitListRenamed({ from: 'c', to: 'b', name: '乙' }); });
    expect(names()).toEqual(['甲', '乙']);
    expect(select().props.value).toBe('b');
});

it('讀取還沒回來時改名：晚到的舊結果也換成新的', async () => {
    let answer!: (lists: unknown) => void;
    mocks.lists.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await mount('b');
    await act(async () => { emitListRenamed({ from: 'b', to: 'c', name: '丙' }); });
    await act(async () => { answer([list('a', '甲', 1), list('b', '乙', 3)]); });
    expect(select().props.value).toBe('c');
});

it('在別的裝置改名：找不到就照舊退回使用中的清單', async () => {
    await mount('gone');
    expect(select().props.value).toBe('a');
});

it('讀到空陣列會再讀', async () => {
    vi.useFakeTimers();
    mocks.lists.mockResolvedValueOnce([]);
    await mount('b');
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(select().props.value).toBe('b');
});

it.each([[404, [['043693', 'STK'], ['043693', 'WRT']]], [503, [['043693', 'STK']]]])('清單存成 STK 的權證：股票查詢回 %i 時的查詢順序（#792）', async (status, asked) => {
    mocks.lists.mockResolvedValue([{ id: 'a', name: '甲', contracts: [{ code: '043693', security_type: 'STK', exchange: 'TSE' }] }]);
    mocks.ensure.mockImplementation((_code: string, type: string) => type === 'WRT'
        ? new Promise(() => undefined) : Promise.reject(Object.assign(new Error('failed'), { status })));
    await mount();
    expect(mocks.ensure.mock.calls).toEqual(asked);
});
