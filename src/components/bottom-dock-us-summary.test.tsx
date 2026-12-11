// dock 摘要列：美股損益（USD）另列，絕不加進台幣總損益；美股列資料交給 pane
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = { account_type: 'H', person_id: 'P', broker_id: '9A95', account_id: '0000001', signed: true, username: 'u' };
const S = { ...H, account_type: 'S' };
const q = { updatedAt: 1, error: null, needsReconcile: false, reasons: [] };
const m = vi.hoisted(() => ({ twQuery: null as unknown, market: 'all', selectAccount: vi.fn(), accounts: [] as unknown[], us: {} as Record<string, unknown>, panes: {} as Record<string, Record<string, unknown>>, refreshUsPositions: vi.fn(), refreshUsTrades: vi.fn() }));
vi.mock('../lib/trading-state', () => ({
    RECONCILE_REASON_LABELS: {}, refreshTradingState: vi.fn(),
    useTradingState: () => ({ loading: false, funds: [], queries: { positions: m.twQuery ?? q, orders: m.twQuery ?? q, account: q } }),
}));
vi.mock('../lib/dock-events', () => ({ useOpenOrdersTabRequest: () => undefined }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ accounts: m.accounts, selectedStock: S, selectedFutures: null }), ensureAccounts: () => undefined, selectAccount: m.selectAccount }));
vi.mock('../lib/account-tradable', () => ({ canTrade: () => true }));
vi.mock('../lib/privacy', () => ({ usePrivacyMode: () => false, usePrivacyMoney: () => false, maskAccountId: (id: string) => id, maskMoney: (t: string) => t }));
vi.mock('../lib/us/us-trading-state', async () => {
    const real = await vi.importActual<typeof import('../lib/us/us-trading-state')>('../lib/us/us-trading-state');
    return { ...real, getUsTradingState: () => m.us, subscribeUsTradingState: () => () => undefined, refreshUsPositions: m.refreshUsPositions, refreshUsTrades: m.refreshUsTrades };
});
vi.mock('../lib/risk', () => ({ checkUsOrderAllowed: () => null }));
vi.mock('../lib/stream', () => ({ ensureStream: vi.fn(), getStreamStatus: () => 'down', onOrderEvent: () => () => undefined, onAnyTick: () => () => undefined, onUsTickStreamReset: () => () => undefined, subscribeStatusStore: () => () => undefined }));
vi.mock('../lib/quote-ownership', () => ({ retainQuote: () => () => undefined }));
vi.mock('./bottom-dock-positions', () => ({ PositionsPane: (p: Record<string, unknown>) => { m.panes.positions = p; return null; } }));
vi.mock('./bottom-dock-orders', () => ({ OrdersPane: (p: Record<string, unknown>) => { m.panes.orders = p; return null; } }));
vi.mock('./bottom-dock-account', () => ({ AccountPane: () => '台股帳務', UsAccountSection: ({ accounts }: { accounts: { account_id: string }[] }) => `美股帳務:${accounts.map(a => a.account_id).join(',')}`, UsTodayPnlSection: () => null }));
vi.mock('./bottom-dock-shared', async original => ({ ...await original<object>(), useDockPref: (k: string, _a: unknown, fallback: string) => [k === 'market' ? m.market : fallback, vi.fn()] }));
import { BottomDock } from './bottom-dock';

const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view: ReactTestRenderer | undefined;
const twPos = { account: S, id: 1, code: '2330', direction: 'Buy', quantity: 1000, price: 1000, last_price: 1100, pnl: 100000, yd_quantity: 1000 };
const usPos = { account: H, id: 0, code: 'AAPL', direction: 'Buy', quantity: '10', price: '170', market_price: '175.4', pnl: '54', pnl_pct: '3.17' };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    m.us = { trades: [], loading: false, updatedAt: 1, error: null, hint: null, positions: [usPos], positionsStatus: 'ready', positionsError: null };
    m.panes = {};
    m.market = 'all';
    m.accounts = [S, H];
    m.twQuery = null;
});
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('shows USD pnl separately and never adds it to the TWD total', async () => {
    await act(async () => { view = create(createElement(BottomDock, { positions: [twPos] as never, trades: [], onTradesChanged: vi.fn(), onSelectCode: vi.fn() })); });
    const all = text(view!.root);
    expect(all).toContain('總損益（台幣）');
    expect(all).toContain('+100,000');
    expect(all).not.toContain('100,054');
    expect(all).toContain('美股損益（USD）');
    expect(all).toContain('+54.00');
    expect(all).toContain('持倉 Positions [2]');
    // 美股庫存交給持倉 pane 併表，不再另列區段
    expect(m.panes.positions!.us).toEqual({ positions: [usPos], status: 'ready', error: null });
    expect(m.panes.positions!.onSelectCode).toBeTypeOf('function');
    expect(m.refreshUsPositions).toHaveBeenCalled();
});

// ---- #502：Intl（H）帳戶可在帳戶範圍單獨選，計數／摘要／帳務只看範圍內 ----

