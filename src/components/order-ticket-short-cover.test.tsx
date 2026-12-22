// #263 下單面板：融券回補（買進＋融券）只在這個帳戶有融券持倉、數量不超過時送出
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
vi.stubGlobal('window', new EventTarget());
const m = vi.hoisted(() => ({ confirm: vi.fn(), stock: vi.fn(), state: null as unknown }));
const h = vi.hoisted(() => ({ accounts: ['A', 'B'].map(id => ({ account_type: 'S', broker_id: 'BR', account_id: `99887766${id}`, signed: true, person_id: '', username: '' })) }));
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: h.accounts, selectedStock: h.accounts[0], selectedFutures: null, loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/trading-state', async o => ({ ...await o<object>(), getTradingState: () => m.state }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => a.account_id }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: vi.fn(), placeStockOrder: m.stock }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: '100' } }), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
vi.mock('../lib/allocation', () => ({ allocateByRatio: (t: number, w: number[]) => w.map(() => t), loadAllocPresets: () => [], saveAllocPreset: () => [], deleteAllocPreset: () => [] }));
const { OrderTicket } = await import('./order-ticket');
const { TICKET_ACTION_EVENT } = await import('../hooks/use-hotkeys');
const { reportDailyPnl, setRiskSettings } = await import('../lib/risk');
const { resetManualExitHolds } = await import('../lib/conditional/exit-intent');
const { SIM_CREDIT_HINT } = await import('../lib/credit-close');
const { beginServerInfoRequest, forgetServerInfo, observeServerInfo } = await import('../lib/server-info-store');
const { getApiBase } = await import('../lib/runtime');
const contract = { code: '2330', name: '台積電', security_type: 'STK', exchange: 'TSE', reference: 100, day_trade: 'Yes' } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const btn = (label: string | RegExp) => view.root.findAllByType('button').find(b => typeof label === 'string' ? text(b) === label : label.test(text(b)))!;
const click = async (label: string | RegExp) => { await act(async () => { await btn(label).props.onClick(); }); };
const exec = /(買進|賣出)下單|確認(買進|賣出)/;
const mount = async () => { await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); }); };
const held = (lots: Record<string, number>, cond = 'ShortSelling') => {
    const q = { updatedAt: 1, needsReconcile: false, error: null, reasons: [] };
    return { positions: Object.entries(lots).map(([id, n]) => ({ account: h.accounts[id === 'A' ? 0 : 1], code: '2330', cond, direction: cond === 'ShortSelling' ? 'Sell' : 'Buy', quantity: n * 1000, yd_quantity: n * 1000 })),
        trades: [], positionIssues: [], queries: { positions: q, orders: q, account: q } };
};
const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('../lib/shioaji').ServerInfo);

beforeEach(() => {
    vi.clearAllMocks(); store.clear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    forgetServerInfo(getApiBase()); mode(false); resetManualExitHolds();
    m.confirm.mockResolvedValue(true);
    m.stock.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, o: { beforeDispatch: () => void }) => { o.beforeDispatch(); return { status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } }; });
    setRiskSettings({ enabled: false, locked: false, maxDailyLoss: 0, confirmManualOrders: true });
});
afterEach(async () => { await act(async () => view?.unmount()); reportDailyPnl(0); });

