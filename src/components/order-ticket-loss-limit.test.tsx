// #478 下單面板 with the daily-loss limit reached: a close of what the
// account holds goes out (single and 分倉, per account); a new position, a
// bracket entry, or unknown positions stay blocked with the reason.
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
const m = vi.hoisted(() => ({ future: vi.fn(), state: null as unknown }));
const h = vi.hoisted(() => ({ accounts: ['A', 'B'].map(id => ({ account_type: 'F', broker_id: 'BR', account_id: `99887766${id}`, signed: true, person_id: '', username: '' })) }));
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: h.accounts, selectedStock: null, selectedFutures: h.accounts[0], loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/trading-state', async (orig) => ({ ...(await orig<typeof import('../lib/trading-state')>()), getTradingState: () => m.state }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: async () => true, accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: m.future, placeStockOrder: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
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
const [A, B] = h.accounts as [Account, Account];
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const button = (label: string | RegExp) => view.root.findAllByType('button').find(b => typeof label === 'string' ? text(b).includes(label) : label.test(text(b)))!;
const feedback = () => plainText(view.root.findAll(n => n.type === 'span').map(text).join('|'));
let view!: ReactTestRenderer;
const q = () => ({ updatedAt: 1, needsReconcile: false, error: null, reasons: [] });
const held = (accounts: Account[], positionsAt: number | null = 1) => ({
    positions: accounts.map(account => ({ account, code: 'TMF', direction: 'Sell', quantity: 2 })), trades: [], positionIssues: [],
    queries: { positions: { ...q(), updatedAt: positionsAt }, orders: q(), account: q() } });

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    forgetServerInfo('');
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
    m.future.mockResolvedValue({ status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } });
    setRiskSettings({ enabled: true, maxDailyLoss: 1 });
    reportDailyPnl(-500);
    resetManualExitHolds();
});
afterEach(async () => {
    await act(async () => view?.unmount());
    reportDailyPnl(0);
    setRiskSettings({ enabled: false, maxDailyLoss: 0 });
});

const armAndSend = async () => {
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { await button(/買進下單|確認買進/).props.onClick(); });
    await act(async () => { await button(/買進下單|確認買進/).props.onClick(); });
};

it('a buy covering the short futures position goes out', async () => {
    m.state = held([A]);
    await armAndSend();
    expect(m.future).toHaveBeenCalledTimes(1);
    expect(m.future.mock.calls[0]![2]).toBe(A);
});

it('a buy with nothing to cover is a new position: blocked, saying how to close', async () => {
    m.state = held([]);
    await armAndSend();
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('新倉下單封鎖');
    expect(feedback()).toContain('平倉不受此限');
});

it('positions not confirmed: blocked, saying why', async () => {
    m.state = held([A], null);
    await armAndSend();
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('持倉或委託尚未確認');
});

it('a bracket entry stays an entry even when it would cover', async () => {
    m.state = held([A]);
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { view.root.findAll(n => n.props['data-testid'] === 'ticket-bracket-toggle')[0]!.props.onClick(); });
    await act(async () => { await button(/買進下單|確認買進/).props.onClick(); });
    await act(async () => { await button(/買進下單|確認買進/).props.onClick(); });
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('新倉下單封鎖');
});

it('分倉: each account is classified on its own position', async () => {
    m.state = held([A]);
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { button('多帳戶分倉').props.onClick(); });
    await act(async () => { await button('分倉買進').props.onClick(); });
    await act(async () => { await button('確認分倉').props.onClick(); });
    expect(m.future).toHaveBeenCalledTimes(1);
    expect(m.future.mock.calls[0]![2]).toBe(A);
    expect(feedback()).toContain('新倉下單封鎖');
    expect(B).toBeDefined();
});

it('a close sent and filled leaves no hold behind: the rest of the position closes right after', async () => {
    // the real placeFuturesOrder runs beforeDispatch once more right before the
    // request (src/lib/shioaji.ts sendOrderMutation) on top of the ticket's own call
    m.future.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, opts?: { beforeDispatch?: () => void }) => {
        opts?.beforeDispatch?.();
        return { status: { status: 'Submitted' }, order: { id: `o${m.future.mock.calls.length}`, seqno: '1' } };
    });
    m.state = held([A]); // short 2
    await armAndSend(); // buy 1
    expect(m.future).toHaveBeenCalledTimes(1);
    // filled: the position view shows short 1, nothing working
    m.state = { ...held([A]), positions: [{ account: A, code: 'TMF', direction: 'Sell', quantity: 1 }] };
    await act(async () => view?.unmount());
    await armAndSend(); // buy the last 1
    expect(feedback()).not.toContain('新倉下單封鎖');
    expect(m.future).toHaveBeenCalledTimes(2);
});
