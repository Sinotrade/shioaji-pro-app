import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    accounts: [] as unknown[],
    cancel: vi.fn(), base: 'http://a', trades: vi.fn(), health: vi.fn(), positions: vi.fn(), apiGet: vi.fn(),
    onEvent: null as null | ((r: unknown) => void),
    onTick: null as null | ((t: { code: string; close: string; simtrade?: boolean; volume?: number }) => void),
    retained: [] as string[], released: [] as string[],
    streamStatus: 'down', statusListener: null as null | (() => void),
}));
vi.mock('../runtime', async original => ({ ...await original<object>(), getApiBase: () => m.base }));
vi.mock('../risk', () => ({ checkUsOrderAllowed: () => null }));
vi.mock('../account-store', () => ({
    getAccountState: () => ({ accounts: m.accounts }),
    subscribeAccounts: () => () => undefined,
}));
vi.mock('../account-tradable', () => ({ canTrade: () => true }));
vi.mock('../stream', () => ({
    ensureStream: vi.fn(), getStreamStatus: () => m.streamStatus,
    onOrderEvent: (fn: (r: unknown) => void) => { m.onEvent = fn; return () => undefined; },
    onAnyTick: (fn: typeof m.onTick) => { m.onTick = fn; return () => undefined; },
    onUsTickStreamReset: () => () => undefined,
    subscribeStatusStore: (fn: () => void) => { m.statusListener = fn; return () => undefined; },
}));
vi.mock('./us-api', () => ({ cancelUsOrder: m.cancel, usErrorText: String, fetchUsTrades: m.trades, fetchUsTradeCacheHealth: m.health, fetchUsPositions: m.positions }));
vi.mock('../api', () => ({ apiGet: m.apiGet }));
vi.mock('../quote-ownership', () => ({
    retainQuote: (c: { code: string }) => { m.retained.push(c.code); return () => { m.released.push(c.code); }; },
}));
vi.mock('./us-contracts', () => ({
    getUsContractRecord: (code: string) => (code === 'NVDA' || code === 'AAPL' ? { code, exchange: 'NASDAQ' } : undefined),
    resolveUsContract: async (code: string) => ({ code, region: 'US', exchange: 'NASDAQ', security_type: 'STK' }),
}));

import { cancelUsTrade } from './us-order-actions';
import fx from './__fixtures__/intl-order-events.json';
import { normalizeOrderEvent } from '../order-report';
import * as us from './us-trading-state';
import { onUsDealSettled } from './us-account-events';
import { setUsPnlSession } from './us-pnl-prefs';
import { beginServerInfoRequest, observeServerInfo } from '../server-info-store';
import type { ServerInfo } from '../shioaji';
import type { AccountedUsTrade } from '../types/us';
import type { Account } from '../types/portfolio';

const H: Account = { account_type: 'H', person_id: 'P', broker_id: '9A95', account_id: '0000001', signed: true, username: 'u' };
const S: Account = { ...H, account_type: 'S' };

function row(over: Partial<AccountedUsTrade['status']> = {}, order: Partial<AccountedUsTrade['order']> = {}): AccountedUsTrade {
    return {
        account: H,
        contract: { security_type: 'STK', exchange: 'NASDAQ', code: 'NVDA', region: 'US' },
        order: { id: '4cb2f7e1', seqno: '21157799', ordno: '00000022', action: 'Buy', price: '173.97', quantity: '200',
            price_type: 'LMT', time_in_force: 'DAY', trade_date: '20261118', ...order },
        status: { id: '4cb2f7e1', status: 'Submitted', status_code: '00', order_quantity: '200', deal_quantity: '0',
            cancel_quantity: '0', msg: '', deals: [], ...over },
    };
}

beforeEach(() => {
    m.accounts = [S, H];
    m.trades.mockReset(); m.health.mockReset(); m.positions.mockReset(); m.apiGet.mockReset();
    us.resetUsTradingStateForTest();
    // 固定在美東 2026-11-18 盤中，trade_date 篩選才不隨執行日期變
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 10, 18, 15, 0));
});
afterEach(() => { vi.useRealTimers(); });

describe('UpdateQty is idempotent (order_quantity sets the absolute state)', () => {
    it('does not double-deduct when the same reduction is applied twice', () => {
        const once = us.projectUsReport([row()], normalizeOrderEvent(fx.orderUpdateQty)!, H)!;
        const twice = us.projectUsReport(once, normalizeOrderEvent(fx.orderUpdateQty)!, H)!;
        expect(twice[0]!.status.cancel_quantity).toBe('50');
        expect(us.usRemaining(twice[0]!)).toBe('150');
    });

    it('refetches instead of guessing once the order has fills', () => {
        expect(us.projectUsReport([row({ deal_quantity: '10' })], normalizeOrderEvent(fx.orderUpdateQty)!, H)).toBeNull();
    });
});

describe('減量結果不明後的鎖', () => {
    const lock = async () => {
        const { guardQtyChange } = await import('../qty-change-guard');
        await guardQtyChange(H, '4cb2f7e1', '0', async () => { throw Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true }); }).catch(() => undefined);
        return () => guardQtyChange(H, '4cb2f7e1', '0', async () => 'sent');
    };
    it('重查完成才放開', async () => {
        const send = await lock();
        m.trades.mockRejectedValueOnce(new Error('503'));
        await us.refreshUsAccount(H).catch(() => undefined);
        await expect(send()).rejects.toMatchObject({ mutationNotStarted: true });
        m.trades.mockResolvedValueOnce([row()]); // 太早查，還是舊的股數
        await us.refreshUsAccount(H);
        await expect(send()).rejects.toMatchObject({ mutationNotStarted: true });
        m.trades.mockResolvedValueOnce([row({ cancel_quantity: '50' })]);
        await us.refreshUsAccount(H);
        await expect(send()).resolves.toBe('sent');
    });
    it('收到這筆的減量回報就放開；晚到的新單回報不算', async () => {
        us.startUsTradingState();
        m.trades.mockResolvedValueOnce([row()]);
        await us.refreshUsAccount(H);
        const send = await lock();
        const late = normalizeOrderEvent(fx.orderUpdateQty)!;
        m.onEvent!({ ...late, opType: 'New' });
        await expect(send()).rejects.toMatchObject({ mutationNotStarted: true });
        m.onEvent!(late);
        await expect(send()).resolves.toBe('sent');
    });
});

describe('refresh boundaries', () => {
    it('re-applies reports received while the snapshot query was in flight', async () => {
        us.startUsTradingState();
        let resolve!: (rows: unknown[]) => void;
        m.trades.mockReturnValueOnce(new Promise(r => { resolve = r; }));
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        const run = us.refreshUsAccount(H);
        // 查詢期間收到減量回報；快照是查詢開始時的（未減量）
        m.onEvent!(normalizeOrderEvent(fx.orderUpdateQty));
        resolve([row()]);
        await run;
        expect(us.getUsTradingState().trades[0]!.status.cancel_quantity).toBe('50');
    });

    it('runs one more query when a refresh is requested during one in flight', async () => {
        let resolve!: (rows: unknown[]) => void;
        m.trades.mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValue([row({ status: 'Cancelled', cancel_quantity: '200' })]);
        const first = us.refreshUsAccount(H);
        const second = us.refreshUsAccount(H);
        const third = us.refreshUsAccount(H);
        expect(second).toBe(third);
        resolve([row()]);
        await first; await second;
        expect(m.trades).toHaveBeenCalledTimes(2);
        expect(us.getUsTradingState().trades[0]!.status.status).toBe('Cancelled');
    });
});

