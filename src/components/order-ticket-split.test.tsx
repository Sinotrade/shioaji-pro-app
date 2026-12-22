// 自動拆單在下單面板與多帳戶分倉。券商 I/O 是假的，沒有送出委託。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
const m = vi.hoisted(() => ({ confirm: vi.fn(async (_: { note?: string; plan?: { steps: { parts: number[] }[]; type: string } }) => true), future: vi.fn(), live: vi.fn(), state: null as unknown }));
const h = vi.hoisted(() => ({ accounts: ['A', 'B'].map(id => ({ account_type: 'F', broker_id: 'BR', account_id: `99887766${id}`, signed: true, person_id: '', username: '' })) }));
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: h.accounts, selectedStock: null, selectedFutures: h.accounts[0], loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/trading-state', async (orig) => ({ ...(await orig<typeof import('../lib/trading-state')>()), getTradingState: () => m.state }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: m.future, placeStockOrder: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: vi.fn(), assertTradingLive: m.live }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../lib/execution/background-bracket', () => ({ backgroundBracketEligible: () => false, bracketRequestFor: () => null }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: '100' } }), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
vi.mock('../lib/allocation', () => ({ allocateByRatio: (t: number, w: number[]) => w.map(() => t), loadAllocPresets: () => [], saveAllocPreset: () => [], deleteAllocPreset: () => [] }));
const { OrderTicket } = await import('./order-ticket');
const { reportDailyPnl, setRiskSettings } = await import('../lib/risk');
const { plainText } = await import('../lib/privacy');
const { beginServerInfoRequest, forgetServerInfo, observeServerInfo } = await import('../lib/server-info-store');
const { resetManualExitHolds } = await import('../lib/conditional/exit-intent');

const contract = { code: 'TMF', name: 'TMF', security_type: 'FUT', exchange: 'TAIFEX', reference: 100 } as unknown as ContractInfo;
const [A] = h.accounts as [Account];
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const button = (label: string | RegExp) => view.root.findAllByType('button').find(b => typeof label === 'string' ? text(b).includes(label) : label.test(text(b)))!;
const feedback = () => plainText(view.root.findAll(n => n.type === 'span').map(text).join('|'));
let n = 0;
let results: (Error | null)[] = [];
let view!: ReactTestRenderer;
const q = () => ({ updatedAt: 1, needsReconcile: false, error: null, reasons: [] });
const held = (accounts: Account[], positionsAt: number | null = 1) => ({
    positions: accounts.map(account => ({ account, code: 'TMF', direction: 'Sell', quantity: 2 })), trades: [], positionIssues: [],
    queries: { positions: { ...q(), updatedAt: positionsAt }, orders: q(), account: q() } });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T21:00:00+08:00') });
    store.clear();
    m.state = held([]);
    n = 0;
    results = [];
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    forgetServerInfo('');
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
    m.future.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => {
        o?.beforeDispatch?.();
        const e = results.shift();
        if (e) throw e;
        return { status: { status: 'Submitted' }, order: { id: `o${++n}`, seqno: String(n) } };
    });
    setRiskSettings({ enabled: false, maxDailyLoss: 0, confirmManualOrders: true });
    resetManualExitHolds();
});
afterEach(async () => {
    vi.useRealTimers();
    await act(async () => view?.unmount());
    reportDailyPnl(0);
    setRiskSettings({ enabled: false, maxDailyLoss: 0, confirmManualOrders: true });
});

const lots = () => m.future.mock.calls.map(c => [(c[2] as Account).account_id.at(-1), (c[1] as { quantity: number }).quantity]);
const row = () => plainText(text(view.root.findAll(x => x.props['data-testid'] === 'order-split-row')[0]!));
async function mount(qty: number, type = 'MKT') {
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { button(new RegExp(`^${type}$`)).props.onClick(); });
    await act(async () => { view.root.findAll(x => x.type === 'input' && x.props['aria-label'] === '數量（口）')[0]!.props.onChange({ target: { value: String(qty) } }); });
}
const buy = async () => { for (let i = 0; i < 2; i++) await act(async () => { await button(/買進下單|確認買進/).props.onClick(); }); };

