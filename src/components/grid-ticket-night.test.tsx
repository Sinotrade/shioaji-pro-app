import '../test/server-mode-confirmed';
// #659 選擇權夜盤鋪單：不用日盤的參考價當基準，也不照日盤漲跌停截斷檔位
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';
const m = vi.hoisted(() => ({ tick: undefined as unknown, bidask: undefined as unknown, snapshot: undefined as unknown, place: vi.fn() }));
const account = vi.hoisted(() => ({ account_type: 'F', broker_id: 'BR', account_id: 'F', signed: true, person_id: '', username: '' }));
vi.mock('../lib/account-store', () => ({ getAccountState: () => ({ accounts: [account], selectedStock: null, selectedFutures: account, loaded: true }), useAccounts: () => ({}) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn(), placeFuturesOrder: m.place, placeStockOrder: vi.fn() }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: vi.fn(), accountConfirmLabel: () => '' }));
vi.mock('../lib/trade', () => ({ notify: vi.fn(), isFuturesContract: () => true }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined, getStreamStatus: () => 'live' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code && (m.tick || m.bidask) ? { tick: m.tick, bidask: m.bidask } : undefined), useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useSnapshotBaseline: (code: string) => ({ latest: code ? m.snapshot : undefined }) }));
vi.mock('../lib/utils/ticksize', () => ({ stepPrice: (_c: unknown, p: number, step: number) => p + step, roundToTick: (_c: unknown, p: number) => Math.round(p) }));
import { GridTicket } from './grid-ticket';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';

const TXO = { code: 'TXO28000A7', security_type: 'OPT', exchange: 'TAIFEX', reference: 500, limit_up: 502, limit_down: 498, update_date: '2026-12-22' } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const at = (s: string) => vi.setSystemTime(new Date(`${s}+08:00`));
const render = async (contract = TXO) => { await act(async () => { view = create(createElement(GridTicket, { contract, trades: [] })); }); return text(view.root); };
const unlock = async () => { await act(async () => { view.root.findAllByType('button').find(b => text(b).includes('解鎖鋪單'))!.props.onClick(); }); };
const lay = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label));

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    m.tick = undefined; m.bidask = undefined; m.snapshot = undefined; m.place.mockReset().mockResolvedValue({ order: { id: '1' } });
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('daytime: the contract reference is the base and its limits end the grid', async () => {
    at('2026-12-22T09:00:00');
    expect(await render()).toContain('預覽：499.00 ~ 498.00（2 檔');
});

it('at night with no trade: nothing to lay, and it says why', async () => {
    at('2026-12-22T15:01:00');
    m.snapshot = { close: 510, total_volume: 3, datetime: '2026-12-22T13:44:00' };
    m.tick = { close: '510', date: '2026-12-22', time: '13:44:00' };
    const shown = await render();
    expect(shown).not.toContain('預覽');
    expect(shown).toContain('夜盤還沒有成交');
    await unlock();
    expect(lay('等待夜盤成交')!.props.disabled).toBe(true);
});

it('at night: a trade of tonight is the base (stream first, then snapshot), the day limits cut nothing', async () => {
    at('2026-12-23T02:00:00');
    m.snapshot = { close: 300, total_volume: 3, datetime: '2026-12-22T22:00:00' };
    expect(await render()).toContain('預覽：299.00 ~ 295.00（5 檔');
    m.tick = { close: '320', date: '2026-12-23', time: '01:59:00' };
    await act(async () => { view.update(createElement(GridTicket, { contract: { ...TXO }, trades: [] })); });
    expect(text(view.root)).toContain('預覽：319.00 ~ 315.00（5 檔');
});

it('by day, before the option has values of today: says so, without calling it the night session', async () => {
    at('2026-12-23T09:00:00');
    m.snapshot = { close: 510, total_volume: 3, datetime: '2026-12-22T11:00:00' }; // 昨天日盤的成交不算今天的
    expect(await render()).toContain('還沒有今天的參考價');
    expect(text(view.root)).not.toContain('夜盤');
    expect(lay('等待成交')).toBeDefined();
});

it('turns at 15:00 without a quote', async () => {
    at('2026-12-22T14:59:30');
    expect(await render()).toContain('預覽');
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(text(view.root)).toContain('夜盤還沒有成交');
});

