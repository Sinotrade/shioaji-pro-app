// 金鑰沒有交易權限（HTTP 403）：下單面板與分倉的面板回饋要說原因與處理方式（同 orderErrorNotice），
// 不顯示原始的「403 Forbidden」；其他拒單與 App／sidecar 自己的 403 照原文。
import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ confirm: vi.fn(), future: vi.fn(), stock: vi.fn() }));
const h = vi.hoisted(() => ({
    accounts: ['A', 'B'].map(id => ({ account_type: 'F', broker_id: 'BR', account_id: `99887766${id}`, signed: true, person_id: '', username: '' })),
}));
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: h.accounts, selectedStock: null, selectedFutures: h.accounts[0], loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: { broker_id: string; account_id: string }) => `${a.broker_id}-${a.account_id}` }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: m.future, placeStockOrder: m.stock }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: '100' } }), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
vi.mock('../lib/allocation', () => ({ allocateByRatio: (t: number, w: number[]) => w.map(() => t), loadAllocPresets: () => [], saveAllocPreset: () => [], deleteAllocPreset: () => [] }));
import { OrderTicket } from './order-ticket';
import { forgetServerInfo } from '../lib/server-info-store';

const contract = { code: 'TMF', name: 'TMF', security_type: 'FUT', exchange: 'TAIFEX', reference: 100 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const button = (re: RegExp) => view.root.findAllByType('button').find(b => re.test(text(b)))!;
const feedback = () => view.root.findAll(n => n.type === 'span').map(text).join('|');
const rejectWith = (message: string, status: number) => Object.assign(new Error(message), { status });

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    forgetServerInfo('');
    m.confirm.mockResolvedValue(true);
});
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); });

const send = async () => {
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    await act(async () => { await button(/買進下單|確認買進/).props.onClick(); });
    await act(async () => { await button(/買進下單|確認買進/).props.onClick(); });
};

it('下單被 403 擋下：面板說明沒有交易權限與處理方式，不顯示 403 Forbidden', async () => {
    m.future.mockRejectedValue(rejectWith('403 Forbidden', 403));
    await send();
    expect(m.future).toHaveBeenCalledOnce();
    const f = feedback();
    expect(f).toContain('✕ 下單失敗：此金鑰沒有交易權限');
    expect(f).toContain('請至永豐「API 管理頁」為這把金鑰勾選「交易」權限');
    expect(f).not.toContain('Forbidden');
});

it.each([
    ['券商拒單', rejectWith('400 價格超過漲跌停', 400), '✕ 400 價格超過漲跌停'],
    ['sidecar 跨站防護的 403', rejectWith('403 Forbidden: Host is not a loopback address', 403), '✕ 403 Forbidden: Host is not a loopback address'],
])('%s照原文顯示', async (_name, error, shown) => {
    m.future.mockRejectedValue(error);
    await send();
    expect(feedback()).toContain(shown);
    expect(feedback()).not.toContain('此金鑰沒有交易權限');
});

it('分倉被 403 擋下：每戶標明沒有交易權限，處理方式只附一次', async () => {
    m.future.mockRejectedValue(rejectWith('403 Forbidden', 403));
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    const by = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
    await act(async () => { by('多帳戶分倉').props.onClick(); });
    await act(async () => { await by('分倉買進').props.onClick(); });
    await act(async () => { await by('確認分倉').props.onClick(); });
    expect(m.future).toHaveBeenCalledTimes(2);
    const f = feedback();
    expect(f).toContain('成功 0/2 戶');
    expect(f.match(/: 此金鑰沒有交易權限/g)).toHaveLength(2);
    expect(f.match(/API 管理頁/g)).toHaveLength(1);
    expect(f).not.toContain('Forbidden');
});
