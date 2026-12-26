// 開頁時損益分析的第一次查詢早於 /info：串流連線會先清掉模式、連上後才重新得知，
// 不能因此顯示「伺服器模式已變更」（真的串流、模式 store 與 useQuery，只假造網路）
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';

const m = vi.hoisted(() => ({ simulation: true, pnl: [] as ((rows: unknown[]) => void)[] }));
const accounts: Account[] = [{ account_type: 'F', broker_id: 'BR', account_id: 'X', signed: true, person_id: '', username: '' }];
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ loaded: true, accounts }), getAccountState: () => ({ accounts }), accountFor: () => accounts[0] }));
vi.mock('../lib/shared-stream', () => ({
    createSharedStream: (options: { onOwn: () => void }) => { options.onOwn(); return { isOwner: () => true, publish: vi.fn(), want: vi.fn() }; },
}));

import { PnlPanel } from './pnl-panel';
import { ensureStream } from '../lib/stream';
import { refreshProtectionEnv, watchProtectionEnv } from '../lib/protection-env';
import { knownServerInfo } from '../lib/server-info-store';

class FakeEventSource {
    static last: FakeEventSource;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() { FakeEventSource.last = this; }
    addEventListener() { /* no events needed */ }
    close() { /* nothing open */ }
}
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const row = (pnl: number) => ({ id: 0, code: 'TXFL6', quantity: 1, pnl, date: '20261101', entry_price: 1, cover_price: 1, fee: 0, tax: 0, direction: 'Buy' });

let view: ReactTestRenderer | undefined;
const text = () => JSON.stringify(view!.toJSON());
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(5); });
afterEach(async () => {
    await act(async () => view?.unmount());
    // 斷線後的重連與串流定時檢查不能活得比 FakeEventSource 久。
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('第一次得知模式後自動重讀，不顯示模式已變更；真的換成正式時不留模擬損益', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
        const path = String(url instanceof Request ? url.url : url);
        if (path.includes('/portfolio/profit_loss')) return new Promise<Response>(resolve => { m.pnl.push(rows => resolve(json(rows))); });
        if (path.endsWith('/api/v1/info')) return json({ version: '1.8.0', simulation: m.simulation });
        return json({});
    }));
    watchProtectionEnv();
    ensureStream(); // connect() forgets the mode until the stream is live again
    await act(async () => { view = create(createElement(PnlPanel)); });
    await settle();
    expect(m.pnl).toHaveLength(1);
    expect(knownServerInfo()).toBeUndefined();

    await act(async () => { FakeEventSource.last.onopen!(); });
    await settle();
    expect(knownServerInfo()?.simulation).toBe(true);
    await act(async () => { m.pnl[0]!([row(111)]); });
    await settle();
    expect(text()).not.toContain('模式已變更');
    expect(m.pnl).toHaveLength(2);

    await act(async () => { m.pnl[1]!([row(300)]); });
    await settle();
    expect(text()).toContain('+300');
    expect(text()).not.toContain('111');

    // the sidecar restarts in production on the same address: the simulated
    // profit leaves the screen before the production answer arrives
    m.simulation = false;
    await act(async () => { FakeEventSource.last.onerror!(); });
    await settle();
    await act(async () => { await refreshProtectionEnv(); });
    await settle();
    expect(knownServerInfo()?.simulation).toBe(false);
    expect(text()).not.toContain('300');
    expect(m.pnl).toHaveLength(3);
    await act(async () => { m.pnl[2]!([row(777)]); });
    await settle();
    expect(text()).toContain('+777');
    expect(text()).not.toContain('300');
});