it('futures at night are unchanged', async () => {
    at('2026-12-22T20:00:00');
    expect(await render({ ...TXO, security_type: 'FUT' } as ContractInfo)).toContain('預覽：499.00 ~ 498.00（2 檔');
});

// 2026-12-23 08:24 實際的樣子：參考價 152，昨晚夜盤最後成交 112，委買賣 110／113
const DAY = { ...TXO, code: 'TXO44000A7', reference: 152, limit_up: 4010, limit_down: 0.1, update_date: '2026-12-23' } as unknown as ContractInfo;
const NIGHT_TRADE = { code: 'TXO44000A7', close: 112, change_price: -40, total_volume: 14, datetime: '2026-12-23T04:41:00', buy_price: 110, buy_volume: 3, sell_price: 113, sell_volume: 2 };

it('before the day opens: the grid starts from the last trade of last night, and that is what is sent', async () => {
    at('2026-12-23T08:24:00');
    m.snapshot = NIGHT_TRADE;
    const shown = await render(DAY);
    expect(shown).toContain('預覽：111.00 ~ 107.00（5 檔');
    expect(shown).not.toContain('以參考價計算');
    expect(shown).not.toContain('可能馬上成交');
    await unlock();
    await act(async () => { lay('鋪 5 檔')!.props.onClick(); await vi.advanceTimersByTimeAsync(5_000); });
    expect(m.place.mock.calls.map(x => x[1].price)).toEqual([111, 110, 109, 108, 107]);
});

it('a trial price (試撮) is not a trade', async () => {
    at('2026-12-23T08:40:00');
    m.snapshot = NIGHT_TRADE;
    m.tick = { close: '150', date: '2026-12-23', time: '08:39:00', simtrade: true };
    expect(await render(DAY)).toContain('預覽：111.00 ~ 107.00');
});

it('no trade in this trading day: starts from the reference and says so; prices that would fill are named before unlocking', async () => {
    at('2026-12-23T08:50:00');
    m.snapshot = { ...NIGHT_TRADE, close: 0, change_price: 0, total_volume: 0, datetime: '2026-12-23T08:30:00', buy_price: 0, buy_volume: 0, sell_price: 150, sell_volume: 1 };
    const shown = await render(DAY);
    expect(shown).toContain('預覽：151.00 ~ 147.00（5 檔');
    expect(shown).toContain('今日尚無成交，以參考價計算');
    expect(shown).toContain('目前委賣 150.00：有 2 檔買價不低於它，送出後可能馬上成交');
    expect(shown).toContain('解鎖鋪單');
});

it('while today\'s trade has not been read it does not claim there was none', async () => {
    at('2026-12-23T08:50:00');
    const shown = await render(DAY);
    expect(shown).toContain('還沒有讀到今天的成交，先以參考價計算');
    expect(shown).not.toContain('今日尚無成交');
});

it('a sell grid is compared with the best bid of the live book', async () => {
    at('2026-12-23T09:10:00');
    m.tick = { close: '127', date: '2026-12-23', time: '09:09:00' };
    m.bidask = { code: 'TXO44000A7', date: '2026-12-23', time: '09:09:59', bid_price: ['129'], bid_volume: [1], ask_price: ['131'], ask_volume: [1] };
    expect(await render(DAY)).not.toContain('可能馬上成交');
    await act(async () => { view.root.findAllByType('button').find(b => text(b) === '賣出鋪單')!.props.onClick(); });
    expect(text(view.root)).toContain('目前委買 129.00：有 2 檔賣價不高於它');
});

// 動態跟隨的起點：這個交易日的最後成交，沒有就等；可能馬上成交時等第一筆即時成交，不用參考價
const bidask = (time: string, bid: string, ask: string) => ({ code: DAY.code, date: '2026-12-23', time, bid_price: [bid], bid_volume: [1], ask_price: [ask], ask_volume: [1] });
const tick = (time: string, close: string, total_volume = 15) => ({ code: DAY.code, date: '2026-12-23', time, close, total_volume });
let standing: Trade[] = [];
const grid = () => createElement(GridTicket, { panelId: 'p1', contract: DAY, trades: standing });
const list = () => { standing = m.place.mock.calls.map((x, i) => ({ account, contract: { code: DAY.code }, order: { id: `f${i + 1}`, seqno: `s${i + 1}`, account, action: 'Buy', price: x[1].price, quantity: 1, custom_field: 'sjgrid' }, status: { status: 'Submitted' } })) as unknown as Trade[]; };
const cycles = async (n: number) => { for (let i = 0; i < n; i += 1) { await act(async () => { await vi.advanceTimersByTimeAsync(2_500); }); list(); await act(async () => { view.update(grid()); }); } };
const follow = async () => {
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
    standing = [];
    let n = 0;
    m.place.mockImplementation(async () => ({ order: { id: `f${++n}`, seqno: `s${n}` } }));
    await act(async () => { view = create(grid()); });
    await unlock();
    await act(async () => { lay('動態跟隨現價')!.props.onClick(); });
    await cycles(3);
};
const sent = () => m.place.mock.calls.map(x => x[1].price).sort((a, b) => b - a);
const shownNow = () => text(view.root);

