// dock 摘要列：美股未實現（USD）另列，絕不加進台幣未實現損益；美股列資料交給 pane
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = { account_type: 'H', person_id: 'P', broker_id: '9A95', account_id: '0000001', signed: true, username: 'u' };
const S = { ...H, account_type: 'S' };
const q = { updatedAt: 1, error: null, needsReconcile: false, reasons: [] };
const m = vi.hoisted(() => ({ usAccountStatus: null as unknown, twQuery: null as unknown, market: 'all', selectAccount: vi.fn(), accounts: [] as unknown[], us: {} as Record<string, unknown>, panes: {} as Record<string, Record<string, unknown>>, refreshUsPositions: vi.fn(), refreshUsTrades: vi.fn() }));
vi.mock('../lib/trading-state', () => ({
    RECONCILE_REASON_LABELS: {}, refreshTradingState: vi.fn(),
    useTradingState: () => ({ loading: false, funds: [], queries: { positions: m.twQuery ?? q, orders: m.twQuery ?? q, account: q } }),
}));
vi.mock('../ui', () => import('../ui/test-double'));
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
vi.mock('./bottom-dock-account', async () => {
    const { useEffect } = await import('react');
    return {
        AccountPane: () => '台股帳務',
        UsAccountSection: ({ accounts, onStatus }: { accounts: { account_id: string }[]; onStatus?: (s: unknown) => void }) => {
            useEffect(() => { onStatus?.(m.usAccountStatus); }, [onStatus]);
            return `美股帳務:${accounts.map(a => a.account_id).join(',')}`;
        },
        UsTodayPnlSection: () => null,
    };
});
vi.mock('./bottom-dock-shared', async original => ({ ...await original<object>(), useDockPref: (k: string, _a: unknown, fallback: string) => [k === 'market' ? m.market : fallback, vi.fn()] }));
import { BottomDock } from './bottom-dock';
import { statusHint as statusHintClass, sumItem as sumItemClass } from './bottom-dock.css';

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
    m.usAccountStatus = null;
});
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('shows USD pnl separately and never adds it to the TWD total', async () => {
    await act(async () => { view = create(createElement(BottomDock, { positions: [twPos] as never, trades: [], onTradesChanged: vi.fn(), onSelectCode: vi.fn() })); });
    const all = text(view!.root);
    expect(all).toContain('未實現損益（台幣）');
    expect(all).toContain('+100,000');
    expect(all).not.toContain('100,054');
    expect(all).toContain('美股未實現（USD）');
    expect(all).toContain('+54.00');
    expect(tabText('持倉')).toBe('持倉 2');
    // 美股庫存交給持倉 pane 併表，不再另列區段
    expect(m.panes.positions!.us).toEqual({ positions: [usPos], status: 'ready', error: null });
    expect(m.panes.positions!.onSelectCode).toBeTypeOf('function');
    expect(m.refreshUsPositions).toHaveBeenCalled();
});

