import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 網格：前一筆的結果在停止、切換、重新啟動之後才回來。同帳戶、同實際合約、同環境才算同一筆的範圍。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerInfo } from '../lib/shioaji';
import type { ContractInfo } from '../lib/types/contract';
import type { Trade } from '../lib/types/order';
const m = vi.hoisted(() => ({ place: vi.fn(), cancelMany: vi.fn(), notify: vi.fn(), close: '100' }));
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
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), cancelOrders: m.cancelMany, placeFuturesOrder: m.place, placeStockOrder: m.place, fetchInfo: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: m.notify, isFuturesContract: (c: { security_type: string }) => c.security_type !== 'STK' }));
vi.mock('../lib/stream', () => ({ getAliasFor: (code: string) => ({ TXFA7: 'TXFR1', TXFB7: 'TXFR1' })[code], getStreamStatus: () => 'live' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code ? { tick: { close: m.close } } : undefined), useTradingLive: () => true }));
vi.mock('../lib/utils/ticksize', () => ({ stepPrice: (_c: unknown, p: number, step: number) => p + step, roundToTick: (_c: unknown, p: number) => p }));
import { GridTicket } from './grid-ticket';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';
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