it('follow: starts from the night trade when today\'s book is in line with it', async () => {
    at('2026-12-23T08:45:05');
    m.snapshot = NIGHT_TRADE;
    m.bidask = bidask('08:45:01', '110', '113');
    await follow();
    expect(sent()).toEqual([111, 110, 109, 108, 107]);
});

it('follow: the opening book gapped away from the night trade: waits, and the first live trade lays once', async () => {
    at('2026-12-23T08:45:05');
    m.snapshot = NIGHT_TRADE;
    m.bidask = bidask('08:45:01', '88', '90');
    await follow();
    expect(sent()).toEqual([]);
    expect(shownNow()).toContain('可能馬上成交，等下一筆成交才開始鋪單');
    m.bidask = bidask('08:45:20', '111', '113'); // 報價回來也照樣等成交
    await cycles(2);
    expect(sent()).toEqual([]);
    m.tick = tick('08:46:19', '92');
    m.bidask = bidask('08:46:19', '90', '92');
    await cycles(8);
    expect(sent()).toEqual([91, 90, 89, 88, 87]);
    expect(shownNow()).not.toContain('才開始鋪單');
});

it('follow: a night tick still held by the stream is not a live trade, also when it is delivered again', async () => {
    at('2026-12-23T08:45:05');
    m.tick = tick('04:41:00', '112', 14);
    m.bidask = bidask('08:45:01', '88', '90');
    await follow();
    m.tick = tick('04:41:00', '112', 14); // 重連後再送一次
    await cycles(2);
    expect(sent()).toEqual([]);
});

it('follow: only last night\'s book to compare with: waits', async () => {
    at('2026-12-23T08:45:05');
    m.snapshot = NIGHT_TRADE;
    m.bidask = bidask('04:59:00', '110', '113');
    await follow();
    expect(sent()).toEqual([]);
    expect(shownNow()).toContain('還沒有目前的買賣報價可以比對');
});

it('follow: before the open nothing is sent from the night trade', async () => {
    at('2026-12-23T08:24:00');
    m.snapshot = NIGHT_TRADE;
    m.bidask = bidask('04:59:00', '110', '113');
    await follow();
    expect(sent()).toEqual([]);
    expect(shownNow()).toContain('還沒開盤，跟隨先不鋪單');
});

it('follow: no trade today: never from the reference; the first live trade lays once', async () => {
    at('2026-12-23T08:50:00');
    m.snapshot = { ...NIGHT_TRADE, close: 0, change_price: 0, total_volume: 0, datetime: '2026-12-23T08:30:00', buy_price: 0, sell_price: 0 };
    m.bidask = bidask('08:49:00', '100', '200');
    await follow();
    expect(sent()).toEqual([]);
    expect(shownNow()).toContain('等今日第一筆成交才開始鋪單');
    m.tick = tick('08:52:00', '130', 1);
    await cycles(8);
    expect(sent()).toEqual([129, 128, 127, 126, 125]);
});

it('follow: a reconnect, or a second window of the same panel, lays nothing twice', async () => {
    at('2026-12-23T09:10:00');
    m.tick = tick('09:09:00', '130');
    m.bidask = bidask('09:09:30', '129', '131');
    await follow();
    await cycles(4);
    expect(sent()).toHaveLength(5);
    m.tick = tick('09:09:00', '130'); // 重連後同一筆再送一次
    await cycles(4);
    expect(sent()).toHaveLength(5);
    const first = view;
    await act(async () => { view = create(grid()); });
    await unlock();
    await act(async () => { lay('動態跟隨現價')!.props.onClick(); });
    for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(sent()).toHaveLength(5);
    await act(async () => { first.unmount(); });
});
