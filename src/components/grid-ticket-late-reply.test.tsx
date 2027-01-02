import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 網格：前一筆的結果在停止、切換、重新啟動之後才回來。同帳戶、同實際合約、同環境才算同一筆的範圍。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerInfo } from '../lib/shioaji';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';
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
import { GridTicket } from './grid-ticket';
import { gridSendText } from '../lib/grid-order-scope';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';
import { plainText, setPrivacyMode } from '../lib/privacy';

const future = (code: string, target_code: string | null = null) => ({ code, target_code, security_type: 'FUT', exchange: 'TAIFEX', reference: 100, limit_up: 0, limit_down: 0 }) as unknown as ContractInfo;
const TMF = future('TMFA7');
const STOCK = { code: '2330', security_type: 'STK', exchange: 'TSE', reference: 100, limit_up: 0, limit_down: 0 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const btn = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
const click = (label: string) => act(async () => { await btn(label).props.onClick(); });
const setQty = (value: string) => act(async () => { view.root.findAllByType('input')[3]!.props.onChange({ target: { value } }); });
/** 委託列表：只列目前環境的，每 2.5 秒更新一次 */
let rows: { simulation: boolean; trade: Trade }[] = [];
let simulation = true;
let shown!: ContractInfo;
const listed = () => rows.filter(r => r.simulation === simulation).map(r => r.trade);
const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= 2_500) {
        await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(left, 2_500)); });
        await show(shown);
    }
};
const following = () => text(btn('動態跟隨')).includes('動態跟隨中');
const notices = () => m.notify.mock.calls.map(([n]) => ({ title: plainText(n.title), body: plainText(n.body ?? '') }));
const stops = () => notices().filter(n => n.title === '鋪單跟隨已停止').map(n => n.body);
const element = (contract: ContractInfo) => { shown = contract; return createElement(GridTicket, { panelId: 'p1', contract, trades: listed() }); };
const show = (contract: ContractInfo) => act(async () => { view.update(element(contract)); });
const select = (account: 'A' | 'B') => act(async () => { h.selected = h.accounts[account]; });
const learn = (next: boolean) => act(async () => { simulation = next; observeServerInfo(beginServerInfoRequest(), { simulation: next } as ServerInfo); });

/** 刪掉的委託仍在列表上，狀態是已取消 */
const cancelled = (id: string) => {
    for (const r of rows) if (r.trade.order.id === id && r.simulation === simulation) r.trade = { ...r.trade, status: { ...r.trade.status, status: 'Cancelled' } };
};

/** 實際送出的：合約照 shioaji.ts 的 orderableKey 換成實際月份 */
let sent: string[] = [];
let reply!: { resolve: (t: unknown) => void; reject: (e: unknown) => void };
const record = (c: ContractInfo, o: { action: string; price: number; quantity: number; order_lot?: string }, a: { account_id: string }) => {
    const code = c.target_code && /R[12]$/.test(c.code) ? c.target_code : c.code;
    sent.push(`${a.account_id} ${code} ${o.action} ${o.quantity}${o.order_lot === 'IntradayOdd' ? '股' : ''} @${o.price}`);
};
const at99 = () => sent.filter(s => s.endsWith('@99'));

