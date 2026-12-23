// A position is closed or reversed once: a second 平／反／批次平倉／閃電平倉
// before the first one shows must not sell the same shares or lots again.
// Real lib/trade and guard; only the transport, accounts and state are fakes.
import '../test/server-mode-confirmed';
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountedPosition } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';

const m = vi.hoisted(() => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    return {
    stock: vi.fn(), future: vi.fn(), notices: [] as { title: string; body: string }[], stops: vi.fn(), readClose: vi.fn(), readHeld: vi.fn(), restore: vi.fn(),
    exits: [] as unknown[], programs: [] as unknown[], reads: 0, listeners: new Set<() => void>(),
    state: { positions: [] as unknown[], trades: [] as unknown[], positionIssues: [], queries: {} } as { positions: unknown[]; trades: unknown[]; positionIssues: unknown[]; queries: unknown },
    accounts: [
        { account_type: 'S', broker_id: 'BR', account_id: 'S0001', signed: true, person_id: '', username: '' },
        { account_type: 'F', broker_id: 'BR', account_id: 'F0001', signed: true, person_id: '', username: '' },
    ],
    };
});
vi.mock('../lib/shioaji', () => ({ placeStockOrder: m.stock, placeFuturesOrder: m.future, fetchTrades: vi.fn(), cancelOrder: vi.fn(), cancelOrders: vi.fn() }));
vi.mock('../lib/account-store', () => {
    const s = () => ({ loaded: true, accounts: m.accounts, selectedStock: m.accounts[0], selectedFutures: m.accounts[1] });
    return { getAccountState: s, useAccounts: s, ensureAccounts: () => undefined };
});
vi.mock('../lib/trading-state', () => ({ getTradingState: () => m.state, reconcileOrdersOnce: async () => { m.reads++; }, retryPositions: async () => { m.state = { ...m.state, queries: { positions: { updatedAt: Math.random() } } }; }, tradeCacheContinuous: () => false,
    canReleaseOrder: () => false, subscribeTradingState: (l: () => void) => { m.listeners.add(l); return () => m.listeners.delete(l); } }));
vi.mock('../lib/trigger-engine', async orig => ({ ...await orig<object>(), getExits: () => m.exits }));
vi.mock('../lib/execution/background', async orig => ({ ...await orig<object>(), getBackgroundPrograms: () => m.programs }));
vi.mock('../lib/stream', async orig => ({ ...await orig<object>(), getStreamStatus: () => 'live', getAliasFor: () => undefined }));
vi.mock('../hooks/use-stream', () => ({ useTradingLive: () => true, useStreamStatus: () => 'live', useQuote: () => undefined }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: undefined, snapshot: { close: 100 }, book: undefined }) }));
vi.mock('../hooks/use-flash-ladder', () => ({ useFlashLadder: () => ({ marks: new Map(), protectedQty: 0, background: false }) }));
vi.mock('../lib/flash-conditional', () => ({ flashStopProtections: m.stops, flashReadClose: m.readClose, flashReadHeld: m.readHeld, flashRestoreProtection: m.restore,
    flashLastPrice: async () => 100, flashEnvIs: async () => true }));
vi.mock('../lib/contracts-cache', async orig => ({ ...await orig<object>(), ensureContract: async (code: string) => contractOf(code) }));
vi.mock('./bottom-dock-shared', async orig => ({ ...await orig<object>(), useMeasuredWidth: () => ({ ref: { current: null }, width: 1400 }) }));

const contractOf = (code: string) => ({ code, name: code, security_type: /^\d/.test(code) ? 'STK' : 'FUT', exchange: 'TSE', reference: 100, limit_up: 110, limit_down: 90 } as unknown as ContractInfo);
import { PositionsPane } from './bottom-dock-positions';
import { ArmLockButton, ConfirmButton } from './bottom-dock-shared';
import { FlashOrder } from './flash-order';
import { onNotice } from '../lib/trade';
import { normalizeOrderEvent } from '../lib/order-report';
import { projectOrderReport } from '../lib/order-projection';
import { plainText } from '../lib/privacy';
import { holdsReady, resetManualExitHolds } from '../lib/conditional/exit-intent';

const [S, F] = m.accounts as unknown as [Account, Account];
const lots = (quantity: number, direction: 'Buy' | 'Sell' = 'Buy', code = 'TMFA7'): AccountedPosition =>
    ({ account: F, code, id: 1, direction, quantity, price: 100, last_price: 100, pnl: 0 });
