// A position is reversed once (#722): 反 waits for a close that is still out.
// A 平倉 is never refused or made smaller.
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
    confirms: [] as ((ok: boolean) => void)[], exits: [] as unknown[], listeners: new Set<() => void>(),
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
vi.mock('../lib/trading-state', () => ({ getTradingState: () => m.state, reconcileOrdersOnce: async () => undefined, retryPositions: async () => undefined, tradeCacheContinuous: () => false,
    canReleaseOrder: () => false, subscribeTradingState: (l: () => void) => { m.listeners.add(l); return () => m.listeners.delete(l); } }));
vi.mock('../lib/trigger-engine', async orig => ({ ...await orig<object>(), getExits: () => m.exits }));
vi.mock('../lib/order-confirm', async orig => ({ ...await orig<object>(), requestOrderConfirm: () => new Promise<boolean>(res => { m.confirms.push(res); }) }));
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
import { setRiskSettings } from '../lib/risk';
import { getApiBase } from '../lib/runtime';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';
import { normalizeOrderEvent } from '../lib/order-report';
import { projectOrderReport } from '../lib/order-projection';
import { plainText } from '../lib/privacy';
import { lockClose, resetClosesOut } from '../lib/close-guard';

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
beforeAll(async () => { await Promise.all([import('../lib/trigger-engine'), import('../lib/protection-env'), import('../lib/trading-state')]); });
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    run++; sent = []; m.confirms = []; m.notices = []; m.exits = [];
    m.state = { positions: [], trades: [], positionIssues: [], queries: {} };
    answer = () => 'Submitted';
    resetClosesOut();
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
const settle = () => act(async () => { for (let i = 0; i < 60; i++) await new Promise(res => setImmediate(res)); });
/** For presses that are not awaited: slow machines need longer than `settle`. */
const until = (check: () => void) => act(async () => { await vi.waitFor(check, { timeout: 4_000, interval: 10 }); });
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

async function batch(r: ReactTestRenderer, wait = true) {
    await act(async () => { r.root.findAllByType('input').find(i => i.props.title === '全選（批次平倉）')!.props.onChange(); });
    let done: unknown;
    await act(async () => { done = r.root.findAllByType(ConfirmButton)[0]!.props.onConfirm(); });
    if (wait) await act(async () => { await done; });
    await settle();
}
const orders = () => sent.map(o => [o.action, o.quantity, o.octype]);
const held = (why: string) => expect(lastNotice()).toMatchObject({ title: '反手沒有送出', body: expect.stringContaining(why) });