/** 送出 99 後停在路上，改每檔量而停止 */
const sendFirst = async (contract: ContractInfo) => {
    m.place.mockImplementationOnce((c, o, a, opts: { beforeDispatch: () => void }) => {
        opts.beforeDispatch();
        record(c, o, a);
        return new Promise((resolve, reject) => { reply = { resolve, reject }; });
    });
    await act(async () => { view = create(element(contract)); });
    await click('解鎖鋪單');
    await setQty('3');
    await click('動態跟隨現價');
    await wait(2_600);
    expect(at99()).toHaveLength(1);
    await setQty('4');
    expect(following()).toBe(false);
    m.notify.mockClear();
};
const follow = async () => {
    if (btn('解鎖鋪單')) await click('解鎖鋪單');
    await click('動態跟隨現價');
    expect(following()).toBe(true);
};
const HOW = ['結果不明', '沒有委託編號'] as const;
const answer = (how: (typeof HOW)[number]) => act(async () => {
    if (how === '結果不明') reply.reject(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true }));
    else reply.resolve({});
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    sent = [];
    rows = [];
    simulation = true;
    h.selected = h.accounts.A;
    m.close = '100';
    let n = 0;
    m.cancelMany.mockResolvedValue([]);
    m.cancel.mockImplementation(async (id: string) => { cancelled(id); });
    m.place.mockImplementation(async (c, o, a, opts: { beforeDispatch: () => void }) => {
        opts.beforeDispatch();
        record(c, o, a);
        const order = { ...o, id: `id${++n}`, seqno: `s${n}`, account: a };
        rows.push({ simulation, trade: { account: a, contract: { code: sent.at(-1)!.split(' ')[1] }, order, status: { status: 'Submitted' } } as unknown as Trade });
        return { order };
    });
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
});
afterEach(async () => { await act(async () => view?.unmount()); setPrivacyMode(false); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe.each(HOW)('前一筆%s', how => {
    it('同帳戶、同合約：停下，之後怎麼重新啟動都不重送那一檔', async () => {
        await sendFirst(TMF);
        await follow();
        await answer(how);
        expect(following()).toBe(false);
        await wait(20_000);
        expect(sent).toHaveLength(1);
        await follow();
        await wait(2_600);
        expect(sent).toHaveLength(5);
        expect(at99()).toHaveLength(1);
    });

    it('換帳戶：不停另一個帳戶的跟隨，那個帳戶照樣補同價位；換回來仍不重送', async () => {
        await sendFirst(TMF);
        await select('B');
        await follow();
        await answer(how);
        expect(following()).toBe(true);
        expect(stops()).toEqual([]);
        // 送出後 15 秒內同價位先不補，過了就補
        await wait(20_000);
        expect(at99()).toEqual(['9801234 TMFA7 Buy 3 @99', '9805678 TMFA7 Buy 4 @99']);
        await click('動態跟隨中');
        await select('A');
        await wait(20_000);
        await follow();
        await wait(2_600);
        expect(sent.filter(s => s.startsWith('9801234'))).toEqual(['9801234 TMFA7 Buy 3 @99', ...[98, 97, 96, 95].map(p => `9801234 TMFA7 Buy 4 @${p}`)]);
    });

    it.each([
        ['連續月 → 實際月', future('TXFR1', 'TXFA7'), future('TXFA7')],
        ['實際月 → 連續月', future('TXFA7'), future('TXFR1', 'TXFA7')],
        ['連續月還不知道實際月', future('TXFA7'), future('TXFR1')],
    ])('%s是同一個合約：停下，不重送那一檔', async (_what, from, to) => {
        await sendFirst(from);
        await show(to);
        await follow();
        await answer(how);
        expect(following()).toBe(false);
        expect(stops()).toHaveLength(1);
        await follow();
        await wait(20_000);
        expect(at99()).toHaveLength(1);
        expect(sent.length).toBeGreaterThan(1);
    });

    it.each([
        ['不同月份', future('TXFB7')],
        ['同一個連續月代碼已經換月', future('TXFR1', 'TXFB7')],
    ])('%s是另一個合約：不停，也不漏同價位', async (_what, to) => {
        await sendFirst(future('TXFR1', 'TXFA7'));
        await show(future('TXFB7')); // 離開原本的代碼，近期送單記錄跟著清掉
        await show(to);
        await follow();
        await answer(how);
        expect(following()).toBe(true);
        await wait(2_600);
        expect(at99()).toEqual(['9801234 TXFA7 Buy 3 @99', '9801234 TXFB7 Buy 4 @99']);
    });

    it('換環境後才回報：算在送出時的環境', async () => {
        await sendFirst(TMF);
        await learn(false);
        await follow();
        await answer(how);
        expect(following()).toBe(true);
        await wait(20_000);
        expect(at99()).toHaveLength(2); // 正式環境照樣補
        await click('動態跟隨中');
        await learn(true);
        sent = [];
        await wait(20_000);
        await follow();
        await wait(2_600);
        expect(at99()).toEqual([]); // 模擬環境的那一檔不重送
    });

    it('換買賣邊：同帳戶同合約照樣停一次；那一檔只擋原本的方向', async () => {
        await sendFirst(TMF);
        await click('賣出鋪單');
        await follow();
        await answer(how);
        expect(following()).toBe(false);
        m.close = '98';
        await wait(20_000);
        await follow();
        await wait(2_600);
        expect(at99()).toEqual(['9801234 TMFA7 Buy 3 @99', '9801234 TMFA7 Sell 4 @99']);
    });

    it('整股與零股分開：不漏零股的同價位，換回整股仍不重送', async () => {
        await sendFirst(STOCK);
        await click('盤中零股');
        await answer(how);
        await wait(20_000);
        await follow();
        await wait(2_600);
        expect(at99()).toEqual(['7700001 2330 Buy 3 @99', '7700001 2330 Buy 1股 @99']);
        await click('整股');
        await wait(20_000);
        sent = [];
        await follow();
        await wait(2_600);
        expect(at99()).toEqual([]);
        expect(sent).toHaveLength(4);
    });
});

describe('前一筆結果不明，但有委託編號', () => {
    it.each([
        ['同一個代碼', TMF, TMF],
        ['連續月 → 實際月', future('TXFR1', 'TXFA7'), future('TXFA7')],
        ['實際月 → 連續月', future('TXFA7'), future('TXFR1', 'TXFA7')],
    ])('%s：停下；列表上還沒有它時，重新啟動也不重送', async (_what, from, to) => {
        await sendFirst(from);
        await show(to);
        await follow();
        await act(async () => { reply.reject(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true, orderId: 'late99' })); });
        expect(following()).toBe(false);
        await follow();
        await wait(40_000);
        expect(at99()).toHaveLength(1);
    });
});