const shares = (quantity: number, code = '2330'): AccountedPosition => ({ ...lots(quantity, 'Buy', code), account: S, yd_quantity: quantity, cond: 'Cash' } as AccountedPosition);
interface Sent { code: string; action: string; quantity: number; order_lot?: string; octype?: string; order_type: string }
let sent: Sent[] = [];
let answer: (o: Sent) => string = () => 'Submitted';
const row = (account: Account, o: Sent, id: string, status: string, deal = status === 'Filled' ? o.quantity : 0) => ({ account, contract: { code: o.code },
    order: { id, seqno: id, ordno: 'A1', price: 0, ...o },
    status: { id, status, status_code: '00', msg: '', order_ts: Date.now() / 1000, order_quantity: o.quantity, deal_quantity: deal, cancel_quantity: 0,
        deals: deal ? [{ seq: '1', price: 100, quantity: deal, ts: Date.now() / 1000 }] : [] } });
const show = (positions: AccountedPosition[], trades = m.state.trades) => { m.state = { ...m.state, positions, trades }; m.listeners.forEach(l => l()); };
const patchRow = (id: string, patch: object) => show(m.state.positions as AccountedPosition[],
    (m.state.trades as ReturnType<typeof row>[]).map(t => t.order.id === id ? { ...t, status: { ...t.status, ...patch } } : t));

const roots: ReactTestRenderer[] = [];
let off: () => void;
// order ids of their own for each test: a close sent before is watched for a while
let run = 0;
const oid = (n: number) => `r${run}-o${n}`;
// loaded at the press in the App, where they are running already
beforeAll(async () => { await holdsReady; await Promise.all([import('../lib/trigger-engine'), import('../lib/execution/background')]); });
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    run++; sent = []; m.notices = []; m.exits = []; m.programs = []; m.reads = 0;
    m.state = { positions: [], trades: [], positionIssues: [], queries: {} };
    answer = () => 'Submitted';
    resetManualExitHolds?.();
    off = onNotice(n => { m.notices.push(n); });
    m.stops.mockReset().mockResolvedValue({ stopped: 0, blocked: [], failed: [], restore: [] });
    for (const [mock, account] of [[m.stock, S], [m.future, F]] as const) {
        mock.mockReset().mockImplementation(async (c: { code: string }, o: Omit<Sent, 'code'>, _a: Account, opts?: { beforeDispatch?: () => void }) => {
            opts?.beforeDispatch?.();
            const x = { code: c.code, ...o };
            sent.push(x);
            const t = row(account, x, oid(sent.length), answer(x));
            m.state = { ...m.state, trades: [...m.state.trades, t] };
            return t;
        });
    }
});
afterEach(async () => { off(); await act(async () => { roots.splice(0).forEach(r => r.unmount()); }); vi.unstubAllGlobals(); vi.useRealTimers(); });

const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise(res => setImmediate(res)); });
async function pane(positions: AccountedPosition[]) {
    m.state = { ...m.state, positions };
    let r!: ReactTestRenderer;
    await act(async () => { r = create(createElement(PositionsPane, { positions, latestPositions: () => m.state.positions as AccountedPosition[], initialStatus: 'ready', mode: 'merged', market: 'all',
        scopeKey: '', fallback: { stock: S, futures: F }, onChanged: vi.fn(), onSelectCode: vi.fn() })); });
    roots.push(r);
    await act(async () => { r.root.findAllByType(ArmLockButton)[0]!.props.onToggle(); });
    return r;
}
async function press(r: ReactTestRenderer, label: '平' | '反') {
    const b = r.root.findAllByType('button').find(x => text(x).trim() === label)!;
    await act(async () => { await b.props.onClick({ stopPropagation: vi.fn() }); });
    await settle();
}
async function flash(positions: AccountedPosition[], code: string) {
    m.state = { ...m.state, positions };
    let r!: ReactTestRenderer;
    await act(async () => { r = create(createElement(FlashOrder, { contract: contractOf(code), trades: [], positions })); });
    roots.push(r);
    const at = (label: string) => r.root.findAllByType('button').find(b => text(b).includes(label))!;
    await act(async () => { at('啟用閃電下單').props.onClick(); });
    return { flatten: async () => { await act(async () => { await at('平倉').props.onClick(); }); await settle(); } };
}
const lastNotice = () => m.notices[m.notices.length - 1]!;