describe('美股委託查詢期間收到本機操作回應', () => {
    const ids = () => us.getUsTradingState().trades.map(t => t.order.id);
    const other = row({}, { id: 'other' });
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(Date.UTC(2026, 10, 18, 15));
        us.startUsTradingState();
        m.cancel.mockReset().mockResolvedValue(row());
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
    });

    it('沒有即時回報，連續送單後上游慢 300ms，舊快照仍採用其他列且只補查一次', async () => {
        const start = Date.now();
        const existing = row({}, { id: 'existing' });
        m.trades.mockImplementation(() => {
            const rows = Date.now() - start < 350 ? [existing] : [existing, row(), other];
            return new Promise(resolve => setTimeout(() => resolve(rows), 100));
        });
        const read = us.refreshUsAccount(H);
        await vi.advanceTimersByTimeAsync(50);
        us.observeUsTrade(row(), H);
        us.observeUsTrade(other, H);
        await vi.advanceTimersByTimeAsync(50);
        await read;
        expect(ids()).toEqual(['existing', row().order.id, 'other']);
        await vi.advanceTimersByTimeAsync(5000);
        expect(ids()).toEqual(['existing', row().order.id, 'other']);
        expect(m.trades).toHaveBeenCalledTimes(2);
    });

    it('同編號舊快照不能退回待送，無回報時後續有效空清單仍能清除', async () => {
        m.trades.mockResolvedValueOnce([row({ status: 'PendingSubmit' })]).mockResolvedValue([]);
        const read = us.refreshUsAccount(H);
        us.observeUsTrade(row(), H);
        await read;
        expect(us.getUsTradingState().trades[0]?.status.status).toBe('Submitted');
        await vi.advanceTimersByTimeAsync(5000);
        expect(ids()).toEqual([]);
        expect(m.trades).toHaveBeenCalledTimes(2);
    });

    it('補查前收到即時回報時，補查不會移除那一列', async () => {
        m.trades.mockResolvedValue([]);
        const read = us.refreshUsAccount(H);
        us.observeUsTrade(row(), H);
        await read;
        m.onEvent!(normalizeOrderEvent(fx.orderNew));
        await vi.advanceTimersByTimeAsync(5000);
        expect(ids()).toEqual([row().order.id]);
        expect(m.trades).toHaveBeenCalledTimes(2);
    });

    it.each([true, false])('新單回報先到 %s，重複回報和落後的補查不會重複建列或刪列', async reportFirst => {
        m.trades.mockResolvedValue([]);
        const read = us.refreshUsAccount(H);
        if (reportFirst) m.onEvent!(normalizeOrderEvent(fx.orderNew));
        us.observeUsTrade(row(), H);
        m.onEvent!(normalizeOrderEvent(fx.orderNew));
        await read;
        expect(ids()).toEqual([row().order.id]);
        await vi.advanceTimersByTimeAsync(5000);
        expect(m.trades).toHaveBeenCalledTimes(2);
        expect(ids()).toEqual([row().order.id]);
        await us.refreshUsAccount(H);
        expect(ids()).toEqual([]);
    });

    it.each([
        [fx.orderUpdateQty, '50', '0', 'Submitted'],
        [fx.deal, '0', '0.5', 'PartFilled'],
        [fx.orderCancel, '200', '0', 'Cancelled'],
    ] as const)('別筆送單重疊且補查仍舊，保留 %s 的累計量', async (event, cancelled, dealt, status) => {
        const initial = row({ cancel_quantity: event === fx.orderCancel ? '50' : '0' });
        us.resetUsTradingStateForTest({ trades: [initial] });
        m.trades.mockResolvedValue([initial, other]);
        const read = us.refreshUsAccount(H);
        m.onEvent!(normalizeOrderEvent(event));
        us.observeUsTrade(other, H);
        await read;
        const expected = { cancel_quantity: cancelled, deal_quantity: dealt, status };
        expect(us.getUsTradingState().trades[0]?.status).toMatchObject(expected);
        await vi.advanceTimersByTimeAsync(5000);
        expect(us.getUsTradingState().trades[0]?.status).toMatchObject(expected);
        expect(m.trades).toHaveBeenCalledTimes(2);
    });

    const aggregate = (quantity: string) => row({ status: 'PartFilled', deal_quantity: quantity,
        deals: [{ seq: '1', ts: 0, price: '173', quantity }] });

    it.each([
        { queued: false, times: [50, 400] },
        { queued: true, times: [0, 20, 405] },
    ])('彙總成交後的補查不被較早的查詢取代（排隊 $queued）', async ({ queued, times }) => {
        us.resetUsTradingStateForTest({ trades: [aggregate('1')] });
        const start = Date.now();
        const reads: number[] = [];
        m.trades.mockImplementation(() => {
            const elapsed = Date.now() - start;
            reads.push(elapsed);
            const snapshot = aggregate(elapsed < 200 ? '1' : '1.5');
            return new Promise(resolve => setTimeout(() => resolve([snapshot]), 20));
        });
        if (queued) {
            void us.refreshUsAccount(H);
            void us.refreshUsAccount(H);
            await vi.advanceTimersByTimeAsync(5);
        }
        m.onEvent!(normalizeOrderEvent(fx.deal));
        if (!queued) {
            await vi.advanceTimersByTimeAsync(50);
            void us.refreshUsTrades();
        }
        await vi.advanceTimersByTimeAsync(5000);
        expect(reads).toEqual(times);
        expect(us.getUsTradingState().trades[0]?.status.deal_quantity).toBe('1.5');
    });

    const fill = (seq: string) => m.onEvent!(normalizeOrderEvent({
        state: 'IntlDeal', data: { IntlDeal: { ...fx.deal.data.IntlDeal, exchange_seq: seq } },
    }));

    it('到期補查排隊期間再成交，另排補查並沿用前一輪受保護的減量編號', async () => {
        us.resetUsTradingStateForTest({ trades: [aggregate('1'), other] });
        const start = Date.now();
        const reads: number[] = [];
        m.trades.mockImplementation(() => {
            const elapsed = Date.now() - start;
            reads.push(elapsed);
            const snapshot = aggregate(elapsed < 1000 ? '1.5' : '2');
            return new Promise(resolve => setTimeout(() => resolve([snapshot, other]), 600));
        });
        fill('first');
        m.onEvent!({ ...normalizeOrderEvent(fx.orderUpdateQty), id: other.order.id });
        await vi.advanceTimersByTimeAsync(300);
        void us.refreshUsAccount(H);
        await vi.advanceTimersByTimeAsync(500); // 400ms 到期的補查還在排隊
        fill('second');
        await vi.advanceTimersByTimeAsync(8000);
        expect(us.getUsTradingState().trades.map(t => t.status.deal_quantity)).toEqual(['2', '0']);
        expect(us.getUsTradingState().trades[1]?.status.cancel_quantity).toBe('50');
        expect(reads).toEqual([300, 900, 1500]);
    });

    it.each(['mode', 'base'])('到期補查排隊期間切換 %s，新補查不沿用舊環境的回報編號', async change => {
        m.trades.mockResolvedValue([]);
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        await vi.advanceTimersByTimeAsync(300);
        us.resetUsTradingStateForTest({ trades: [aggregate('1'), other] });
        m.trades.mockClear().mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve([]), 600)));
        fill('first');
        m.onEvent!({ ...normalizeOrderEvent(fx.orderUpdateQty), id: other.order.id });
        const read = us.refreshUsAccount(H);
        await vi.advanceTimersByTimeAsync(450);
        expect(m.trades).toHaveBeenCalledTimes(1);
        try {
            if (change === 'base') m.base = 'http://b';
            else observeServerInfo(beginServerInfoRequest(), { simulation: false } as ServerInfo);
            // 同戶同編號，但新環境只有成交回報，沒有 other 的減量回報。
            us.observeUsTrade(other, H);
            us.observeUsTrade(aggregate('1'), H);
            m.trades.mockResolvedValue([aggregate('1.5')]);
            fill('second');
            expect(ids()).toContain(other.order.id);
            await vi.advanceTimersByTimeAsync(1000);
            await read;
            expect(ids()).toEqual([row().order.id]);
            expect(us.getUsTradingState().trades[0]?.status.deal_quantity).toBe('1.5');
        } finally {
            m.base = 'http://a';
            observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        }
    });

    it('固定種子交錯回報、送單回應、提前查詢和上游延遲，數量追到最大值且查詢停止', async () => {
        let seed = 801;
        const random = (limit: number) => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return Math.floor(seed / 2 ** 32 * limit);
        };
        for (let run = 0; run < 40; run++) {
            us.resetUsTradingStateForTest({ trades: [aggregate('1'), other] });
            const start = Date.now();
            const early = 50 + random(340);
            const duration = 500 + random(400);
            const second = 401 + random(early + duration - 401);
            const reduction = 1 + random(early + duration - 1);
            const answer = 1 + random(early + duration - 1);
            const lag = 100 + random(250);
            const context = JSON.stringify({ run, early, duration, second, reduction, answer, lag });
            let reads = 0;
            m.trades.mockImplementation(() => {
                reads++;
                const visible = Date.now() - start - lag;
                const snapshot = aggregate(visible < 0 ? '1' : visible < second ? '1.5' : '2');
                const reduced = row({ cancel_quantity: visible < reduction ? '0' : '50' }, other.order);
                return new Promise(resolve => setTimeout(() => resolve([snapshot, reduced]), duration));
            });
            fill('first');
            setTimeout(() => void us.refreshUsAccount(H), early);
            setTimeout(() => fill('second'), second);
            setTimeout(() => m.onEvent!({ ...normalizeOrderEvent(fx.orderUpdateQty), id: other.order.id }), reduction);
            setTimeout(() => us.observeUsTrade(row({}, { id: 'new' }), H), answer);
            await vi.advanceTimersByTimeAsync(6000);
            const rows = us.getUsTradingState().trades;
            expect(rows.find(t => t.order.id === row().order.id)?.status.deal_quantity, context).toBe('2');
            expect(rows.find(t => t.order.id === other.order.id)?.status.cancel_quantity, context).toBe('50');
            const settled = reads;
            await vi.advanceTimersByTimeAsync(10000);
            expect(reads, context).toBe(settled);
        }
    });

    it('補查到期時同戶還在讀取，排隊後仍保護回報且不會再查', async () => {
        m.trades.mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve([]), 500)))
            .mockResolvedValue([]);
        const read = us.refreshUsAccount(H);
        us.observeUsTrade(row(), H);
        m.onEvent!(normalizeOrderEvent(fx.orderNew));
        await read;
        const early = us.refreshUsAccount(H);
        await vi.advanceTimersByTimeAsync(400);
        expect(m.trades).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(4600);
        await early;
        expect(m.trades).toHaveBeenCalledTimes(3);
        expect(ids()).toEqual([row().order.id]);
        await us.refreshUsAccount(H);
        expect(ids()).toEqual([]);
    });

    it('別筆送單觸發的補查不能讓拒單退回待送，後續更新仍採用伺服器結果', async () => {
        const pending = row({ status: 'PendingSubmit' });
        us.resetUsTradingStateForTest({ trades: [pending] });
        m.trades.mockResolvedValue([pending, other]);
        const read = us.refreshUsAccount(H);
        m.onEvent!({ ...normalizeOrderEvent(fx.orderNewFailed), id: pending.order.id });
        us.observeUsTrade(other, H);
        await read;
        expect(us.getUsTradingState().trades[0]?.status.status).toBe('Failed');
        await vi.advanceTimersByTimeAsync(400);
        expect(us.getUsTradingState().trades[0]?.status.status).toBe('Failed');
        await us.refreshUsAccount(H);
        expect(us.getUsTradingState().trades[0]?.status.status).toBe('PendingSubmit');
    });

    it('減量和改價重下後，排隊查詢與延遲補查都不倒退已取消量', async () => {
        const reduced = row({ cancel_quantity: '50' });
        us.resetUsTradingStateForTest({ trades: [reduced] });
        m.trades.mockResolvedValueOnce([row()]).mockResolvedValue([row({ status: 'Cancelled', cancel_quantity: '200' }), other]);
        const read = us.refreshUsAccount(H);
        us.observeUsTrade(reduced, H);
        us.observeUsTrade(other, H);
        const queued = us.refreshUsAccount(H);
        const seen: string[] = [];
        const stop = us.subscribeUsTradingState(() => seen.push(String(us.getUsTradingState().trades[0]?.status.cancel_quantity)));
        try {
            await Promise.all([read, queued]);
            await vi.advanceTimersByTimeAsync(1000);
            expect(seen).toEqual(['50', '200', '200']);
            expect(ids()).toEqual([row().order.id, 'other']);
            expect(m.trades).toHaveBeenCalledTimes(3);
        } finally { stop(); }
    });

    it.each([1, 10])('每 400ms 收到其他委託的回應共 %i 筆，刪單只等原回讀 500ms', async count => {
        us.resetUsTradingStateForTest({ trades: [row()] });
        m.trades.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve([row()]), 500)));
        const result = cancelUsTrade(row(), { readAttempts: 0 });
        for (let i = 1; i <= count; i++) setTimeout(() => us.observeUsTrade(row({}, { id: String(i) }), H), i * 400);
        await vi.advanceTimersByTimeAsync(499);
        expect(m.cancel).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(m.cancel).toHaveBeenCalledTimes(1);
        await result;
        await vi.advanceTimersByTimeAsync(5000);
        expect(m.cancel).toHaveBeenCalledTimes(1);
    });

    it('回讀成功就送出刪單，另一筆的補查失敗保留列並提示', async () => {
        m.trades.mockResolvedValueOnce([row()]).mockRejectedValueOnce(new Error('503'));
        const result = cancelUsTrade(row(), { readAttempts: 0 });
        us.observeUsTrade(other, H);
        await result;
        expect(m.cancel).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(5000);
        expect(ids()).toContain('other');
        expect(us.getUsTradingState().error).toContain('請按更新重試');
        expect(m.trades).toHaveBeenCalledTimes(2);
    });

    it('初查失敗仍補查，補查期間的回報仍重播', async () => {
        m.trades.mockRejectedValueOnce(new Error('503')).mockImplementationOnce(async () => {
            m.onEvent!(normalizeOrderEvent(fx.orderNew));
            return [];
        });
        const read = us.refreshUsTrades();
        us.observeUsTrade(row(), H);
        await read;
        expect(us.getUsTradingState()).toMatchObject({ loading: false, error: expect.stringContaining('503') });
        await vi.advanceTimersByTimeAsync(5000);
        expect(ids()).toEqual([row().order.id]);
        expect(us.getUsTradingState().error).toBeNull();
        expect(m.trades).toHaveBeenCalledTimes(2);
    });

    it('只重查收到回應的帳戶，另一戶相同編號的快照照常生效', async () => {
        const second = { ...H, account_id: 'second' };
        m.accounts = [H, second];
        m.trades.mockResolvedValueOnce([]).mockResolvedValue([row()]);
        const read = us.refreshUsAccount(H);
        const parallel = us.refreshUsAccount(second);
        us.observeUsTrade(row(), H);
        await Promise.all([read, parallel]);
        await vi.advanceTimersByTimeAsync(400);
        expect(m.trades.mock.calls.map(([a]) => a)).toEqual([H, second, H]);
        expect(us.getUsTradingState().trades.map(t => t.account)).toEqual([second, H]);
    });

    it.each(['account', 'base', 'mode'])('補查前切換 %s 不再查舊帳戶', async change => {
        m.trades.mockResolvedValue([]);
        const read = us.refreshUsAccount(H);
        us.observeUsTrade(other, H);
        await read;
        if (change === 'account') m.accounts = [S];
        if (change === 'base') m.base = 'http://b';
        if (change === 'mode') {
            for (const simulation of [true, false, true]) observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);
        }
        try {
            await vi.advanceTimersByTimeAsync(400);
            // 模式切換另外有 300ms 的新環境查詢
            expect(m.trades).toHaveBeenCalledTimes(change === 'mode' ? 2 : 1);
        } finally { m.base = 'http://a'; }
    });
});