it('夜盤市價 12 口：送出前先寫明，確認一次，依序送 5、5、2', async () => {
    await mount(12);
    expect(row()).toContain('市價拆 3 筆：5 口、5 口、2 口，成交價可能不同');
    await buy();
    expect(m.confirm).toHaveBeenCalledOnce();
    expect(m.confirm.mock.calls[0]![0].plan).toMatchObject({ steps: [{ parts: [5, 5, 2] }], type: '市價' });
    expect(lots()).toEqual([['A', 5], ['A', 5], ['A', 2]]);
    for (const c of m.future.mock.calls) expect(c[1]).toMatchObject({ price_type: 'MKT', order_type: 'IOC' });
    expect(feedback()).toContain('已送出 12 口，拆成 3 筆');
});

it('上限以內：一筆送出，不提拆單', async () => {
    await mount(5);
    await buy();
    expect(lots()).toEqual([['A', 5]]);
    expect(m.confirm.mock.calls[0]![0]).not.toHaveProperty('plan');
});

it('沒有下單確認：按下去時已換盤、和畫面寫的筆數不同，就不送', async () => {
    setRiskSettings({ enabled: false, maxDailyLoss: 0, confirmManualOrders: false });
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00'));
    await mount(25);
    await act(async () => { await button('買進下單').props.onClick(); });
    expect(row()).toContain('市價拆 3 筆：10 口、10 口、5 口');
    vi.setSystemTime(new Date('2026-12-22T21:00:00+08:00'));
    await act(async () => { await button('確認買進').props.onClick(); });
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('拆單的筆數和剛才顯示的不同');
});

it('關閉自動拆單：不送、不問', async () => {
    store.set('sj-pro-order-auto-split', '0');
    await mount(12);
    await buy();
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('自動拆單');
});

it('第二筆被退：停下，寫出已送與沒有送出的口數', async () => {
    results = [null, Object.assign(new Error('保證金不足'), { mutationNotStarted: true })];
    await mount(12);
    await buy();
    expect(m.future).toHaveBeenCalledTimes(2);
    expect(feedback()).toMatch(/已送出 5 口、7 口沒有送出.*保證金不足/);
});

it('送出期間斷線：停下，寫出已送與沒有送出的口數', async () => {
    m.live.mockImplementation(() => { if (n > 0) throw Object.assign(new Error('行情非 LIVE'), { mutationNotStarted: true }); });
    await mount(12);
    await buy();
    m.live.mockReset();
    expect(n).toBe(1); // 券商只收到一筆
    expect(feedback()).toMatch(/已送出 5 口、7 口沒有送出.*行情非 LIVE/);
});

it('分倉：每戶各自拆單；一戶結果不明就全部停下', async () => {
    await mount(6);
    const split = async () => {
        await act(async () => { button('多帳戶分倉').props.onClick(); });
        await act(async () => { await button('分倉買進').props.onClick(); });
        await act(async () => { await button('確認分倉').props.onClick(); });
    };
    await split();
    expect(lots()).toEqual([['A', 5], ['A', 1], ['B', 5], ['B', 1]]);
    // 確認一次，每戶各筆都列出來
    expect(m.confirm).toHaveBeenCalledOnce();
    expect(m.confirm.mock.calls[0]![0].plan?.steps.map(s => s.parts)).toEqual([[5, 1], [5, 1]]);
    await act(async () => view.unmount());
    m.future.mockClear();
    results = [null, Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true })];
    await mount(6);
    await split();
    expect(lots()).toEqual([['A', 5], ['A', 1]]);
    expect(feedback()).toContain('1 口結果不明');
});