it('反 pressed again before the fill shows sends one reverse, not two', async () => {
    answer = () => 'Filled';
    const r = await pane([lots(1)]);
    await press(r, '反');
    await press(r, '反');
    expect(sent.map(o => [o.action, o.quantity, o.octype])).toEqual([['Sell', 2, 'Auto']]);
    expect(lastNotice()).toMatchObject({ title: '反手未成立（未送出或被券商拒絕）', body: expect.stringContaining('前一筆平倉單還沒反映到持倉') });
});

it('反 pressed in two windows at once sends one reverse', async () => {
    const [a, b] = [await pane([lots(1)]), await pane([lots(1)])];
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const place = m.future.getMockImplementation()!;
    m.future.mockImplementationOnce(async (...x: unknown[]) => { await gate; return place(...x); });
    const click = (r: ReactTestRenderer) => r.root.findAllByType('button').find(x => text(x).trim() === '反')!.props.onClick({ stopPropagation: vi.fn() });
    await act(async () => { click(a); click(b); for (let i = 0; i < 50; i++) await new Promise(res => setImmediate(res)); });
    await act(async () => { release(); for (let i = 0; i < 20; i++) await new Promise(res => setImmediate(res)); });
    expect(sent).toHaveLength(1);
    expect(m.notices.some(n => n.body.includes('前一次平倉或反手還在處理中'))).toBe(true);
});

it('反 waits for a stop exit that is already out, listed or not', async () => {
    const r = await pane([lots(1)]);
    const exit = { id: 'e', at: Date.now(), account: F, orderCode: 'TMFA7', action: 'Sell', status: 'sending', quantity: 1, filled: 0 };
    m.exits = [exit];
    await press(r, '反');
    expect(lastNotice().body).toContain('停損停利的出場單已經送出');
    m.exits = [{ ...exit, status: 'working', orderId: 'stop' }];
    show([lots(1)], [row(F, { code: 'TMFA7', action: 'Sell', quantity: 1, order_type: 'ROD' }, 'stop', 'Submitted')]);
    await press(r, '反');
    // resting as a limit order: named, with the way out
    expect(lastNotice().body).toContain('停損停利的出場委託還掛著：TMFA7 賣出');
    expect(lastNotice().body).toContain('先刪除這張委託再反手');
    expect(sent).toEqual([]);
    patchRow('stop', { status: 'Cancelled', cancel_quantity: 1 });
    await press(r, '反');
    expect(sent).toHaveLength(1);
});

it('平 again while the odd-lot limit order still works names it; cancelling it frees the rest', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-22T09:30:00+08:00') });
    answer = o => o.order_lot === 'IntradayOdd' ? 'Submitted' : 'Filled';
    const r = await pane([shares(1500)]);
    await press(r, '平');
    show([shares(500)]);
    await press(r, '平');
    expect(sent.map(o => [o.quantity, o.order_lot])).toEqual([[1, 'Common'], [500, 'IntradayOdd']]);
    expect(lastNotice().title).toBe('平倉未成立（未送出或被券商拒絕）');
    expect(plainText(lastNotice().body)).toContain(`2330 賣出 500 股 @ 90.00，委託 #${oid(2)}`);
    expect(lastNotice().body).toContain('先刪除這張平倉委託再平倉');
    // it may rest for hours: still the App's own close
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    await press(r, '平');
    expect(sent).toHaveLength(2);
    patchRow(oid(2), { status: 'Cancelled', cancel_quantity: 500 });
    await press(r, '平');
    expect(sent[2]).toMatchObject({ quantity: 500, order_lot: 'IntradayOdd' });
});

it('平 sends only what its own close leaves', async () => {
    const r = await pane([lots(3)]);
    show([lots(1)]);
    await press(r, '平');
    show([lots(3)]);
    await press(r, '平');
    expect(sent.map(o => o.quantity)).toEqual([1, 2]);
    expect(lastNotice().body).toContain('沒有重複送出');
});

