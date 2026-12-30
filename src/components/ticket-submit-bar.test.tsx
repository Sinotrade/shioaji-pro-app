// 下單面板最下面固定的一列：送出鈕和結果訊息一起留在底部，按第一下到結果回來之間按鈕不移動，
// 鍵盤移到被它擋住的欄位時捲得出來；括號單狀態卡仍排在後面。
import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';

const m = vi.hoisted(() => {
    const account = { account_type: 'S', broker_id: 'BR', account_id: '99887766A', signed: true, person_id: '', username: '' };
    return { account, accounts: [account] as unknown[], stock: vi.fn() };
});
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: m.accounts, selectedStock: m.account, selectedFutures: null, loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: vi.fn(), accountConfirmLabel: () => '' }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: vi.fn(), placeStockOrder: m.stock }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => createElement('aside', null, '括號單狀態') }));
vi.mock('./conditional-panel', () => ({ ConditionalBracketCards: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: '100' } }), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
import { OrderTicket } from './order-ticket';
import * as ticket from './order-ticket.css';
import { TicketSubmitBar } from './ticket-submit-bar';

const contract = { code: '2330', name: '台積電', security_type: 'STK', exchange: 'TSE', reference: 100, day_trade: 'Yes' } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view: ReactTestRenderer;
const byClass = (name: string) => view.root.find(n => n.type === 'div' && n.props.className === name);
const bar = () => byClass(ticket.submitBar);
const result = () => byClass(ticket.submitResult);
const button = (label: RegExp) => view.root.findAllByType('button').find(b => label.test(text(b)))!;

beforeEach(() => {
    vi.clearAllMocks();
    m.accounts = [m.account];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

describe('台股、期貨下單面板', () => {
    it('送出鈕和失敗訊息在固定的一列，括號單狀態排在這一列後面', async () => {
        m.stock.mockRejectedValue(new Error('可用餘額不足'));
        await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
        expect(text(bar())).toBe('買進下單');
        await act(async () => { await button(/買進下單/).props.onClick(); });
        expect(text(bar())).toMatch(/^確認買進 (2330 )?1張 @ 100\.00$/);
        await act(async () => { await button(/確認買進/).props.onClick(); });
        expect(text(bar())).toBe('買進下單✕ 可用餘額不足');
        const fixed = view.root.findByType(TicketSubmitBar);
        const rows = fixed.parent!.children as ReactTestInstance[];
        expect(rows.slice(rows.indexOf(fixed) + 1).map(text)).toContain('括號單狀態');
    });

    it('多帳戶分倉的送出鈕也在固定的一列', async () => {
        m.accounts = [m.account, { ...m.account, account_id: '11223344B' }];
        await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
        await act(async () => { button(/多帳戶分倉/).props.onClick(); });
        expect(text(bar())).toMatch(/^分倉買進（\d 戶）$/);
        await act(async () => { button(/^分倉買進/).props.onClick(); });
        expect(text(bar())).toMatch(/^確認分倉買進/);
    });
});

describe('TicketSubmitBar', () => {
    const node = (offsetHeight: number) => ({ offsetHeight, parentElement: { style: { setProperty: vi.fn() } } });

    it('按第一下會清掉上一則訊息：下一則出現之前留著原本的高度，按鈕和欄位不會移動', async () => {
        const mounted = (message: string | null) => createElement(TicketSubmitBar, { message, children: createElement('button', null, '送出') });
        await act(async () => { view = create(mounted('三行的失敗訊息'), { createNodeMock: () => node(51) }); });
        expect(result().props.style).toBeUndefined();
        await act(async () => { bar().props.onClick(); view.update(mounted(null)); });
        expect(result().props.style).toEqual({ minHeight: 51 });
        await act(async () => { view.update(mounted('新的結果')); });
        expect(result().props.style).toBeUndefined();
        await act(async () => { view.update(mounted(null)); });
        expect(result().props.style).toEqual({ minHeight: undefined });
    });

    it('把這一列目前的高度交給樣式，用來避免欄位停在它後面', async () => {
        let resized = () => {};
        const disconnect = vi.fn();
        vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect = disconnect; });
        const nodes = { bar: node(77), result: node(17) };
        await act(async () => {
            view = create(createElement(TicketSubmitBar, { message: null, children: createElement('button', null, '送出') }),
                { createNodeMock: e => (e.props as { className: string }).className === ticket.submitBar ? nodes.bar : nodes.result });
        });
        resized();
        expect(nodes.bar.parentElement.style.setProperty).toHaveBeenLastCalledWith('--submit-bar-height', '77px');
        nodes.bar.offsetHeight = 128;
        resized();
        expect(nodes.bar.parentElement.style.setProperty).toHaveBeenLastCalledWith('--submit-bar-height', '128px');
        await act(async () => view.unmount());
        expect(disconnect).toHaveBeenCalledOnce();
    });
});
