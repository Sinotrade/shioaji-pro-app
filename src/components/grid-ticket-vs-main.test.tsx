import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 對照 main：同一個狀態分別用 main（src/test/grid-main-judgement.ts）和新版判斷，新版多送或多刪就失敗。
// 有意改變的只有 INTENDED 這幾種；其他任何一筆多出來的都算錯。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ServerInfo } from '../lib/shioaji';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';
import type { Account } from '../lib/types/portfolio';
const m = vi.hoisted(() => ({ place: vi.fn(), cancel: vi.fn(), cancelMany: vi.fn(), notify: vi.fn(), close: '100' }));
const h = vi.hoisted(() => {
    const account = (account_type: string, account_id: string) => ({ account_type, broker_id: 'F002', account_id, signed: true, person_id: '', username: '' });
    const accounts = { A: account('F', '9801234'), B: account('F', '9805678'), S: account('S', '7700001') };
    return { accounts, selected: accounts.A };
});
vi.mock('../lib/account-store', () => ({
    getAccountState: () => ({ accounts: Object.values(h.accounts), selectedStock: h.accounts.S, selectedFutures: h.selected, loaded: true }), useAccounts: () => ({}),
}));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: async () => true, accountConfirmLabel: () => '' }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: true }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: m.cancel, cancelOrders: m.cancelMany, placeFuturesOrder: m.place, placeStockOrder: m.place, fetchInfo: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: m.notify, isFuturesContract: (c: { security_type: string }) => c.security_type !== 'STK' }));
vi.mock('../lib/stream', () => ({ getAliasFor: (code: string) => ({ TXFA7: 'TXFR1', TXFB7: 'TXFR1' })[code], getStreamStatus: () => 'live' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code ? { tick: { close: m.close } } : undefined), useTradingLive: () => true }));
vi.mock('../lib/utils/ticksize', () => ({ stepPrice: (_c: unknown, p: number, step: number) => p + step, roundToTick: (_c: unknown, p: number) => p }));
import { GridTicket, recordGridOwner } from './grid-ticket';
import { mainCancelAll, mainFollow, type MainState } from '../test/grid-main-judgement';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';
import { isOddLot } from '../lib/odd-lot';
import { plainText } from '../lib/privacy';

/** 有意改變的：main 會擋，但確定是不相干的單 */
const INTENDED = ['已換月：確定是另一個實際月份的委託', '別的帳戶的不明單', '整股與零股的不明單分開'] as const;
type Intended = (typeof INTENDED)[number];
const SEEDS = 150;

