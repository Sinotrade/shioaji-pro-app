import '../test/server-mode-confirmed';
// #659 選擇權夜盤鋪單：不用日盤的參考價當基準，也不照日盤漲跌停截斷檔位
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ tick: undefined as unknown, snapshot: undefined as unknown }));
const account = vi.hoisted(() => ({ account_type: 'F', broker_id: 'BR', account_id: 'F', signed: true, person_id: '', username: '' }));
vi.mock('../lib/account-store', () => ({ getAccountState: () => ({ accounts: [account], selectedStock: null, selectedFutures: account, loaded: true }), useAccounts: () => ({}) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: vi.fn(), placeFuturesOrder: vi.fn(), placeStockOrder: vi.fn() }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: true }) }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: vi.fn(), accountConfirmLabel: () => '' }));
vi.mock('../lib/trade', () => ({ notify: vi.fn(), isFuturesContract: () => true }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined, getStreamStatus: () => 'live' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code && m.tick ? { tick: m.tick } : undefined), useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useSnapshotBaseline: (code: string, _s: unknown, _c: unknown, since: number) => {
    const s = m.snapshot as { datetime: string } | undefined;
    return { snapshot: code && s && Date.parse(`${s.datetime}+08:00`) >= since ? s : undefined }; // 真的 hook 見 use-display-book.test.ts
} }));
vi.mock('../lib/utils/ticksize', () => ({ stepPrice: (_c: unknown, p: number, step: number) => p + step, roundToTick: (_c: unknown, p: number) => Math.round(p) }));
import { GridTicket } from './grid-ticket';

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
    m.tick = undefined; m.snapshot = undefined;
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('daytime: the contract reference is the base and its limits end the grid', async () => {
    at('2026-12-22T09:00:00');
    expect(await render()).toContain('預覽：499.00 ~ 498.00（2 檔');
});

it('at night with no trade: nothing to lay, and it says why', async () => {
    at('2026-12-22T15:01:00');
    m.snapshot = { close: 510, datetime: '2026-12-22T13:44:00' };
    m.tick = { close: '510', date: '2026-12-22', time: '13:44:00' };
    const shown = await render();
    expect(shown).not.toContain('預覽');
    expect(shown).toContain('夜盤還沒有成交');
    await unlock();
    expect(lay('等待夜盤成交')!.props.disabled).toBe(true);
});

it('at night: a trade of tonight is the base (stream first, then snapshot), the day limits cut nothing', async () => {
    at('2026-12-23T02:00:00');
    m.snapshot = { close: 300, datetime: '2026-12-22T22:00:00' };
    expect(await render()).toContain('預覽：299.00 ~ 295.00（5 檔');
    m.tick = { close: '320', date: '2026-12-23', time: '01:59:00' };
    await act(async () => { view.update(createElement(GridTicket, { contract: { ...TXO }, trades: [] })); });
    expect(text(view.root)).toContain('預覽：319.00 ~ 315.00（5 檔');
});

it('by day, before the option has values of today: says so, without calling it the night session', async () => {
    at('2026-12-23T09:00:00');
    m.snapshot = { close: 510, datetime: '2026-12-23T03:00:00' }; // 昨晚的成交不算今天的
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
