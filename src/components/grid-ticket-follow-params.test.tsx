import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
// 網格動態跟隨：只用按下「動態跟隨現價」時的那一份參數，參數變更時停止跟隨。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerInfo } from '../lib/shioaji';
import type { ContractInfo } from '../lib/types/contract';
import type { Account } from '../lib/types/portfolio';
import type { Trade } from '../lib/types/order';
const m = vi.hoisted(() => ({ place: vi.fn(), cancel: vi.fn(), cancelMany: vi.fn(), notify: vi.fn(), close: '100', compare: true, onCommit: undefined as undefined | (() => void) }));
const account = vi.hoisted(() => ({ account_type: 'F', broker_id: 'BR', account_id: 'A', signed: true, person_id: '', username: '' }));
vi.mock('../lib/account-store', () => ({ getAccountState: () => ({ accounts: [account], selectedStock: null, selectedFutures: account, loaded: true }), useAccounts: () => ({}) }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: async () => true, accountConfirmLabel: () => '' }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: true }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: m.cancel, cancelOrders: m.cancelMany, placeFuturesOrder: m.place, placeStockOrder: vi.fn(), fetchInfo: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: m.notify, isFuturesContract: () => true }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined, getStreamStatus: () => 'live' }));
// 面板每次 commit 後、useEffect 之前呼叫 onCommit：畫面已經是新的參數，「一變更就停」還沒跑到
vi.mock('../hooks/use-stream', async () => {
    const { useLayoutEffect } = await import('react');
    return { useQuote: () => { useLayoutEffect(() => m.onCommit?.()); return { tick: { close: m.close } }; }, useTradingLive: () => true };
});
vi.mock('../lib/grid-follow-params', async original => {
    const real = await original<typeof import('../lib/grid-follow-params')>();
    return { ...real, changedFollowParam: (...args: Parameters<typeof real.changedFollowParam>) => (m.compare ? real.changedFollowParam(...args) : undefined) };
});
vi.mock('../lib/utils/ticksize', () => ({ stepPrice: (_c: unknown, p: number, step: number) => p + step, roundToTick: (_c: unknown, p: number) => p }));
import { GridTicket, recordGridOwner } from './grid-ticket';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';