const future = (code: string, target_code: string | null = null) => ({ code, target_code, security_type: 'FUT', exchange: 'TAIFEX', reference: 100, limit_up: 0, limit_down: 0 }) as unknown as ContractInfo;
const R1 = future('TXFR1', 'TXFA7'), ROLLED = future('TXFR1', 'TXFB7'), UNRESOLVED = future('TXFR1'), A7 = future('TXFA7');
const STOCK = { code: '2330', security_type: 'STK', exchange: 'TSE', reference: 100, limit_up: 0, limit_down: 0 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
let rows: Trade[] = [];
let contract = A7;
const el = () => createElement(GridTicket, { panelId: 'p1', contract, trades: [...rows] });
const show = (c = contract) => act(async () => { contract = c; view.update(el()); });
const btn = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
const click = (label: string) => act(async () => { await btn(label).props.onClick(); });
const following = () => text(btn('動態跟隨')).includes('動態跟隨中');
const start = async () => { if (btn('解鎖鋪單')) await click('解鎖鋪單'); if (!following()) await click('動態跟隨現價'); };
const notices = () => m.notify.mock.calls.map(([n]) => `${plainText(n.title)}｜${plainText(n.body ?? '')}`);

interface Listed { id: string; price: number; code: string; target_code?: string; status?: string; status_code?: string; odd?: boolean; seqno?: string; ordno?: string; action?: string; tag?: string }
const account = (c = contract) => (c.security_type === 'STK' ? h.accounts.S : h.selected) as Account;
const listed = ({ id, price, code, target_code, status = 'Submitted', status_code = '', odd, seqno = '', ordno = '', action = 'Buy', tag = '' }: Listed) => ({
    account: account(), contract: { code, target_code, security_type: contract.security_type },
    order: { id, seqno, ordno, account: account(), action, price, quantity: 1, custom_field: tag, ...(contract.security_type === 'STK' ? { order_lot: odd ? 'IntradayOdd' : 'Common' } : {}) },
    status: { status, status_code },
}) as unknown as Trade;

let unsure: { code: string; target?: string | null; account_id: string; odd: boolean; side: string; price: number }[] = [];
const oddNow = () => contract.security_type === 'STK' && view.root.findAllByType('button').some(b => b.props.role === 'radio' && b.props['aria-checked'] && text(b) === '盤中零股');
const state = (levels = 5): MainState => ({
    trades: [...rows], account: account(), owner: 'grid:p1', contract, futures: contract.security_type === 'FUT', side: 'Buy', odd: oddNow(),
    desired: Array.from({ length: levels }, (_, i) => Number(m.close) - 1 - i), unsure: [...unsure],
});
const month = (c: { code?: string; target_code?: string | null; target?: string | null }) => {
    const real = /R[12]$/.test(c.code ?? '') ? c.target_code ?? c.target : c.code;
    return real || undefined;
};
const otherMonth = (a: string | undefined, b: string | undefined) => !!a && !!b && a !== b;

let seen: Map<Intended, number>;
/** 走一輪，新版送的、刪的都要是 main 在同一個狀態下也會做的 */
const tick = async (levels = 5) => {
    const now = state(levels);
    const main = mainFollow(now);
    m.place.mockClear();
    m.cancel.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    const sent = m.place.mock.calls.map(c => c[1].price as number), cancelled = m.cancel.mock.calls.map(c => c[0] as string);
    const extra: string[] = cancelled.filter(id => !main.cancel.includes(id)).map(id => `多刪 ${id}`);
    for (const price of sent) {
        const why: (Intended | undefined)[] = [
            ...main.lost.map(e => otherMonth(month(e), month(contract)) ? INTENDED[0] : undefined),
            // 列表沒寫月份時，看認出它的那筆送出紀錄
            ...main.have(price).map(t => otherMonth(month(t.contract) ?? month(main.owned.get(t) ?? {}), month(contract)) ? INTENDED[0] : undefined),
            ...main.unsure(price).map(u => {
                const s = u as (typeof unsure)[number];
                return s.account_id !== now.account.account_id ? INTENDED[1] : s.odd !== now.odd ? INTENDED[2] : otherMonth(month(s), month(contract)) ? INTENDED[0] : undefined;
            }),
        ];
        if (why.includes(undefined) || !now.desired.includes(price)) extra.push(`多送 ${price}`);
        else for (const name of new Set(why as Intended[])) seen.set(name, (seen.get(name) ?? 0) + 1);
    }
    expect(extra, JSON.stringify({ contract: [contract.code, contract.target_code], close: m.close, lost: main.lost, rows, store: localStorage.getItem('sj-pro-grid-owners'), sent, cancelled }, null, 1)).toEqual([]);
    await show();
    return { sent, cancelled, main };
};
const cancelAll = async () => {
    const main = mainCancelAll(state());
    m.cancelMany.mockClear();
    await click('全撤');
    const asked = m.cancelMany.mock.calls.flatMap(c => c[0] as string[]);
    expect(asked.filter(id => !main.includes(id)), JSON.stringify({ contract: contract.code, rows, store: localStorage.getItem('sj-pro-grid-owners') }, null, 1)).toEqual([]);
    return asked;
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    rows = [];
    unsure = [];
    seen = new Map();
    h.selected = h.accounts.A;
    m.close = '100';
    m.cancel.mockImplementation(async (id: string) => { rows = rows.map(t => t.order.id === id ? { ...t, status: { ...t.status, status: 'Cancelled' } } as Trade : t); });
    m.cancelMany.mockImplementation(async (ids: string[]) => ids.map(() => ({ status: 'fulfilled', value: { status: { status: 'Cancelled' } } })));
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });
const mount = async (c: ContractInfo) => { contract = c; await act(async () => { view = create(el()); }); };
const setLevels = (v: string) => act(async () => { view.root.findAllByType('input')[1]!.props.onChange({ target: { value: v } }); });
const LOST = '鋪單跟隨已停止｜有 1 筆本面板送出的委託在委託列表找不到或無法確認是哪一筆、是否有效，沒有再補單。請到委託面板按「更新」核對並刪單；仍無法確認時，這個時段不能再用跟隨';

it.each([
    ['另一個代碼、不知道月份', { code: 'TXFR1' }],
    ['另一個代碼', { code: 'TXFR1', target_code: 'TXFA7' }],
    ['同一個代碼', { code: 'TXFA7' }],
])('只設一檔，99 在列表上是空白佔位（%s）：現價移到 101 不補 100，過 15 秒停下請使用者核對', async (_what, code) => {
    await mount(A7);
    await setLevels('1');
    m.place.mockImplementationOnce(async (_c, o) => ({ order: { ...o, id: 'x99' }, status: { status: 'PendingSubmit' } }));
    await start();
    expect((await tick(1)).sent).toEqual([99]);
    rows = [listed({ id: 'x99', price: 99, status: 'Inactive', ...code })];
    m.close = '101';
    await show();
    for (let i = 0; i < 8; i += 1) expect(await tick(1)).toMatchObject({ sent: [], cancelled: [] });
    expect(notices()).toEqual([LOST]);
    // 重新啟動也一樣
    await start();
    for (let i = 0; i < 8; i += 1) expect(await tick(1)).toMatchObject({ sent: [], cancelled: [] });
    expect(await cancelAll()).toEqual([]);
    expect(notices().at(-1)).toContain('鋪單沒有全部撤完');
});

