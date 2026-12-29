import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { Trade } from './types/order';
import type { ContractBase } from './types/contract';

const m = vi.hoisted(() => ({ accounts: [] as Account[], trades: [] as Trade[], baseline: vi.fn() }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts }), accountFor: () => m.accounts[0] }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.trades }), hasOrdersBaseline: m.baseline, cancelCacheTrusted: vi.fn(), locallyCancelled: vi.fn() }));
// 改價前的價格檢查另有測試（reprice-check.test.ts）；這裡查不到商品，不檢查也不多發請求
vi.mock('./contracts-cache', () => ({ ensureContract: async () => { throw new Error('unknown'); } }));
import { cancelComboOrder, cancelOrder, cancelVerifiedOrder, placeComboOrder, placeFuturesOrder, placeStockOrder, updateOrderPrice, updateOrderQty, type ServerInfo } from './shioaji';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';

const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);
const contract = { code: 'fixture', security_type: 'FUT', exchange: 'TAIFEX' } as ContractBase;
const order = { action: 'Buy' as const, price: 100, quantity: 1, price_type: 'LMT' as const, order_type: 'ROD' as const, octype: 'Auto' as const };
const fetchMock = vi.fn();
beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, callback: (lock: object) => unknown) => callback({}) } });
    m.accounts = [{ account_type: 'F', broker_id: 'fixture', account_id: 'unsigned', signed: false, username: '', person_id: '' }];
    m.trades = [{ account: m.accounts[0], contract, order: { ...order, account: m.accounts[0], id: 'id' }, status: { status: 'Submitted' } } as unknown as Trade];
    m.baseline.mockReturnValue(true);
    forgetServerInfo('');
    mode(true);
    fetchMock.mockResolvedValue(new Response(JSON.stringify(m.trades[0])));
});
afterEach(() => vi.unstubAllGlobals());

it.each(['F', 'S'] as const)('dispatches an unsigned %s account in simulation without rewriting signed', async type => {
    m.accounts[0]!.account_type = type;
    if (type === 'F') await placeFuturesOrder(contract, order, m.accounts[0]);
    else await placeStockOrder({ ...contract, security_type: 'STK' }, { ...order, order_lot: 'Common' }, m.accounts[0]);
    expect(fetchMock).toHaveBeenCalledOnce();
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body);
    expect((body.futures_order ?? body.stock_order).account.signed).toBe(false);
    expect(m.accounts[0]!.signed).toBe(false);
});

// SDK 1.7.9 accepts order_type permanently and adds time_in_force to HTTP
// responses (src/api/api_v1/order/tif.rs, src/server/http/order.rs). Keep Pro's
// existing request contract and tolerate the additive response field.
it.each(['stock', 'futures', 'combo'] as const)('%s keeps legacy order_type at the HTTP boundary with SDK 1.7.9 responses', async kind => {
    m.accounts[0]!.account_type = kind === 'stock' ? 'S' : 'F';
    for (const order_type of ['ROD', 'IOC', 'FOK'] as const) {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
            ...m.trades[0], order: { ...m.trades[0]!.order, order_type, time_in_force: order_type },
        })));
        const request = { ...order, order_type };
        const result = kind === 'stock'
            ? await placeStockOrder({ ...contract, security_type: 'STK' }, { ...request, order_lot: 'Common' }, m.accounts[0])
            : kind === 'futures'
                ? await placeFuturesOrder(contract, request, m.accounts[0])
                : await placeComboOrder({ legs: [] }, request, m.accounts[0]);
        const [url, options] = fetchMock.mock.calls.at(-1)!;
        expect(url).toContain(kind === 'combo' ? '/place_comboorder' : '/place_order');
        const body = JSON.parse(options.body);
        const sentOrder = body.stock_order ?? body.futures_order ?? body.order;
        expect(sentOrder.order_type).toBe(order_type);
        expect(sentOrder).not.toHaveProperty('time_in_force');
        expect(result).toMatchObject({ order: { order_type, time_in_force: order_type } });
    }
});