describe('snapshot adoption', () => {
    it('does not publish a regressed snapshot when buffered reports fail to apply', async () => {
        us.startUsTradingState();
        us.resetUsTradingStateForTest({ trades: [{ ...row({ status: 'PartFilled', deal_quantity: '5' }), account: H }] });
        let resolve!: (rows: unknown[]) => void;
        m.trades.mockReturnValueOnce(new Promise(r => { resolve = r; })).mockResolvedValue([row({ status: 'PartFilled', deal_quantity: '5' })]);
        const run = us.refreshUsAccount(H);
        // 對不上的逐筆成交（沒有 exchange_seq）→ 套不上
        m.onEvent!(normalizeOrderEvent(fx.dealMinimal));
        resolve([row()]); // 較舊的快照：成交 0
        await run;
        const t = us.getUsTradingState().trades[0]!;
        expect(t.status.deal_quantity).toBe('5');
        expect(t.status.status).toBe('PartFilled');
    });

    it('drops yesterday\'s DAY orders from a snapshot after the New York date rolls', async () => {
        m.trades.mockResolvedValue([row({}, { id: 'y', trade_date: '20261117' })]);
        await us.refreshUsAccount(H);
        expect(us.getUsTradingState().trades).toHaveLength(0);
    });
});

describe('New York day rollover', () => {
    it('computes the America/New_York date', () => {
        // 2026-11-18 03:00 UTC = 11/17 22:00 EST
        expect(us.nyDate(Date.UTC(2026, 10, 18, 3, 0))).toBe('20261117');
        expect(us.nyDate(Date.UTC(2026, 10, 18, 6, 0))).toBe('20261118');
    });

    it('drops rows from before the current New York trade date', () => {
        const old = row({}, { id: 'old', trade_date: '20261117' });
        const today = row({}, { id: 'new', trade_date: '20261118' });
        expect(us.dropBeforeNyDate([old, today], '20261118').map(t => t.order.id)).toEqual(['new']);
    });
});