it('covers the known 融券 holding with the condition and asks placeStockOrder to check that book', async () => {
    m.state = held({ A: 1 });
    await mount(); await click('融券回補'); await click(exec); await click(exec);
    expect(m.stock.mock.calls[0]![1]).toMatchObject({ action: 'Buy', quantity: 1, order_cond: 'ShortSelling', order_lot: 'Common' });
    expect(m.stock.mock.calls[0]![2]).toBe(h.accounts[0]);
    expect(m.confirm.mock.calls[0]![0].note).toContain('融券回補');
    // 送出前一刻的核對與保留數量在 placeStockOrder（trade-credit-close.test）
    expect(m.stock.mock.calls[0]![3]).toMatchObject({ creditClose: true });
});
it('sold short today: locked, with the way to close it today', async () => {
    const s = held({ A: 1 }); s.positions[0]!.yd_quantity = 0; m.state = s; await mount();
    expect(btn('融券回補').props.disabled).toBe(true);
    expect(btn('融券回補').props.title).toContain('當天只能用融資買進沖銷');
});
it.each([['none held', held({})], ['only cash held', held({ A: 5 }, 'Cash')], ['held by another account', held({ B: 5 })]])('%s: the choice is locked and says why', async (_n, s) => {
    m.state = s; await mount();
    expect(btn('融券回補').props.disabled).toBe(true);
    expect(btn('融券回補').props.title).toContain('沒有 2330 的融券持倉');
});
it('more than held, or the holding gone after picking: blocked with the reason, nothing sent', async () => {
    m.state = held({ A: 1 }); await mount(); await click('融券回補');
    m.state = held({}); await click(exec); await click(exec);
    expect(m.stock).not.toHaveBeenCalled(); expect(m.confirm).not.toHaveBeenCalled();
    expect(text(view.root)).toContain('✕ 這個帳戶沒有 2330 的融券持倉');
    m.state = held({ A: 1 });
    await act(async () => { view.root.findAll(n => n.type === 'input' && String(n.props['aria-label'] ?? '').startsWith('數量'))[0]!.props.onChange({ target: { value: '2' } }); });
    await click(exec); await click(exec);
    expect(m.stock).not.toHaveBeenCalled(); expect(text(view.root)).toContain('超過融券持倉');
});
it('switching the side never carries 融券 over: a cover does not become a new short, nor the reverse', async () => {
    m.state = held({ A: 2 }); await mount(); await click('融券回補');
    await act(async () => { window.dispatchEvent(new CustomEvent(TICKET_ACTION_EVENT, { detail: { action: 'Sell' } })); });
    await click(exec); await click(exec);
    expect(m.stock.mock.calls[0]![1]).toMatchObject({ action: 'Sell', order_cond: undefined });
    await click('融券'); await click('買進 Buy'); await click(exec); await click(exec);
    expect(m.stock.mock.calls[1]![1]).toMatchObject({ action: 'Buy', order_cond: undefined });
});
it('simulation: 融券回補 stays locked, and picking 融資／融券 shows the hint; production shows none', async () => {
    m.state = held({ A: 2 }); mode(true); await mount();
    expect(btn('融券回補').props.disabled).toBe(true);
    expect(btn('融券回補').props.title).toContain('模擬環境');
    expect(text(view.root)).not.toContain(SIM_CREDIT_HINT);
    await click('融資'); expect(text(view.root)).toContain(SIM_CREDIT_HINT);
    await click('賣出 Sell'); await click('融券'); expect(text(view.root)).toContain(SIM_CREDIT_HINT);
    await act(async () => mode(false)); expect(text(view.root)).not.toContain(SIM_CREDIT_HINT);
});
it('a cover passes the daily-loss limit; 融資賣出 from the ticket stays blocked as before', async () => {
    setRiskSettings({ enabled: true, maxDailyLoss: 1 }); reportDailyPnl(-500);
    m.state = held({ A: 1 }); await mount(); await click('融券回補'); await click(exec); await click(exec);
    expect(m.stock).toHaveBeenCalledTimes(1);
    m.state = held({ A: 1 }, 'MarginTrading'); await click('賣出 Sell'); await click('融資'); await click(exec); await click(exec);
    expect(m.stock).toHaveBeenCalledTimes(1);
});
it('分倉: one account without enough 融券 blocks the whole batch before anything is sent', async () => {
    m.state = held({ A: 2 }); await mount(); await click('融券回補');
    await click(/多帳戶分倉/); await click(/^分倉買進/); await click(/^確認分倉/);
    expect(m.stock).not.toHaveBeenCalled(); expect(m.confirm).not.toHaveBeenCalled();
    expect(text(view.root)).toContain('沒有 2330 的融券持倉');
    m.state = held({ A: 1, B: 1 }); await click(/^分倉買進/); await click(/^確認分倉/);
    expect(m.confirm.mock.calls[0]![0].note).toContain('融券回補');
    expect(m.stock.mock.calls.map(c => c[1].order_cond)).toEqual(['ShortSelling', 'ShortSelling']);
});
