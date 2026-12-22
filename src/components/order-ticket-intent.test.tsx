// 別的面板「帶進下單匣」（零股排行的「下單」）：下單匣換到那一檔時切盤中零股、帶價格與方向，只帶不送
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ confirm: vi.fn(), stock: vi.fn(), risk: vi.fn(), validate: vi.fn(), odd: undefined as unknown }));
const h = vi.hoisted(() => {
    const account = { account_type: 'S', broker_id: 'BR', account_id: '99887766A', signed: true, person_id: '', username: '' };
    return { account, second: { ...account, account_id: '11223344B' }, accounts: [account] as unknown[] };
});
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: h.accounts, selectedStock: h.account, selectedFutures: null, loaded: true });
    return { useAccounts: state, getAccountState: state, subscribeAccounts: () => () => undefined, selectAccount: vi.fn() };
});
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: m.risk, getRiskSettings: () => ({ confirmManualOrders: true }) }));
vi.mock('../lib/shioaji', () => ({ isUsContract: (c: { region?: string } | null | undefined) => c?.region === 'US', fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: vi.fn(), placeStockOrder: m.stock }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: (...a: unknown[]) => m.validate(...a) }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null, o?: { oddLot?: boolean }) => (o?.oddLot ? (code ? m.odd : undefined) : { tick: { close: '105' } }), useTradingLive: () => true }));
vi.mock('../lib/utils/ticksize', () => ({ roundToTick: (_c: unknown, p: number) => Math.round(p), stepPrice: (_c: unknown, p: number, s: number) => p + s }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
vi.mock('../lib/allocation', () => ({ allocateByRatio: (t: number, w: number[]) => w.map(() => t), loadAllocPresets: () => [], saveAllocPreset: () => [], deleteAllocPreset: () => [] }));
import { OrderTicket } from './order-ticket';
import { __resetTicketIntent, sendToTicket, TICKET_INTENT_TTL_MS } from '../lib/ticket-intent';

const contract = { code: '2330', name: '台積電', security_type: 'STK', exchange: 'TSE', reference: 100, day_trade: 'Yes' } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const btn = (label: string) => view.root.findAllByType('button').find(b => text(b) === label)!;
const exec = () => view.root.findAllByType('button').find(b => /(買進|賣出)下單|確認(買進|賣出)/.test(text(b)))!;
const qtyInput = () => view.root.findAll(n => n.type === 'input' && String(n.props['aria-label'] ?? '').startsWith('數量'))[0]!;

beforeEach(() => {
    vi.clearAllMocks();
    h.accounts = [h.account];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    m.confirm.mockResolvedValue(true);
    m.risk.mockReturnValue(null);
    m.validate.mockReturnValue(null);
    m.odd = undefined;
    __resetTicketIntent();
    m.stock.mockResolvedValue({ status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } });
});
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); });

const priceInput = () => view.root.findAll(n => n.type === 'input' && n.props.className !== undefined && (n.props.value === '' || /^[0-9.]+$/.test(String(n.props.value))) && n.props.disabled === false)[0]!;

const other = { code: '2317', name: '鴻海', security_type: 'STK', exchange: 'TSE', reference: 100, day_trade: 'Yes' } as unknown as ContractInfo;
const unit = () => qtyInput().props['aria-label'];

it('同一檔：切到盤中零股、價格帶進來（不被即時價蓋掉）、數量歸 1，沒有送單', async () => {
    await act(async () => { view = create(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    expect(unit()).toBe('數量（張）');
    await act(async () => { qtyInput().props.onChange({ target: { value: '3' } }); });
    await act(async () => { sendToTicket({ code: '2330', lot: 'IntradayOdd', action: 'Buy', price: 98 }); });
    expect(unit()).toBe('數量（股）');
    expect(qtyInput().props.value).toBe(1);
    expect(priceInput().props.value).toBe('98');
    expect(m.stock).not.toHaveBeenCalled();
});

it('先帶再換檔（主畫面換商品後下單匣才跟過來）：換到那一檔時套用；別檔的不套用', async () => {
    await act(async () => { view = create(createElement(OrderTicket, { contract: other, onPlaced: vi.fn() })); });
    await act(async () => { sendToTicket({ code: '2330', lot: 'IntradayOdd', action: 'Buy', price: 98 }); });
    expect(unit()).toBe('數量（張）'); // 鴻海不受影響
    expect(priceInput().props.value).toBe('105');
    await act(async () => { view.update(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    expect(unit()).toBe('數量（股）');
    expect(priceInput().props.value).toBe('98');
});

it('過期的不套用：很久以前按的，之後自己切到同一檔時不會被舊價格蓋掉', async () => {
    await act(async () => { view = create(createElement(OrderTicket, { contract: other, onPlaced: vi.fn() })); });
    await act(async () => { sendToTicket({ code: '2330', lot: 'IntradayOdd', price: 98 }, Date.now() - TICKET_INTENT_TTL_MS - 1000); });
    await act(async () => { view.update(createElement(OrderTicket, { contract, onPlaced: vi.fn() })); });
    expect(unit()).toBe('數量（張）');
    expect(priceInput().props.value).not.toBe('98');
});