describe('手動鋪單留下的不明價位', () => {
    const layUnknown = async (contract: ContractInfo) => {
        m.place.mockImplementationOnce(async (c, o, a) => { record(c, o, a); throw Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true }); });
        await act(async () => { view = create(element(contract)); });
        await click('解鎖鋪單');
        await click('鋪 ');
        expect(sent).toHaveLength(1);
        expect(btn('全撤').props.disabled).toBe(false);
    };

    it('同一個實際合約：跟隨先停一次，寫出是哪一筆，之後不重送', async () => {
        await layUnknown(future('TXFR1', 'TXFA7'));
        expect(notices()[0]!.title).toBe('鋪單 TXFR1（TXFA7）買 1 口 @99.00 結果不確定');
        await show(future('TXFA7'));
        expect(btn('全撤').props.disabled).toBe(false);
        m.notify.mockClear();
        await follow();
        await wait(2_600);
        expect(stops()).toEqual(['TXFR1（TXFA7）買 1 口 @99.00 送出的結果不確定，可能已成立，沒有再補單。請先到委託面板按「更新」核對；確認後可以重新啟動，那一檔不會再送']);
        await follow();
        await wait(20_000);
        expect(at99()).toHaveLength(1);
    });

    it('別的帳戶：跟隨不停，全撤也不算它', async () => {
        await layUnknown(TMF);
        await select('B');
        await show({ ...TMF });
        expect(btn('全撤').props.disabled).toBe(true);
        await follow();
        await wait(20_000);
        expect(stops().filter(b => b.includes('不確定'))).toEqual([]);
        expect(at99()).toHaveLength(2);
    });
});

describe('通知寫出是哪一筆', () => {
    it('同帳戶、跟隨中：商品、方向、數量，不寫帳戶', async () => {
        await sendFirst(TMF);
        await follow();
        await answer('結果不明');
        expect(notices().map(n => n.title)).toEqual(['鋪單跟隨 TMFA7 買 3 口 @99.00 結果不確定', '鋪單跟隨已停止']);
        expect(stops()).toEqual(['TMFA7 買 3 口 @99.00 結果不確定，已停止跟隨；請先核對委託']);
    });

    it('同帳戶、跟隨中，沒有委託編號', async () => {
        await sendFirst(TMF);
        await follow();
        await answer('沒有委託編號');
        expect(notices()).toEqual([{ title: '鋪單跟隨已停止', body: 'TMFA7 買 3 口 @99.00 已送出，但伺服器沒有回委託編號，之後認不出這一筆，已停止跟隨；請到委託面板核對' }]);
    });

    it('換到別的帳戶：加上遮蔽後的帳戶', async () => {
        await sendFirst(TMF);
        await select('B');
        await follow();
        await answer('沒有委託編號');
        expect(notices()).toEqual([{ title: '鋪單跟隨：沒有委託編號', body: 'TMFA7 買 3 口 @99.00（帳戶 F002-***1234）已送出，但伺服器沒有回委託編號，之後認不出這一筆；請到委託面板核對' }]);
    });

    it('換到別的帳戶，隱私模式只留末兩碼；結果不明', async () => {
        await sendFirst(TMF);
        await select('B');
        await act(async () => { setPrivacyMode(true); });
        await answer('結果不明');
        expect(notices().map(n => n.title)).toEqual(['鋪單跟隨 TMFA7 買 3 口 @99.00（帳戶 F002-•••••34）結果不確定']);
        expect(JSON.stringify(m.notify.mock.calls)).not.toContain('1234');
    });

    it('換到別的商品，寫原本的商品與單位', async () => {
        await sendFirst(STOCK);
        await show({ ...STOCK, code: '2317' });
        await answer('沒有委託編號');
        expect(notices()).toEqual([{ title: '鋪單跟隨：沒有委託編號', body: expect.stringContaining('2330 買 3 張 @99.00 已送出') }]);
    });
});

type Row = { id: string; price: number; code: string; target_code?: string; status?: string; status_code?: string; account?: 'A' | 'B'; simulation?: boolean; ordno?: string; seqno?: string; quantity?: number; ageMs?: number };
/** 期貨委託列：沒有標記 */
const row = ({ id, price, code, target_code, status = 'Submitted', status_code = '', account = 'A', simulation: sim = true, ordno, seqno = `s-${id}`, quantity = 3, ageMs }: Row) => ({ simulation: sim, trade: {
    account: h.accounts[account], contract: { code, target_code, security_type: 'FUT' },
    order: { id, seqno, ordno, account: h.accounts[account], action: 'Buy', price, quantity, custom_field: '' },
    status: { status, status_code, ...(ageMs === undefined ? {} : { order_ts: (Date.now() - ageMs) / 1000 }) },
} as unknown as Trade });
const fail = (orderId?: string) => act(async () => { reply.reject(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true, orderId })); });
const R1 = future('TXFR1', 'TXFA7'), A7 = future('TXFA7'), UNRESOLVED = future('TXFR1');

