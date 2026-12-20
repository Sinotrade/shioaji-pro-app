// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { fetchChartHistory } from '../lib/chart-history';
import type { ContractInfo } from '../lib/types/contract';
import type { KBars, SseTick } from '../lib/types/market';
import { vars } from '../theme.css';
import { WatchChart } from './watchlist-chart';

vi.mock('../lib/chart-history', () => ({ fetchChartHistory: vi.fn(), nextChartHistoryRevision: () => 7 }));
const server = vi.hoisted(() => ({ base: 'a' }));
vi.mock('../lib/runtime', async original => ({ ...await original<typeof import('../lib/runtime')>(), getApiBase: () => server.base }));
beforeEach(() => { vi.mocked(fetchChartHistory).mockReset(); server.base = 'a'; });

const kbars = (Close: number[], at = '2026-12-18T09:0'): KBars => ({
    datetime: Close.map((_, i) => `${at}${i + 1}:00`), Close, Open: Close, High: Close, Low: Close, Volume: [], Amount: [],
});
async function single() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let notify!: (entries: Partial<IntersectionObserverEntry>[]) => void;
    let node!: Element;
    vi.stubGlobal('IntersectionObserver', class {
        constructor(cb: typeof notify) { notify = cb; }
        observe(target: Element) { node = target; }
        unobserve() {}
        disconnect() {}
    });
    const host = document.createElement('div');
    const root = createRoot(host);
    const render = (props: Partial<Parameters<typeof WatchChart>[0]> = {}) => act(async () => root.render(
        <WatchChart contract={{ code: '2603', security_type: 'STK' } as ContractInfo} reference={100} trend="flat"
            session="all" daily={false} solid={false} {...props} />));
    const show = (visible: boolean) => act(async () => notify([{ target: node, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]));
    return { host, render, show, line: () => host.querySelector('polyline'),
        close: async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); } };
}

it('線色跟畫面上的漲跌走，不自己拿最後一根 K 和參考價比', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue(kbars([101, 99]));
    const card = await single();
    try {
        await card.render();
        await card.show(true);
        expect(card.line()!.getAttribute('stroke')).toBe(vars.color.flat);
        await card.render({ trend: 'up' });
        expect(card.line()!.getAttribute('stroke')).toBe(vars.color.up);
        await card.render({ trend: 'down', solid: true });
        expect(card.line()!.getAttribute('stroke')).toBe('currentColor');
    } finally { await card.close(); }
});

it('捲走再捲回不重查，畫面外的成交照樣接上', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue(kbars([100, 101]));
    const tick = (time: string, close: string) => ({ date: '2026-12-18', time, close }) as SseTick;
    const card = await single();
    try {
        await card.render();
        await card.show(true);
        await card.show(false);
        expect(card.line()).toBeNull();
        await card.render({ trade: tick('09:05:10', '103') });
        await card.render({ trade: tick('09:08:10', '104') });
        await card.show(true);
        expect(fetchChartHistory).toHaveBeenCalledTimes(1);
        expect(card.line()!.getAttribute('points')!.split(' ')).toHaveLength(4);
    } finally { await card.close(); }
});

it('換伺服器後丟掉前一個伺服器的走勢，晚到的結果也不用', async () => {
    let late!: (data: KBars) => void;
    vi.mocked(fetchChartHistory).mockReturnValueOnce(new Promise(resolve => { late = resolve; }))
        .mockResolvedValueOnce(kbars([100, 101, 102]));
    const card = await single();
    try {
        await card.render();
        await card.show(true);
        server.base = 'b';
        await act(async () => { window.dispatchEvent(new Event('sj-pro-api-base-changed')); });
        await card.show(true);
        expect(card.line()!.getAttribute('points')!.split(' ')).toHaveLength(3);
        await act(async () => late(kbars([1, 2])));
        expect(card.line()!.getAttribute('points')!.split(' ')).toHaveLength(3);
        expect(fetchChartHistory).toHaveBeenCalledTimes(2);
    } finally { await card.close(); }
});

it('讀取失敗可重試', async () => {
    vi.mocked(fetchChartHistory).mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(kbars([100, 101]));
    const card = await single();
    try {
        await card.render();
        await card.show(true);
        const retry = card.host.querySelector('button')!;
        expect(retry.getAttribute('aria-label')).toBe('重試走勢');
        await act(async () => retry.click());
        expect(vi.mocked(fetchChartHistory).mock.lastCall![3]).toEqual({ revision: 7 });
        expect(card.line()).not.toBeNull();
    } finally { await card.close(); }
});

it('只取可見的走勢，離開排隊區不查，換時段不重抓，卸載解除觀察', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let notify!: (entries: Partial<IntersectionObserverEntry>[]) => void;
    const observed = new Set<Element>();
    vi.stubGlobal('IntersectionObserver', class {
        constructor(cb: typeof notify) { notify = cb; }
        observe(node: Element) { observed.add(node); }
        unobserve(node: Element) { observed.delete(node); }
        disconnect() { observed.clear(); }
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(276);
    const host = document.createElement('div');
    const root = createRoot(host);
    const contracts = Array.from({ length: 8 }, (_, n) => ({ code: String(n), security_type: 'FUT' } as ContractInfo));
    const render = (session: 'day' | 'all') => act(async () => root.render(<>
        {contracts.map(c => <WatchChart key={c.code} contract={c} reference={100} trend="up" session={session} daily={false} solid={false} />)}
    </>));
    let finish!: (data: KBars) => void;
    const history = new Promise<KBars>(resolve => { finish = resolve; });
    vi.mocked(fetchChartHistory).mockReturnValue(history);
    try {
        await render('all');
        expect(observed.size).toBe(8);
        expect(fetchChartHistory).not.toHaveBeenCalled();
        const entries = [...observed].slice(0, 5).map(target => ({ target, isIntersecting: true, intersectionRatio: 1 }));
        await act(async () => notify(entries));
        expect(fetchChartHistory).toHaveBeenCalledTimes(4);
        await act(async () => notify([{ target: entries[4]!.target, isIntersecting: false, intersectionRatio: 0 }]));
        await act(async () => finish({
            datetime: ['2026-12-17T15:01:00', '2026-12-18T08:46:00'], Close: [100, 101],
            Open: [], High: [], Low: [], Volume: [], Amount: [],
        }));
        expect(host.textContent).toContain('15:00');
        await render('day');
        expect(host.textContent).not.toContain('15:00');
        expect(host.textContent).toContain('08:45');
        expect(fetchChartHistory).toHaveBeenCalledTimes(4);
    } finally {
        await act(async () => root.unmount());
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    }
    expect(observed.size).toBe(0);
});