it('tabs read 持倉／委託／帳務 with bare counts, in that order, and open on 持倉; before an answer nothing reads 0', async () => {
    const dock = (positions: unknown[]) => createElement(BottomDock, { positions: positions as never, trades: [], onTradesChanged: vi.fn(), onSelectCode: vi.fn() });
    const tabs = () => view!.root.findAll(n => n.type === 'button' && n.props.role === 'tab');
    const summary = () => view!.root.findAll(n => n.type === 'span' && n.props.className === sumItemClass).map(text);
    m.accounts = [S];
    await act(async () => { view = create(dock([twPos])); });
    expect(tabs().map(text)).toEqual(['持倉 1', '委託 0/0', '帳務']);
    expect(tabs().map(t => t.props['aria-selected'])).toEqual([true, false, false]);
    expect(summary()[0]).toBe('未實現損益+100,000 (+10.00%)');
    // 查到是空的才寫 0
    await act(async () => view!.update(dock([])));
    expect(tabs().map(text)).toEqual(['持倉 0', '委託 0/0', '帳務']);
    // 載入中、查詢失敗：筆數是「…」、損益是「—」
    for (const waiting of [{ ...q, updatedAt: null }, { ...q, updatedAt: null, error: '查詢失敗', reasons: ['query-failed'] }]) {
        m.twQuery = waiting;
        await act(async () => view!.update(dock([])));
        expect(tabs().map(text)).toEqual(['持倉 …', '委託 …', '帳務']);
        expect(summary()[0]).toBe('未實現損益—');
    }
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

    it('distinguishes same-number H and S accounts without putting account numbers in option values', async () => {
        await mount();
        const options = scopeSelect().findAllByType('option').map(o => [o.props.value, text(o)]);
        expect(options).toEqual([
            ['', '全部帳戶'],
            [0, '[證] 9A95-0000001'],
            [1, '[美] 9A95-0000001'],
            [2, '[美] 9A95-0000002'],
        ]);
    });

    it('selecting an Intl account syncs the order panel and scopes counters, summary and panes to it', async () => {
        await mount();
        expect(tabText('持倉')).toBe('持倉 3');
        expect(tabText('委託')).toBe('委託 2/3');
        await pick('1');
        expect(m.selectAccount).toHaveBeenCalledWith(H);
        expect(tabText('持倉')).toBe('持倉 1');
        expect(tabText('委託')).toBe('委託 1/2');
        const all = text(view!.root);
        expect(all).not.toContain('未實現損益');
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
        await pick('0');
        expect(m.selectAccount).toHaveBeenCalledWith(S);
        expect(tabText('持倉')).toBe('持倉 1');
        expect(tabText('委託')).toBe('委託 0/0');
        const all = text(view!.root);
        expect(all).not.toContain('美股未實現（USD）');
        expect(all).toContain('未實現損益');
        await clickTab('帳務');
        expect(text(view!.root)).toContain('台股帳務');
        expect(text(view!.root)).not.toContain('美股帳務');
    });

    it('the 美股 chip shows every Intl account and no TW rows; the 證券 chip hides US', async () => {
        m.market = 'H';
        await mount();
        expect(view!.root.findAll(n => n.type === 'button' && text(n) === '美股')).toHaveLength(1);
        expect(tabText('持倉')).toBe('持倉 2');
        expect(tabText('委託')).toBe('委託 2/3');
        expect(text(view!.root)).toContain('+50.00');
        await clickTab('帳務');
        expect(text(view!.root)).toContain('美股帳務:0000001,0000002');
        expect(text(view!.root)).not.toContain('台股帳務');
        await act(async () => view?.unmount());
        m.market = 'S';
        await mount();
        expect(tabText('持倉')).toBe('持倉 1');
        expect(tabText('委託')).toBe('委託 0/0');
        expect(text(view!.root)).not.toContain('美股未實現（USD）');
    });

    it('an Intl scope does not wait on the TW queries: counters have no "+" while TW is still loading', async () => {
        m.twQuery = { updatedAt: null, error: null, needsReconcile: false, reasons: [] };
        await mount();
        expect(tabText('持倉')).toBe('持倉 3+');
        expect(tabText('委託')).toBe('委託 2/3+');
        await pick('1');
        expect(tabText('持倉')).toBe('持倉 1');
        expect(tabText('委託')).toBe('委託 1/2');
        expect(m.panes.positions!.initialStatus).toBe('ready');
    });

    it('the tab-bar status follows the US queries when only US is in scope, not the TW query time or reconcile state', async () => {
        const twTime = new Date(2026, 11, 11, 9, 1, 2).getTime();
        const usPosTime = new Date(2026, 11, 11, 21, 3, 4).getTime();
        const usOrdTime = new Date(2026, 11, 11, 22, 5, 6).getTime();
        const usAcctTime = new Date(2026, 11, 11, 23, 7, 8).getTime();
        m.twQuery = { updatedAt: twTime, error: '台股查詢失敗', needsReconcile: true, reasons: [] };
        m.us = { ...m.us, positionsUpdatedAt: usPosTime, updatedAt: usOrdTime, error: null, hint: null };
        m.usAccountStatus = { updatedAt: usAcctTime, error: null, loading: false };
        // 狀態的說明是摘要列尾端看得到的提示（#505），不放 title
        const status = () => text(view!.root.find(n => n.type === 'span' && text(n).includes(' · ') && /查詢/.test(text(n)) && n.children.every(c => typeof c === 'string')));
        const hint = () => text(view!.root.find(n => n.type === 'span' && n.props.className === statusHintClass));
        const at = (t: number) => new Date(t).toLocaleTimeString();
        await mount();
        expect(status()).toContain('待對帳');
        expect(status()).toContain(at(twTime));
        await pick('1');
        expect(status()).toBe(`即時估算 · 查詢 ${at(usPosTime)}`);
        await clickTab('委託');
        expect(status()).toBe(`即時回報 · 查詢 ${at(usOrdTime)}`);
        await clickTab('帳務');
        expect(status()).toBe(`帳務快照 · 查詢 ${at(usAcctTime)}`);
        // 美股委託查詢出錯：待對帳，原因放在滑過的說明
        m.us = { ...m.us, error: '美股委託查詢失敗' };
        await clickTab('委託');
        await act(async () => view!.update(createElement(BottomDock, { positions: [twPos] as never, trades: [], onTradesChanged: vi.fn(), onSelectCode: vi.fn() })));
        expect(status()).toBe(`待對帳 · 查詢 ${at(usOrdTime)}`);
        expect(hint()).toBe('美股委託查詢失敗');
        // 美股庫存尚未查詢成功：顯示尚未查詢，不借用台股的時間
        m.us = { ...m.us, positionsUpdatedAt: null };
        await clickTab('持倉');
        await act(async () => view!.update(createElement(BottomDock, { positions: [twPos] as never, trades: [], onTradesChanged: vi.fn(), onSelectCode: vi.fn() })));
        expect(status()).toBe('即時估算 · 尚未查詢');
    });
});

it('does not widen a missing individual scope to all accounts (#762)', async () => {
    await mount();
    await pick('1');
    await clickTab('帳務');
    m.accounts = [S, H2];
    await act(async () => { view!.update(createElement(BottomDock, { positions: [twPos] as never, trades: [], onTradesChanged: vi.fn(), onSelectCode: vi.fn() })); });
    expect(text(view!.root)).toContain('請選擇帳戶');
    expect(text(view!.root)).not.toContain('台股帳務');
    expect(text(view!.root)).not.toContain('美股帳務');
    expect(text(view!.root)).not.toContain('+100,000');
});
