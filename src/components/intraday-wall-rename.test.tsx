// 走勢牆跟著改名後的清單；讀到空陣列時再讀，不當成沒有清單
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ lists: vi.fn(), ensure: vi.fn(), snapshots: vi.fn() }));
vi.mock('../lib/shioaji', async (orig) => ({ ...await orig<object>(), fetchWatchlists: mocks.lists,
    // 和真的一樣登記進共用的快照 store，格子才知道已經有人在查
    fetchSnapshots: (contracts: ContractInfo[]) => observeMarketSnapshots(contracts, mocks.snapshots(contracts)) }));
vi.mock('../lib/contracts-cache', async (orig) => ({ ...await orig<object>(), ensureContract: mocks.ensure }));
// 走勢格一掛上就會開行情串流；測試不連線
vi.mock('../hooks/use-stream', async (orig) => ({ ...await orig<object>(), useQuote: () => undefined }));

import { observeMarketSnapshots } from '../lib/market-snapshot-store';
import type { ContractInfo } from '../lib/types/contract';
import { emitListRenamed } from '../lib/watchlist-sync';
import { IntradayWallPanel } from './intraday-wall';
import * as wall from './intraday-wall.css';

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
    mocks.snapshots.mockReset().mockResolvedValue([]);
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

it('走勢牆的權證查詢很慢：其他格先顯示，權證留一格載入中，查到再補上，查不到就拿掉（#792）', async () => {
    vi.useFakeTimers();
    const stk = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE' });
    mocks.lists.mockResolvedValue([{ id: 'a', name: '甲', contracts: [stk('2330'), stk('043693'), stk('03001P'), stk('2317')] }]);
    const answers = new Map<string, { resolve: (c: unknown) => void; reject: (e: unknown) => void }>();
    mocks.ensure.mockImplementation((code: string, type: string) => type === 'WRT'
        ? new Promise((resolve, reject) => { answers.set(code, { resolve, reject }); })
        : code.startsWith('0') ? Promise.reject(Object.assign(new Error('failed'), { status: 404 })) : Promise.resolve({ ...stk(code), name: code }));
    await act(async () => { root = create(createElement(IntradayWallPanel, { initialCols: 2, initialRows: 2 })); });
    const cells = () => root.root.findAll((n) => n.type === 'div' && n.props.className === wall.cell)
        .map((n) => [n.findByProps({ className: wall.cellCode }).children[0], !n.props.onClick]);
    expect(cells()).toEqual([['2330', false], ['043693', true], ['03001P', true], ['2317', false]]);
    await act(async () => { answers.get('043693')!.resolve({ ...stk('043693'), security_type: 'WRT', name: '043693' }); await vi.advanceTimersByTimeAsync(500); });
    expect(cells()).toEqual([['2330', false], ['043693', false], ['03001P', true], ['2317', false]]);
    await act(async () => { answers.get('03001P')!.reject(Object.assign(new Error('failed'), { status: 404 })); });
    expect(cells()).toEqual([['2330', false], ['043693', false], ['2317', false]]);
});

it('走勢牆的權證晚回應前切換清單：結果丟掉（#792）', async () => {
    const stk = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE' });
    mocks.lists.mockResolvedValue([{ id: 'a', name: '甲', contracts: [stk('043693')] }, { id: 'b', name: '乙', contracts: [stk('2317')] }]);
    let answer!: (c: unknown) => void;
    mocks.ensure.mockImplementation((code: string, type: string) => type === 'WRT' ? new Promise((resolve) => { answer = resolve; })
        : code === '043693' ? Promise.reject(Object.assign(new Error('failed'), { status: 404 })) : Promise.resolve({ ...stk(code), name: code }));
    await mount('a');
    await act(async () => { select().props.onChange({ target: { value: 'b' } }); });
    await act(async () => { answer({ ...stk('043693'), security_type: 'WRT', name: '043693' }); });
    expect(root.root.findAllByProps({ className: wall.cellCode }).map((n) => n.children[0])).toEqual(['2317']);
});

const stock = (code: string) => ({ code, security_type: 'STK', exchange: 'TSE' });
const notFound = () => Promise.reject(Object.assign(new Error('failed'), { status: 404 }));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const heads = () => root.root.findAllByProps({ className: wall.cellHead }).map((n) => n.findAllByType('span').map((s) => s.children.filter((c) => typeof c === 'string').join('')).join(' '));