it.each([false, undefined])('all placement paths reject unsigned accounts in mode %s without HTTP', async simulation => {
    if (simulation === undefined) forgetServerInfo(''); else mode(simulation);
    await expect(placeFuturesOrder(contract, order, m.accounts[0])).rejects.toMatchObject({ mutationNotStarted: true, tradingGateRejected: true });
    m.accounts[0]!.account_type = 'S';
    await expect(placeStockOrder(contract, { ...order, order_lot: 'Common' }, m.accounts[0])).rejects.toMatchObject({ mutationNotStarted: true });
    m.accounts[0]!.account_type = 'F';
    await expect(placeComboOrder({ legs: [] }, order, m.accounts[0])).rejects.toMatchObject({ mutationNotStarted: true });
    await expect(cancelComboOrder({ id: 'id', seqno: '123456' })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(fetchMock).not.toHaveBeenCalled();
});

it('checks mode again at the actual HTTP boundary after request serialization', async () => {
    const account = m.accounts[0]!;
    Object.assign(account, { toJSON: () => { mode(false); return { ...account, toJSON: undefined }; } });
    await expect(placeFuturesOrder(contract, order, account)).rejects.toMatchObject({ mutationNotStarted: true, tradingGateRejected: true });
    expect(fetchMock).not.toHaveBeenCalled();
});

it('uses the current account row rather than a captured signed flag', async () => {
    const captured = { ...m.accounts[0]!, signed: true };
    mode(false);
    await expect(placeFuturesOrder(contract, order, captured)).rejects.toMatchObject({ mutationNotStarted: true });
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each(['Common', 'IntradayOdd'] as const)('rechecks each spread %s placement at dispatch and preserves instance response headers', async order_lot => {
    const account = m.accounts[0]!;
    account.account_type = 'S';
    const onResponse = vi.fn();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(m.trades[0]), { headers: { 'X-Shioaji-Instance': 'fixture-instance' } }));
    await placeStockOrder({ ...contract, security_type: 'STK' }, { ...order, order_lot }, account, { onResponse });
    expect(onResponse.mock.calls[0]![0].headers.get('X-Shioaji-Instance')).toBe('fixture-instance');

    Object.assign(account, { toJSON: () => { mode(false); return { ...account, toJSON: undefined }; } });
    await expect(placeStockOrder({ ...contract, security_type: 'STK' }, { ...order, order_lot }, account, { onResponse }))
        .rejects.toMatchObject({ mutationNotStarted: true, tradingGateRejected: true });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onResponse).toHaveBeenCalledOnce();
});

it('permits verified cancellation of an unsigned simulation account using the supplied server row', async () => {
    const row = m.trades[0]!;
    const cancelled = { ...row, status: { ...row.status, status: 'Cancelled', cancel_quantity: 1, deal_quantity: 0 } };
    fetchMock.mockImplementation(async (url: string) => new Response(JSON.stringify(url.endsWith('/trades') ? [cancelled] : row)));
    const onResponse = vi.fn();
    await expect(cancelVerifiedOrder(row, m.accounts[0]!, { onResponse })).resolves.toMatchObject({ status: { status: 'Cancelled' } });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ trade_id: row.order.id });
    expect(onResponse).toHaveBeenCalledOnce();
    expect(m.accounts[0]!.signed).toBe(false);
});

