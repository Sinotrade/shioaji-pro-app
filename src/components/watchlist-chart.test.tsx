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
const dwell = (ms = 170) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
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
    const show = async (visible: boolean) => {
        await act(async () => notify([{ target: node, isIntersecting: visible, intersectionRatio: visible ? 1 : 0 }]));
        await dwell();
    };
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

const tick = (time: string, close: string, over: object = {}) => ({ date: '2026-12-18', time, close, ...over }) as SseTick;
const points = (card: Awaited<ReturnType<typeof single>>) => card.line()!.getAttribute('points')!.split(' ');

it('換伺服器或換月後，留在行情 store 的舊成交不接到新走勢上；新的成交才接', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue(kbars([100, 101]));
    const old = tick('09:06:10', '50');
    const card = await single();
    try {
        await card.render({ trade: old });
        await card.show(true);
        expect(points(card)).toHaveLength(3);
        await act(async () => { window.dispatchEvent(new Event('sj-pro-api-base-changed')); });
        await dwell();
        expect(points(card)).toHaveLength(2);
        await card.render({ trade: tick('09:07:10', '102') });
        expect(points(card)).toHaveLength(3);
        const last = tick('09:08:10', '103');
        await card.render({ trade: last });
        await card.render({ trade: last, contract: { code: '2603', security_type: 'STK', target_code: 'X' } as ContractInfo });
        await dwell();
        expect(points(card)).toHaveLength(2);
    } finally { await card.close(); }
});

it('換伺服器後切走再切回來，舊成交照樣不接', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue(kbars([100, 101]));
    const old = tick('09:06:10', '50');
    let card = await single();
    await card.render({ trade: old });
    await card.show(true);
    await act(async () => { window.dispatchEvent(new Event('sj-pro-api-base-changed')); });
    await card.close();
    card = await single();
    try {
        await card.render({ trade: old });
        await card.show(true);
        expect(points(card)).toHaveLength(2);
    } finally { await card.close(); }
});

it('歷史還在讀的時候，開始讀之前的最後一筆與之後的成交都留著', async () => {
    let done!: (data: KBars) => void;
    vi.mocked(fetchChartHistory).mockReturnValue(new Promise(resolve => { done = resolve; }));
    const card = await single();
    try {
        await card.render({ trade: tick('09:05:10', '103') });
        await card.show(true);
        await card.render({ trade: tick('09:06:10', '104') });
        await act(async () => done(kbars([100, 101])));
        expect(points(card)).toHaveLength(4);
    } finally { await card.close(); }
});

it('看到卡片之前已收到的最後一筆成交也畫得到', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue(kbars([100, 101]));
    const card = await single();
    try {
        await card.render({ trade: tick('09:05:10', '103') });
        await card.show(true);
        expect(points(card)).toHaveLength(3);
    } finally { await card.close(); }
});

it('美股成交帶毫秒分到正確的分鐘，不蓋掉前一分鐘', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue(kbars([100, 101], '2026-12-18T10:0'));
    const card = await single();
    try {
        await card.render({ contract: { code: 'AAPL', security_type: 'STK', region: 'US' } as ContractInfo });
        await card.show(true);
        await card.render({ contract: { code: 'AAPL', security_type: 'STK', region: 'US' } as ContractInfo,
            trade: tick('10:02:00', '103', { us: { session: 'Regular', ts: Date.parse('2026-12-18T15:02:00.500Z') } }) });
        expect(points(card)).toHaveLength(3);
    } finally { await card.close(); }
});

it('今天的日 K 用成交帶的當日開高低，不只看得到的那幾筆', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue(kbars([100, 100], '2026-12-17T09:0'));
    const card = await single();
    try {
        await card.render({ daily: true });
        await card.show(true);
        await card.render({ daily: true, trade: tick('09:00:01', '101', { open: '100', high: '110', low: '100' }) });
        const [, today] = card.host.querySelectorAll('g');
        // 高 110 在最上面（6），低 100 在最下面（94），實體從 100 到 101
        expect(today!.querySelector('line')!.getAttribute('y1')).toBe('6');
        expect(today!.querySelector('line')!.getAttribute('y2')).toBe('94');
        expect(today!.getAttribute('fill')).toBe(vars.color.up);
    } finally { await card.close(); }
});

it('重試成功後，切走再切回來沿用成功的那次', async () => {
    vi.mocked(fetchChartHistory).mockImplementation(async (_c, _s, _e, opts) => {
        if (!opts?.revision) throw new Error('503');
        return kbars([100, 101]);
    });
    const contract = { code: '9999', security_type: 'STK' } as ContractInfo;
    let card = await single();
    await card.render({ contract });
    await card.show(true);
    await act(async () => card.host.querySelector('button')!.click());
    await dwell();
    expect(points(card)).toHaveLength(2);
    await card.close();
    card = await single();
    try {
        await card.render({ contract });
        await card.show(true);
        expect(points(card)).toHaveLength(2);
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
        await dwell();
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
        // 快速捲過、停不到 150ms 的不查
        await act(async () => notify(entries));
        await act(async () => notify(entries.map(e => ({ ...e, isIntersecting: false, intersectionRatio: 0 }))));
        await dwell();
        expect(fetchChartHistory).not.toHaveBeenCalled();
        await act(async () => notify(entries));
        await dwell();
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

it('只看日盤時，夜盤成交不接進日盤走勢，線色與參考線也照日盤自己的', async () => {
    vi.mocked(fetchChartHistory).mockResolvedValue({
        datetime: ['2026-12-17T13:45:00', '2026-12-18T08:46:00', '2026-12-18T13:45:00'],
        Close: [100, 105, 90], Open: [], High: [], Low: [], Volume: [], Amount: [],
    });
    const fut = { code: 'TXFR1', security_type: 'FUT' } as ContractInfo;
    const card = await single();
    const reference = () => card.host.querySelector('svg > line')!.getAttribute('y1');
    try {
        // 畫面上的參考價 90 與漲跌（紅）是夜盤的
        await card.render({ contract: fut, session: 'day', reference: 90, trend: 'up', trade: tick('15:02:10', '130') });
        await card.show(true);
        expect(points(card)).toHaveLength(2);
        expect(card.line()!.getAttribute('stroke')).toBe(vars.color.down); // 日盤 100 → 90
        expect(Number(reference())).toBeCloseTo(94 - 10 / 15 * 88); // 參考線在 100
        await card.render({ contract: fut, session: 'all', reference: 90, trend: 'up', trade: tick('15:02:10', '130') });
        expect(card.host.querySelector('circle')!.getAttribute('fill')).toBe(vars.color.up);
    } finally { await card.close(); }
});