describe('反 is sent once', () => {
    it.each(['Filled', 'PendingSubmit'])('反 again before the positions show the first (%s) sends nothing', async status => {
        answer = () => status;
        const r = await pane([lots(1)]);
        await press(r, '反');
        await press(r, '反');
        expect(orders()).toEqual([['Sell', 2, 'Auto']]);
        held('前一筆平倉或反手還沒有結果');
    });

    it('goes out again once the positions show the first one', async () => {
        answer = () => 'Filled';
        const r = await pane([lots(1)]);
        await press(r, '反');
        show([lots(1, 'Sell')]);
        const next = await pane([lots(1, 'Sell')]);
        await press(next, '反');
        expect(orders()).toEqual([['Sell', 2, 'Auto'], ['Buy', 2, 'Auto']]);
    });

    it('pressed in two windows at once: one order', async () => {
        const [a, b] = [await pane([lots(1)]), await pane([lots(1)])];
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        const place = m.future.getMockImplementation()!;
        m.future.mockImplementationOnce(async (...x: unknown[]) => { await gate; return place(...x); });
        const click = (r: ReactTestRenderer) => r.root.findAllByType('button').find(x => text(x).trim() === '反')!.props.onClick({ stopPropagation: vi.fn() });
        await act(async () => { click(a); click(b); });
        await until(() => held('前一次平倉或反手還在送出'));
        await act(async () => { release(); });
        await until(() => expect(sent).toHaveLength(1));
        await settle();
        expect(sent).toHaveLength(1);
    });

    it('平 then 反: the reverse waits, then goes out when the close did not happen', async () => {
        const r = await pane([lots(1)]);
        await press(r, '平');
        await press(r, '反');
        expect(orders()).toEqual([['Sell', 1, 'Cover']]);
        held('還沒反映到持倉');
        patchRow(oid(1), { status: 'Cancelled', cancel_quantity: 1 });
        await press(r, '反');
        expect(orders()).toEqual([['Sell', 1, 'Cover'], ['Sell', 2, 'Auto']]);
    });

    it('閃電 平倉 then 反: the reverse waits', async () => {
        answer = () => 'Filled';
        const r = await pane([lots(2)]);
        await (await flash([lots(2)], 'TMFA7')).flatten();
        await press(r, '反');
        expect(orders()).toEqual([['Sell', 2, 'Cover']]);
        held('前一筆平倉或反手還沒有結果');
    });

    it('a lost answer holds the reverse for two minutes at most', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const r = await pane([lots(1)]);
        m.future.mockImplementationOnce(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); throw new Error('timeout'); });
        await press(r, '反');
        await press(r, '反');
        expect(sent).toHaveLength(0);
        held('最多約 2 分鐘');
        vi.setSystemTime(Date.now() + 121_000);
        await press(r, '反');
        expect(sent).toHaveLength(1);
    });

    it('a reverse that was never sent holds nothing', async () => {
        const r = await pane([lots(1)]);
        m.future.mockImplementationOnce(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); throw Object.assign(new Error('x'), { mutationNotStarted: true }); });
        await press(r, '反');
        await press(r, '反');
        expect(sent).toHaveLength(1);
    });

    it('waits for a stop exit that is out, not for one of an earlier session', async () => {
        const r = await pane([lots(1)]);
        const exit = { id: 'e', at: Date.now(), account: F, market: 'futures', orderCode: 'TMFA7', action: 'Sell', status: 'working', quantity: 1, filled: 0, orderId: 'stop' };
        m.exits = [exit];
        await press(r, '反');
        held('停損停利的出場單已經送出');
        m.exits = [{ ...exit, status: 'unknown' }];
        await press(r, '反');
        held('我已核對');
        expect(sent).toEqual([]);
        m.exits = [{ ...exit, at: Date.now() - 26 * 3600_000 }];
        await press(r, '反');
        expect(sent).toHaveLength(1);
    });

    it('a cancelled row whose last deals are missing still holds it', async () => {
        const r = await pane([lots(3)]);
        await press(r, '平');
        patchRow(oid(1), { status: 'Cancelled', deal_quantity: 0, cancel_quantity: 1 });
        await press(r, '反');
        expect(sent).toHaveLength(1);
        patchRow(oid(1), { deal_quantity: 2 });
        await press(r, '反');
        expect(sent).toHaveLength(1);
        show([lots(1)]);
        await press(await pane([lots(1)]), '反');
        expect(orders()).toEqual([['Sell', 3, 'Cover'], ['Sell', 2, 'Auto']]);
    });

    it('a close of the other mode does not count', async () => {
        const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { version: '1.8.1', simulation } as never);
        try {
            mode(true);
            const r = await pane([lots(1)]);
            await press(r, '平');
            await press(r, '反');
            expect(sent).toHaveLength(1);
            mode(false);
            await press(r, '反');
            expect(sent).toHaveLength(2);
        } finally { forgetServerInfo(getApiBase()); }
    });

    it('ordinary resting orders do not stop it', async () => {
        const r = await pane([lots(3)]);
        show([lots(3)], [row(F, { code: 'TMFA7', action: 'Sell', quantity: 3, order_type: 'ROD', octype: 'Auto' }, 'tp', 'Submitted')]);
        await press(r, '反');
        expect(orders()).toEqual([['Sell', 6, 'Auto']]);
    });

    it('a close sent in another window counts, and one window tells a new one', async () => {
        const r = await pane([lots(1)]);
        const other = new BroadcastChannel('sj-closes-out');
        const seen: unknown[] = [];
        other.addEventListener('message', e => seen.push(e.data));
        const wait = () => new Promise(res => setTimeout(res, 50));
        other.postMessage({ id: 'w2', close: { key: 'F:BR:F0001:TMFA7', until: Date.now() + 60_000 } });
        await wait();
        other.postMessage({ ask: true });
        await wait();
        expect(seen).toContainEqual(expect.objectContaining({ id: 'w2' }));
        await press(r, '反');
        expect(sent).toHaveLength(0);
        other.postMessage({ id: 'w2', close: null });
        await wait();
        await press(r, '反');
        expect(sent).toHaveLength(1);
        other.close();
    });
});

