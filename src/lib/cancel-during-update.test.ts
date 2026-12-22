import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { Trade } from './types/order';

// 改量／改價還沒回覆時按刪單：等結果出來再送一次，或說清楚沒有送出
const m = vi.hoisted(() => ({ accounts: [] as Account[], trades: [] as Trade[], post: vi.fn(), base: '' }));
vi.mock('./api', async original => ({ ...await original<object>(), apiPost: m.post, apiGet: vi.fn() }));
vi.mock('./runtime', async original => ({ ...await original<object>(), getApiBase: () => m.base }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts }), accountFor: () => m.accounts[0] }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.trades }), hasOrdersBaseline: () => true, cancelCacheTrusted: () => true, locallyCancelled: () => false }));
import { cancelOrder, cancelOrders, updateOrderQty } from './shioaji';
import { CANCEL_ALL_WAITING_NOTICE, CANCEL_WAITING_NOTICE, cancelErrorNotice } from './trade-mutations';
import { SharedOrderError } from './shared-order';
import { beginServerInfoRequest, observeServerInfo } from './server-info-store';

const account = { account_type: 'F', broker_id: 'b', account_id: 'a', signed: true, username: '', person_id: '' } as Account;
const row = (status: Record<string, unknown> = {}) => ({ account, contract: { code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', target_code: null },
    order: { id: 'id', action: 'Buy', price: 38000, quantity: 2, account }, status: { id: 'id', status: 'Submitted', order_quantity: 2, deal_quantity: 0, cancel_quantity: 0, deals: [], ...status } }) as unknown as Trade;
const CANCELLED = { status: 'Cancelled', cancel_quantity: 2 };

/** Web Locks：ifAvailable、排隊與 signal 照規格 */
function fakeLocks() {
    const held = new Set<string>();
    const queues = new Map<string, (() => void)[]>();
    const run = async (name: string, cb: (l: object | null) => unknown) => {
        held.add(name);
        try { return await cb({ name }); } finally {
            held.delete(name);
            queues.get(name)?.shift()?.();
        }
    };
    return { request: (name: string, o: { ifAvailable?: boolean; signal?: AbortSignal }, cb: (l: object | null) => unknown) => {
        const busy = held.has(name) || !!queues.get(name)?.length;
        if (!busy) return run(name, cb);
        if (o.ifAvailable) return Promise.resolve().then(() => cb(null));
        return new Promise((resolve, reject) => {
            const queue = queues.get(name) ?? [];
            queues.set(name, queue);
            const go = () => { resolve(run(name, cb)); };
            queue.push(go);
            o.signal?.addEventListener('abort', () => {
                const i = queue.indexOf(go);
                if (i >= 0) { queue.splice(i, 1); reject(o.signal!.reason as Error); }
            });
        });
    } };
}
let answerUpdate!: { resolve(t: Trade): void; reject(e: Error): void };
const sent = () => m.post.mock.calls.map(c => c[0] as string).filter(p => p !== '/api/v1/order/trades' && p !== '/api/v1/order/trade_cache_health');
const CANCEL = '/api/v1/order/cancel_order';
const UPDATE = '/api/v1/order/update_qty';
const flush = () => vi.advanceTimersByTimeAsync(20);
async function pressDuringUpdate() {
    const update = updateOrderQty('id', 1).catch((e: unknown) => e);
    await flush();
    expect(sent()).toEqual([UPDATE]);
    const cancel = cancelOrders(['id']).then(r => r[0]!);
    await flush();
    expect(sent()).toEqual([UPDATE]); // 結果出來前不送
    return { update, cancel };
}
beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    m.base = `fixture-${Math.random()}`;
    m.accounts = [account];
    m.trades = [row()];
    m.post.mockImplementation((path: string) => {
        if (path === UPDATE) return new Promise<Trade>((resolve, reject) => { answerUpdate = { resolve, reject }; });
        if (path === '/api/v1/order/trades') return Promise.resolve([row(CANCELLED)]);
        return Promise.resolve(row());
    });
    vi.stubGlobal('navigator', { locks: fakeLocks() });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('改單有結果後，刪單送出一次', async () => {
    const { cancel } = await pressDuringUpdate();
    answerUpdate.resolve(row());
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await cancel).toMatchObject({ status: 'fulfilled', value: { status: { status: 'Cancelled' } } });
    expect(sent()).toEqual([UPDATE, CANCEL]);
});
it('改單失敗或結果不明，刪單也照送一次', async () => {
    const { cancel } = await pressDuringUpdate();
    answerUpdate.reject(new Error('timeout'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await cancel).toMatchObject({ status: 'fulfilled' });
    expect(sent()).toEqual([UPDATE, CANCEL]);
});
it.each([['Filled', { status: 'Filled', deal_quantity: 2 }], ['Cancelled', CANCELLED]])('等待期間委託已結束（%s）就不送刪單', async (_n, status) => {
    const { cancel } = await pressDuringUpdate();
    m.trades = [row(status)];
    answerUpdate.resolve(row(status));
    await flush();
    expect(await cancel).toMatchObject({ status: 'rejected', reason: { mutationNotStarted: true, message: expect.stringContaining('已全部成交或已取消') } });
    expect(sent()).toEqual([UPDATE]);
});
it('改單一直沒有回覆：5 秒後放棄，說明沒有送出；晚到的回覆不會再觸發刪單', async () => {
    const { cancel } = await pressDuringUpdate();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await cancel).toMatchObject({ status: 'rejected', reason: { mutationNotStarted: true, message: expect.stringContaining('刪單沒有送出') } });
    answerUpdate.resolve(row());
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent()).toEqual([UPDATE]);
});
it('等待中再按一次刪單：不會排第二筆', async () => {
    const { cancel } = await pressDuringUpdate();
    const [second] = await cancelOrders(['id']);
    expect(second).toMatchObject({ status: 'rejected', reason: { mutationNotStarted: true, message: expect.stringContaining('這次沒有再送') } });
    answerUpdate.resolve(row());
    await vi.advanceTimersByTimeAsync(3_000);
    await cancel;
    expect(sent()).toEqual([UPDATE, CANCEL]);
});
it('前一筆是刪單就不等，也不重送', async () => {
    let answer!: (t: Trade) => void;
    m.post.mockImplementation((path: string) => path === CANCEL ? new Promise<Trade>(r => { answer = r; }) : Promise.resolve([row(CANCELLED)]));
    const first = cancelOrders(['id']);
    await flush();
    const [second] = await cancelOrders(['id']);
    expect(second).toMatchObject({ status: 'rejected', reason: { mutationNotStarted: true } });
    answer(row());
    await vi.advanceTimersByTimeAsync(3_000);
    await first;
    expect(sent()).toEqual([CANCEL]);
});
it('等待期間模擬／正式模式變了就不送刪單', async () => {
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as never);
    const { cancel } = await pressDuringUpdate();
    observeServerInfo(beginServerInfoRequest(), { simulation: false } as never);
    answerUpdate.resolve(row());
    await flush();
    expect(await cancel).toMatchObject({ status: 'rejected', reason: { mutationNotStarted: true } });
    expect(sent()).toEqual([UPDATE]);
});
it('單筆刪單開始等待時通知一次；不需要等就不通知', async () => {
    const onWaiting = vi.fn();
    void updateOrderQty('id', 1);
    await flush();
    const cancel = cancelOrder('id', { waitForUpdate: { onWaiting } });
    await flush();
    expect(onWaiting).toHaveBeenCalledTimes(1);
    answerUpdate.resolve(row());
    await vi.advanceTimersByTimeAsync(3_000);
    await cancel;
    await Promise.all([cancelOrder('id', { waitForUpdate: { onWaiting } }), vi.advanceTimersByTimeAsync(3_000)]);
    expect(onWaiting).toHaveBeenCalledTimes(1);
});
it('批次刪單有幾筆在等都只通知一次；不需要等就不通知', async () => {
    const other = { ...row(), order: { ...row().order, id: 'id2' }, status: { ...row().status, id: 'id2' } } as Trade;
    m.trades = [row(), other];
    const onWaiting = vi.fn();
    const answers: ((t: Trade) => void)[] = [];
    m.post.mockImplementation((path: string) => path === UPDATE ? new Promise<Trade>(r => { answers.push(r); })
        : Promise.resolve(path === CANCEL ? row() : [row(CANCELLED)]));
    const updates = [updateOrderQty('id', 1), updateOrderQty('id2', 1)];
    await flush();
    const waiting = cancelOrders(['id', 'id2'], undefined, undefined, undefined, onWaiting);
    await flush();
    expect(onWaiting).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect((await waiting).map(r => r.status)).toEqual(['rejected', 'rejected']);
    answers.forEach(answer => answer(row()));
    await Promise.all(updates);
    await Promise.all([cancelOrders(['id'], undefined, undefined, undefined, onWaiting), vi.advanceTimersByTimeAsync(3_000)]);
    expect(sent()).toEqual([UPDATE, UPDATE, CANCEL]);
    expect(onWaiting).toHaveBeenCalledTimes(1);
});
it('自動化的刪單不等，說明沒有送出', async () => {
    void updateOrderQty('id', 1);
    await flush();
    await expect(cancelOrder('id')).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('刪單沒有送出') });
    expect(sent()).toEqual([UPDATE]);
    answerUpdate.resolve(row());
    await flush();
    expect(sent()).toEqual([UPDATE]);
});
it('通知標題：確定沒送出的不說成結果未知', () => {
    expect(cancelErrorNotice(Object.assign(new Error('原因'), { mutationNotStarted: true }))).toEqual({ kind: 'err', title: '刪單未送出', body: '原因' });
    expect(cancelErrorNotice(new SharedOrderError()).title).toBe('刪單未送出');
    expect(cancelErrorNotice(Object.assign(new Error('x'), { code: 'CANCEL_UNCONFIRMED', mutationOutcomeUnknown: true })).title).toBe('刪單未確認');
    expect(cancelErrorNotice(new Error('timeout'))).toMatchObject({ title: '刪單失敗或結果未知', body: expect.stringContaining('勿自動重送') });
});
it('改單結果不明之後按刪單：不用等，馬上送出', async () => {
    const update = updateOrderQty('id', 1).catch((e: unknown) => e);
    await flush();
    answerUpdate.reject(Object.assign(new Error('改單結果未確認'), { mutationOutcomeUnknown: true }));
    await update;
    const onWaiting = vi.fn();
    const cancel = cancelOrder('id', { waitForUpdate: { onWaiting } });
    await flush();
    expect(sent()).toEqual([UPDATE, CANCEL]);
    expect(onWaiting).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    await cancel;
});
it('等待中的通知提醒不要關閉視窗（關了就不會送出刪單）', () => {
    for (const notice of [CANCEL_WAITING_NOTICE, CANCEL_ALL_WAITING_NOTICE]) expect(notice.body).toContain('請勿關閉視窗');
});