describe.each([['有委託編號', 'late99'], ['沒有委託編號', undefined]])('同一個實際合約，前一筆結果不明、%s', (_id, orderId) => {
    describe.each([
        ['連續月 → 實際月', R1, A7], ['實際月 → 連續月', A7, R1], ['實際月 → 未知月份', A7, UNRESOLVED], ['未知月份 → 實際月', UNRESOLVED, A7],
        ['都是實際月', A7, A7], ['都是連續月', R1, R1],
    ])('%s', (_what, from, to) => {
        it.each([
            ['列表沒有這一筆', undefined],
            ['列表寫連續月與實際月份', { code: 'TXFR1', target_code: 'TXFA7' }],
            ['列表只寫連續月', { code: 'TXFR1' }],
            ['列表寫實際月份', { code: 'TXFA7' }],
        ])('%s：停一次，怎麼重新啟動都不重送那一檔，也不刪它', async (_listed, code: { code: string; target_code?: string } | undefined) => {
            await sendFirst(from);
            await show(to);
            await follow();
            if (code) rows.push(row({ id: 'late99', price: 99, status: 'Inactive', status_code: '74010', ...code }));
            await show(to);
            await fail(orderId);
            expect(following()).toBe(false);
            expect(btn('全撤').props.disabled).toBe(false);
            for (let i = 0; i < 2; i += 1) {
                await wait(20_000);
                if (!following()) await follow();
            }
            await wait(5_000);
            expect(at99()).toHaveLength(1);
            expect(m.cancel).not.toHaveBeenCalled();
            // 找不到的那一筆核對前整個不補；其他情況只少那一檔
            // 認不出是那一筆也算找不到：送的是 TXFA7，列表只寫 TXFR1
            const unmatched = !code || (from === A7 && code.code === 'TXFR1' && !('target_code' in code));
            expect(sent).toHaveLength(orderId && unmatched ? 1 : 5);
        });
    });
});

it('列表上還是空白佔位的不明委託：那一檔不重送', async () => {
    await sendFirst(A7);
    rows.push(row({ id: 'late99', price: 99, code: 'TXFA7', status: 'Inactive' }));
    await follow();
    await fail('late99');
    await wait(20_000);
    await follow();
    await wait(20_000);
    expect(at99()).toHaveLength(1);
});