describe('projectUsReport', () => {
    it('applies UpdateQty as this operation\'s reduction (cumulative cancel)', () => {
        const next = us.projectUsReport([row()], normalizeOrderEvent(fx.orderUpdateQty)!, H)!;
        expect(next[0]!.status.cancel_quantity).toBe('50');
        expect(us.usRemaining(next[0]!)).toBe('150');
        const cancelled = us.projectUsReport(next, normalizeOrderEvent(fx.orderCancel)!, H)!;
        expect(cancelled[0]!.status).toMatchObject({ status: 'Cancelled', cancel_quantity: '200', msg: '刪單成功' });
        expect(us.usIsWorking(cancelled[0]!)).toBe(false);
    });

    it('marks a rejected New as Failed with op_msg verbatim', () => {
        const r = row({}, { id: '9f00aa01', ordno: '' });
        const next = us.projectUsReport([r], normalizeOrderEvent(fx.orderNewFailed)!, H)!;
        expect(next[0]!.status).toMatchObject({ status: 'Failed', msg: 'REJECTED', status_code: '8' });
    });

    it('adds fractional fills, dedups by exchange_seq, and refetches on minimal/aggregate deals', () => {
        const deal = normalizeOrderEvent(fx.deal)!;
        const once = us.projectUsReport([row()], deal, H)!;
        expect(once[0]!.status).toMatchObject({ deal_quantity: '0.5', status: 'PartFilled' });
        expect(us.projectUsReport(once, deal, H)).toBe(once);
        // 沒有 exchange_seq：無法去重 → 交給重新查詢
        expect(us.projectUsReport(once, normalizeOrderEvent(fx.dealMinimal)!, H)).toBeNull();
        // 已有 update_status 的彙總成交（seq "1"、ts 0）→ 重新查詢
        const agg = row({ deal_quantity: '10', status: 'PartFilled', deals: [{ seq: '1', ts: 0, price: '173.9', quantity: '10' }] });
        expect(us.projectUsReport([agg], deal, H)).toBeNull();
    });

    it('returns null for an unknown order so the account is re-read', () => {
        expect(us.projectUsReport([], normalizeOrderEvent(fx.orderUpdateQty)!, H)).toBeNull();
    });
});