it('一頁 48 檔權證分散回來、一檔不回應：陸續顯示，快照請求數有上限，格子不各自查（#792）', async () => {
    vi.useFakeTimers();
    const codes = Array.from({ length: 48 }, (_, i) => `05${3000 + i}`);
    mocks.lists.mockResolvedValue([{ id: 'a', name: '甲', contracts: [stock('2454'), ...codes.map(stock)] }]);
    // 回應比畫面慢，和真的一樣：格子掛上時這一批還在查
    mocks.snapshots.mockImplementation((contracts: ContractInfo[]) => new Promise((resolve) => {
        setTimeout(() => resolve(contracts.map(({ code }) => ({ code, exchange: 'TSE', close: 1, datetime: '2026-12-30T10:00:00' }))), 50);
    }));
    // 小步前進，畫面才會在回應之前更新
    const pass = async (ms: number) => { for (let t = 0; t < ms; t += 40) await wait(40); };
    const answers = new Map<string, (c: unknown) => void>();
    mocks.ensure.mockImplementation((code: string, type: string) => type === 'WRT' ? new Promise((resolve) => { answers.set(code, resolve); })
        : codes.includes(code) ? notFound() : Promise.resolve({ ...stock(code), name: code }));
    await act(async () => { root = create(createElement(IntradayWallPanel, { initialCols: 10, initialRows: 5 })); });
    const answer = (code: string) => act(async () => { answers.get(code)!({ ...stock(code), security_type: 'WRT', name: code }); });
    const ready = () => root.root.findAll((n) => n.type === 'div' && n.props.className === wall.cell && !!n.props.onClick).length;
    const asked = () => mocks.snapshots.mock.calls.map(([contracts]) => (contracts as ContractInfo[]).map((c) => c.code));
    expect(ready()).toBe(1);
    await answer(codes[0]!);
    await answer(codes[1]!);
    await pass(600);
    expect(ready()).toBe(3);
    expect(asked()).toEqual([['2454'], codes.slice(0, 2)]);
    for (const code of codes.slice(2, 47)) { await answer(code); await pass(1_000); }
    await pass(40_000);
    expect(ready()).toBe(48);
    expect(asked().length).toBeLessThanOrEqual(9);
    expect(asked().flat().sort()).toEqual(['2454', ...codes.slice(0, 47)].sort());
});

it.each([['換清單', async () => { select().props.onChange({ target: { value: 'b' } }); }], ['卸載', async () => { root.unmount(); }]])(
    '走勢牆合批等待期間%s：等待中的權證丟掉（#792）', async (_name, leave) => {
        vi.useFakeTimers();
        mocks.lists.mockResolvedValue([{ id: 'a', name: '甲', contracts: [stock('053101'), stock('053102')] }, { id: 'b', name: '乙', contracts: [stock('2408')] }]);
        mocks.ensure.mockImplementation((code: string, type: string) => type !== 'WRT' ? (code === '2408' ? Promise.resolve({ ...stock(code), name: code }) : notFound())
            : code === '053101' ? new Promise((resolve) => { setTimeout(() => resolve({ ...stock(code), security_type: 'WRT', name: code }), 10); }) : new Promise(() => undefined));
        await act(async () => { root = create(createElement(IntradayWallPanel, { initialList: 'a', initialCols: 2, initialRows: 1 })); });
        await wait(20);
        await act(leave);
        await wait(10_000);
        expect(JSON.stringify(mocks.snapshots.mock.calls)).not.toContain('053101');
    });

it('權證快照先到、第一批後到：兩邊的價格都留著；換清單後不留上一份的（#792）', async () => {
    const snap = (code: string, close: number) => ({ code, close, change_price: 1, change_rate: 1, datetime: '2026-12-30T10:00:00', total_volume: 5 });
    mocks.lists.mockResolvedValue([{ id: 'a', name: '甲', contracts: [stock('2303'), stock('053201')] }, { id: 'b', name: '乙', contracts: [stock('2303')] }]);
    let warrant!: (c: unknown) => void;
    mocks.ensure.mockImplementation((code: string, type: string) => type === 'WRT' ? new Promise((resolve) => { warrant = resolve; })
        : code === '2303' ? Promise.resolve({ ...stock(code), name: code }) : notFound());
    const replies: ((rows: unknown[]) => void)[] = [];
    mocks.snapshots.mockImplementation(() => new Promise((resolve) => { replies.push(resolve); }));
    await act(async () => { root = create(createElement(IntradayWallPanel, { initialList: 'a', initialCols: 2, initialRows: 1 })); });
    await act(async () => { warrant({ ...stock('053201'), security_type: 'WRT', name: '053201' }); });
    expect(replies).toHaveLength(2);
    await act(async () => { replies[1]!([snap('053201', 1.23)]); });
    expect(heads()[1]).toContain('1.23');
    await act(async () => { replies[0]!([snap('2303', 45.6)]); });
    expect(heads()[0]).toContain('45.6');
    expect(heads()[1]).toContain('1.23');
    await act(async () => { select().props.onChange({ target: { value: 'b' } }); });
    expect(heads()).toHaveLength(1);
    expect(heads()[0]).not.toContain('45.6');
});