const LOST = '有 1 筆本面板送出的委託在委託列表找不到或無法確認是哪一筆、是否有效，沒有再補單。請到委託面板按「更新」核對並刪單；仍無法確認時，這個時段不能再用跟隨';
describe('自動刪單只刪確定的', () => {
    it('別的環境的舊回覆帶著相同編號：不刪目前環境的那一張，也不停；切回去仍不重送', async () => {
        await sendFirst(TMF);
        await learn(false);
        rows.push(row({ id: 'late99', price: 90, code: 'TMFA7', simulation: false }));
        await show(TMF);
        await follow();
        await fail('late99');
        await wait(40_000);
        expect(m.cancel).not.toHaveBeenCalled();
        expect(following()).toBe(true);
        expect(at99()).toHaveLength(2);
        await click('全撤');
        expect(m.cancelMany.mock.calls.flatMap(c => c[0])).not.toContain('late99');
        await learn(true);
        await show(TMF);
        sent = [];
        await follow();
        await wait(20_000);
        expect(at99()).toEqual([]);
    });

    it('別的環境的舊回覆，列表沒有相同編號：不會被當成找不到的委託而停下', async () => {
        await sendFirst(TMF);
        await learn(false);
        await follow();
        await fail('late99');
        await wait(40_000);
        expect(following()).toBe(true);
        expect(stops()).toEqual([]);
        expect(at99()).toHaveLength(2);
    });

    it('送出後環境變成未知才回覆：仍記在送出時的環境', async () => {
        await sendFirst(TMF);
        await act(async () => { forgetServerInfo(''); });
        await fail('late99');
        rows.push(row({ id: 'late99', price: 90, code: 'TMFA7', simulation: false }));
        await learn(false);
        await show(TMF);
        await follow();
        await wait(20_000);
        expect(m.cancel).not.toHaveBeenCalled();
        expect(at99()).toHaveLength(2);
    });

    it.each([
        ['列表用另一個代碼', R1, A7, { code: 'TXFR1', target_code: 'TXFA7' }],
        ['不知道實際月份', UNRESOLVED, UNRESOLVED, { code: 'TXFA7' }],
    ])('%s：價格移開後不刪也不補，停下說明', async (_what, from, to, code) => {
        await sendFirst(from);
        await show(to);
        rows.push(row({ id: 'late99', price: 99, ...code }));
        await fail('late99');
        m.close = '110';
        await show(to);
        await follow();
        await wait(20_000);
        expect(m.cancel).not.toHaveBeenCalled();
        expect(sent).toHaveLength(1);
        expect(stops()).toEqual(['有 1 筆本面板送出的委託無法確認是目前的合約或環境，沒有自動刪除，也沒有再補單。請到委託面板核對並刪單，再重新啟動']);
    });

    it('送出時是實際月，列表只寫連續月：算找不到，價格移開後不刪也不補', async () => {
        await sendFirst(A7);
        rows.push(row({ id: 'late99', price: 99, code: 'TXFR1' }));
        await fail('late99');
        m.close = '110';
        await show(R1);
        await follow();
        await wait(20_000);
        expect(m.cancel).not.toHaveBeenCalled();
        expect(sent).toHaveLength(1);
        expect(stops()).toEqual([LOST]);
    });

    it.each([
        ['在實際月面板列成連續月', R1, A7, { code: 'TXFR1', target_code: 'TXFA7' }, '在列表上是另一個合約代碼'],
        ['在連續月面板只列連續月，送出時是實際月', A7, R1, { code: 'TXFR1' }, '在委託列表找不到或無法確認是哪一筆'],
    ])('全撤不刪列表用另一個代碼的，說出還有一筆：%s', async (_what, from, to, code, said) => {
        await sendFirst(from);
        await show(to);
        rows.push(row({ id: 'late99', price: 99, ...code }));
        await fail('late99');
        await show(to);
        await click('全撤');
        expect(m.cancelMany).not.toHaveBeenCalled();
        expect(notices().at(-1)).toEqual({ title: '鋪單沒有全部撤完', body: `1 筆本面板送出的委託${said}，沒有刪除。請到委託面板按「更新」核對並刪單。` });
    });
});

it.each([
    ['實際月', A7, { code: 'TXFA7' }], ['連續月，列表寫實際月份', R1, { code: 'TXFA7' }],
    ['連續月，列表寫連續月與實際月份', R1, { code: 'TXFR1', target_code: 'TXFA7' }], ['連續月，列表只寫連續月', R1, { code: 'TXFR1' }],
])('正常跟隨（%s）：價格移動照常撤舊補新', async (_what, contract, code) => {
    await act(async () => { view = create(element(contract)); });
    await click('解鎖鋪單');
    await click('動態跟隨現價');
    const relabel = () => { for (const r of rows) r.trade = { ...r.trade, contract: code as Trade['contract'], order: { ...r.trade.order, custom_field: '' } }; };
    for (const price of ['100', '101', '103']) {
        m.close = price;
        await show(contract);
        for (let i = 0; i < 4; i += 1) { await wait(2_500); relabel(); await show(contract); }
    }
    expect(notices()).toEqual([]);
    expect(sent.map(s => Number(s.split('@')[1]))).toEqual([99, 98, 97, 96, 95, 100, 102, 101]);
    expect(rows.filter(r => r.trade.status.status === 'Submitted').map(r => r.trade.order.price).sort((a, b) => a - b)).toEqual([98, 99, 100, 101, 102]);
    expect(stops()).toEqual([]);
});

it.each(HOW)('新跟隨的環境暫時未知時，別的環境的舊回覆（%s）不停掉它', async how => {
    await sendFirst(TMF);
    await learn(false);
    await follow();
    await act(async () => { forgetServerInfo(''); });
    await answer(how);
    await learn(false);
    expect(following()).toBe(true);
    await wait(20_000);
    expect(stops()).toEqual([]);
    expect(at99()).toHaveLength(2);
});

describe('通知寫出是哪個環境的舊單', () => {
    it.each([[true, '模擬'], [false, '正式']])('送出時 simulation=%s', async (sim, name) => {
        await learn(sim);
        await sendFirst(TMF);
        await learn(!sim);
        await follow();
        await answer('結果不明');
        expect(notices().map(n => n.title)).toEqual([`鋪單跟隨 TMFA7 買 3 口 @99.00（${name}環境的委託）結果不確定`]);
    });

    it('目前環境未知也寫；和帳戶寫在一起', async () => {
        await sendFirst(TMF);
        await select('B');
        await act(async () => { forgetServerInfo(''); });
        await answer('沒有委託編號');
        expect(notices()[0]!.body).toMatch(/^TMFA7 買 3 口 @99\.00（模擬環境的委託，帳戶 F002-\*\*\*1234）已送出/);
    });

    it('送出時還不知道環境：明白寫出', () => {
        const send = { account: h.accounts.A, contract: TMF, side: 'Buy' as const, odd: false, price: 99, quantity: 3 };
        expect(plainText(gridSendText(send, false, true))).toBe('TMFA7 買 3 口 @99.00（送出時的環境未確認）');
    });
});