const H2 = { ...H, account_id: '0000002' };
const usPos2 = { ...usPos, account: H2, code: 'MSFT', pnl: '-4' };
const usTrade = (account: typeof H, id: string, status = 'Submitted') => ({
    account, contract: { code: 'AAPL' }, order: { id, quantity: '10' },
    status: { id, status, order_quantity: '10', deal_quantity: '0', cancel_quantity: status === 'Cancelled' ? '10' : '0' },
});
const mount = async () => {
    await act(async () => { view = create(createElement(BottomDock, { positions: [twPos] as never, trades: [], onTradesChanged: vi.fn(), onSelectCode: vi.fn() })); });
};
const scopeSelect = () => view!.root.find(n => n.type === 'select');
const pick = async (value: string) => { await act(async () => scopeSelect().props.onChange({ target: { value } })); };
const tabText = (label: string) => text(view!.root.find(n => n.type === 'button' && text(n).startsWith(label)));
const clickTab = async (label: string) => { await act(async () => view!.root.find(n => n.type === 'button' && text(n).startsWith(label)).props.onClick()); };

describe('Intl account scope (#502)', () => {
    beforeEach(() => {
        m.accounts = [S, H, H2];
        m.us = {
            ...m.us, positions: [usPos, usPos2],
            trades: [usTrade(H, 'a'), usTrade(H, 'b', 'Cancelled'), usTrade(H2, 'c')],
        };
    });

    it('lists Intl accounts with the [美] tag and an H: key that never collides with the same-number stock account', async () => {
        await mount();
        const options = scopeSelect().findAllByType('option').map(o => [o.props.value, text(o)]);
        expect(options).toEqual([
            ['', '全部帳戶'],
            ['9A95-0000001', '[證] 9A95-0000001'],
            ['H:9A95-0000001', '[美] 9A95-0000001'],
            ['H:9A95-0000002', '[美] 9A95-0000002'],
        ]);
    });

    it('selecting an Intl account syncs the order panel and scopes counters, summary and panes to it', async () => {
        await mount();
        expect(tabText('持倉')).toBe('持倉 Positions [3]');
        expect(tabText('委託')).toBe('委託 Orders [2/3]');
        await pick('H:9A95-0000001');
        expect(m.selectAccount).toHaveBeenCalledWith(H);
        expect(tabText('持倉')).toBe('持倉 Positions [1]');
        expect(tabText('委託')).toBe('委託 Orders [1/2]');
        const all = text(view!.root);
        expect(all).not.toContain('總損益');
        expect(all).toContain('+54.00');
        expect(m.panes.positions!.scopeKey).toBe('H:9A95-0000001');
        await clickTab('委託');
        expect(m.panes.orders!.scopeKey).toBe('H:9A95-0000001');
        await clickTab('帳務');
        expect(text(view!.root)).toContain('美股帳務:0000001');
        expect(text(view!.root)).not.toContain('台股帳務');
    });

    it('selecting a stock account hides US rows, counters and the USD summary', async () => {
        await mount();
        await pick('9A95-0000001');
        expect(m.selectAccount).toHaveBeenCalledWith(S);
        expect(tabText('持倉')).toBe('持倉 Positions [1]');
        expect(tabText('委託')).toBe('委託 Orders [0/0]');
        const all = text(view!.root);
        expect(all).not.toContain('美股損益');
        expect(all).toContain('總損益');
        await clickTab('帳務');
        expect(text(view!.root)).toContain('台股帳務');
        expect(text(view!.root)).not.toContain('美股帳務');
    });

    it('the 美股 chip shows every Intl account and no TW rows; the 證券 chip hides US', async () => {
        m.market = 'H';
        await mount();
        expect(view!.root.findAll(n => n.type === 'button' && text(n) === '美股')).toHaveLength(1);
        expect(tabText('持倉')).toBe('持倉 Positions [2]');
        expect(tabText('委託')).toBe('委託 Orders [2/3]');
        expect(text(view!.root)).toContain('+50.00');
        await clickTab('帳務');
        expect(text(view!.root)).toContain('美股帳務:0000001,0000002');
        expect(text(view!.root)).not.toContain('台股帳務');
        await act(async () => view?.unmount());
        m.market = 'S';
        await mount();
        expect(tabText('持倉')).toBe('持倉 Positions [1]');
        expect(tabText('委託')).toBe('委託 Orders [0/0]');
        expect(text(view!.root)).not.toContain('美股損益');
    });

    it('an Intl scope does not wait on the TW queries: counters have no "+" while TW is still loading', async () => {
        m.twQuery = { updatedAt: null, error: null, needsReconcile: false, reasons: [] };
        await mount();
        expect(tabText('持倉')).toBe('持倉 Positions [3+]');
        await pick('H:9A95-0000001');
        expect(tabText('持倉')).toBe('持倉 Positions [1]');
        expect(tabText('委託')).toBe('委託 Orders [1/2]');
        expect(m.panes.positions!.initialStatus).toBe('ready');
    });
});
