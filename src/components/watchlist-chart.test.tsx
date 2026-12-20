// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { fetchChartHistory } from '../lib/chart-history';
import type { ContractInfo } from '../lib/types/contract';
import type { KBars } from '../lib/types/market';
import { WatchChart } from './watchlist-chart';

vi.mock('../lib/chart-history', () => ({ fetchChartHistory: vi.fn() }));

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
    const host = document.createElement('div');
    const root = createRoot(host);
    const contracts = Array.from({ length: 8 }, (_, n) => ({ code: String(n), security_type: 'FUT' } as ContractInfo));
    const render = (session: 'day' | 'all') => act(async () => root.render(<>
        {contracts.map(c => <WatchChart key={c.code} contract={c} reference={100} session={session} daily={false} solid={false} />)}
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
    }
    expect(observed.size).toBe(0);
});