describe('編號相同、但只是可能的那一列（只寫連續月）', () => {
    /** 送單前就在列表上的別人的單：價格、數量、時間都不同 */
    const stranger = (over: Partial<Row> = {}) => row({ id: 'late99', seqno: '006789', ordno: 'Q9999', price: 98, quantity: 1, ageMs: 1_800_000, code: 'TXFR1', ...over });
    const start = async (over?: Partial<Row>) => {
        rows.push(stranger(over));
        await sendFirst(A7);
        await fail('late99');
        await show(A7);
    };

    it.each([['在場', {}], ['已取消', { status: 'Cancelled' }], ['已成交', { status: 'Filled' }]])('%s：原本那一筆仍算找不到，整個不補；全撤說還有一筆', async (_what, over) => {
        await start(over);
        await follow();
        await wait(40_000);
        expect(sent).toHaveLength(1);
        expect(m.cancel).not.toHaveBeenCalled();
        await click('全撤');
        expect(m.cancelMany.mock.calls.flatMap(c => c[0])).not.toContain('late99');
        expect(notices().at(-1)).toMatchObject({ title: '鋪單沒有全部撤完', body: expect.stringContaining('1 筆本面板送出的委託在委託列表找不到') });
    });

    it('面板換成另一個月份：那一列照樣擋自己的價位，不算這個月份送出的', async () => {
        await start();
        await show(future('TXFB7'));
        await follow();
        m.close = '101';
        await show(future('TXFB7'));
        await wait(40_000);
        expect(stops()).toEqual([]);
        expect(sent.slice(1).map(s => s.split('@')[1])).toEqual(['100', '99', '97', '96']);
        m.close = '110'; // 98 不在檔位內：不是這個月份送的，不用為它停下
        await show(future('TXFB7'));
        m.cancel.mockClear();
        await wait(20_000);
        expect(stops()).toEqual([]);
        expect(m.cancel.mock.calls.flat()).not.toContain('late99');
    });

    it.each(['跟隨', '全撤'])('不學它的書號：它換編號、改寫實際月份後，%s不刪它', async how => {
        await start();
        expect(localStorage.getItem('sj-pro-grid-owners')).not.toContain('Q9999');
        rows = [stranger({ id: 'unrelated', code: 'TXFA7' })];
        m.close = '110';
        await show(A7);
        if (how === '跟隨') { await follow(); await wait(20_000); } else await click('全撤');
        expect(m.cancel).not.toHaveBeenCalled();
        expect(m.cancelMany).not.toHaveBeenCalled();
    });

    it.each([['換成真正的那一筆', false], ['真正的那一筆和它同時列出', true]])('%s：認得自己的，照常補其他檔，不停', async (_what, both) => {
        await start();
        rows = [...(both ? [stranger()] : []), row({ id: 'late99', seqno: '006790', ordno: 'Q0001', price: 99, code: 'TXFA7' })];
        m.notify.mockClear();
        await show(A7);
        await follow();
        await wait(40_000);
        expect(stops()).toEqual([]);
        expect(sent.map(s => s.split('@')[1])).toEqual(both ? ['99', '97', '96', '95'] : ['99', '98', '97', '96', '95']);
        expect(localStorage.getItem('sj-pro-grid-owners')).toContain('Q0001');
    });
});

describe.each([
    ['另一個代碼', { code: 'TXFR1', target_code: 'TXFA7' }, '1 筆本面板送出的委託在列表上是另一個合約代碼，沒有刪除。'],
    ['另一個代碼、不知道月份', { code: 'TXFR1' }, '1 筆本面板送出的委託在委託列表找不到或無法確認是哪一筆，沒有刪除。'],
    ['同一個代碼', { code: 'TXFA7' }, '1 筆本面板送出的委託還沒有確定的狀態，沒有刪除。'],
])('自己的單仍是空白佔位，%s', (_what, code, said) => {
    it.each([false, true])('全撤不刪它，但說出還有一筆（另有可刪的單：%s）', async other => {
        await sendFirst(A7);
        rows.push(row({ id: 'late99', price: 99, status: 'Inactive', ...code }));
        await fail('late99');
        await show(A7);
        if (other) {
            await follow();
            await wait(2_500);
            m.cancelMany.mockImplementation(async (ids: string[]) => ids.map(id => { cancelled(id); return { status: 'fulfilled', value: { status: { status: 'Cancelled' } } }; }));
        }
        expect(btn('全撤').props.disabled).toBe(false);
        await click('全撤');
        expect(at99()).toHaveLength(1);
        expect(m.cancelMany.mock.calls.flatMap(c => c[0])).toEqual(other && !said.includes('找不到') ? ['id1', 'id2', 'id3', 'id4'] : []);
        expect(notices().at(-1)).toEqual({ title: '鋪單沒有全部撤完', body: expect.stringContaining(said) });
    });
});