it('短暫的空白佔位不會讓跟隨停下：有確定狀態後照常撤舊補新', async () => {
    await mount(A7);
    await setLevels('1');
    m.place.mockImplementation(async (_c, o) => { rows = [...rows, listed({ id: `n${o.price}`, price: o.price, code: 'TXFA7', status: 'Inactive' })]; return { order: { ...o, id: `n${o.price}` } }; });
    await start();
    expect((await tick(1)).sent).toEqual([99]);
    m.close = '101';
    await show();
    for (let i = 0; i < 4; i += 1) expect((await tick(1)).sent).toEqual([]);
    rows = [listed({ id: 'n99', price: 99, code: 'TXFA7' })];
    await show();
    expect(await tick(1)).toMatchObject({ cancelled: ['n99'], sent: [100] });
    expect(notices()).toEqual([]);
});

it.each(['跟隨', '全撤'])('同編號有零股、整股兩筆自己的紀錄，只剩第三筆：%s不刪它', async how => {
    await mount(STOCK);
    recordGridOwner(h.accounts.S as Account, 'late99', 'grid:p1', { code: '2330', action: 'Buy', odd: true, seqno: '006789' });
    recordGridOwner(h.accounts.S as Account, 'late99', 'grid:p1', { code: '2330', action: 'Buy', odd: false });
    rows = [listed({ id: 'late99', price: 90, code: '2330', seqno: '006789', ordno: 'Q9999' })];
    await show();
    if (how === '全撤') { expect(await cancelAll()).toEqual([]); return; }
    await start();
    for (let i = 0; i < 8; i += 1) expect(await tick()).toMatchObject({ sent: [], cancelled: [] });
    expect(notices()).toHaveLength(1);
    expect(localStorage.getItem('sj-pro-grid-owners')).not.toContain('Q9999');
});

it.each(['跟隨', '全撤'])('同編號有兩筆自己的紀錄，一筆已知書號、一筆還沒有：剩下第三筆的書號不同，%s不刪它', async how => {
    await mount(STOCK);
    for (const ordno of ['V0001', '']) recordGridOwner(h.accounts.S as Account, 'x1', 'grid:p1', { code: '2330', action: 'Buy', odd: false, ordno });
    rows = [listed({ id: 'x1', price: 90, code: '2330', ordno: 'Q9999' })];
    await show();
    if (how === '全撤') { expect(await cancelAll()).toEqual([]); return; }
    await start();
    for (let i = 0; i < 8; i += 1) expect(await tick()).toMatchObject({ sent: [], cancelled: [] });
    expect(notices()).toHaveLength(1);
});

it('同編號有兩筆自己的紀錄，其中一筆的書號對得上：那一筆照常刪', async () => {
    await mount(STOCK);
    for (const ordno of ['V0001', 'V0002']) recordGridOwner(h.accounts.S as Account, 'x1', 'grid:p1', { code: '2330', action: 'Buy', odd: false, ordno });
    rows = ['V0001', 'V0002'].map((ordno, i) => listed({ id: 'x1', price: 90 + i, code: '2330', ordno }));
    await show();
    await start();
    expect(new Set((await tick()).cancelled)).toEqual(new Set(['x1']));
});