const contract = { code: 'TMF', security_type: 'FUT', exchange: 'TAIFEX', reference: 100, limit_up: 0, limit_down: 0 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const btn = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
const click = (label: string) => act(async () => { await btn(label).props.onClick(); });
const FIELDS = ['起始檔距', '檔數', '間隔', '每檔量'];
const input = (label: string) => view.root.findAllByType('input')[FIELDS.indexOf(label)]!;
const type = (label: string, value: string) => act(async () => { input(label).props.onChange({ target: { value } }); });
const stepUp = (label: string) => act(async () => { input(label).parent!.findAllByType('button')[1]!.props.onClick(); });
const wait = (ms = 2_600) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const following = () => text(btn('動態跟隨')).includes('動態跟隨中');
const stops = () => m.notify.mock.calls.map(([n]) => n).filter(n => n.title === '鋪單跟隨已停止');

type Options = { beforeDispatch: () => void };
const trade = (id: string, price: number, action = 'Buy') => ({ account, contract: { code: 'TMF' },
    order: { id, account, action, price, custom_field: 'sjgrid' }, status: { status: 'Submitted' } }) as unknown as Trade;
/** 通過送出前檢查、會送到伺服器的委託 */
let sent: string[] = [];
let rows: Trade[] = [];
const place = async (_c: unknown, o: { action: string; price: number; quantity: number }, _a: unknown, opts: Options) => {
    opts.beforeDispatch();
    sent.push(`${o.action} ${o.quantity} @ ${o.price}`);
    const t = trade(`new${sent.length}`, o.price, o.action);
    rows.push(t);
    return t;
};
const relist = () => act(async () => { view.update(createElement(GridTicket, { panelId: 'p1', contract, trades: [...rows] })); });
const start = async (trades: Trade[] = []) => {
    rows = [...trades];
    await act(async () => { view = create(createElement(GridTicket, { panelId: 'p1', contract, trades })); });
    await click('解鎖鋪單');
    await type('每檔量', '3');
    await click('動態跟隨現價');
};
const learn = () => observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    sent = [];
    m.close = '100';
    m.compare = true;
    m.onCommit = undefined;
    m.place.mockImplementation(place);
    m.cancel.mockResolvedValue({});
    learn();
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** 參數變更的通知內文 */
const changedNotice = (field: string) => `跟隨中${field}已變更，已停止跟隨；停止前送出的委託或刪單仍可能完成，刪掉的檔位不會補回${field === '每檔量' ? '，已掛出的委託維持原數量' : ''}。請先到委託確認再重新啟動`;

const FIRST = ['Buy 3 @ 99', 'Buy 3 @ 98', 'Buy 3 @ 97', 'Buy 3 @ 96'];

describe('跟隨中參數變更', () => {
    it.each(FIELDS)('%s：停止跟隨、通知一次，不送單也不刪單', async field => {
        await start();
        await stepUp(field);
        expect(following()).toBe(false);
        expect(stops()).toEqual([{ kind: 'err', title: '鋪單跟隨已停止', body: changedNotice(field) }]);
        await wait(20_000);
        expect(m.place).not.toHaveBeenCalled();
        expect(m.cancel).not.toHaveBeenCalled();
        expect(stops()).toHaveLength(1);
    });

    it('鋪好之後才改：已掛出的委託留著，價格移動也不撤不補', async () => {
        await start();
        await wait();
        await relist();
        await wait();
        await relist();
        expect(sent).toEqual([...FIRST, 'Buy 3 @ 95']);
        await type('檔數', '2');
        m.close = '110';
        await relist();
        await wait(20_000);
        expect(sent).toHaveLength(5);
        expect(m.cancel).not.toHaveBeenCalled();
        expect(m.cancelMany).not.toHaveBeenCalled();
        expect(following()).toBe(false);
    });

    it('打到一半的數字不會送出，繼續打完也只通知一次', async () => {
        await start();
        await type('每檔量', '1');
        await wait(6_000);
        await type('每檔量', '12');
        await wait(6_000);
        expect(sent).toEqual([]);
        expect(following()).toBe(false);
        expect(stops()).toHaveLength(1);
    });

    it.each(FIELDS)('%s改了又改回也停止', async field => {
        await start();
        const before = String(input(field).props.value);
        await stepUp(field);
        await type(field, before);
        await wait(6_000);
        expect(sent).toEqual([]);
        expect(following()).toBe(false);
        expect(stops()).toHaveLength(1);
    });

    it('模式未知而暫停時改了，模式確認後也不送', async () => {
        await start();
        await act(async () => forgetServerInfo(''));
        await type('每檔量', '4');
        await act(async () => { learn(); });
        await wait(6_000);
        expect(sent).toEqual([]);
        expect(stops()).toHaveLength(1);
    });

    it('重新啟動後照新的參數送', async () => {
        await start();
        await type('每檔量', '2');
        await type('檔數', '2');
        await type('間隔', '3');
        await type('起始檔距', '4');
        await wait();
        expect(sent).toEqual([]);
        await click('動態跟隨現價');
        await wait();
        expect(sent).toEqual(['Buy 2 @ 96', 'Buy 2 @ 93']);
        expect(following()).toBe(true);
        expect(stops()).toHaveLength(1);
    });
});

describe('撤補進行到一半時變更', () => {
    const hold = (mock: typeof m.place) => {
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        const impl = mock.getMockImplementation()!;
        mock.mockImplementationOnce(async (...args) => { await gate; return impl(...args); });
        return () => act(async () => { release(); await vi.advanceTimersByTimeAsync(10_000); });
    };

    it.each(FIELDS)('%s：等待送出的那一筆與後面各檔都不送', async field => {
        const release = hold(m.place);
        await start();
        await wait();
        expect(m.place).toHaveBeenCalledOnce();
        await stepUp(field);
        await release();
        expect(sent).toEqual([]);
        expect(m.place).toHaveBeenCalledOnce();
        expect(stops()).toHaveLength(1);
    });

    it('第一筆送出後才改：後面各檔不送', async () => {
        m.place.mockImplementationOnce(place);
        const release = hold(m.place);
        await start();
        await wait();
        expect(m.place).toHaveBeenCalledTimes(2);
        await type('每檔量', '1');
        await release();
        expect(sent).toEqual(['Buy 3 @ 99']);
        expect(stops()).toHaveLength(1);
    });

    it('撤單等待中改了：送出前擋下撤單，也不補單', async () => {
        recordGridOwner(account as Account, 'mine90', 'grid:p1');
        const cancelled = vi.fn();
        m.cancel.mockImplementation(async (_id: string, opts: { beforeSend: () => void }) => { opts.beforeSend(); cancelled(); return {}; });
        const release = hold(m.cancel);
        await start([trade('mine90', 90)]);
        await wait();
        expect(m.cancel).toHaveBeenCalledOnce();
        await stepUp('間隔');
        await release();
        expect(cancelled).not.toHaveBeenCalled();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('已送出的那一筆之後回報結果不明：照樣提醒，重新啟動也不重送那一檔', async () => {
        let fail!: (e: unknown) => void;
        m.place.mockImplementationOnce((_c, _o, _a, opts: Options) => { opts.beforeDispatch(); return new Promise((_r, reject) => { fail = reject; }); });
        await start();
        await wait();
        await type('每檔量', '4');
        await act(async () => { fail(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true })); });
        expect(m.notify.mock.calls.some(([n]) => /鋪單跟隨 @99/.test(n.title))).toBe(true);
        await wait(20_000);
        await click('動態跟隨現價');
        await wait();
        await relist();
        expect(sent).toEqual(['Buy 4 @ 98', 'Buy 4 @ 97', 'Buy 4 @ 96', 'Buy 4 @ 95']);
    });

    it('已送出的那一筆沒有回委託編號：停止後也要提醒核對', async () => {
        let done!: (t: unknown) => void;
        m.place.mockImplementationOnce((_c, _o, _a, opts: Options) => { opts.beforeDispatch(); return new Promise(r => { done = r; }); });
        await start();
        await wait();
        await type('每檔量', '4');
        await act(async () => { done({}); });
        expect(stops()).toHaveLength(1); // 參數變更的那一次
        expect(m.notify.mock.calls.at(-1)![0]).toEqual({ kind: 'err', title: '鋪單跟隨：沒有委託編號', body: 'TMF @99.00 已送出，但伺服器沒有回委託編號，之後認不出這一筆；請到委託面板核對' });
        expect(m.place).toHaveBeenCalledOnce();
    });
});

describe('停止前已經送出的', () => {
    const LAID = [99, 98, 97, 96, 95];
    const laid = () => LAID.map(p => { recordGridOwner(account as Account, `own${p}`, 'grid:p1'); return trade(`own${p}`, p); });

    it('刪了還沒補就停：不補回，通知不說沒有刪除', async () => {
        m.cancel.mockImplementation(async (id: string) => { rows = rows.filter(t => t.order.id !== id); return {}; });
        await start(laid());
        m.close = '110';
        await relist();
        await wait(); // 一輪最多 4 個動作：都用在刪單，下一輪才補
        await relist();
        expect(rows.map(t => t.order.price)).toEqual([95]);
        await stepUp('檔數');
        await wait(20_000);
        expect(m.cancel).toHaveBeenCalledTimes(4);
        expect(m.place).not.toHaveBeenCalled();
        expect(stops().map(n => n.body)).toEqual([changedNotice('檔數')]);
    });

    it('刪單已送出、還沒回覆就停：刪單照樣完成，不補回', async () => {
        let done!: () => void;
        m.cancel.mockImplementation((id: string, opts: { beforeSend: () => void }) => { opts.beforeSend(); return new Promise(r => { done = () => { rows = rows.filter(t => t.order.id !== id); r({}); }; }); });
        await start([laid()[0]!]);
        m.close = '110';
        await relist();
        await wait();
        await stepUp('間隔');
        await act(async () => { done(); });
        await relist();
        await wait(20_000);
        expect(rows).toEqual([]);
        expect(m.cancel).toHaveBeenCalledOnce();
        expect(m.place).not.toHaveBeenCalled();
        expect(stops().map(n => n.body)).toEqual([changedNotice('間隔')]);
    });

    /** 第一筆（99）通過送出前檢查後停在路上 */
    const holdFirst = () => {
        const h = {} as { resolve: (t: unknown) => void; reject: (e: unknown) => void };
        m.place.mockImplementationOnce((_c, o: { action: string; price: number; quantity: number }, _a, opts: Options) => {
            opts.beforeDispatch();
            sent.push(`${o.action} ${o.quantity} @ ${o.price}`);
            return new Promise((resolve, reject) => { Object.assign(h, { resolve, reject }); });
        });
        return h;
    };

    it('前一筆還在路上就停：那一筆照樣成立，後面各檔不送', async () => {
        const first = holdFirst();
        await start();
        await wait();
        await type('每檔量', '4');
        expect(stops().map(n => n.body)).toEqual([changedNotice('每檔量')]);
        await act(async () => { first.resolve(trade('late99', 99)); });
        await wait(20_000);
        expect(sent).toEqual(['Buy 3 @ 99']);
        expect(stops()).toHaveLength(1);
    });

    const unknown = (more = {}) => Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true, ...more });
    const restart = async () => {
        const first = holdFirst();
        await start();
        await wait();
        await type('每檔量', '4');
        await click('動態跟隨現價');
        await wait(6_000);
        expect(following()).toBe(true);
        expect(sent).toEqual(['Buy 3 @ 99']); // 新的一輪等前一筆有結果
        m.notify.mockClear();
        return first;
    };

    it('重新啟動後前一筆才回報結果不明、沒有編號：通知核對，新的跟隨不停；99 不重送，照新的參數補其他檔', async () => {
        const first = await restart();
        await act(async () => { first.reject(unknown()); });
        expect(m.notify.mock.calls.map(([n]) => n.title)).toEqual([expect.stringMatching(/^鋪單跟隨 @99/)]);
        for (let i = 0; i < 10; i += 1) { await wait(2_500); await relist(); }
        expect(following()).toBe(true);
        expect(sent).toEqual(['Buy 3 @ 99', 'Buy 4 @ 98', 'Buy 4 @ 97', 'Buy 4 @ 96', 'Buy 4 @ 95']);
    });

    it('重新啟動後前一筆才回報結果不明、有編號，列表找不到：通知核對，不補單，15 秒後照原本的規則停止', async () => {
        const first = await restart();
        await act(async () => { first.reject(unknown({ orderId: 'late99' })); });
        expect(following()).toBe(true);
        expect(m.notify).toHaveBeenCalledOnce();
        await wait(20_000);
        expect(sent).toEqual(['Buy 3 @ 99']);
        expect(stops().map(n => n.body)).toEqual([expect.stringContaining('在委託列表找不到')]);
    });

    it('重新啟動後前一筆才回報，但沒有委託編號：通知核對，新的跟隨不停；99 不重送', async () => {
        const first = await restart();
        await act(async () => { first.resolve({}); });
        expect(m.notify.mock.calls.map(([n]) => n)).toEqual([{ kind: 'err', title: '鋪單跟隨：沒有委託編號', body: 'TMF @99.00 已送出，但伺服器沒有回委託編號，之後認不出這一筆；請到委託面板核對' }]);
        for (let i = 0; i < 10; i += 1) { await wait(2_500); await relist(); }
        expect(following()).toBe(true);
        expect(sent).toEqual(['Buy 3 @ 99', 'Buy 4 @ 98', 'Buy 4 @ 97', 'Buy 4 @ 96', 'Buy 4 @ 95']);
    });

    it('換到別的商品再啟動，前一個商品的那一筆才回報：通知核對，不停別的商品的跟隨', async () => {
        const first = holdFirst();
        await start();
        await wait();
        await act(async () => { view.update(createElement(GridTicket, { panelId: 'p1', contract: { ...contract, code: 'MXF' }, trades: [] })); });
        expect(following()).toBe(false);
        await click('解鎖鋪單');
        await click('動態跟隨現價');
        await act(async () => { first.resolve({}); });
        expect(m.notify.mock.calls.map(([n]) => n.title)).toEqual(['鋪單跟隨：沒有委託編號']);
        expect(m.notify.mock.calls[0]![0].body).toMatch(/^TMF @99/); // 寫出原本的商品
        expect(following()).toBe(true);
    });

    it('重新啟動後前一筆成功：新的跟隨照常補其他檔', async () => {
        const first = await restart();
        const t = trade('late99', 99);
        rows.push(t);
        await act(async () => { first.resolve(t); });
        await relist();
        await wait();
        expect(following()).toBe(true);
        expect(sent.slice(1)).toEqual(['Buy 4 @ 98', 'Buy 4 @ 97', 'Buy 4 @ 96', 'Buy 4 @ 95']);
        expect(stops()).toEqual([]);
    });
});