it.each(['production', 'unknown', 'removed'] as const)('refuses a verified cancellation when its current account is %s', async change => {
    const account = m.accounts[0]!;
    if (change === 'production') mode(false);
    else if (change === 'unknown') forgetServerInfo('');
    else m.accounts = [];
    await expect(cancelVerifiedOrder(m.trades[0]!, { ...account, signed: true })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each([cancelOrder, (id: string, opts: { beforeSend: () => void }) => cancelVerifiedOrder({ ...m.trades[0]!, order: { ...m.trades[0]!.order, id } }, m.accounts[0]!, opts)])('rechecks cancel identity preflight at the actual HTTP boundary', async cancel => {
    const beforeSend = vi.fn();
    beforeSend.mockImplementation(() => { throw new Error('伺服器身分已變更'); });
    await expect(cancel('id', { beforeSend })).rejects.toMatchObject({ mutationNotStarted: true, message: '伺服器身分已變更' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beforeSend).toHaveBeenCalledOnce();
});

it('discards verified cancellation confirmation when the mode changes away and back during dispatch', async () => {
    m.accounts[0]!.signed = true;
    fetchMock.mockImplementation(async () => {
        mode(false); mode(true);
        return new Response(JSON.stringify(m.trades[0]));
    });
    await expect(cancelVerifiedOrder(m.trades[0]!, m.accounts[0]!)).rejects.toMatchObject({ mutationOutcomeUnknown: true });
    expect(fetchMock).toHaveBeenCalledOnce();
});

const mutations = [
    () => cancelOrder('id'),
    () => updateOrderPrice('id', 101),
    () => updateOrderQty('id', 1),
] as const;
it.each(mutations)('revalidates mutations when mode changes after account preflight', async call => {
    m.baseline.mockImplementation(() => { mode(false); return true; });
    await expect(call()).rejects.toMatchObject({ mutationNotStarted: true, tradingGateRejected: true });
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each(mutations)('rejects mutations without Web Locks before account preflight', async call => {
    vi.stubGlobal('navigator', {});
    expect(navigator.locks).toBeUndefined();
    const error = await call().catch(error => error);
    expect(error).toMatchObject({ message: expect.stringContaining('Web Locks'), mutationNotStarted: true });
    expect(error).not.toHaveProperty('tradingGateRejected');
    expect(m.baseline).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
});

// PR #400 review P1: 回報與 update_status 不帶 daytrade_short，送單成功時記下
it('records a placed stock order day-trade short flag by its broker seqno / ordno', async () => {
    const { stockOrderConditions, resetStockOrderConditionsForTest } = await import('./stock-order-conditions');
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    resetStockOrderConditionsForTest();
    m.accounts[0]!.account_type = 'S';
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ...m.trades[0], order: { ...m.trades[0]!.order, seqno: 'S9', ordno: 'O9' } })));
    await placeStockOrder({ ...contract, security_type: 'STK', day_trade: 'Yes' } as ContractBase,
        { action: 'Sell', price: 100, quantity: 1, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common', daytrade_short: true }, m.accounts[0]);
    expect(stockOrderConditions(m.accounts[0], { seqno: 'S9', ordno: 'O9' })).toEqual({ cond: 'Cash', daytradeShort: true });
    expect(stockOrderConditions(m.accounts[0], { seqno: 'S9', ordno: 'other' })).toBeUndefined();
});

const reason = '其他通路的委託無法在此刪改，請到原下單通路操作';
it.each([
    ['刪單', () => cancelOrder('id')],
    ['Agent', () => cancelOrder('id', { agentInitiated: true, agentAuto: true, agentCallId: 'test' })],
    ['改價', () => updateOrderPrice('id', 123)],
    ['減量', () => updateOrderQty('id', 1)],
    ['平倉前刪單', () => cancelVerifiedOrder(m.trades[0]!, m.accounts[0]!)],
    ['組合刪單', () => cancelComboOrder({ id: 'id', seqno: '000000' })],
] as const)('#563 %s：單筆及同 id 多筆都在 HTTP 前拒絕', async (_, call) => {
    const first = m.trades[0]!;
    first.order.seqno = '000000';
    first.contract = { ...contract, security_type: 'OPT' };
    m.baseline.mockReturnValue(false);
    for (const ordno of ['v0001', 'v0002']) {
        if (ordno === 'v0002') m.trades.push({ ...first, order: { ...first.order, ordno } });
        await expect(call()).rejects.toMatchObject({ message: reason, mutationNotStarted: true });
        expect(fetchMock).not.toHaveBeenCalled();
    }
});

it.each([undefined, '', '00000', '000000 ', '0000000'])('期貨序號 %s 不阻擋改價', async seqno => {
    Object.assign(m.trades[0]!.order, { seqno });
    await updateOrderPrice('id', 123);
    expect(fetchMock).toHaveBeenCalledOnce();
});

it('after the day close futures and combo orders are refused before any HTTP; cancels are not', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        const txf = { code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX' } as ContractBase;
        const legs = [{ security_type: 'FUT' as const, region: 'TW', exchange: 'TAIFEX', code: 'TXFA7', target_code: null }];
        const said = { message: '這筆沒有送出，夜盤 14:50 起可下單', mutationNotStarted: true };
        vi.setSystemTime(Date.UTC(2026, 11, 22, 6, 0)); // Tuesday 14:00 Taipei
        const beforeDispatch = vi.fn();
        await expect(placeFuturesOrder(txf, order, m.accounts[0], { beforeDispatch })).rejects.toMatchObject(said);
        expect(beforeDispatch).not.toHaveBeenCalled(); // a trigger marks itself fired there
        await expect(placeComboOrder({ legs }, order, m.accounts[0])).rejects.toMatchObject(said);
        expect(fetchMock).not.toHaveBeenCalled();
        await cancelComboOrder({ id: 'id', seqno: '123456' });
        expect(fetchMock).toHaveBeenCalledOnce();
        vi.setSystemTime(Date.UTC(2026, 11, 22, 6, 55)); // 14:55: taken, but no range market
        await expect(placeFuturesOrder(txf, { ...order, price: 0, price_type: 'MKP', order_type: 'IOC' }, m.accounts[0])).rejects.toMatchObject({ mutationNotStarted: true });
        fetchMock.mockResolvedValue(new Response(JSON.stringify(m.trades[0])));
        await placeFuturesOrder(txf, order, m.accounts[0]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
});
