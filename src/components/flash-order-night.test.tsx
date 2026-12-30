// #659 選擇權夜盤：價格梯不停在日盤漲跌停；漲跌停一變，已啟用的閃電要重新啟用，點擊不會送到移動後的價位
import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ place: vi.fn(), quote: undefined as unknown, latest: undefined as unknown }));
const accounts: Account[] = [{ account_type: 'F', broker_id: 'BR', account_id: 'F1', signed: true, person_id: '', username: '' }];
vi.mock('../lib/account-store', () => ({ ensureAccounts: () => undefined, useAccounts: () => ({ loaded: true, accounts, selectedStock: null, selectedFutures: accounts[0] }) }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: () => undefined, useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: m.quote, snapshot: m.latest ? undefined : { close: 502 }, latest: m.latest, book: undefined }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: vi.fn(), placeQuickOrder: m.place, placeStockExitByShares: vi.fn() }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined }));
vi.mock('../lib/tick-bands', () => ({ useTickBandsVersion: () => 0 }));
vi.mock('../lib/utils/ticksize', () => ({ roundToTick: (_c: unknown, p: number) => p, stepPrice: (_c: unknown, p: number, step: number) => p + step }));
import { FlashOrder } from './flash-order';

const TXO = { code: 'TXO28000A7', security_type: 'OPT', exchange: 'TAIFEX', reference: 500, limit_up: 503, limit_down: 1, update_date: '2026-12-22' } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const at = (s: string) => vi.setSystemTime(new Date(`${s}+08:00`));
const buys = () => view.root.findAll(x => x.type === 'div' && x.props['data-side'] === 'buy' && typeof x.props.onClick === 'function');
const armed = () => !String(buys()[0]!.props.title).includes('先啟用閃電下單');
const prices = () => buys().map(x => Number(/限價買 ([\d.,]+)/.exec(String(x.props.title))?.[1]));
const el = (contract: ContractInfo) => createElement(FlashOrder, { contract, trades: [], positions: [] } as never);
const arm = async () => {
    const b = view.root.findAllByType('button').find(x => /啟用/.test(text(x)))!;
    await act(async () => { b.props.onClick(); });
};

beforeEach(() => {
    vi.useFakeTimers();
    m.quote = undefined; m.latest = undefined;
    m.place.mockReset().mockResolvedValue({ order: { id: '1' } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('stops at the day limit by day, not at night', async () => {
    at('2026-12-22T14:00:00');
    await act(async () => { view = create(el(TXO)); });
    await arm();
    expect(armed()).toBe(true);
    expect(Math.max(...prices())).toBe(503);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_601_000); }); // 15:00 過了，沒有任何報價
    expect(armed()).toBe(false); // 價位列移動了：要重新啟用
    await arm();
    expect(Math.max(...prices())).toBeGreaterThan(503);
});

it('a changed limit locks an armed ladder at once: the click that follows sends nothing', async () => {
    at('2026-12-22T10:00:00');
    const fut = { ...TXO, security_type: 'FUT' } as ContractInfo;
    await act(async () => { view = create(el(fut)); });
    await arm();
    expect(armed()).toBe(true);
    await act(async () => { view.update(el({ ...fut })); }); // 同樣的值重新讀到：不必重新啟用
    expect(armed()).toBe(true);
    await act(async () => { view.update(el({ ...fut, reference: 520, limit_up: 560, limit_down: 480 } as ContractInfo)); });
    expect(armed()).toBe(false);
    await act(async () => { buys()[0]!.props.onClick({ altKey: false }); });
    expect(m.place).not.toHaveBeenCalled();
    await act(async () => { view.update(el(fut)); }); // 換回來也不會自己恢復
    expect(armed()).toBe(false);
});

it('from the day open to the first day trade the ladder centres on the trade of last night, not the reference (#712)', async () => {
    at('2026-12-23T08:45:08');
    const c = { ...TXO, code: 'TXO44000A7', reference: 152, limit_up: 4010, limit_down: 1, update_date: '2026-12-23' } as unknown as ContractInfo;
    m.latest = { code: c.code, close: 112, change_price: -40, total_volume: 14, datetime: '2026-12-23T04:41:00' };
    m.quote = { bidask: { code: c.code, date: '2026-12-23', time: '08:45:01', bid_price: ['110'], bid_volume: [1], ask_price: ['113'], ask_volume: [1] } };
    await act(async () => { view = create(el(c)); });
    await arm();
    expect(prices()).toContain(112);
    expect(prices()).not.toContain(152);
});
