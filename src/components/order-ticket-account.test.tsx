// issue #139 — the order ticket's account is fixed before confirmation; a
// selection change in this window while the dialog is open aborts instead of
// rerouting the order
import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ selected: 'A', confirm: vi.fn(), future: vi.fn(), stock: vi.fn(), confirmOn: true, dropped: false }));
const h = vi.hoisted(() => {
    const accounts = ['A', 'B'].map(id => ({ account_type: 'F', broker_id: 'BR', account_id: `99887766${id}`, signed: true, person_id: '', username: '' }));
    return { accounts };
});
const accounts = h.accounts as Account[];
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: m.dropped ? h.accounts.filter(a => !a.account_id.endsWith(m.selected)) : h.accounts, selectedStock: null, selectedFutures: h.accounts.find(a => a.account_id.endsWith(m.selected)) ?? null, loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: m.confirmOn }) }));
vi.mock('../lib/shioaji', () => ({ isUsContract: (c: { region?: string } | null | undefined) => c?.region === 'US', fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: m.future, placeStockOrder: m.stock }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: '100' } }), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
vi.mock('../lib/allocation', () => ({ allocateByRatio: (t: number, w: number[]) => w.map(() => t), loadAllocPresets: () => [], saveAllocPreset: () => [], deleteAllocPreset: () => [] }));
import { OrderTicket } from './order-ticket';
import { ensureServerMode } from '../lib/server-mode-ready';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';

const contract = { code: 'TMF', name: 'TMF', security_type: 'FUT', exchange: 'TAIFEX', reference: 100 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const exec = () => view.root.findAllByType('button').find(b => /買進下單|確認買進/.test(text(b)))!;
const feedback = () => view.root.findAll(n => n.type === 'span').map(text).join('|');

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    m.selected = 'A'; m.confirmOn = true; m.dropped = false;
    forgetServerInfo('');
    h.accounts.forEach(a => { a.signed = true; });
    m.confirm.mockResolvedValue(true);
    m.future.mockResolvedValue({ status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } });
});
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); });

const armAndSend = async () => {
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { await exec().props.onClick(); });
    await act(async () => { await exec().props.onClick(); });
};

it('sends with the account captured before confirmation and shows it in the dialog', async () => {
    await armAndSend();
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ accountLabel: 'BR-99887766A' });
    expect(m.future).toHaveBeenCalledTimes(1);
    expect(m.future.mock.calls[0]![2]).toBe(accounts[0]);
});

it('aborts when the selection changes while the confirmation is open', async () => {
    m.confirm.mockImplementation(async () => { m.selected = 'B'; return true; });
    await armAndSend();
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('確認期間帳戶已變更');
});

it('aborts when the captured account becomes unavailable during confirmation', async () => {
    m.confirm.mockImplementation(async () => { m.dropped = true; return true; });
    await armAndSend();
    expect(m.future).not.toHaveBeenCalled();
});

it('passes the captured account explicitly even without the confirmation dialog', async () => {
    m.confirmOn = false;
    await armAndSend();
    expect(m.future.mock.calls[0]![2]).toBe(accounts[0]);
});

it.each(['symbol', 'unmount'])('aborts a ticket confirmation on %s change', async change => {
    let release!: () => void;
    m.confirm.mockImplementationOnce(() => new Promise<boolean>(r => { release = () => r(true); }));
    const props = { contract, onPlaced: vi.fn() };
    await act(async () => { view = create(createElement(OrderTicket, props)); });
    await act(async () => { await exec().props.onClick(); });
    let pending!: Promise<unknown>;
    await act(async () => { pending = exec().props.onClick(); });
    if (change === 'unmount') await act(async () => view.unmount());
    else await act(async () => { view.update(createElement(OrderTicket, { ...props, contract: { ...contract, code: 'TXF' } })); });
    await act(async () => { release(); await pending; });
    expect(m.future).not.toHaveBeenCalled();
});

it('a selection change while armed disarms the ticket', async () => {
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { await exec().props.onClick(); });
    expect(text(exec())).toContain('確認買進');
    m.selected = 'B';
    await act(async () => { view.update(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    expect(text(exec())).toBe('買進下單');
    await act(async () => { await exec().props.onClick(); });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
});

it('split orders stop after the mode changes to production mid-batch', async () => {
    h.accounts.forEach(a => { a.signed = false; });
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
    m.future.mockImplementationOnce(async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as import('../lib/shioaji').ServerInfo);
        return { status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } };
    });
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    const button = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
    await act(async () => { button('多帳戶分倉').props.onClick(); });
    await act(async () => { await button('分倉買進').props.onClick(); });
    await act(async () => { await button('確認分倉').props.onClick(); });
    expect(m.future).toHaveBeenCalledOnce();
    expect(feedback()).toContain('1/2');
});