describe('H account re-sync', () => {
    it('reads trades with account_type H, drops expired DAY orders and shows the unhealthy hint', async () => {
        m.trades.mockResolvedValue([
            { ...row(), account: undefined },
            { ...row({}, { id: 'old', trade_date: '20261117' }), account: undefined },
        ]);
        m.health.mockResolvedValue({ state: 'Degraded', reasons: [{ event_type: 'IntlDeal', reason: 'SequenceGap' }] });
        await us.refreshUsTrades();
        expect(m.trades).toHaveBeenCalledTimes(1);
        expect(m.trades.mock.calls[0]![0]).toBe(H);
        const s = us.getUsTradingState();
        expect(s.trades.map(t => t.order.id)).toEqual(['4cb2f7e1']);
        expect(s.hint).toBe(us.US_DEAL_UNHEALTHY_HINT);
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        await us.refreshUsTrades();
        expect(us.getUsTradingState().hint).toBeNull();
    });

    it('keeps the previous rows when the read fails', async () => {
        us.resetUsTradingStateForTest({ trades: [row()] });
        m.trades.mockRejectedValue(new Error('500'));
        await us.refreshUsTrades();
        expect(us.getUsTradingState().trades).toHaveLength(1);
        expect(us.getUsTradingState().error).toContain('美股委託查詢失敗');
    });
});

describe('US positions capability', () => {
    it('is unsupported without the intl-portfolio API', async () => {
        m.apiGet.mockResolvedValue({ paths: { '/api/v1/portfolio/position_unit': {} } });
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsStatus).toBe('unsupported');
        expect(m.positions).not.toHaveBeenCalled();
    });

    it('rejects a Taiwan-shaped response even when the API is advertised', async () => {
        m.apiGet.mockResolvedValue({ paths: { '/api/v1/portfolio/list_dividends': {} } });
        m.positions.mockResolvedValue([{ id: 1, code: '2330', quantity: 1000, price: 600, last_price: 610, pnl: 10000, direction: 'Buy' }]);
        await us.refreshUsPositions();
        // 宣告了 API 但回應形狀不對：是錯誤（可重試），不是「不支援」
        expect(us.getUsTradingState().positionsStatus).toBe('error');
    });

    it('treats an unreadable OpenAPI as a transient error, not unsupported, and asks again', async () => {
        m.apiGet.mockRejectedValueOnce(new Error('fetch failed'));
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsStatus).toBe('error');
        expect(us.getUsTradingState().positionsError).toContain('重試');
        m.apiGet.mockResolvedValue({ components: { schemas: { IntlPosition: {} } } });
        m.positions.mockResolvedValue([]);
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsStatus).toBe('ready');
        // 每次成功查詢都換版本：SDK 會重新編 id，庫存明細快取不能沿用
        const v = us.getUsTradingState().positionsVersion;
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsVersion).toBe(v + 1);
    });

    it('shows a failed positions read as an error', async () => {
        m.apiGet.mockResolvedValue({ paths: { '/api/v1/portfolio/list_dividends': {} } });
        m.positions.mockRejectedValue(new Error('503 busy'));
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsStatus).toBe('error');
    });

    it('reads IntlPosition rows with null market fields', async () => {
        m.apiGet.mockResolvedValue({ components: { schemas: { IntlPosition: {} } } });
        m.positions.mockResolvedValue([{ id: 0, account_type: 'H', code: 'NVDA', direction: 'Buy', quantity: '10.5', price: '170.1',
            cost_basis: '1786.05', market_price: null, market_value: null, pnl: null, pnl_pct: null, currency: 'USD', base_currency: 'USD' }]);
        await us.refreshUsPositions();
        const s = us.getUsTradingState();
        expect(s.positionsStatus).toBe('ready');
        expect(s.positions[0]).toMatchObject({ code: 'NVDA', quantity: '10.5', market_price: null, account: H });
    });
});

describe('positions refresh after US deals', () => {
    const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(Date.UTC(2026, 10, 18, 15, 0));
        us.startUsTradingState();
        m.apiGet.mockResolvedValue({ components: { schemas: { IntlPosition: {} } } });
        m.trades.mockResolvedValue([row()]);
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        us.resetUsTradingStateForTest({ trades: [row()] });
    });
    const position = (quantity: string) => ({ id: 0, code: 'NVDA', direction: 'Buy', quantity, price: '173.95', cost_basis: '1',
        market_price: null, market_value: null, pnl: null, pnl_pct: null, currency: 'USD' });

    it('re-reads positions 1.5 s after the last deal and once more at 5 s, coalescing a burst', async () => {
        // paper 伺服器成交後稍晚才更新庫存：第一次查到舊值，第二次才是新值
        m.positions.mockResolvedValueOnce([position('1')]).mockResolvedValue([position('1.5')]);
        m.onEvent!(normalizeOrderEvent(fx.deal));
        await vi.advanceTimersByTimeAsync(1000);
        m.onEvent!(normalizeOrderEvent({ ...fx.deal, data: { IntlDeal: { ...fx.deal.data.IntlDeal, exchange_seq: '107283172' } } }));
        await vi.advanceTimersByTimeAsync(1499);
        expect(m.positions).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await flush();
        expect(m.positions).toHaveBeenCalledTimes(1);
        expect(us.getUsTradingState().positions[0]!.quantity).toBe('1');
        await vi.advanceTimersByTimeAsync(3500);
        await flush();
        expect(m.positions).toHaveBeenCalledTimes(2);
        expect(us.getUsTradingState().positions[0]!.quantity).toBe('1.5');
        await vi.advanceTimersByTimeAsync(20_000);
        expect(m.positions).toHaveBeenCalledTimes(2);
    });

    it('tells the today-P&L panel on the same coalesced schedule, even when positions are unsupported', async () => {
        us.resetUsTradingStateForTest({ trades: [row()], positionsStatus: 'unsupported' });
        const seen: number[] = [];
        const off = onUsDealSettled(() => seen.push(Date.now()));
        const t0 = Date.now();
        m.onEvent!(normalizeOrderEvent(fx.deal));
        await vi.advanceTimersByTimeAsync(1000);
        m.onEvent!(normalizeOrderEvent({ ...fx.deal, data: { IntlDeal: { ...fx.deal.data.IntlDeal, exchange_seq: '107283173' } } }));
        await vi.advanceTimersByTimeAsync(10_000);
        off();
        expect(seen.map(t => t - t0)).toEqual([2500, 6000]);
        // 委託回報（新單／刪單／減量）不觸發
        seen.length = 0;
        const off2 = onUsDealSettled(() => seen.push(Date.now()));
        m.onEvent!(normalizeOrderEvent(fx.orderUpdateQty));
        await vi.advanceTimersByTimeAsync(10_000);
        off2();
        expect(seen).toEqual([]);
    });

    it('still tells the today-P&L panel on both delays after a server mode change; the old schedule does not re-read positions', async () => {
        const seen: number[] = [];
        const off = onUsDealSettled(() => seen.push(Date.now()));
        const t0 = Date.now();
        m.onEvent!(normalizeOrderEvent(fx.deal));
        await vi.advanceTimersByTimeAsync(500);
        const info = await import('../server-info-store');
        const before = info.getServerModeVersion();
        // 模式版本前進（/info 失敗後恢復、sidecar 換模式）
        info.observeServerInfo(info.beginServerInfoRequest(), { simulation: info.knownServerInfo()?.simulation !== true } as never);
        expect(info.getServerModeVersion()).not.toBe(before);
        await vi.advanceTimersByTimeAsync(400); // 模式切換自己 300 ms 後的重查
        await flush();
        const byModeSwitch = m.positions.mock.calls.length;
        expect(byModeSwitch).toBe(1);
        await vi.advanceTimersByTimeAsync(10_000);
        off();
        expect(seen.map(t => t - t0)).toEqual([1500, 5000]);
        // 舊環境排的庫存重查不跑
        expect(m.positions).toHaveBeenCalledTimes(byModeSwitch);
    });

    it('does not re-read positions for order reports (new／cancel／reduce)', async () => {
        m.onEvent!(normalizeOrderEvent(fx.orderUpdateQty));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(m.positions).not.toHaveBeenCalled();
    });

    it('skips the re-read when positions are unsupported', async () => {
        us.resetUsTradingStateForTest({ trades: [row()], positionsStatus: 'unsupported' });
        m.onEvent!(normalizeOrderEvent(fx.deal));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(m.positions).not.toHaveBeenCalled();
    });

    it('publishes only the latest of overlapping positions reads', async () => {
        let slow!: (v: unknown) => void;
        m.positions.mockReturnValueOnce(new Promise(r => { slow = r; })).mockResolvedValue([position('2')]);
        const first = us.refreshUsPositions();
        await flush();
        await us.refreshUsPositions();
        slow([position('1')]);
        await first;
        expect(us.getUsTradingState().positions[0]!.quantity).toBe('2');
    });
});

