// 自動拆單在閃電下單：總口數一次交給送單流程，結果不完整要說清楚；開關那一行一直占位。沒有送出委託。
import '../test/server-mode-confirmed';
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashStopProtections: async () => ({ stopped: 0, blocked: [], failed: [], restore: [] }) }));
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
const mocks = vi.hoisted(() => ({ place: vi.fn(), notify: vi.fn(), triggers: [] as unknown[], store: new Map<string, string>() }));
const accounts: Account[] = [{ account_type: 'F', broker_id: 'BR', account_id: 'F5678', signed: true, person_id: '', username: '' }];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: null, selectedFutures: accounts[0] }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: () => undefined, useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: { tick: { close: '100', volume: 1 } }, snapshot: { close: 100 }, book: undefined }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: mocks.notify, placeQuickOrder: mocks.place, placeStockExitByShares: vi.fn() }));
vi.mock('../lib/trigger-engine', () => ({ getTriggers: () => mocks.triggers }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0 }));
vi.mock('../lib/contracts-cache', async original => ({ ...await original<object>(), getCachedContract: () => fut }));
vi.mock('../lib/utils/ticksize', () => ({ roundToTick: (_c: unknown, p: number) => p, stepPrice: (_c: unknown, p: number, step: number) => p + step }));
import { FlashOrder } from './flash-order';
import { setAutoSplit } from '../lib/order-split';