it('隨機狀態與操作：新版不比 main 多送或多刪', async () => {
    const total = { sent: 0, cancelled: 0, all: 0, blankMoved: 0, reusedUnits: 0 };
    const intended = new Map<Intended, number>();
    for (let seed = 1; seed <= SEEDS; seed += 1) {
        let x = seed * 2654435761 >>> 0;
        const rnd = (n: number) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n); };
        const pick = <T,>(of: readonly T[]) => of[rnd(of.length)]!;
        const stock = rnd(3) === 0;
        rows = [];
        unsure = [];
        h.selected = h.accounts.A;
        m.close = '100';
        localStorage.setItem('sj-pro-grid-owners', '{}');
        const ids = ['x1', 'x2', 'x3'];
        const books = ['', '', 'V0001', 'V0002'];
        const codes = (): Pick<Listed, 'code' | 'target_code'> => stock ? { code: '2330' }
            : pick([{ code: 'TXFA7' }, { code: 'TXFA7' }, { code: 'TXFR1' }, { code: 'TXFR1', target_code: 'TXFA7' }, { code: 'TXFR1', target_code: 'TXFB7' }]);
        const randomRow = (over: Partial<Listed> = {}) => listed({ id: pick(ids), price: 92 + rnd(12), ...codes(), odd: rnd(3) === 0, ordno: pick(books), seqno: pick(['', '', '006789']),
            tag: pick(['', '', 'sjgrid']), action: rnd(8) ? 'Buy' : 'Sell', ...pick([{}, {}, {}, { status: 'Inactive' }, { status: 'Inactive' }, { status: 'Inactive', status_code: '74010' }, { status: 'Cancelled' }, { status: 'Filled' }]), ...over });
        let n = 0;
        m.place.mockImplementation(async (c: ContractInfo, o: { price: number; order_lot?: string }, a: Account, opts: { beforeDispatch: () => void }) => {
            opts.beforeDispatch();
            if (rnd(5) === 0) {
                unsure.push({ code: c.code, target: c.target_code, account_id: a.account_id, odd: isOddLot(o.order_lot), side: 'Buy', price: o.price });
                throw Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true });
            }
            const id = rnd(5) ? `n${++n}` : pick(ids);
            if (rnd(6)) rows = [...rows, randomRow({ id, price: o.price, action: 'Buy', odd: isOddLot(o.order_lot), ...(rnd(3) ? { code: c.target_code ?? c.code, target_code: undefined } : {}), ...(rnd(3) ? { status: 'Submitted', status_code: '' } : {}) })];
            return { order: { ...o, id, seqno: '' } };
        });
        const panels = stock ? [STOCK] : [A7, A7, R1, UNRESOLVED, ROLLED];
        await mount(pick(panels));
        for (let i = rnd(5); i > 0; i -= 1) {
            recordGridOwner(account(), pick(ids), pick(['grid:p1', 'grid:p1', 'grid:p2']), { code: stock ? '2330' : pick(['TXFA7', 'TXFR1']), action: 'Buy', ordno: pick(books),
                ...(stock ? { odd: rnd(2) === 0 } : pick([{}, { target: 'TXFA7' }, { target: 'TXFB7' }])) });
        }
        rows = Array.from({ length: rnd(4) }, () => randomRow());
        await show();
        for (let step = 0; step < 12; step += 1) {
            const op = rnd(8);
            if (op === 0 && !stock) await show(pick(panels));
            else if (op === 1 && !stock) await act(async () => { h.selected = pick([h.accounts.A, h.accounts.B]); });
            else if ((op === 2 || op === 0) && stock) await click(pick(['整股', '盤中零股']));
            else if (op <= 4) m.close = String(97 + rnd(8));
            else if (op === 5 && rows.length) { const i = rnd(rows.length); rows = rnd(3) ? rows.map((t, j) => j === i ? { ...t, status: { ...t.status, status: pick(['Submitted', 'Inactive', 'Filled']), status_code: '' } } as Trade : t) : rows.filter((_, j) => j !== i); }
            else if (op >= 6) { if (following()) await click('動態跟隨中'); await act(async () => { await vi.advanceTimersByTimeAsync(16_000); }); } // 過了剛送出的保護期
            await show();
            await start();
            const s = state();
            const store = Object.values(JSON.parse(localStorage.getItem('sj-pro-grid-owners')!) as Record<string, Record<string, { owner: string; odd?: boolean }>>).flatMap(a => Object.entries(a));
            if (rows.some(t => t.status.status === 'Inactive' && !t.status.status_code && !s.desired.includes(t.order.price) && store.some(([k]) => k.split('#')[0] === t.order.id))) total.blankMoved += 1;
            if (store.some(([k, e]) => k.includes('#') && store.some(([j, f]) => j === k.split('#')[0] && f.odd !== e.odd))) total.reusedUnits += 1;
            const done = await tick();
            total.sent += done.sent.length;
            total.cancelled += done.cancelled.length;
        }
        total.all += (await cancelAll()).length;
        await act(async () => { view.unmount(); });
    }
    for (const [k, v] of seen) intended.set(k, v);
    // 不是因為都沒動作才通過；兩個案例的情況都走到；有意改變的每一種都真的出現過
    expect(total.sent).toBeGreaterThan(150);
    expect(total.cancelled).toBeGreaterThan(30);
    expect(total.all).toBeGreaterThan(10);
    expect(total.blankMoved).toBeGreaterThan(30);
    expect(total.reusedUnits).toBeGreaterThan(10);
    expect([...intended.keys()].sort()).toEqual([...INTENDED].sort());
}, 60_000);