describe('unhealthy hint lifecycle', () => {
    it('clears the hint when there are no H accounts', async () => {
        us.resetUsTradingStateForTest({ hint: us.US_DEAL_UNHEALTHY_HINT });
        m.accounts = [S];
        await us.refreshUsTrades();
        expect(us.getUsTradingState().hint).toBeNull();
    });

    it('keeps the hint after a failed reconciliation and clears it when a later account re-read succeeds', async () => {
        us.startUsTradingState();
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        m.trades.mockResolvedValue([row()]);
        m.streamStatus = 'live'; m.statusListener!();
        m.streamStatus = 'down'; m.statusListener!();
        await us.refreshUsTrades();
        m.trades.mockRejectedValueOnce(new Error('503'));
        m.streamStatus = 'live'; m.statusListener!();
        await vi.waitFor(() => expect(us.getUsTradingState().error).toContain('美股委託查詢失敗'));
        expect(us.getUsTradingState().hint).toBe(us.US_DEAL_UNHEALTHY_HINT);
        // 之後單一帳戶重查成功（例如回報對不上觸發的重查）：所有帳戶都對帳過 → 依健康度清除
        await us.refreshUsAccount(H);
        await vi.waitFor(() => expect(us.getUsTradingState().hint).toBeNull());
        expect(us.getUsTradingState().error).toBeNull();
    });

    // 讓下一次 statusListener('live') 一定是「重連」（會亮提示並全部重查）
    const reconnect = () => {
        m.streamStatus = 'live'; m.statusListener!();
        m.streamStatus = 'down'; m.statusListener!();
        m.streamStatus = 'live'; m.statusListener!();
    };
    const settle = async () => { await vi.waitFor(() => expect(us.getUsTradingState().loading).toBe(false)); for (let i = 0; i < 20; i++) await Promise.resolve(); };

    it('does not let an older health check started before a newer warning clear it', async () => {
        us.startUsTradingState();
        m.trades.mockResolvedValue([row()]);
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        m.streamStatus = 'live'; m.statusListener!();
        await us.refreshUsTrades(); await settle();
        // 第一次提示：全部重查失敗，H 仍待對帳
        m.trades.mockRejectedValueOnce(new Error('503'));
        m.streamStatus = 'down'; m.statusListener!();
        m.streamStatus = 'live'; m.statusListener!();
        await settle();
        expect(us.getUsTradingState().hint).toBe(us.US_DEAL_UNHEALTHY_HINT);
        // 單一帳戶恢復 → 開始一個很慢的健康度檢查（結果是提示前的 Healthy）
        let slow!: (v: unknown) => void;
        m.health.mockReturnValueOnce(new Promise(r => { slow = r; }));
        await us.refreshUsAccount(H);
        // 又一次重連：快取現在是 Degraded
        m.health.mockResolvedValue({ state: 'Degraded', reasons: [{ event_type: 'IntlDeal', reason: 'SequenceGap' }] });
        m.streamStatus = 'down'; m.statusListener!();
        m.streamStatus = 'live'; m.statusListener!();
        await settle();
        expect(us.getUsTradingState().hint).toBe(us.US_DEAL_UNHEALTHY_HINT);
        // 舊檢查晚到：不能清掉新的提示
        slow({ state: 'Healthy', reasons: [] });
        for (let i = 0; i < 20; i++) await Promise.resolve();
        expect(us.getUsTradingState().hint).toBe(us.US_DEAL_UNHEALTHY_HINT);
    });

    it('recomputes after a failed full refresh when single-account retries drained the pending set', async () => {
        const H2 = { ...H, account_id: '0000002' };
        m.accounts = [S, H, H2];
        us.startUsTradingState();
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        m.trades.mockImplementation(() => Promise.resolve([]));
        m.streamStatus = 'live'; m.statusListener!();
        await us.refreshUsTrades(); await settle();
        // 重連：A（H）失敗、B（H2）還在查
        let releaseB!: (v: unknown) => void;
        let aFails = true;
        m.trades.mockImplementation((a: Account) => {
            if (a.account_id === H2.account_id) return new Promise(r => { releaseB = r; });
            if (aFails) { aFails = false; return Promise.reject(new Error('503')); }
            return Promise.resolve([]);
        });
        m.streamStatus = 'down'; m.statusListener!();
        m.streamStatus = 'live'; m.statusListener!();
        expect(us.getUsTradingState().hint).toBe(us.US_DEAL_UNHEALTHY_HINT);
        for (let i = 0; i < 10; i++) await Promise.resolve();
        // A 的單一帳戶重試在 B 完成前成功
        await us.refreshUsAccount(H);
        releaseB([]);
        await settle();
        // 全部重查走失敗分支，但兩個帳戶都已對帳 → 仍要依健康度清除
        await vi.waitFor(() => expect(us.getUsTradingState().hint).toBeNull());
        expect(m.trades.mock.calls.filter(c => (c[0] as Account).account_id === H.account_id).length).toBeGreaterThanOrEqual(2);
    });

    it('still shows the hint when the cache is degraded after reconciliation', async () => {
        us.startUsTradingState();
        m.trades.mockResolvedValue([row()]);
        m.health.mockResolvedValue({ state: 'Degraded', reasons: [{ event_type: 'IntlDeal', reason: 'SequenceGap' }] });
        m.streamStatus = 'live'; m.statusListener!();
        m.streamStatus = 'down'; m.statusListener!();
        m.streamStatus = 'live'; m.statusListener!();
        await us.refreshUsTrades();
        await vi.waitFor(() => expect(us.getUsTradingState().loading).toBe(false));
        expect(us.getUsTradingState().hint).toBe(us.US_DEAL_UNHEALTHY_HINT);
    });
});