// 隨機混合：換代碼、換帳戶、換環境、停止再啟動、回覆早晚、列表更新
it('隨機操作：前一筆未確認時同一檔不再送；只刪這個面板在這個環境送出的單', async () => {
    type Sent = { account: string; code: string; sim: boolean; price: number; id: string; rowId: string; open: boolean };
    const same = (a: string, b: string) => a === b || (/R1$/.test(a + '|' + b) || /R1\|/.test(a + '|' + b)) && a.slice(0, 3) === b.slice(0, 3);
    const total = { sends: 0, cancels: 0, unknown: 0, strangers: 0, renumbered: 0 };
    for (let seed = 1; seed <= 16; seed += 1) {
        let x = seed * 2654435761 >>> 0;
        const rnd = (n: number) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n); };
        const log: string[] = [];
        const all: Sent[] = [];
        const bad: string[] = [];
        let started = R1; // 跟隨啟動時的合約
        let pending: (() => void) | null = null;
        let late: (() => void)[] = []; // 還沒出現在列表的
        rows = [];
        simulation = true;
        h.selected = h.accounts.A;
        m.close = '100';
        localStorage.setItem('sj-pro-grid-owners', '{}');
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        m.place.mockImplementation((c: ContractInfo, o: { price: number }, a: { account_id: string }, opts: { beforeDispatch: () => void }) => {
            opts.beforeDispatch();
            const s: Sent = { account: a.account_id, code: c.target_code ?? c.code, sim: simulation, price: o.price, id: `n${seed}-${all.length}`, rowId: `n${seed}-${all.length}`, open: true };
            log.push(`send ${JSON.stringify(s)}`);
            if (all.some(b => b.open && b.account === s.account && b.sim === s.sim && b.price === s.price && same(b.code, s.code))) bad.push('同一檔重送');
            all.push(s);
            total.sends += 1;
            const list = (over: Partial<Row> = {}) => {
                const as = [{ code: s.code }, { code: 'TXFR1', target_code: s.code }, { code: 'TXFR1' }][s.code === 'TXFR1' ? 0 : rnd(3)]!;
                const r = row({ id: s.id, price: s.price, account: s.account === h.accounts.A.account_id ? 'A' : 'B', simulation: s.sim, ordno: `V${String(all.indexOf(s)).padStart(4, '0')}`, ...as, ...over });
                late.push(() => rows.push(r));
            };
            // 另一個環境剛好有相同編號的別人的單
            if (rnd(3) === 0) rows.push(row({ id: s.id, price: 80, code: s.code, simulation: !s.sim, account: s.account === h.accounts.A.account_id ? 'A' : 'B' }));
            // 同一個環境裡編號相同、但價格、數量、時間不符的別人的單，只寫連續月
            if (c.code === 'TXFA7' && rnd(4)) {
                total.strangers += 1;
                rows.push(row({ id: s.id, seqno: '', ordno: `Q${String(all.length).padStart(4, '0')}`, price: [80, 97, 98][rnd(3)]!, quantity: 1, ageMs: 1_800_000, code: 'TXFR1',
                    simulation: s.sim, account: s.account === h.accounts.A.account_id ? 'A' : 'B' }));
            }
            const order = { id: s.id, seqno: `s-${s.id}` };
            const kind = rnd(12);
            return new Promise((resolve, reject) => {
                const done = () => {
                    log.push(`reply ${s.id} ${kind}`);
                    if (kind < 9) { list(); resolve({ order }); return; }
                    total.unknown += 1;
                    if (kind === 9) { if (rnd(4)) list({ status: 'Inactive', status_code: '74010' }); reject(Object.assign(new Error('x'), { mutationOutcomeUnknown: true, orderId: s.id })); return; }
                    if (rnd(2)) list({ id: `other-${s.id}` });
                    if (kind === 10) reject(Object.assign(new Error('x'), { mutationOutcomeUnknown: true })); else resolve({});
                };
                if (rnd(3) === 0) pending = done; else done();
            });
        });
        m.cancel.mockImplementation(async (id: string) => {
            log.push(`cancel ${id}`);
            const s = all.find(b => b.rowId === id && b.sim === simulation && b.account === h.selected.account_id && b.code === (started.target_code ?? started.code));
            if (!s || s.code === 'TXFR1') { bad.push('刪到不確定的單'); return; }
            total.cancels += 1;
            s.open = false;
            for (const r of rows) if (r.trade.order.id === id && r.simulation === simulation && r.trade.order.ordno?.startsWith('V')) r.trade = { ...r.trade, status: { ...r.trade.status, status: 'Cancelled' } };
        });
        const contracts = [R1, A7, UNRESOLVED, future('TXFB7')];
        await act(async () => { view = create(element(R1)); });
        for (let step = 0; step < 50 && !bad.length; step += 1) {
            const op = rnd(14);
            log.push(`op ${op}`);
            if (op === 0) await show(contracts[rnd(4)]!);
            else if (op === 1) await select(rnd(2) ? 'A' : 'B');
            else if (op === 2) { await learn(!simulation); await show(shown); }
            else if (op === 3 && following()) await click('動態跟隨中');
            else if (op === 4) m.close = String(98 + rnd(5));
            else if (op === 5) await act(async () => { const done = pending; pending = null; done?.(); });
            else if (op === 6) { for (const add of late) add(); late = []; }
            else if (op === 7 && rows.length) {
                // 列表換編號、書號不變；別人的單也會，還可能改寫實際月份
                const r = rows[rnd(rows.length)]!;
                const id = `re${seed}-${step}`;
                const mine = all.find(b => b.rowId === r.trade.order.id && b.sim === r.simulation);
                if (mine && r.trade.order.ordno?.startsWith('V')) mine.rowId = id;
                const strange = r.trade.order.ordno?.startsWith('Q');
                r.trade = { ...r.trade, order: { ...r.trade.order, id }, ...(strange ? { contract: { ...r.trade.contract, code: 'TXFA7' } } : {}) };
                total.renumbered += 1;
                await show(shown);
            }
            else if (!following()) { if (btn('解鎖鋪單')) await click('解鎖鋪單'); started = shown; await click('動態跟隨現價'); }
            if (rnd(3)) { for (const add of late) add(); late = []; }
            await wait([2_500, 5_000, 17_500][rnd(3)]!);
        }
        await act(async () => { view.unmount(); });
        expect(bad, `seed ${seed}\n${log.join('\n')}`).toEqual([]);
    }
    // 不是因為都沒動作才通過
    expect(total.sends).toBeGreaterThan(80);
    expect(total.cancels).toBeGreaterThan(5);
    expect(total.unknown).toBeGreaterThan(10);
    expect(total.strangers).toBeGreaterThan(5);
    expect(total.renumbered).toBeGreaterThan(10);
}, 60_000);