describe('平 is never refused or made smaller by an earlier close', () => {
    it.each(['Submitted', 'timeout'])('平 again while the first is out (%s): sent in full, and the notice says so', async how => {
        const r = await pane([lots(2)]);
        if (how === 'timeout') m.future.mockImplementationOnce(async (_c: unknown, _o: unknown, _a: unknown, o?: { beforeDispatch?: () => void }) => { o?.beforeDispatch?.(); throw new Error('timeout'); });
        await press(r, '平');
        expect(m.notices.some(n => n.body.includes('這筆也已送出'))).toBe(false);
        await press(r, '平');
        expect(sent.map(o => o.quantity)).toEqual(how === 'timeout' ? [2] : [2, 2]);
        expect(lastNotice().title).toBe('⏹ 平倉單已送出');
        expect(lastNotice().body).toContain('前一筆平倉或反手還沒有結果，這筆也已送出，請核對委託與持倉');
    });

    it('a stop exit that is out does not stop 平', async () => {
        const r = await pane([lots(1)]);
        m.exits = [{ id: 'e', at: Date.now(), account: F, market: 'futures', orderCode: 'TMFA7', action: 'Sell', status: 'working', quantity: 1, filled: 0 }];
        await press(r, '平');
        expect(sent).toHaveLength(1);
    });

    it('批次 looks at each row again when its turn comes, and names an earlier close', async () => {
        const r = await pane([lots(1), { ...shares(3000), id: 2 }, { ...shares(1000, '2317'), id: 3 }]);
        await press(r, '平');
        const place = m.future.getMockImplementation()!;
        m.future.mockImplementationOnce(async (...x: unknown[]) => { const t = await place(...x); show([lots(1), { ...shares(1000), id: 2 }]); return t; });
        await batch(r);
        expect(sent.map(o => [o.code, o.quantity])).toEqual([['TMFA7', 1], ['TMFA7', 1], ['2330', 1]]);
        expect(lastNotice().body).toContain('TMFA7：前一筆平倉或反手還沒有結果');
        expect(lastNotice().body).toContain('2317: 這個部位已經平掉或方向已變');
    });

    it('an open confirmation in one window does not hold back 平 in another', async () => {
        setRiskSettings({ confirmManualOrders: true });
        try {
            const [a, b] = [await pane([lots(1)]), await pane([lots(1)])];
            const click = (r: ReactTestRenderer) => r.root.findAllByType('button').find(x => text(x).trim() === '平')!.props.onClick({ stopPropagation: vi.fn() });
            await act(async () => { click(a); click(b); });
            await until(() => expect(m.confirms).toHaveLength(2));
            await act(async () => { m.confirms[1]!(true); });
            await until(() => expect(lastNotice()?.title).toBe('⏹ 平倉單已送出'));
            expect(sent).toHaveLength(1);
            // the first box, confirmed later: sent too, and says that one is out
            await act(async () => { m.confirms[0]!(true); });
            await until(() => expect(sent).toHaveLength(2));
            await settle();
            await until(() => expect(lastNotice().body).toContain('這筆也已送出'));
        } finally { setRiskSettings({ confirmManualOrders: false }); }
    });

    it('a send without an answer keeps the lock for 10 seconds at most', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const unlock = await lockClose(F, 'TMFA7');
        expect(await lockClose(F, 'TMFA7')).toBeNull();
        await vi.advanceTimersByTimeAsync(10_001);
        const next = await lockClose(F, 'TMFA7');
        expect(next).toBeTruthy();
        // the late answer of the first does not take the lock of the second away
        unlock!();
        expect(await lockClose(F, 'TMFA7')).toBeNull();
        next!();
    });

    it('批次 locks a product only while its own row is sent', async () => {
        const r = await pane([lots(1), { ...shares(1000), id: 2 }]);
        let release!: () => void;
        const real = m.stock.getMockImplementation()!;
        m.stock.mockImplementationOnce(async (...a: unknown[]) => { await new Promise<void>(res => { release = res; }); return real(...a); });
        await batch(r, false);
        // 2330 is being sent
        await until(() => expect(release).toBeTruthy());
        expect(await lockClose(S, '2330')).toBeNull();
        const unlock = await lockClose(F, 'TMFA7');
        expect(unlock).toBeTruthy();
        unlock!();
        await act(async () => { release(); });
        await settle();
        const after = await lockClose(S, '2330');
        expect(after).toBeTruthy();
        after!();
    });
});