const fut = { code: 'TXFR1', name: '臺股期貨', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I', reference: 100 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
const plain = (s: string) => s.replace(/[\u2060-\u2064]/g, '');
let r!: ReactTestRenderer;
const button = (label: string) => r.root.findAllByType('button').find(b => text(b) === label)!;
const row = () => r.root.findAll(n => n.props['data-testid'] === 'order-split-row');
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); }); };
const said = () => plain(mocks.notify.mock.calls.map(([n]) => `${n.title} ${n.body}`).join('\n'));
const outcome = (o: object) => ({ order: { id: 'a' }, status: { status: 'PendingSubmit' }, split: { trades: [], parts: 3, total: 12, sent: 12, unknown: 0, unsent: 0, ...o } });
async function market(qty: number, orderOpts?: object) {
    await act(async () => { r = create(createElement(FlashOrder, { contract: fut, trades: [], positions: [], orderOpts } as never)); });
    await act(async () => { button('啟用閃電下單').props.onClick(); });
    await act(async () => { r.root.findAll(n => n.type === 'input' && n.props.inputMode === 'numeric')[0]!.props.onChange({ target: { value: String(qty) } }); });
    await act(async () => { r.root.findAllByType('button').find(b => /市價買$/.test(text(b)))!.props.onClick(); });
    await flush();
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T21:00:00+08:00') });
    vi.clearAllMocks();
    mocks.store.clear();
    mocks.triggers = [];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: (k: string) => mocks.store.get(k) ?? null, setItem: (k: string, v: string) => void mocks.store.set(k, v), removeItem: (k: string) => void mocks.store.delete(k) });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    setAutoSplit(true);
});
afterEach(async () => { await act(async () => r.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('總口數與價別照原樣交出去，允許拆單；全部送出就說拆成幾筆', async () => {
    mocks.place.mockResolvedValue(outcome({}));
    await market(12);
    expect(mocks.place.mock.calls[0]!.slice(1, 4)).toEqual(['Buy', null, 12]);
    expect(mocks.place.mock.calls[0]![4]).toMatchObject({ futuresPriceType: 'MKT', split: { quiet: true } });
    expect(plain(text(row()[0]!))).toContain('市價拆 3 筆：5 口、5 口、2 口');
    expect(said()).toContain('拆成 3 筆，都已送出');
});

it('中途停下：說已送、沒有送出的口數，不說已送出', async () => {
    mocks.place.mockResolvedValue(outcome({ sent: 5, unsent: 7, stopped: '保證金不足' }));
    await market(12);
    expect(said()).toMatch(/閃電下單只送出部分.*已送出 5 口、7 口沒有送出/);
    expect(said()).not.toContain('買進已送出');
});

it('關掉開關：存起來，並說有幾張停損停利受影響', async () => {
    mocks.triggers = [{ id: 't', code: 'TXFR1', kind: 'stop', quantity: 6, account: accounts[0] }, { id: 'u', code: 'TXFR1', kind: 'stop', quantity: 2, account: accounts[0] }];
    mocks.place.mockResolvedValue(outcome({}));
    await market(1);
    const sw = r.root.findAll(n => n.props.label === '自動拆單' && typeof n.props.onChange === 'function')[0]!;
    await act(async () => { sw.props.onChange(false); });
    expect(mocks.store.get('sj-pro-order-auto-split')).toBe('0');
    await vi.waitFor(() => expect(said()).toContain('有 1 張停損停利'));
    expect(row()).toHaveLength(1); // 這一行一直都在，按鈕不會移位
});

it('範圍市價照它自己的上限（100 口），不是市價的上限', async () => {
    mocks.place.mockResolvedValue(outcome({}));
    await market(150, { orderType: 'ROD', octype: 'Auto', futuresPriceType: 'MKP' });
    expect(mocks.place.mock.calls[0]![4]).toMatchObject({ futuresPriceType: 'MKP' });
    expect(plain(text(row()[0]!))).toContain('範圍市價拆 2 筆：100 口、');
});

it('沒有開下單確認：持有的口數平倉要拆單時，先寫在按鈕上方', async () => {
    const held = [{ code: 'TXFR1', account: accounts[0], id: 1, direction: 'Buy', quantity: 8, price: 100, last_price: 100, pnl: 0 }];
    await act(async () => { r = create(createElement(FlashOrder, { contract: { ...fut, target_code: 'TXFA7' }, trades: [], positions: held } as never)); });
    await flush();
    expect(plain(text(row()[0]!))).toContain('平倉市價拆 2 筆：5 口、3 口，成交價可能不同');
});

it('上一次拆單中途停止：紀錄之外，下一筆與平倉的各筆都還在', async () => {
    mocks.store.set('sj-pro-order-splits', JSON.stringify([{ id: 's', env: '', account: accounts[0], code: 'TXFA7', action: 'Buy', total: 12, sent: 5, unknown: 0, orderIds: ['a'], state: 'stopped', at: Date.now() }]));
    const held = [{ code: 'TXFR1', account: accounts[0], id: 1, direction: 'Buy', quantity: 8, price: 100, last_price: 100, pnl: 0 }];
    await act(async () => { r = create(createElement(FlashOrder, { contract: { ...fut, target_code: 'TXFA7' }, trades: [], positions: held } as never)); });
    await act(async () => { r.root.findAll(n => n.type === 'input' && n.props.inputMode === 'numeric')[0]!.props.onChange({ target: { value: '7' } }); });
    const said = plain(text(row()[0]!));
    expect(said).toContain('上次只送 5／12 口，不會補送');
    expect(said).toContain('市價拆 2 筆：5 口、2 口');
    expect(said).toContain('平倉市價拆 2 筆：5 口、3 口');
});

it('口數超過限價上限：點價送的限價另外寫；送出時帶著畫面寫的各筆', async () => {
    mocks.place.mockResolvedValue(outcome({}));
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00'));
    await market(120);
    expect(plain(text(row()[0]!))).toContain('市價拆 12 筆');
    expect(plain(text(row()[0]!))).toContain('點價：限價拆 2 筆：100 口、20 口');
    expect(mocks.place.mock.calls[0]![4].split.parts).toEqual(Array(12).fill(10));
    await act(async () => { r.root.findAll(n => n.type === 'div' && n.props['data-side'] === 'buy')[0]!.props.onClick({}); });
    await flush();
    expect(mocks.place.mock.calls[1]![4].split.parts).toEqual([100, 20]);
});

it('到了開始收單的時間就重算，不等下一個 5 秒', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-22T08:29:58+08:00') });
    await act(async () => { r = create(createElement(FlashOrder, { contract: fut, trades: [], positions: [] } as never)); });
    await act(async () => { r.root.findAll(n => n.type === 'input' && n.props.inputMode === 'numeric')[0]!.props.onChange({ target: { value: '25' } }); });
    expect(plain(text(row()[0]!))).toContain('預約單請分幾張送');
    await act(async () => { vi.advanceTimersByTime(2_000); });
    expect(plain(text(row()[0]!))).toContain('市價拆 3 筆：10 口、10 口、5 口');
});