// a far take-profit, ladder or ticket order must not make closing harder
const ordinary = () => [row(F, { code: 'TMFA7', action: 'Sell', quantity: 3, order_type: 'ROD', octype: 'Auto' }, 'tp', 'Submitted'),
    row(F, { code: 'TMFA7', action: 'Buy', quantity: 2, order_type: 'ROD' }, 'buy', 'Submitted'),
    row({ ...F, account_id: 'OTHER' }, { code: 'TMFA7', action: 'Sell', quantity: 3, order_type: 'ROD' }, 'x', 'Submitted')];
it.each([['平', 3, '可能反向開新倉'], ['反', 6, '加大反手後的部位']] as const)('%s goes out in full over ordinary resting orders, and names them', async (label, quantity, text2) => {
    const r = await pane([lots(3)]);
    show([lots(3)], ordinary());
    await press(r, label);
    expect(sent.map(o => o.quantity)).toEqual([quantity]);
    expect(plainText(lastNotice().body)).toContain('場上還有 3 口同方向的委託沒成交');
    expect(lastNotice().body).toContain(text2);
});

it('批次 and 閃電 go out in full over ordinary resting orders, and name them', async () => {
    const r = await pane([lots(3)]);
    show([lots(3)], ordinary());
    await act(async () => { r.root.findAllByType('input').find(i => i.props.title === '全選（批次平倉）')!.props.onChange(); });
    await act(async () => { await r.root.findAllByType(ConfirmButton)[0]!.props.onConfirm(); });
    await settle();
    expect(plainText(lastNotice().body)).toContain('TMFA7：場上還有 3 口同方向的委託沒成交');
    resetManualExitHolds();
    m.state = { ...m.state, trades: ordinary() };
    await (await flash([lots(3)], 'TMFA7')).flatten();
    expect(sent.map(o => o.quantity)).toEqual([3, 3]);
    expect(plainText(lastNotice().body)).toContain('場上還有 3 口同方向的委託沒成交');
});

it('a stock take-profit for all shares: 平 still goes out and says the order may be refused', async () => {
    const r = await pane([shares(1000)]);
    show([shares(1000)], [row(S, { code: '2330', action: 'Sell', quantity: 1, order_type: 'ROD', order_lot: 'Common' }, 'tp', 'Submitted'),
        { ...row(S, { code: '2330', action: 'Sell', quantity: 1, order_type: 'ROD', order_lot: 'Common' }, 'short', 'Submitted'),
            order: { id: 'short', action: 'Sell', quantity: 1, price: 0, order_cond: 'ShortSelling', order_lot: 'Common' } } as never]);
    await press(r, '平');
    expect(sent.map(o => o.quantity)).toEqual([1]);
    expect(plainText(lastNotice().body)).toMatch(/場上還有 1 ?張同方向的委託沒成交，之後可能因庫存不足被拒/);
});

describe('閃電 平倉 with stops', () => {
    const stop = { exitAction: 'Sell', stop: 90, take: null, quantity: 2 };
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        m.stops.mockResolvedValueOnce({ stopped: 1, blocked: [], failed: [], restore: [stop], env: 'e' });
        m.readClose.mockReset().mockResolvedValue({ final: false, filled: 0 });
        m.readHeld.mockReset().mockResolvedValue(2);
        m.restore.mockReset().mockResolvedValue(true);
    });
    const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 20; i++) await new Promise(res => setImmediate(res)); });

    it('can be pressed again as soon as the close has ended, before the stops are back', async () => {
        const f = await flash([lots(2)], 'TMFA7');
        const before = m.stops.mock.calls.length;
        await f.flatten();
        expect(m.stops.mock.calls.length - before).toBe(1);
        await f.flatten();
        // the refused press leaves the stops alone
        expect(m.stops.mock.calls.length - before).toBe(1);
        expect(sent).toHaveLength(1);
        patchRow(oid(1), { status: 'Cancelled', cancel_quantity: 2 });
        answer = () => 'Filled';
        await f.flatten();
        expect(sent).toHaveLength(2);
        // the second close took the position: no stop for something not held any more
        m.readClose.mockResolvedValue({ final: true, filled: 0 });
        await later(3_000);
        expect(m.restore).not.toHaveBeenCalled();
        show([]);
        m.readHeld.mockResolvedValue(0);
        await later(10_000);
        expect(m.restore).not.toHaveBeenCalled();
    });

    it('puts the stops back when the newer close did not fill either', async () => {
        const f = await flash([lots(2)], 'TMFA7');
        await f.flatten();
        patchRow(oid(1), { status: 'Cancelled', cancel_quantity: 2 });
        await f.flatten();
        m.readClose.mockResolvedValue({ final: true, filled: 0 });
        await later(3_000);
        expect(m.restore).not.toHaveBeenCalled();
        patchRow(oid(2), { status: 'Cancelled', cancel_quantity: 2 });
        await later(3_000);
        expect(m.restore).toHaveBeenCalledTimes(1);
    });
});