it('隨機操作，自己的單都列得出來：別人的同編號單、換編號都不會讓正常跟隨停下或少補', async () => {
    for (let seed = 1; seed <= 8; seed += 1) {
        let x = seed * 2654435761 >>> 0;
        const rnd = (n: number) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor(x / 2 ** 32 * n); };
        rows = [];
        m.close = '100';
        m.notify.mockClear();
        m.cancel.mockReset();
        localStorage.setItem('sj-pro-grid-owners', '{}');
        let n = 0;
        const own = (r: (typeof rows)[number]) => r.trade.order.ordno!.startsWith('V');
        m.place.mockImplementation(async (_c: ContractInfo, o: { price: number }, _a: unknown, opts: { beforeDispatch: () => void }) => {
            opts.beforeDispatch();
            const id = `n${seed}-${++n}`, no = String(n).padStart(4, '0');
            const other = row({ id, seqno: '', ordno: `Q${no}`, price: [80, 200][rnd(2)]!, quantity: 1, ageMs: 1_800_000, code: 'TXFR1' });
            const mine = row({ id, ordno: `V${no}`, price: o.price, code: 'TXFA7' });
            rows.push(...(rnd(2) ? [other, mine] : [mine]));
            return { order: { id, seqno: `s-${id}` } };
        });
        m.cancel.mockImplementation(async (id: string) => {
            const r = rows.find(y => y.trade.order.id === id && own(y));
            expect(r, `seed ${seed}：刪到別人的單 ${id}`).toBeDefined();
            r!.trade = { ...r!.trade, status: { ...r!.trade.status, status: 'Cancelled' } };
        });
        await act(async () => { view = create(element(A7)); });
        await click('解鎖鋪單');
        await click('動態跟隨現價');
        let last = 100;
        for (let step = 0; step < 12; step += 1) {
            if (rnd(2)) { last += rnd(5) - 2; m.close = String(last); await show(A7); }
            await wait(5_000);
            if (rnd(2) && rows.length) {
                const r = rows[rnd(rows.length)]!;
                r.trade = { ...r.trade, order: { ...r.trade.order, id: `re${seed}-${step}` } };
                await show(A7);
            }
        }
        await wait(40_000);
        expect(notices(), `seed ${seed}`).toEqual([]);
        expect(rows.filter(r => own(r) && r.trade.status.status === 'Submitted').map(r => r.trade.order.price).sort((a, b) => b - a), `seed ${seed}`)
            .toEqual([1, 2, 3, 4, 5].map(d => last - d));
        await act(async () => { view.unmount(); });
    }
}, 60_000);
