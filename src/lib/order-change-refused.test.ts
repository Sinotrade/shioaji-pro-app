// 改價、減量、刪單被拒：回報或 HTTP 400 才看得到，200 看不出來。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { AccountedTrade } from './types/order';

const m = vi.hoisted(() => ({ rows: [] as unknown[], reconcile: vi.fn(async () => undefined), accounts: [] as unknown[], report: undefined as ((r: unknown) => void) | undefined }));
vi.mock('./stream', () => ({ onOrderEvent: (l: (r: unknown) => void) => { m.report = l; return () => undefined; } }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts }), accountFor: () => m.accounts[0] }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.rows }), hasOrdersBaseline: () => true, ordersBaselineLostMark: () => 0, cancelCacheTrusted: () => true, locallyCancelled: () => false, reconcileOrdersOnce: m.reconcile }));
import './order-op-report';
import { cancelOrder, updateOrderQty, type ServerInfo } from './shioaji';
import { cancelErrorNotice, cancellationOutcome } from './trade-mutations';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';

const S: Account = { account_type: 'S', broker_id: 'fixture', account_id: 'fixture', signed: true, username: '', person_id: '' };
let n = 0;
let id = '';
const row = () => ({
    account: S, contract: { code: '2890', security_type: 'STK', exchange: 'TSE', target_code: null },
    order: { id, seqno: 's1', ordno: 'X0001', action: 'Sell', price: 30, quantity: 3, order_lot: 'Common', account: S },
    status: { id, status: 'Submitted', status_code: '00', msg: '', order_ts: Date.now() / 1000, order_quantity: 3, deal_quantity: 0, cancel_quantity: 0, modified_price: 0, deals: [] },
}) as unknown as AccountedTrade;
const fetchMock = vi.fn();
const answers = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Error & Record<string, unknown>);

beforeEach(() => {
    id = `o${++n}`;
    m.accounts = [S];
    m.rows = [row()];
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, run: (lock: object) => unknown) => run({}) } });
    forgetServerInfo('');
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
});
afterEach(() => vi.unstubAllGlobals());

it('200 回的是伺服器記住的委託列，不是這次改量的結果：原本的 Failed 不當成改量失敗', async () => {
    const cached = row();
    answers({ ...cached, status: { ...cached.status, status: 'Failed', status_code: '74010', msg: '處理中, 請再確認委託狀態' } });
    await expect(updateOrderQty(id, 1)).resolves.toBeTruthy();
});

it('減量回 400（沒有回報）：被拒，可以再改', async () => {
    answers({ message: '無原委託內容' }, 400);
    const e = await failure(updateOrderQty(id, 1));
    expect(e).toMatchObject({ orderRefused: true, message: expect.stringContaining('無原委託內容') });
    await failure(updateOrderQty(id, 1));
    expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('減量回 400 但原因是閘道錯誤：結果不明，不說被拒', async () => {
    answers({ message: '502: Bad Gateway' }, 400);
    const e = await failure(updateOrderQty(id, 1));
    expect(e).toMatchObject({ mutationOutcomeUnknown: true });
    expect(e).not.toHaveProperty('orderRefused');
});

describe('證券刪單被拒：回報的編號是刪單自己的，書號才是原委託的', () => {
    const refusal = (over: Record<string, unknown> = {}) => ({ kind: 'order', market: 'stock', id: 'own-id', ordno: 'X0001', code: '2890', action: 'Sell', opType: 'Cancel', opCode: '88',
        opMsg: '該筆委託已無剩餘量，請檢查是否已成交', failed: true, raw: { state: 'StockOrder', data: { StockOrder: { order: { account: S }, contract: { code: '2890' } } } }, ...over });
    const cancel = async (report: unknown, status: Record<string, unknown> = {}) => {
        vi.useFakeTimers();
        try {
            fetchMock.mockImplementation(async (url: string) => {
                const sent = String(url).includes('cancel_order');
                if (sent && report) m.report!(report); // 比 HTTP 回應早到
                const listed = row();
                return new Response(JSON.stringify(sent ? row() : String(url).includes('health') ? { state: 'Healthy' }
                    : [{ ...listed, status: { ...listed.status, ...status } }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
            });
            const done = cancelOrder(id).then(trade => ({ trade, error: undefined }), (error: Error) => ({ trade: undefined, error }));
            await vi.advanceTimersByTimeAsync(30_000);
            return await done;
        } finally { vi.useRealTimers(); }
    };
    it('回讀仍在場上：寫被拒與原因，並更新委託（清掉「結果待確認」）', async () => {
        m.reconcile.mockClear();
        expect(cancelErrorNotice((await cancel(refusal())).error)).toEqual({ kind: 'err', title: '刪單被拒', body: '該筆委託已無剩餘量，請檢查是否已成交；請看委託列' });
        await vi.waitFor(() => expect(m.reconcile).toHaveBeenCalledOnce());
    });
    it('回讀已全部成交：照回讀的結果', async () => {
        const { trade } = await cancel(refusal(), { status: 'Filled', deal_quantity: 3, deals: [{ seq: '1', price: 30, quantity: 3, ts: 1 }] });
        expect(trade?.status.status).toBe('Filled');
    });
    it('部分成交後刪單，查詢寫 Filled：算刪單成功', async () => {
        const { trade } = await cancel(undefined, { status: 'Filled', deal_quantity: 1, cancel_quantity: 2, deals: [{ seq: '1', price: 30, quantity: 1, ts: 1 }] });
        expect(cancellationOutcome(trade!)).toBe('confirmed');
    });
    it('先減量、其餘在刪單前成交：這次沒有刪到', async () => {
        const reduced = row();
        m.rows = [{ ...reduced, status: { ...reduced.status, cancel_quantity: 1 } }];
        const { trade } = await cancel(undefined, { status: 'Filled', deal_quantity: 2, cancel_quantity: 1, deals: [{ seq: '1', price: 30, quantity: 2, ts: 1 }] });
        expect(cancellationOutcome(trade!)).toBe('filled');
    });
    it.each([['沒有回報', undefined], ['別筆委託的', refusal({ ordno: 'X0002' })], ['改價被拒的', refusal({ opType: 'UpdatePrice' })]])('%s：仍是未確認', async (_name, report) => {
        expect(cancelErrorNotice((await cancel(report)).error)).toMatchObject({ title: '刪單未確認' });
    });
});