it('keeps only the failed H account’s old rows and accepts the other account’s new snapshot', async () => {
    m.accounts = [H, { ...H, account_id: '0000002' }];
    m.apiGet.mockResolvedValue({ components: { schemas: { IntlPosition: {} } } });
    const position = { code: 'NVDA', price: '12', quantity: '1', currency: 'USD' };
    m.positions.mockResolvedValue([position]);
    await us.refreshUsPositions();
    m.positions.mockResolvedValueOnce([{ ...position, code: 'AAPL' }]).mockRejectedValueOnce(new Error('offline'));
    await us.refreshUsPositions();
    expect(us.getUsTradingState().positions.map(p => p.code)).toEqual(['AAPL', 'NVDA']);
    expect(us.getUsTradingState().positionStatusByAccount).toEqual({ 'H:9A95:0000001': 'ready', 'H:9A95:0000002': 'error' });
    expect(us.getUsTradingState().positionsStatus).toBe('error');
});

describe('partial H failure and the rows other code derives from the last full read', () => {
    const H2 = { ...H, account_id: '0000002' };
    const position = { code: 'NVDA', price: '10', quantity: '1', cost_basis: '10', currency: 'USD', direction: 'Buy' };
    const rows = () => us.getUsTradingState().positions.map(p => `${p.account.account_id}:${p.code}:${p.quantity}`);
    beforeEach(async () => {
        m.accounts = [H, H2];
        m.apiGet.mockResolvedValue({ components: { schemas: { IntlPosition: {} } } });
        m.positions.mockResolvedValue([position]);
        await us.refreshUsPositions();
    });
    afterEach(() => {
        setUsPnlSession('all');
        observeServerInfo(beginServerInfoRequest(), undefined);
    });

    it('a later tick or pricing-session switch keeps the mixed rows, and a full read replaces them', async () => {
        us.startUsTradingState();
        m.positions.mockResolvedValueOnce([{ ...position, quantity: '3', cost_basis: '30' }]).mockRejectedValueOnce(new Error('offline'));
        await us.refreshUsPositions();
        const mixed = ['0000001:NVDA:3', '0000002:NVDA:1'];
        expect(rows()).toEqual(mixed);
        m.onTick!({ code: 'US:NVDA', close: '12' });
        expect(us.getUsTradingState().positions.map(p => p.pnl)).toEqual(['6', '2']);
        setUsPnlSession('regular');
        expect(rows()).toEqual(mixed);
        expect(us.getUsTradingState().positionsStatus).toBe('error');
        m.positions.mockResolvedValue([{ ...position, quantity: '5' }]);
        await us.refreshUsPositions();
        expect(rows()).toEqual(['0000001:NVDA:5', '0000002:NVDA:5']);
        expect(us.getUsTradingState().positionsStatus).toBe('ready');
    });

    it('a background re-read keeps the confirmed account status until the new result arrives', async () => {
        const confirmed = { 'H:9A95:0000001': 'ready', 'H:9A95:0000002': 'ready' };
        let finish!: () => void;
        const held = new Promise<unknown[]>(resolve => { finish = () => resolve([]); });
        m.positions.mockReturnValue(held);
        const pending = us.refreshUsPositions();
        expect(us.getUsTradingState().positionStatusByAccount).toEqual(confirmed);
        finish();
        await pending;
        expect(rows()).toEqual([]);
    });

    it('an unconfirmed capability is an error for every account, not the last confirmed status', async () => {
        us.resetUsTradingStateForTest({ positionStatusByAccount: { 'H:9A95:0000001': 'ready' } });
        m.apiGet.mockRejectedValue(new Error('offline'));
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsStatus).toBe('error');
        expect(us.getUsTradingState().positionStatusByAccount).toBeUndefined();
    });

    it('never keeps a failed account’s rows from another mode', async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        await us.refreshUsPositions();
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as ServerInfo);
        m.positions.mockResolvedValueOnce([{ ...position, code: 'AAPL' }]).mockRejectedValueOnce(new Error('offline'));
        const pending = us.refreshUsPositions();
        // 查詢期間也不能把另一個模式的庫存當成已確認的資料
        expect(us.getUsTradingState()).toMatchObject({ positions: [], positionsStatus: 'loading', positionStatusByAccount: undefined });
        await pending;
        expect(rows()).toEqual(['0000001:AAPL:1']);
    });

    it('drops them the moment the other mode is known, before the re-read is even sent', async () => {
        vi.useFakeTimers();
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        us.startUsTradingState();
        await us.refreshUsPositions();
        expect(rows().length).toBeGreaterThan(0);
        observeServerInfo(beginServerInfoRequest(), undefined);
        expect(rows().length).toBeGreaterThan(0);
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as ServerInfo);
        expect(us.getUsTradingState()).toMatchObject({ positions: [], positionsStatus: 'loading', positionsUpdatedAt: null });
    });

    it('drops rows read before the mode was known once another environment may be behind them', async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as ServerInfo);
        m.positions.mockRejectedValue(new Error('offline'));
        await us.refreshUsPositions();
        expect(rows()).toEqual([]);
        expect(us.getUsTradingState().positionsStatus).toBe('error');
    });

    it('a retry left by a dropped read does not replace a newer read in flight', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(Date.UTC(2026, 10, 18, 15, 0));
        us.startUsTradingState();
        const dropped = us.refreshUsPositions();
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        await dropped;
        m.positions.mockClear();
        let finish!: () => void;
        const held = new Promise<unknown[]>(r => { finish = () => r([position]); });
        m.positions.mockReturnValue(held);
        await vi.advanceTimersByTimeAsync(400); // 模式變更後的重查已送出，還沒回來
        expect(m.positions).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1500);
        expect(m.positions).toHaveBeenCalledTimes(2);
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(us.getUsTradingState().positionsStatus).toBe('ready');
    });

    it('a gap marks positions as possibly missed until a read that started after it succeeds, also for one account', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(Date.UTC(2026, 10, 18, 15, 0));
        m.trades.mockResolvedValue([]);
        m.health.mockResolvedValue({ state: 'Degraded', reasons: [] });
        us.startUsTradingState();
        const gap = async () => {
            m.streamStatus = 'live'; m.statusListener!();
            m.streamStatus = 'down'; m.statusListener!();
            m.streamStatus = 'live'; m.statusListener!();
            await vi.advanceTimersByTimeAsync(0);
        };
        await gap();
        const first = us.getUsTradingState().positionsMissed;
        expect(first).toBeGreaterThan(0);
        let finish!: () => void;
        const held = new Promise<unknown[]>(r => { finish = () => r([position]); });
        m.positions.mockReturnValueOnce(held).mockRejectedValueOnce(new Error('offline'));
        const early = us.refreshUsPositions();
        await gap();
        finish();
        await early;
        expect(us.getUsTradingState().positionsMissed).toBeGreaterThan(first!);
        m.positions.mockResolvedValueOnce([position]).mockRejectedValueOnce(new Error('offline'));
        await us.refreshUsPositions();
        expect(us.getUsTradingState()).toMatchObject({ positionsMissed: 0, positionsStatus: 'error' });
        m.streamStatus = 'down';
    });

    it('a health check that reports lost US fills also marks positions, once until it recovers', async () => {
        m.streamStatus = 'live';
        m.trades.mockResolvedValue([]);
        m.health.mockResolvedValue({ state: 'Degraded', reasons: [{ type: 'SequenceGap', event_type: 'IntlDeal' }] });
        await us.refreshUsTrades();
        await vi.waitFor(() => expect(us.getUsTradingState().hint).toBe(us.US_DEAL_UNHEALTHY_HINT));
        expect(us.getUsTradingState().positionsMissed).toBeGreaterThan(0);
        await us.refreshUsPositions().catch(() => undefined);
        expect(us.getUsTradingState().positionsMissed).toBe(0);
        await us.refreshUsTrades();
        await new Promise(r => setTimeout(r));
        expect(us.getUsTradingState().positionsMissed).toBe(0);
    });

    it('another account’s lost fills mark positions again while the first one has recovered', async () => {
        m.trades.mockResolvedValue([]);
        const lost = { state: 'Degraded', reasons: [] };
        const fine = { state: 'Healthy', reasons: [] };
        m.health.mockResolvedValueOnce(lost).mockResolvedValueOnce(fine);
        await us.refreshUsTrades();
        const first = us.getUsTradingState().positionsMissed;
        expect(first).toBeGreaterThan(0);
        m.health.mockResolvedValueOnce(fine).mockResolvedValueOnce(lost);
        await us.refreshUsTrades();
        expect(us.getUsTradingState().positionsMissed).toBeGreaterThan(first!);
    });

    it('while the stream is down, a read does not confirm positions', async () => {
        m.trades.mockResolvedValue([]);
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        us.startUsTradingState();
        m.streamStatus = 'live'; m.statusListener!();
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsMissed || 0).toBe(0);
        m.streamStatus = 'down'; m.statusListener!();
        expect(us.getUsTradingState().positionsMissed).toBeGreaterThan(0);
        m.positions.mockResolvedValue([position]);
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsMissed).toBeGreaterThan(0);
        m.streamStatus = 'live'; m.statusListener!();
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsMissed).toBe(0);
        m.streamStatus = 'down';
    });

    it('a read before the stream was ever up does not confirm positions; the first connection asks for another', async () => {
        m.streamStatus = 'down';
        m.trades.mockResolvedValue([]);
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        us.startUsTradingState();
        m.statusListener!();
        await us.refreshUsPositions();
        const before = us.getUsTradingState().positionsMissed;
        expect(before).toBeGreaterThan(0);
        m.streamStatus = 'live'; m.statusListener!();
        expect(us.getUsTradingState().positionsMissed).toBeGreaterThan(before!);
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsMissed).toBe(0);
        m.streamStatus = 'down'; m.statusListener!();
    });

    it('lost fills count again for an account that left and came back', async () => {
        m.streamStatus = 'live';
        m.trades.mockResolvedValue([]);
        m.health.mockResolvedValue({ state: 'Degraded', reasons: [] });
        await us.refreshUsTrades();
        await us.refreshUsPositions();
        expect(us.getUsTradingState().positionsMissed).toBe(0);
        const all = m.accounts;
        m.accounts = [];
        us.dropRemovedAccounts();
        await us.refreshUsTrades();
        m.accounts = all;
        await us.refreshUsTrades();
        expect(us.getUsTradingState().positionsMissed).toBeGreaterThan(0);
        m.streamStatus = 'down';
    });

    it('drops the confirmed status of an account that left the list', async () => {
        m.positions.mockReset().mockResolvedValue([]); // 沒有持倉：離開時列數不變
        await us.refreshUsPositions();
        const keys = Object.keys(us.getUsTradingState().positionStatusByAccount!);
        expect(keys).toHaveLength(2);
        const all = m.accounts;
        const version = us.getUsTradingState().positionsVersion;
        m.accounts = all.slice(0, 1);
        us.dropRemovedAccounts();
        expect(us.getUsTradingState().positionsVersion).toBeGreaterThan(version);
        m.accounts = all;
        expect(Object.keys(us.getUsTradingState().positionStatusByAccount!)).toEqual(keys.slice(0, 1));
    });

    it('keeps the rows when the mode is only briefly unknown', async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        await us.refreshUsPositions();
        observeServerInfo(beginServerInfoRequest(), undefined);
        const pending = us.refreshUsPositions();
        expect(rows()).toEqual(['0000001:NVDA:1', '0000002:NVDA:1']);
        await pending;
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
        const again = us.refreshUsPositions();
        expect(us.getUsTradingState().positionsStatus).toBe('ready');
        await again;
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as ServerInfo);
        void us.refreshUsPositions();
        expect(rows()).toEqual([]);
    });
});