it('批次平倉 looks at each row again when its turn comes', async () => {
    const r = await pane([shares(2000), shares(3000, '2317')]);
    const place = m.stock.getMockImplementation()!;
    m.stock.mockImplementationOnce(async (...x: unknown[]) => { const t = await place(...x); show([shares(2000), shares(1000, '2317')]); return t; });
    await act(async () => { r.root.findAllByType('input').find(i => i.props.title === '全選（批次平倉）')!.props.onChange(); });
    await act(async () => { await r.root.findAllByType(ConfirmButton)[0]!.props.onConfirm(); });
    await settle();
    expect(sent.map(o => [o.code, o.quantity]).sort()).toEqual([['2317', 1], ['2330', 2]].sort());
});

it('閃電 平倉 again before the fill shows sends nothing and leaves the stops alone', async () => {
    answer = () => 'Filled';
    const f = await flash([lots(2)], 'TMFA7');
    await f.flatten();
    await f.flatten();
    expect(sent.map(o => o.quantity)).toEqual([2]);
    expect(m.stops).toHaveBeenCalledTimes(1);
    expect(lastNotice()).toMatchObject({ title: '⚡ 平倉未成立（未送出或被券商拒絕）', body: expect.stringContaining('停損停利維持不變') });
});

it('閃電 平倉 after 持倉 平 does not sell the same lots', async () => {
    const r = await pane([lots(2)]);
    await press(r, '平');
    await (await flash([lots(2)], 'TMFA7')).flatten();
    expect(sent).toHaveLength(1);
});

it.each([['cancelled', { status: 'Cancelled', cancel_quantity: 1 }], ['refused', { status: 'Failed', status_code: '9915', msg: 'x' }]])('the guard ends when the close is %s', async (_n, patch) => {
    const r = await pane([lots(1)]);
    await press(r, '反');
    patchRow(oid(1), patch);
    await press(r, '反');
    expect(sent).toHaveLength(2);
});

it('the guard ends with the deal: closed, opened again and closed at once goes out', async () => {
    answer = () => 'Filled';
    const r = await pane([lots(1)]);
    await press(r, '平');
    show([]);
    show([lots(1)]);
    await press(r, '平');
    expect(sent).toHaveLength(2);
});

it('a fill that reaches the positions before the answer leaves no hold behind', async () => {
    const r = await pane([lots(1)]);
    const place = m.future.getMockImplementation()!;
    answer = () => 'Filled';
    m.future.mockImplementationOnce(async (...x: unknown[]) => { const t = await place(...x); show([]); return t; });
    await press(r, '平');
    show([]);
    show([lots(1)]);
    await press(r, '平');
    expect(sent).toHaveLength(2);
});

it('an unknown result holds the position, then lets go after two minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const r = await pane([lots(1)]);
    m.future.mockImplementationOnce(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); throw new Error('timeout'); });
    await press(r, '反');
    await press(r, '反');
    expect(sent).toHaveLength(0);
    expect(lastNotice().body).toContain('平倉結果不明');
    vi.setSystemTime(Date.now() + 121_000);
    await press(r, '反');
    expect(sent).toHaveLength(1);
});

it('an own close with a result to be checked holds until 我已核對', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const r = await pane([shares(1000)]);
    answer = () => 'PendingSubmit';
    await press(r, '平');
    patchRow(oid(1), { status_code: '0', msg: '其他文字' });
    (m.state.trades as ReturnType<typeof row>[])[0]!.order.ordno = '00000';
    show([shares(1000)]);
    vi.setSystemTime(Date.now() + 600_000);
    await press(r, '平');
    expect(sent).toHaveLength(1);
    expect(lastNotice().body).toContain('我已核對');
    show([shares(1000)], m.state.trades.map(t => ({ ...t as object, released: true })));
    await press(r, '平');
    expect(sent).toHaveLength(2);
});

