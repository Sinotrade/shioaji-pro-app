// #263 持倉面板：融資／融券列的「平」帶該列的信用條件；批次與反手照舊擋下
import '../test/mock-order-reconciliation';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { AccountedPosition } from '../lib/types/portfolio';
const m = vi.hoisted(() => ({ place: vi.fn(), stock: vi.fn(), notify: vi.fn(), plan: null as { lots: number; today: number; unsure: number; odd: number } | null }));
vi.mock('../lib/trade', () => ({ placeQuickOrder: m.place, placeStockExitByShares: m.stock, notify: m.notify }));
vi.mock('../hooks/use-stream', () => ({ useTradingLive: () => true }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async (code: string) => ({ code, name: code, security_type: 'STK' }) }));
vi.mock('./bottom-dock-shared', async o => ({ ...await o<object>(), useMeasuredWidth: () => ({ ref: { current: null }, width: 1400 }) }));
import { PositionsPane } from './bottom-dock-positions';
import { ArmLockButton, ConfirmButton } from './bottom-dock-shared';
import { plainText } from '../lib/privacy';
const S = { account_type: 'S', broker_id: 'BR', account_id: 'OWNER', signed: true, person_id: '', username: '' };
const row = (cond: string | undefined, direction: 'Buy' | 'Sell', quantity = 2000) => ({ account: S, code: '2330', id: 1, direction, quantity, price: 100, last_price: 100, pnl: 0, yd_quantity: 0, cond }) as AccountedPosition;
let view: ReactTestRenderer | undefined;
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); });
async function mount(...positions: AccountedPosition[]) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    m.stock.mockImplementation(async (_c, _a, shares: number, _acc, o) => { o.onCreditPlan?.(m.plan ?? { lots: Math.floor(shares / 1000), today: 0, unsure: 0, odd: shares % 1000 }); return []; });
    await act(async () => { view = create(createElement(PositionsPane, { positions, initialStatus: 'ready', mode: 'merged', market: 'all', scopeKey: '', fallback: { stock: null, futures: null }, onChanged: vi.fn(), onSelectCode: vi.fn() })); });
    await act(async () => { view!.root.findAllByType(ArmLockButton)[0]!.props.onToggle(); });
}
const button = (label: string) => view!.root.findAllByType('button').find(b => b.children.filter(c => typeof c === 'string').join('').trim() === label)!;
const click = async (label: string) => { await act(async () => { await button(label).props.onClick({ stopPropagation: vi.fn() }); }); };
const last = () => { const n = m.notify.mock.calls.at(-1)![0] as { kind: string; title: string; body: string }; return { ...n, body: plainText(n.body) }; };

it.each([['MarginTrading', 'Buy', 'Sell', '融資賣出'], ['ShortSelling', 'Sell', 'Buy', '融券回補']] as const)('%s row: 平 closes with its own condition', async (cond, direction, action, name) => {
    await mount(row(cond, direction));
    expect(button('平').props.title).toContain(name);
    expect(JSON.stringify(view!.toJSON())).toContain(name.slice(0, 2));
    await click('平');
    expect(m.stock.mock.calls[0]!.slice(1)).toEqual([action, 2000, S, { beforeSend: expect.any(Function), voiceLabel: '平倉', creditCond: cond, onCreditPlan: expect.any(Function) }]);
    expect(last()).toMatchObject({ kind: 'ok', body: expect.stringContaining(name) });
});
it('says when the part under one lot was not sent', async () => {
    await mount(row('MarginTrading', 'Buy', 2300)); await click('平');
    expect(last()).toMatchObject({ kind: 'warn', body: expect.stringContaining('300 股') });
    expect(last().body).toContain('未送出');
});
it('says why today’s part was not sent', async () => {
    m.plan = { lots: 1, today: 1000, unsure: 0, odd: 0 };
    await mount(row('ShortSelling', 'Sell', 2000)); await click('平'); m.plan = null;
    expect(last()).toMatchObject({ kind: 'warn', body: expect.stringMatching(/今天新增的 1000 股未送出.*融資買進沖銷/) });
});
it.each([[undefined, 'Buy'], ['MarginTrading', 'Sell'], ['ShortSelling', 'Buy'], ['SBLShort', 'Sell']] as const)('%s %s: unclear row, nothing sent (never as cash)', async (cond, direction) => {
    await mount(row(cond, direction)); await click('平');
    expect(m.stock).not.toHaveBeenCalled(); expect(m.place).not.toHaveBeenCalled();
});
it.each([['MarginTrading', 'Buy'], ['ShortSelling', 'Sell']] as const)('%s: 反 and batch close stay blocked', async (cond, direction) => {
    await mount(row(cond, direction)); await click('反');
    const box = view!.root.findAllByType('input').find(i => i.props.title === '選取加入批次平倉')!;
    await act(async () => { box.props.onChange(); });
    const batch = view!.root.findAllByType(ConfirmButton)[0]!;
    await act(async () => { await batch.props.onConfirm(); });
    expect(m.stock).not.toHaveBeenCalled(); expect(m.place).not.toHaveBeenCalled();
    expect(last().body).toContain('請逐列按「平」');
});