describe('order rows when the server comes back in the other mode', () => {
    const observe = (simulation?: boolean) => observeServerInfo(beginServerInfoRequest(), simulation === undefined ? undefined : { simulation } as ServerInfo);
    const ids = () => us.getUsTradingState().trades.map(t => t.order.id);
    beforeEach(async () => {
        m.accounts = [H];
        m.health.mockResolvedValue({ state: 'Healthy', reasons: [] });
        m.positions.mockResolvedValue([]);
        m.apiGet.mockResolvedValue({ paths: {} });
        observe(true);
        us.startUsTradingState();
        m.trades.mockResolvedValue([row({}, { id: 'old' })]);
        await us.refreshUsAccount(H);
        expect(ids()).toEqual(['old']);
    });
    afterEach(() => { observe(undefined); });
    it('clears them the moment the other mode is known, never on a same-mode reconnect', () => {
        observe(undefined);
        observe(true);
        expect(ids()).toEqual(['old']);
        observe(undefined);
        observe(false);
        expect(us.getUsTradingState()).toMatchObject({ trades: [], updatedAt: null });
    });
    it('切換模式時捨棄重疊的查詢，不帶舊帳戶補查', async () => {
        m.trades.mockResolvedValueOnce([]);
        const read = us.refreshUsAccount(H);
        us.observeUsTrade(row(), H);
        observe(false);
        await read;
        expect(ids()).toEqual([]);
        expect(m.trades).toHaveBeenCalledTimes(2); // 含 beforeEach 的初次查詢
    });
    it('an answer of the old mode that comes late is not used', async () => {
        let answer!: (rows: unknown[]) => void;
        m.trades.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
        const late = us.refreshUsAccount(H);
        observe(false);
        answer([row({}, { id: 'old' })]);
        await late;
        expect(ids()).toEqual([]);
    });
});