it('a partly filled market order the exchange ended does not block the rest', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const r = await pane([shares(3000)]);
    await press(r, '平');
    patchRow(oid(1), { status: 'PartFilled', deal_quantity: 1, deals: [{ seq: '1', price: 100, quantity: 1, ts: Date.now() / 1000 }] });
    show([shares(2000)]);
    await press(r, '平');
    expect(sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 30_000);
    await press(r, '平');
    expect(sent.map(o => o.quantity)).toEqual([3, 2]);
});

it('a close sent in another window counts here', async () => {
    const r = await pane([lots(1)]);
    const other = new BroadcastChannel('sj-close-holds');
    other.postMessage({ id: 'w2', hold: { id: 'w2', key: 'F|BR|F0001|TMFA7|Sell', units: 1, per: 1, held: 1, shown: 0, orderId: null, sent: false, until: Date.now() + 60_000 } });
    await new Promise(res => setTimeout(res, 50));
    await press(r, '反');
    expect(sent).toHaveLength(0);
    other.postMessage({ id: 'w2', hold: null });
    await new Promise(res => setTimeout(res, 50));
    await press(r, '反');
    expect(sent).toHaveLength(1);
    other.close();
});

// Production, futures: the place answer accepts a Cover above the holding; the
// New report refuses the whole order later. 99xx as the direct connection
// sends it, plain 99 as the other one does.
const refuse = (code: string) => {
    const id = oid(1);
    const o = sent[0]!;
    const report = normalizeOrderEvent({ state: 'FuturesOrder', data: { FuturesOrder: {
        operation: { op_type: 'New', op_code: code, op_msg: '99Q1超過客戶可平倉口數' },
        order: { id, seqno: id, ordno: '', account: { account_type: 'F', broker_id: 'BR', account_id: 'F0001' }, action: o.action, price: 0,
            quantity: o.quantity, order_type: 'IOC', price_type: 'MKT', oc_type: o.octype },
        status: { id, exchange_ts: Date.now() / 1000, modified_price: 0, cancel_quantity: 0, order_quantity: o.quantity },
        contract: { security_type: 'FUT', code: 'TMF', exchange: 'TAIFEX', full_code: 'TMFA7' } } } })!;
    const rows = projectOrderReport(m.state.trades as never, report, [S, F]);
    expect((rows as unknown as ReturnType<typeof row>[]).find(t => t.order.id === id)!.status.status).toBe('Failed');
    show(m.state.positions as AccountedPosition[], rows as never);
};
const failed = (word: string) => m.notices.filter(n => n.title.startsWith(`${word}失敗，部位沒有平掉`));
it.each(['平', '反', '批次', '閃電'] as const)('%s refused by a later 99Q1 report: says so, and can be pressed again', async how => {
    const r = await pane([lots(2)]);
    const f = how === '閃電' ? await flash([lots(2)], 'TMFA7') : null;
    const go = async () => {
        if (f) return f.flatten();
        if (how !== '批次') return press(r, how as '平' | '反');
        await act(async () => { r.root.findAllByType('input').find(i => i.props.title === '全選（批次平倉）')!.props.onChange(); });
        await act(async () => { await r.root.findAllByType(ConfirmButton)[0]!.props.onConfirm(); });
        await settle();
    };
    const word = how === '反' ? '反手' : '平倉';
    answer = () => 'PendingSubmit';
    await go();
    expect(failed(word)).toHaveLength(0);
    refuse(how === '平' ? '99' : '99Q1');
    expect(failed(word)).toHaveLength(1);
    expect(failed(word)[0]!.body).toContain('超過客戶可平倉口數');
    expect(failed(word)[0]!.body).toContain('部位還在');
    show(m.state.positions as AccountedPosition[]);
    expect(failed(word)).toHaveLength(1);
    await go();
    expect(sent).toHaveLength(2);
});

