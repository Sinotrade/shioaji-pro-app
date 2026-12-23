import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 盤中零股 08:30～09:00 每 5 秒試撮：試撮不是成交，不當成交價、單量、置中或觸價參考，只標「試撮」
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashStopProtections: async () => ({ stopped: 0, blocked: [], failed: [], restore: [] }) }));
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ odd: undefined as unknown, protectPrice: undefined as unknown }));
const accounts: Account[] = [{ account_type: 'S', broker_id: 'BR', account_id: 'A', signed: true, person_id: '', username: '' }];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: accounts[0], selectedFutures: undefined }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: (code: string | null, o?: { oddLot?: boolean }) => (code && o?.oddLot ? m.odd : undefined), useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: undefined, snapshot: { close: 100 }, book: undefined }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: vi.fn(), placeQuickOrder: vi.fn(), placeStockExitByShares: vi.fn() }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0 }));
vi.mock('../lib/utils/ticksize', () => ({ roundToTick: (_c: unknown, p: number) => p, stepPrice: (_c: unknown, p: number, step: number) => p + step }));
// 停損停利列收到的參考價＝觸價參考價（沒有成交時退回交易所參考價）
vi.mock('./flash-protect', async load => ({
    ...(await load<typeof import('./flash-protect')>()),
    FlashProtectStrip: (p: { quote: { price: unknown } }) => { m.protectPrice = p.quote.price; return null; },
}));
import { FlashOrder } from './flash-order';

const contract = { code: '2330', security_type: 'STK', reference: 101, limit_up: 140, limit_down: 60 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const tick = (close: number, time: string, simtrade: boolean) => ({ code: '2330', date: '2026/12/22', time, close: String(close), volume: 77, simtrade, intraday_odd: true });
const book = (time: string, simtrade: boolean) => ({ code: '2330', date: '2026/12/22', time, bid_price: ['120'], bid_volume: [333], ask_price: ['121'], ask_volume: [444], simtrade, intraday_odd: true });
let view!: ReactTestRenderer;
const notices = () => text(view.root.findAll(n => n.props['data-testid'] === 'flash-notices')[0]!);
const banner = () => text(view.root.findAll(n => n.type === 'div' && String(n.props.title ?? '').startsWith('盤中零股與整股分開撮合'))[0]!);
const renderOdd = async () => {
    await act(async () => { view = create(createElement(FlashOrder, { contract, trades: [], positions: [] })); });
    await act(async () => { view.root.findAll(n => n.type === 'button' && n.props['aria-label'] === '閃電下單設定')[0]!.props.onClick(); });
    const pop = view.root.findAll(n => n.props.role === 'dialog')[0]!;
    await act(async () => { pop.findAll(n => n.type === 'button' && text(n) === '盤中零股（股）')[0]!.props.onClick(); });
    await act(async () => { pop.findAll(n => n.type === 'button' && text(n) === '完成')[0]!.props.onClick(); });
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T13:29:00+08:00')); // 行情那天
    m.odd = undefined; m.protectPrice = undefined;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('開盤前的試撮：不當成交價、不置中、不當觸價參考，沒有「最近撮合」，標「試撮」', async () => {
    m.odd = { tick: tick(120, '08:45:05.000000', true), bidask: book('08:45:05.000000', true), lastDir: 0, seq: 2, flashSeq: 0 };
    await renderOdd();
    expect(m.protectPrice).toBe(101); // 交易所參考價，不是試撮價 120
    expect(text(view.root)).not.toContain('最近撮合');
    expect(banner()).toContain('試撮 120');
    expect(banner()).toContain('08:45:05');
    expect(notices()).toContain('試撮');
    expect(text(view.root)).not.toContain('現價 120');
    // 梯子以整股價 100 置中（預設 21 列：看不到 120）
    // 啟用後點價格子才有「限價買 <價>」提示
    await act(async () => { view.root.findAll(n => n.type === 'button' && text(n).includes('啟用閃電下單'))[0]!.props.onClick(); });
    const prices = view.root.findAll(n => n.type === 'div' && String(n.props.title ?? '').startsWith('限價買 ')).map(n => Number(String(n.props.title).slice(4).replace(/,/g, '')));
    expect(prices).toContain(100);
    expect(prices).not.toContain(120);
});

it('收盤前的試撮：保留當天最後一筆零股成交', async () => {
    m.odd = { tick: tick(120, '13:25:05.000000', true), lastTrade: tick(103, '13:24:55.000000', false), bidask: book('13:25:05.000000', true), lastDir: 0, seq: 9, flashSeq: 3 };
    await renderOdd();
    expect(m.protectPrice).toBe(103);
    expect(banner()).toContain('試撮 120');
});

it('真正的成交照舊，不標試撮；開盤後五檔已不是試撮時，舊的試撮價也不再顯示', async () => {
    m.odd = { tick: tick(102, '09:10:05.000000', false), bidask: book('09:10:05.000000', false), lastDir: 0, seq: 2, flashSeq: 1 };
    await renderOdd();
    expect(m.protectPrice).toBe(102);
    expect(banner()).toContain('最近撮合 09:10:05');
    expect(text(view.root)).not.toContain('試撮');
    await act(async () => view.unmount());
    m.odd = { tick: tick(120, '08:59:55.000000', true), bidask: book('09:00:05.000000', false), lastDir: 0, seq: 3, flashSeq: 0 };
    await renderOdd();
    expect(m.protectPrice).toBe(101);
    expect(text(view.root)).not.toContain('試撮');
});