describe('每一層保護單獨也有效', () => {
    it.each(FIELDS)('%s：「一變更就停」還沒跑到時，送出前的比對就擋下', async field => {
        let opts!: Options;
        m.place.mockImplementationOnce((_c, _o, _a, o: Options) => { opts = o; return new Promise(() => undefined); });
        await start();
        await wait();
        const checks: unknown[] = [];
        m.onCommit = () => {
            if (checks.length) return;
            try { opts.beforeDispatch(); checks.push('送出'); } catch (e) { checks.push(e); }
        };
        opts.beforeDispatch(); // 沒變更時放行
        await stepUp(field);
        expect(checks).toEqual([expect.objectContaining({ mutationNotStarted: true })]);
        expect(stops().map(n => n.body)).toEqual([changedNotice(field)]);
    });

    it.each(FIELDS)('%s：比對都失效時，檔位與數量仍用啟動時那一份', async field => {
        m.compare = false;
        await start();
        await stepUp(field);
        await wait();
        await relist();
        await wait();
        expect(sent).toEqual([...FIRST, 'Buy 3 @ 95']);
    });
});

describe('參數沒有變更', () => {
    it('照常撤補', async () => {
        await start();
        await wait();
        await relist();
        await wait();
        await relist();
        expect(sent).toEqual([...FIRST, 'Buy 3 @ 95']);
        m.close = '101';
        m.cancel.mockImplementation(async (id: string) => { rows = rows.filter(t => t.order.id !== id); return {}; });
        await relist();
        await wait();
        expect(m.cancel).toHaveBeenCalledOnce(); // 95 不在 100 ~ 96
        expect(sent.at(-1)).toBe('Buy 3 @ 100');
        expect(following()).toBe(true);
        expect(stops()).toEqual([]);
    });

    it('輸入同樣的數字、清空欄位、超出範圍的數字，都不停止', async () => {
        await start();
        await type('每檔量', '3');
        await type('每檔量', '');
        await type('檔數', '99');
        await wait();
        expect(sent).toEqual(FIRST);
        expect(following()).toBe(true);
        expect(stops()).toEqual([]);
    });

    it('改買賣邊照舊停止，沒有通知', async () => {
        await start();
        await click('賣出鋪單');
        await wait(6_000);
        expect(sent).toEqual([]);
        expect(following()).toBe(false);
        expect(stops()).toEqual([]);
    });

    it('結果不明照舊停止', async () => {
        m.place.mockRejectedValueOnce(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true }));
        await start();
        await wait(20_000);
        expect(m.place).toHaveBeenCalledOnce();
        expect(stops().map(n => n.body)).toEqual(['委託結果不確定，已停止跟隨；請先核對委託']);
    });
});