describe('exits of an earlier session', () => {
    const yesterday = Date.now() - 26 * 3600_000;
    const orders = (status: string) => [{ key: 'k', role: 'exit', orderId: 'bg', qty: 1, filled: 0, status, acknowledged: false }];
    const program = (at: number, status = 'working') => ({ id: 'p', kind: 'bracket', updatedAt: at, levels: [{ side: 'Buy', entry: {}, exit: null, orders: orders(status) }],
        binding: { serverId: 's', env: 'e', account: { accountType: 'F', brokerId: 'BR', accountId: 'F0001' }, contract: { orderCode: 'TMFA7' } } });
    it.each(['working', 'unknown'])('one still %s in the records, in no list, does not stop 平 or 反', async status => {
        m.exits = [{ id: 'old', at: yesterday, account: F, market: 'futures', orderCode: 'TMFA7', action: 'Sell', status, quantity: 1, filled: 0, orderId: 'gone' }];
        m.programs = [program(yesterday, status)];
        const r = await pane([lots(1)]);
        await press(r, '反');
        expect(sent.map(o => o.quantity)).toEqual([2]);
        resetManualExitHolds();
        await press(r, '平');
        expect(sent.map(o => o.quantity)).toEqual([2, 1]);
    });
    it("today's background exit still counts", async () => {
        m.programs = [program(Date.now())];
        const r = await pane([lots(1)]);
        await press(r, '平');
        expect(sent).toEqual([]);
    });
});

describe('a close whose answer was lost', () => {
    const again = (r: ReactTestRenderer) => r.root.findAllByType('button').find(b => text(b) === '我已核對，重新平倉');
    it('平 can go out again once orders and positions were read and the user checked; 反 waits', async () => {
        const r = await pane([lots(1)]);
        const real = m.future.getMockImplementation()!;
        m.future.mockImplementationOnce(async (...a: unknown[]) => { await real(...a); m.state = { ...m.state, trades: [] }; throw new Error('timeout'); });
        expect(again(r)).toBeUndefined();
        await press(r, '平');
        await settle();
        expect(m.reads).toBeGreaterThan(0);
        expect(again(r)).toBeTruthy();
        await press(r, '平');
        expect(sent).toHaveLength(1);
        expect(lastNotice().body).toContain('上一筆平倉結果不明，可能已經送出');
        expect(lastNotice().body).toContain('我已核對，重新平倉');
        await press(r, '反');
        expect(sent).toHaveLength(1);
        expect(lastNotice().body).toContain('反手要等它有結果');
        await act(async () => { await again(r)!.props.onClick({ stopPropagation: vi.fn() }); });
        await settle();
        expect(sent.map(o => o.quantity)).toEqual([1, 1]);
        expect(again(r)).toBeUndefined();
        // the new close counts like any other
        await press(r, '平');
        expect(sent).toHaveLength(2);
    });
});

it('an open market order counts whatever its own time says', async () => {
    const r = await pane([lots(1)]);
    await press(r, '平');
    patchRow(oid(1), { order_ts: Date.now() / 1000 - 86_400 });
    await press(r, '平');
    expect(sent).toHaveLength(1);
});

it.each([['odd shares', 2, '500 股'], ['whole lots', 1, '1張']])('1,500 shares, only the %s are refused: says which part', async (_n, n, part) => {
    answer = () => 'Submitted';
    const r = await pane([shares(1500)]);
    await press(r, '平');
    patchRow(oid(3 - n), { status: 'Filled', deal_quantity: n === 2 ? 1 : 500 });
    patchRow(oid(n), { status: 'Failed', status_code: '88', msg: '庫存不足' });
    expect(lastNotice().title).toBe('平倉有一部分失敗 2330');
    const body = plainText(lastNotice().body).replace(/\s/g, '');
    expect(body).toContain(`${part.replace(/\s/g, '')}沒有成立：庫存不足`);
    expect(body).toContain('已成交');
    expect(body).not.toContain('完全沒有成交');
});

it('批次平倉 gives a product back after its own last row', async () => {
    const r = await pane([lots(1), { ...shares(1000), id: 2 }]);
    let release!: () => void;
    const real = m.stock.getMockImplementation()!;
    m.stock.mockImplementationOnce(async (...a: unknown[]) => { await new Promise<void>(res => { release = res; }); return real(...a); });
    await act(async () => { r.root.findAllByType('input').find(i => i.props.title === '全選（批次平倉）')!.props.onChange(); });
    await act(async () => { void r.root.findAllByType(ConfirmButton)[0]!.props.onConfirm(); });
    await settle();
    expect(sent.map(o => o.code)).toEqual(['TMFA7']);
    patchRow(oid(1), { status: 'Cancelled', cancel_quantity: 1 });
    const other = await pane([lots(1)]);
    await press(other, '平');
    expect(sent.map(o => o.code)).toEqual(['TMFA7', 'TMFA7']);
    await act(async () => { release(); });
    await settle();
});