// Production: the place answer accepts a Cover, the New report refuses the
// whole order later. The codes seen for closes (12/16-12/23): 99Q1, 99QI.
const refuse = (code: string, msg: string, n = 1) => {
    const id = oid(n);
    const o = sent[n - 1]!;
    const report = normalizeOrderEvent({ state: 'FuturesOrder', data: { FuturesOrder: {
        operation: { op_type: 'New', op_code: code, op_msg: msg },
        order: { id, seqno: id, ordno: '', account: { account_type: 'F', broker_id: 'BR', account_id: 'F0001' }, action: o.action, price: 0,
            quantity: o.quantity, order_type: 'IOC', price_type: 'MKT', oc_type: o.octype },
        status: { id, exchange_ts: Date.now() / 1000, modified_price: 0, cancel_quantity: 0, order_quantity: o.quantity },
        contract: { security_type: 'FUT', code: 'TMF', exchange: 'TAIFEX', full_code: 'TMFA7' } } } })!;
    show(m.state.positions as AccountedPosition[], projectOrderReport(m.state.trades as never, report, [S, F]) as never);
};
describe('a close refused after it was accepted', () => {
    const MORE = '99Q1超過客戶可平倉口數';
    const RISK = '單腳平倉後風險指標低於25%請改價差方式平倉';
    it.each([['平', '99Q1', MORE], ['平', '99QI', RISK], ['平', '99', RISK], ['反', '99Q1', MORE], ['批次', '99QI', RISK], ['閃電', '99QI', RISK]] as const)('%s, %s: the position is still there, with the reason of the broker, once', async (how, code, msg) => {
        const r = await pane([lots(2)]);
        answer = () => 'PendingSubmit';
        if (how === '閃電') await (await flash([lots(2)], 'TMFA7')).flatten();
        else if (how === '批次') await batch(r);
        else await press(r, how);
        const failed = () => m.notices.filter(n => n.title === `${how === '反' ? '反手' : '平倉'}失敗，部位還在 TMFA7`);
        expect(failed()).toHaveLength(0);
        refuse(code, msg);
        show(m.state.positions as AccountedPosition[]);
        expect(failed()).toHaveLength(1);
        expect(failed()[0]!.body).toContain(msg);
        // nothing is out any more
        await press(r, '反');
        expect(sent).toHaveLength(2);
    });

    it.each(['before the second press', 'after it'])('平 twice, the first filled %s, the second 99Q1: does not say that the position is still there', async when => {
        const r = await pane([lots(2)]);
        const fill = () => patchRow(oid(1), { status: 'Filled', deal_quantity: 2 });
        await press(r, '平');
        if (when.startsWith('before')) fill();
        await press(r, '平');
        if (when.startsWith('after')) fill();
        refuse('99Q1', MORE, 2);
        expect(lastNotice()).toMatchObject({ title: '平倉沒有成立 TMFA7', body: expect.stringContaining('可能已由前一筆平倉處理，請核對持倉') });
        expect(m.notices.some(n => (n.title + n.body).includes('部位還在'))).toBe(false);
        show([]);
        expect(m.notices.some(n => (n.title + n.body).includes('部位還在'))).toBe(false);
    });

    it('平 twice, the first filled and shown, the second 99Q1: the same', async () => {
        const r = await pane([lots(2)]);
        await press(r, '平');
        await press(r, '平');
        patchRow(oid(1), { status: 'Filled', deal_quantity: 2 });
        show([]);
        refuse('99Q1', MORE, 2);
        expect(lastNotice().title).toBe('平倉沒有成立 TMFA7');
    });

    it.each([['working', 0], ['filled', 1]])('a stop exit was first (%s): the same', async (status, filled) => {
        const r = await pane([lots(1)]);
        m.exits = [{ id: 'e', at: Date.now() - 500, account: F, market: 'futures', orderCode: 'TMFA7', action: 'Sell', status, quantity: 1, filled }];
        await press(r, '平');
        refuse('99Q1', MORE);
        expect(lastNotice().title).toBe('平倉沒有成立 TMFA7');
    });

    it('平 twice, both refused: the last one says that the position is still there', async () => {
        const r = await pane([lots(1)]);
        await press(r, '平');
        await press(r, '平');
        refuse('99QI', RISK, 1);
        refuse('99QI', RISK, 2);
        expect(lastNotice().title).toBe('平倉失敗，部位還在 TMFA7');
    });

    it('both parts of a stock close refused: one notice', async () => {
        const r = await pane([shares(1500)]);
        await press(r, '平');
        const n = m.notices.length;
        patchRow(oid(1), { status: 'Failed', status_code: '88', msg: '庫存不足' });
        patchRow(oid(2), { status: 'Failed', status_code: '88', msg: '庫存不足' });
        expect(m.notices.slice(n).map(x => x.title)).toEqual(['平倉失敗，部位還在 2330']);
    });

    it.each([['odd shares', 2, '500 股'], ['whole lots', 1, '1張']])('1,500 shares, only the %s are refused: says which part', async (_n, n, part) => {
        const r = await pane([shares(1500)]);
        await press(r, '平');
        show([shares(n === 2 ? 500 : 1000)]);
        patchRow(oid(3 - n), { status: 'Filled', deal_quantity: n === 2 ? 1 : 500 });
        patchRow(oid(n), { status: 'Failed', status_code: '88', msg: '庫存不足' });
        expect(lastNotice().title).toBe('平倉有一部分失敗 2330');
        const body = plainText(lastNotice().body).replace(/\s/g, '');
        expect(body).toContain(`${part.replace(/\s/g, '')}沒有成立：庫存不足`);
        expect(body).toContain('已成交');
        expect(body).not.toContain('完全沒有成交');
    });
});