it('split orders, automatic split off: one account above the exchange limit stops the whole batch before the confirmation', async () => {
    vi.stubGlobal('localStorage', { getItem: (k: string) => k === 'sj-pro-order-auto-split' ? '0' : null, setItem: () => undefined, removeItem: () => undefined });
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    const button = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
    await act(async () => { button('多帳戶分倉').props.onClick(); });
    await act(async () => { button('固定').props.onClick(); });
    for (const [i, value] of ['500', '3'].entries())
        await act(async () => { view.root.findAll(n => n.type === 'input' && n.props.placeholder === '0')[i]!.props.onChange({ target: { value } }); });
    await act(async () => { await button('分倉買進').props.onClick(); });
    await act(async () => { await button('確認分倉').props.onClick(); });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('499 口');
    vi.unstubAllGlobals();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

it.each(['confirmation', 'first order', 'dispatch', 'unmount', 'switch back'])(
    'stops split orders when the symbol changes during %s', async phase => {
        let release!: () => void;
        const wait = new Promise<void>(r => { release = r; });
        const dispatched = vi.fn();
        const result = { status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } };
        if (phase === 'confirmation') m.confirm.mockImplementationOnce(async () => { await wait; return true; });
        else m.future.mockImplementationOnce(async (_c, _o, _a, opts) => {
            if (phase !== 'dispatch') dispatched();
            await wait;
            if (phase === 'dispatch') { opts.beforeDispatch(); dispatched(); }
            return result;
        });
        const props = { contract, onPlaced: vi.fn() };
        await act(async () => { view = create(createElement(OrderTicket, props)); });
        const button = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
        await act(async () => { button('多帳戶分倉').props.onClick(); });
        await act(async () => { await button('分倉買進').props.onClick(); });
        let pending!: Promise<unknown>;
        await act(async () => { pending = button('確認分倉').props.onClick(); });
        if (phase === 'unmount') await act(async () => view.unmount());
        else {
            await act(async () => { view.update(createElement(OrderTicket, { ...props, contract: { ...contract, code: 'TXF' } })); });
            if (phase === 'switch back') await act(async () => { view.update(createElement(OrderTicket, props)); });
        }
        await act(async () => { release(); await pending; });
        expect(m.future).toHaveBeenCalledTimes(phase === 'confirmation' ? 0 : 1);
        expect(dispatched).toHaveBeenCalledTimes(phase === 'confirmation' || phase === 'dispatch' ? 0 : 1);
    },
);

it('does not send when the server mode changes while the confirmation is open (sim sidecar restarted as production)', async () => {
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as never);
    m.confirm.mockImplementation(async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as never);
        return true;
    });
    await armAndSend();
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('伺服器');
});

it('the environment beside the account follows the server, not the first answer', async () => {
    const mode = (simulation: boolean) => act(async () => { observeServerInfo(beginServerInfoRequest(), { simulation } as import('../lib/shioaji').ServerInfo); });
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    expect(feedback()).toContain('環境未確認');
    await mode(true);
    expect(feedback()).not.toMatch(/環境未確認|正式/);
    await act(async () => { forgetServerInfo(''); });
    expect(feedback()).toContain('環境未確認');
    await mode(false);
    expect(feedback()).toContain('正式');
    expect(feedback()).not.toContain('環境未確認');
});

it('a first click made in simulation is not completed by the next click in production', async () => {
    const mode = (simulation: boolean) => act(async () => { observeServerInfo(beginServerInfoRequest(), { simulation } as import('../lib/shioaji').ServerInfo); });
    await mode(true);
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { await exec().props.onClick(); });
    await mode(false);
    await act(async () => { await exec().props.onClick(); });
    expect(m.future).not.toHaveBeenCalled();
    expect(m.confirm).not.toHaveBeenCalled();
    await act(async () => { await exec().props.onClick(); });
    expect(m.future).toHaveBeenCalledTimes(1);
});

// 按下送出、等 /info 的那一下（確認視窗還沒開）
it.each([true, false])('refuses when the account is switched while the mode is being asked (confirmation %s)', async confirmOn => {
    m.confirmOn = confirmOn;
    vi.mocked(ensureServerMode).mockImplementationOnce(async () => { m.selected = 'B'; });
    await armAndSend();
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('帳戶已變更');
});

it('refuses when the quantity is changed while the mode is being asked', async () => {
    m.confirmOn = false;
    let answered!: () => void;
    vi.mocked(ensureServerMode).mockImplementationOnce(() => new Promise<void>(resolve => { answered = resolve; }));
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { await exec().props.onClick(); });
    let sending!: Promise<void>;
    await act(async () => { sending = exec().props.onClick(); });
    await act(async () => { view.root.findAllByType('input').find(i => i.props.inputMode === 'numeric')!.props.onChange({ target: { value: '3' } }); });
    await act(async () => { answered(); await sending; });
    expect(m.future).not.toHaveBeenCalled();
    expect(feedback()).toContain('委託內容已變更');
});
