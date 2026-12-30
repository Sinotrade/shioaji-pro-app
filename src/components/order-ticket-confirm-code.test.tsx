// 下單面板的確認鈕寫出商品代碼：換商品時整股數量會留著，按第二下之前要看得到是哪一檔（UX-TRADE-6）
import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';

const m = vi.hoisted(() => {
    const account = (type: string, id: string) => ({ account_type: type, broker_id: 'BR', account_id: id, signed: true, person_id: '', username: '' });
    return {
        accounts: [account('S', 'DEMOS1'), account('S', 'DEMOS2'), account('F', 'DEMOF1'), account('F', 'DEMOF2')],
        close: { 3661: '3205', TXFR1: '45892', TXO45200A7: '123.5' } as Record<string, string>,
    };
});
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: m.accounts, selectedStock: m.accounts[0], selectedFutures: m.accounts[2], loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: vi.fn(), accountConfirmLabel: () => '' }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: vi.fn(), placeStockOrder: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code ? { tick: { close: m.close[code] } } : undefined), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
import { OrderTicket } from './order-ticket';

const stock = { code: '3661', name: '世芯-KY', security_type: 'STK', exchange: 'TSE', reference: 3205, day_trade: 'Yes' } as unknown as ContractInfo;
const future = { ...stock, code: 'TXFR1', name: '臺股期貨近月', security_type: 'FUT', exchange: 'TAIFEX' } as unknown as ContractInfo;
const option = { ...future, code: 'TXO45200A7', name: '臺指選擇權', security_type: 'OPT' } as unknown as ContractInfo;

let view!: ReactTestRenderer;
const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
const button = (label: RegExp) => view.root.findAllByType('button').find(b => label.test(text(b)))!;
const press = async (label: RegExp) => { await act(async () => { await button(label).props.onClick(); }); };
const show = async (contract: ContractInfo, scrollIntoView = vi.fn()) => {
    await act(async () => {
        view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() }), { createNodeMock: e => (e.type === 'span' ? { parentElement: { scrollIntoView } } : null) });
    });
};
const setQty = async (value: string) => {
    const input = view.root.findAll(n => n.type === 'input' && String(n.props['aria-label'] ?? '').startsWith('數量'))[0]!;
    await act(async () => { input.props.onChange({ target: { value } }); });
};

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it.each([
    ['整股', stock, '5', [], '確認買進 3661 5張 @ 3,205'],
    ['賣出', stock, '5', [/^賣出 Sell$/], '確認賣出 3661 5張 @ 3,205'],
    ['盤中零股', stock, '350', [/^盤中零股$/], '確認買進 3661 350股 @ 3,205'],
    ['期貨', future, '2', [], '確認買進 TXFR1 2口 @ 45,892'],
    ['期貨市價', future, '2', [/^MKT$/], '確認買進 TXFR1 2口 @ MKT'],
    ['選擇權', option, '2', [], '確認買進 TXO45200A7 2口 @ 123.50'],
])('%s：確認鈕寫出代碼、數量與價格', async (_name, contract, qty, options, label) => {
    await show(contract);
    for (const option of options) await press(option);
    await setQty(qty);
    await press(/^(買進|賣出)下單$/);
    expect(text(button(/^確認/))).toBe(label);
});

it('分倉的確認鈕也寫出代碼', async () => {
    await show(future);
    await setQty('2');
    await press(/^多帳戶分倉$/);
    await press(/^分倉買進/);
    expect(text(button(/^確認分倉/))).toBe('確認分倉買進 TXFR1 2口／2 戶');
});

it('窄面板排成兩行會長高：按第一下就把整顆鈕捲到看得到，還沒按不捲', async () => {
    const scrollIntoView = vi.fn();
    await show(stock, scrollIntoView);
    expect(scrollIntoView).not.toHaveBeenCalled();
    await press(/^買進下單$/);
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
});
