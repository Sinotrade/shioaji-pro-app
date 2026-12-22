import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../test/server-mode-confirmed';
import { operationNotice } from '../test/operation-notice';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
const m = vi.hoisted(() => ({ base: 'fixture', live: 'live', confirm: vi.fn(), stock: vi.fn(), future: vi.fn(), fetch: vi.fn(), cancel: vi.fn(), resolve: vi.fn(), health: vi.fn(), snapshots: vi.fn(), settings: { confirmManualOrders: true }, continuous: false, trades: [] as unknown[], risk: vi.fn(), accounts: [] as Account[], selected: undefined as Account | undefined }));
vi.mock('./runtime', () => ({ getApiBase: () => m.base }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts, selectedStock: m.selected, selectedFutures: m.selected?.account_type === 'F' ? m.selected : undefined }) }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('./risk', () => ({ dailyLossLimitReached: () => false, checkOrderAllowed: m.risk, getRiskSettings: () => m.settings }));
vi.mock('./stream', () => ({ getStreamStatus: () => m.live }));
vi.mock('./shioaji', () => ({ resolveContract: m.resolve, placeStockOrder: m.stock, fetchSnapshots: m.snapshots, placeFuturesOrder: m.future, fetchTrades: m.fetch, cancelOrder: m.cancel, cancelOrders: (ids: string[]) => Promise.allSettled(ids.map(id => m.cancel(id))), fetchTradeCacheHealth: m.health }));
vi.mock('./trading-state', () => ({ tradeCacheContinuous: () => m.continuous, getTradingState: () => ({ trades: m.trades, positions: [], queries: {} }) }));
import { placeStockExitByShares, placeQuickOrder, cancelAllOrders, onNotice } from './trade';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';
const account = { account_type:'S', account_id:'a', broker_id:'b', signed:true, person_id:'fixture', username:'fixture' };
const contract = { code:'2330',security_type:'STK',exchange:'TSE',limit_down:90,limit_up:110 } as ContractBase & {limit_down:number;limit_up:number};
beforeEach(() => { vi.clearAllMocks(); m.continuous=false; m.trades=[]; m.health.mockReset().mockResolvedValue({ state: 'Healthy', reasons: [] }); m.base='fixture'; m.live='live'; m.accounts=[account]; m.selected=account; m.risk.mockReturnValue(null); m.confirm.mockResolvedValue(true); m.stock.mockResolvedValue({}); m.future.mockResolvedValue({}); });
beforeEach(() => { forgetServerInfo(m.base); });
const setSimulation = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('./shioaji').ServerInfo);

it.each(['S', 'F'] as const)('sends an unsigned %s account unchanged in simulation (#228)', async type => {
    setSimulation(true);
    const unsigned = { ...account, signed: false, account_type: type };
    m.accounts = [unsigned]; m.selected = unsigned;
    const product = type === 'S' ? contract : { ...contract, security_type: 'FUT', exchange: 'TAIFEX' } as ContractBase;
    await placeQuickOrder(product, 'Buy', 100, 1);
    const send = type === 'S' ? m.stock : m.future;
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![2]).toBe(unsigned);
    expect(unsigned.signed).toBe(false);
});
it.each([false, undefined])('blocks unsigned orders when simulation=%s (#228)', async simulation => {
    if (simulation !== undefined) setSimulation(simulation);
    const unsigned = { ...account, signed: false };
    m.accounts = [unsigned]; m.selected = unsigned;
    await expect(placeQuickOrder(contract, 'Buy', 100, 1)).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.stock).not.toHaveBeenCalled();
});
it('blocks an unsigned order if mode changes to production during confirmation (#228)', async () => {
    setSimulation(true);
    const unsigned = { ...account, signed: false };
    m.accounts = [unsigned]; m.selected = unsigned;
    m.confirm.mockImplementation(async () => { setSimulation(false); return true; });
    await expect(placeQuickOrder(contract, 'Buy', 100, 1)).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.confirm).toHaveBeenCalledOnce();
    expect(m.stock).not.toHaveBeenCalled();
});
it('keeps the captured stock account on both legs after selection changes during confirmation', async () => {
    m.confirm.mockImplementation(async () => { m.selected={...account,account_id:'other'}; return true; });
    await placeStockExitByShares(contract,'Sell',1200,account);
    expect(m.stock).toHaveBeenCalledTimes(2);
    expect(m.stock.mock.calls.map(c => c[2])).toEqual([account,account]);
    expect(m.stock.mock.calls[0]![1]).toMatchObject({quantity:1,order_lot:'Common'});
    expect(m.stock.mock.calls[1]![1]).toMatchObject({quantity:200,order_lot:'IntradayOdd',price_type:'LMT'});
});
describe('手動平倉前重讀今天的商品資料', () => {
    // 每個案例換一個代碼：同一檔 5 秒內不重讀
    const old = (code: string) => ({ ...contract, code, update_date: '2020-01-02' });
    const offline = () => m.resolve.mockReset().mockRejectedValue(new Error('offline'));
    it('讀取失敗：整張市價照樣送出', async () => {
        offline();
        await placeStockExitByShares(old('F1000'), 'Sell', 1000, account);
        expect(m.stock).toHaveBeenCalledOnce();
        expect(m.stock.mock.calls[0]![1]).toMatchObject({ quantity: 1, price_type: 'MKT', order_lot: 'Common' });
    });
    it.each([
        ['零股', 200, {}, /零股 200 股.*未送出/],
        ['分盤整張', 1000, { disposition_match_interval_min: 5 }, /整張（分盤集合競價限價）.*未送出/],
        ['分盤整張＋零股', 1200, { disposition_match_interval_min: 5 }, /整張（分盤集合競價限價）、零股 200 股.*未送出/],
    ] as const)('讀取失敗：%s要用昨天的漲跌停價，不送出，說明是哪一部分，保護單不動', async (name, shares, extra, text) => {
        offline();
        const beforeOrders = vi.fn();
        await expect(placeStockExitByShares({ ...old(`R${name}`), ...extra }, 'Sell', shares, account, { beforeOrders }))
            .rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringMatching(text) });
        expect(m.confirm).not.toHaveBeenCalled();
        expect(beforeOrders).not.toHaveBeenCalled();
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('讀取失敗：整張＋零股只送整張，沒開下單確認也先問，結果說零股未送出', async () => {
        offline();
        m.settings.confirmManualOrders = false;
        try {
            await expect(placeStockExitByShares(old('BOTH'), 'Sell', 1200, account)).rejects.toSatisfy((e: Error & { mutationNotStarted?: boolean }) =>
                !e.mutationNotStarted && /整張分單已送出，零股 200 股.*未送出/.test(e.message));
        } finally { m.settings.confirmManualOrders = true; }
        expect(m.confirm).toHaveBeenCalledOnce();
        expect(m.confirm.mock.calls[0]![0]).toMatchObject({ quantity: 1000, note: expect.stringMatching(/只送 1 張市價.*零股 200 股.*不送/) });
        expect(m.stock).toHaveBeenCalledOnce();
        expect(m.stock.mock.calls[0]![1]).toMatchObject({ quantity: 1, order_lot: 'Common' });
    });
    it('讀取失敗：整張＋零股，會取消停損停利的平倉在確認視窗先說零股沒有保護；不會取消的不說', async () => {
        offline();
        const beforeOrders = vi.fn(async () => { expect(m.confirm).toHaveBeenCalledOnce(); });
        await expect(placeStockExitByShares(old('PROT'), 'Sell', 1200, account, { beforeOrders })).rejects.toBeTruthy();
        expect(beforeOrders).toHaveBeenCalledOnce();
        expect(m.confirm.mock.calls[0]![0].note).toMatch(/停損停利會先取消，留下的 200 股沒有保護/);
        m.confirm.mockClear();
        await expect(placeStockExitByShares(old('PROT'), 'Sell', 1200, account)).rejects.toBeTruthy();
        expect(m.confirm.mock.calls[0]![0].note).not.toMatch(/停損停利/);
    });
    it('讀取失敗：在確認視窗取消就什麼都不送', async () => {
        offline();
        m.confirm.mockResolvedValue(false);
        await expect(placeStockExitByShares(old('NO'), 'Sell', 1200, account)).rejects.toBeTruthy();
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('超過等待時間：零股不送出', async () => {
        m.resolve.mockReset().mockReturnValue(new Promise(() => undefined));
        await expect(placeStockExitByShares(old('SLOW'), 'Sell', 200, account)).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('讀到了就用今天的跌停價', async () => {
        m.resolve.mockReset().mockResolvedValue({ ...old('OK'), limit_down: 81, update_date: '2020-01-03' });
        await placeStockExitByShares(old('OK'), 'Sell', 200, account);
        expect(m.stock.mock.calls[0]![1]).toMatchObject({ price: 81, quantity: 200 });
    });
});
it('股票拆單平倉：整張與零股兩腳各自標記語意（不是只有第一腳），帶帳戶', async () => {
    const intent = await import('./broadcast/broadcast-intent');
    intent.clearIntents();
    m.stock.mockImplementation(async (_c, _o, _a, opts) => { opts.beforeDispatch?.(); return {}; });
    await placeStockExitByShares(contract, 'Sell', 1200, account, { voiceLabel: '平倉' });
    expect(m.stock).toHaveBeenCalledTimes(2);
    // 別的帳戶拿不到這兩筆標記
    expect(intent.takeIntent('2330', [], { broker_id: 'b', account_id: 'other' })).toBeUndefined();
    // 兩筆委託 → 兩筆回報 → 兩次取用都必須拿得到「平倉」
    expect(intent.takeIntent('2330', [], account)).toBe('平倉');
    expect(intent.takeIntent('2330', [], account)).toBe('平倉');
    expect(intent.takeIntent('2330', [], account)).toBeUndefined();
    intent.clearIntents();
});
it('語意標記在確認視窗之後才登記；確認期間沒有標記，取消也不留標記', async () => {
    const intent = await import('./broadcast/broadcast-intent');
    intent.clearIntents();
    let duringConfirm: string | undefined = 'unset';
    m.confirm.mockImplementation(async () => { duringConfirm = intent.takeIntent('2330', [], account); return false; });
    await expect(placeStockExitByShares(contract, 'Sell', 1000, account, { voiceLabel: '平倉' })).rejects.toBeTruthy();
    expect(duringConfirm).toBeUndefined();
    expect(m.stock).not.toHaveBeenCalled();
    expect(intent.takeIntent('2330', [], account)).toBeUndefined();
    intent.clearIntents();
});
it('送出前一刻被擋（mutationNotStarted）只撤回自己那一筆', async () => {
    const intent = await import('./broadcast/broadcast-intent');
    intent.clearIntents();
    // 同帳戶同商品先有一筆別的標記在等回報
    intent.tagNextReport({ code: '2330', label: '反手', account });
    m.stock.mockImplementation(async (_c, _o, _a, opts) => { opts.beforeDispatch?.(); throw Object.assign(new Error('x'), { mutationNotStarted: true }); });
    await expect(placeStockExitByShares(contract, 'Sell', 1000, account, { voiceLabel: '平倉' })).rejects.toBeTruthy();
    expect(intent.takeIntent('2330', [], account)).toBe('反手');
    expect(intent.takeIntent('2330', [], account)).toBeUndefined();
    intent.clearIntents();
});

it('rechecks connection after confirmation and does not send a leg', async () => {
    m.confirm.mockImplementation(async () => { m.live='connecting'; return true; });
    await expect(placeStockExitByShares(contract,'Sell',1000,account)).rejects.toThrow('LIVE'); expect(m.stock).not.toHaveBeenCalled();
});

it.each(['context', 'account'])('rechecks %s before the odd remainder of a stock exit', async change => {
    let current = true;
    const dispatched = vi.fn();
    m.stock.mockImplementation(async (_c, _o, _a, opts) => {
        opts.beforeDispatch();
        dispatched();
        current = false; // the first leg's response arrives after the panel changed
        return {};
    });
    const err = await placeStockExitByShares(contract, 'Sell', 1500, account, {
        isAccountCurrent: () => change !== 'account' || current,
        beforeSend: () => { if (change === 'context' && !current) throw new Error('商品已變更'); },
    }).then(() => null, e => e);
    expect(dispatched).toHaveBeenCalledOnce();
    // the whole-lot leg went out, so the refusal of the odd leg is never reported as "nothing sent"
    expect(err).toBeInstanceOf(Error);
    expect((err as { mutationNotStarted?: boolean }).mutationNotStarted).toBeUndefined();
    expect(String(err.message)).toContain('整張分單已送出，零股分單未成立');
});
it('passes explicit Cover and retains Auto default', async () => {
    const future = {...contract,security_type:'FUT',exchange:'TAIFEX'} as ContractBase;
    m.selected = {...account, account_type:'F'}; m.accounts=[m.selected];
    await placeQuickOrder(future,'Sell',null,2,{ocType:'Cover'});
    await placeQuickOrder(future,'Sell',null,2);
    expect(m.future.mock.calls[0]![1].octype).toBe('Cover'); expect(m.future.mock.calls[1]![1].octype).toBe('Auto');
});
it('reports failed account queries even when no cancel requests could be made', async () => {
    m.fetch.mockRejectedValue(new Error('offline'));
    const notice = vi.fn();
    const off = onNotice(notice);
    try {
        await cancelAllOrders();
        expect(m.cancel).not.toHaveBeenCalled();
        expect(operationNotice(notice, '全部刪單')).toMatchObject({
            kind: 'err', body: expect.stringContaining('帳戶委託查詢失敗'),
        });
    } finally { off(); }
});

it('full cancel always reads trades authoritatively and never consults the cache health', async () => {
    const future = { ...account, account_type: 'F', account_id: 'f' };
    m.accounts = [account, future]; m.continuous = true; m.fetch.mockResolvedValue([]);
    await cancelAllOrders();
    expect(m.fetch.mock.calls.map(c => c[2])).toEqual([{ refresh: true }, { refresh: true }]);
    expect(m.health).not.toHaveBeenCalled();
});

it('refuses before confirmation when no account was captured, even if confirmation would select one', async () => {
    m.accounts=[]; m.selected=undefined;
    m.confirm.mockImplementation(async () => { m.accounts=[account]; m.selected=account; return true; });
    await expect(placeQuickOrder(contract,'Buy',100,1)).rejects.toMatchObject({mutationNotStarted:true});
    expect(m.confirm).not.toHaveBeenCalled(); expect(m.stock).not.toHaveBeenCalled();
});
it.each([{...account, signed:false}, {...account, account_type:'F'}, {...account,account_id:'absent'}])('rejects an unusable explicit captured account', async candidate => {
    await expect(placeQuickOrder(contract,'Buy',100,1,{account:candidate})).rejects.toMatchObject({mutationNotStarted:true});
    expect(m.confirm).not.toHaveBeenCalled(); expect(m.stock).not.toHaveBeenCalled();
});

it('confirms with the explicit order account, not the app-wide selection (#139)', async () => {
    const other = { ...account, account_id: 'panel' };
    m.accounts = [account, other];
    await placeQuickOrder(contract, 'Buy', 100, 1, { account: other });
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ accountLabel: 'b-panel' });
    expect(m.stock.mock.calls[0]![2]).toEqual(other);
});
it('aborts when the caller account changes during confirmation (#139)', async () => {
    let current = true;
    m.confirm.mockImplementation(async () => { current = false; return true; });
    await expect(placeQuickOrder(contract, 'Buy', 100, 1, { account, isAccountCurrent: () => current })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('帳戶已變更') });
    await expect(placeStockExitByShares(contract, 'Sell', 1000, account, { isAccountCurrent: () => current })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.stock).not.toHaveBeenCalled();
});
it('aborts when the explicit account becomes unavailable during confirmation (#139)', async () => {
    m.confirm.mockImplementation(async () => { m.accounts = []; return true; });
    await expect(placeQuickOrder(contract, 'Buy', 100, 1, { account })).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.stock).not.toHaveBeenCalled();
});
it('the confirmation shows the captured account, not the selected one', async () => {
    const bound = { ...account, account_id: 'bound' };
    m.accounts = [account, bound];
    await placeQuickOrder(contract, 'Buy', null, 1, { account: bound });
    expect(m.confirm.mock.calls[0]![0].accountLabel).toBe('b-bound');
});
it('passes a pending trigger quote code into the manual confirmation', async () => {
    await placeQuickOrder(contract, 'Buy', null, 1, { confirmLivePriceCode: '2330' });
    expect(m.confirm.mock.calls[0]![0].livePriceCode).toBe('2330');
});
it('beforeSend runs after confirmation; its refusal is mutationNotStarted and nothing is sent', async () => {
    const order: string[] = [];
    const dispatch = vi.fn();
    m.stock.mockImplementationOnce(async (_contract, _order, _account, opts) => {
        opts.beforeDispatch();
        dispatch();
        return {};
    });
    m.confirm.mockImplementation(async () => { order.push('confirm'); return true; });
    await expect(placeQuickOrder(contract, 'Buy', null, 1, { beforeSend: () => { order.push('before'); throw new Error('gone'); } }))
        .rejects.toMatchObject({ mutationNotStarted: true, message: 'gone' });
    expect(order).toEqual(['confirm', 'before']);
    expect(dispatch).not.toHaveBeenCalled();
});

// #204 零股：沒有市價單；限價送出帶 IntradayOdd，風控以零股單位檢查
it('odd lots: a market order is refused before confirmation or sending', async () => {
    await expect(placeQuickOrder(contract, 'Buy', null, 100, { orderLot: 'IntradayOdd' })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('限價') });
    expect(m.confirm).not.toHaveBeenCalled(); expect(m.stock).not.toHaveBeenCalled();
});
it('odd lots: a limit order goes out as IntradayOdd LMT ROD in shares; risk sees the lot', async () => {
    await placeQuickOrder(contract, 'Buy', 100, 300, { orderLot: 'IntradayOdd' });
    expect(m.risk).toHaveBeenCalledWith(300, 'IntradayOdd', undefined);
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ unit: '股', quantity: 300, note: expect.stringContaining('盤中零股') });
    expect(m.stock.mock.calls[0]![1]).toMatchObject({ quantity: 300, price: 100, price_type: 'LMT', order_type: 'ROD', order_lot: 'IntradayOdd' });
});
it('sends the chosen order type on limit orders, keeps ROD by default and IOC for market orders (#204 chart settings)', async () => {
    await placeQuickOrder(contract,'Buy',100,2,{orderType:'FOK'});
    await placeQuickOrder(contract,'Buy',100,2);
    await placeQuickOrder(contract,'Buy',null,2,{orderType:'FOK'});
    expect(m.stock.mock.calls.map(c => [c[1].price_type, c[1].order_type])).toEqual([['LMT','FOK'],['LMT','ROD'],['MKT','IOC']]);
    expect(m.confirm.mock.calls[0]![0].note).toBe('限價 FOK');
    const future = {...contract,security_type:'FUT',exchange:'TAIFEX'} as ContractBase;
    m.selected = {...account, account_type:'F'}; m.accounts=[m.selected];
    await placeQuickOrder(future,'Sell',100,1,{orderType:'IOC',ocType:'New'});
    expect(m.future.mock.calls[0]![1]).toMatchObject({order_type:'IOC',price_type:'LMT',octype:'New'});
});
it('a split exit approved once stops before the odd-lot leg if the server mode changes after the whole-lot leg', async () => {
    setSimulation(true);
    m.stock.mockImplementationOnce(async () => { setSimulation(false); return {}; });
    const err = await placeStockExitByShares(contract, 'Sell', 1500, account).catch(e => e);
    expect(m.stock).toHaveBeenCalledOnce();
    expect(err).toBeInstanceOf(Error);
    // the first leg went out: never reported as "not sent"
    expect((err as { mutationNotStarted?: boolean }).mutationNotStarted).toBeUndefined();
    expect(String(err.message)).toContain('零股分單未送出');
});
it('an odd leg that fails after dispatch is reported as unknown, not as unsent', async () => {
    m.stock.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('連線中斷'));
    const err = await placeStockExitByShares(contract, 'Sell', 1500, account).catch(e => e);
    expect(String(err.message)).toContain('零股分單結果未知');
    expect(String(err.message)).not.toContain('零股分單未成立');
});

const warrant = { code:'030392',security_type:'WRT',exchange:'TSE',limit_down:0.01,limit_up:3.28 } as ContractBase & {limit_down:number;limit_up:number};
it('exits a warrant position like a stock: whole lots at market on the stock account', async () => {
    await placeStockExitByShares(warrant,'Sell',2000,account);
    expect(m.future).not.toHaveBeenCalled();
    expect(m.stock).toHaveBeenCalledOnce();
    expect(m.stock.mock.calls[0]![0]).toBe(warrant);
    expect(m.stock.mock.calls[0]![1]).toMatchObject({quantity:2,order_lot:'Common',price_type:'MKT',order_type:'IOC'});
    expect(m.stock.mock.calls[0]![2]).toBe(account);
});
it('refuses a warrant remainder below one lot before any leg: warrants have no odd lots', async () => {
    await expect(placeStockExitByShares(warrant,'Sell',1500,account)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('權證沒有零股') });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.stock).not.toHaveBeenCalled();
});
it('quick-orders a warrant on the stock path with stock_order parameters', async () => {
    await placeQuickOrder(warrant,'Buy',1.68,2,{ account });
    expect(m.future).not.toHaveBeenCalled();
    expect(m.stock).toHaveBeenCalledOnce();
    expect(m.stock.mock.calls[0]![1]).toMatchObject({action:'Buy',price:1.68,quantity:2,price_type:'LMT',order_type:'ROD',order_lot:'Common'});
});

// 權證規則（docs/qa/warrant-rules.md）：確認前就擋，一筆都不送
const stkTypedWarrant = { ...warrant, security_type:'STK' } as typeof warrant;
const foreignWarrant = { code:'03001F',security_type:'WRT',exchange:'TSE',limit_down:0,limit_up:0 } as typeof warrant;
it.each([['WRT', warrant], ['STK-typed', stkTypedWarrant]] as const)('%s warrant: quick order goes to the stock account, odd lots refused before confirmation', async (_n, c) => {
    await placeQuickOrder(c,'Buy',5.05,1,{ account });
    expect(m.stock).toHaveBeenCalledOnce();
    expect(m.stock.mock.calls[0]![2]).toBe(account);
    vi.clearAllMocks(); m.confirm.mockResolvedValue(true); m.risk.mockReturnValue(null);
    await expect(placeQuickOrder(c,'Buy',5.05,100,{ account, orderLot:'IntradayOdd' })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('權證不得零股交易') });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.stock).not.toHaveBeenCalled();
});
it('warrant: credit conditions and day-trade short are refused before confirmation', async () => {
    await expect(placeQuickOrder(warrant,'Buy',5,1,{ account, orderCond:'MarginTrading' })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('權證只能現股') });
    await expect(placeQuickOrder(warrant,'Sell',5,1,{ account, daytradeShort:true })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('權證只能現股') });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.stock).not.toHaveBeenCalled();
});
it('domestic warrant market order (has price limits) is allowed: MKT IOC', async () => {
    await placeQuickOrder(warrant,'Sell',null,1,{ account });
    expect(m.stock.mock.calls[0]![1]).toMatchObject({price_type:'MKT',order_type:'IOC',order_lot:'Common'});
});
it('foreign-underlying warrant: market order refused before confirmation, limit order sent', async () => {
    await expect(placeQuickOrder(foreignWarrant,'Buy',null,1,{ account })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('外國標的權證無漲跌幅限制') });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.stock).not.toHaveBeenCalled();
    await placeQuickOrder(foreignWarrant,'Buy',5.05,1,{ account });
    expect(m.stock.mock.calls[0]![1]).toMatchObject({price_type:'LMT',price:5.05});
});
it('foreign-underlying warrant: one-click market exit refused before confirmation (no price limit to use instead)', async () => {
    await expect(placeStockExitByShares(foreignWarrant,'Sell',2000,account)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('請在下單面板以限價平倉') });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.stock).not.toHaveBeenCalled();
});

it('#563 Esc 全刪按查詢帳戶判斷，保留兩筆共用 id 的未刪數，正常單仍去重', async () => {
    m.accounts = [{ ...account, account_type: 'F' }];
    const row = (id: string, seqno: string, ordno: string) => ({
        order: { id, seqno, ordno, quantity: 1 },
        status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0 },
    });
    const normal = row('one', '123456', 'a0001');
    const shared = row('shared', '000000', 'a0002');
    m.fetch.mockResolvedValue([normal, normal, shared, shared, row('shared', '000000', 'a0003')]);
    m.cancel.mockResolvedValue({ status: { status: 'Cancelled' } });
    const notice = vi.fn();
    const off = onNotice(notice);
    try {
        expect(await cancelAllOrders()).toBe(1);
        expect(m.cancel).toHaveBeenCalledExactlyOnceWith('one');
        expect(operationNotice(notice, /全部刪單/)).toMatchObject({ kind: 'err', body: expect.stringMatching(/未刪單 2 筆.*原下單通路/) });
    } finally { off(); }
});

it.each([['000000', 'warn'], ['123456', 'ok']])('#563 全刪：帳戶有其他通路的委託（已成交也算）時提醒可能不完整（seqno %s）', async (seqno, kind) => {
    m.accounts = [{ ...account, account_type: 'F' }];
    const row = (id: string, no: string, status: string) => ({
        order: { id, seqno: no, ordno: 'a0001', quantity: 1 },
        status: { status, deal_quantity: status === 'Filled' ? 1 : 0, cancel_quantity: 0 },
    });
    m.fetch.mockResolvedValue([row('one', '123456', 'Submitted'), row('other', seqno, 'Filled')]);
    m.cancel.mockResolvedValue({ status: { status: 'Cancelled' } });
    const notice = vi.fn();
    const off = onNotice(notice);
    try {
        expect(await cancelAllOrders()).toBe(1);
        const n = operationNotice(notice, /全部刪單/);
        expect(n.kind).toBe(kind);
        expect(n.body.includes('其他通路的委託可能不完整，請到原下單通路核對')).toBe(kind === 'warn');
        expect(m.fetch).toHaveBeenCalledTimes(1);
    } finally { off(); }
});

describe('沒有漲跌幅限制的 ETF：不收市價單，平倉與市價鍵改送限價', () => {
    const etf = { code: '00679B', security_type: 'STK', exchange: 'OTC', limit_down: 0.01, limit_up: 99999.95, reference: 28 } as ContractBase & { limit_down: number; limit_up: number; reference: number };
    const sent = () => m.stock.mock.calls.map(c => c[1]);
    const asked = () => JSON.stringify(m.confirm.mock.calls);
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-10-08T10:00:05+08:00'));
        m.settings.confirmManualOrders = true;
        m.snapshots.mockReset().mockResolvedValue([{ code: '00679B', datetime: '2026-10-08 10:00:00', buy_price: 27.5, sell_price: 27.52, close: 27.51 }]);
    });
    afterEach(() => { m.settings.confirmManualOrders = true; vi.useRealTimers(); });

    it('平倉鍵：整張限價 IOC、零股限價 ROD，同一個價格；確認視窗顯示這個價格', async () => {
        await placeStockExitByShares(etf, 'Sell', 1200, account);
        expect(sent()).toMatchObject([
            { price_type: 'LMT', price: 26.67, quantity: 1, order_type: 'IOC', order_lot: 'Common' },
            { price_type: 'LMT', price: 26.67, quantity: 200, order_type: 'ROD', order_lot: 'IntradayOdd' }]);
        expect(m.confirm).toHaveBeenCalledOnce();
        expect(asked()).toContain('26.67');
        expect(asked()).not.toContain('市價');
    });
    it('只有零股：不送 0.01', async () => {
        await placeStockExitByShares(etf, 'Sell', 200, account);
        expect(sent()).toMatchObject([{ price: 26.67, quantity: 200 }]);
    });
    it('收盤集合競價：整張限價 ROD', async () => {
        vi.setSystemTime(new Date('2026-10-08T13:25:30+08:00'));
        await placeStockExitByShares(etf, 'Sell', 1000, account);
        expect(sent()).toMatchObject([{ price_type: 'LMT', price: 24.75, order_type: 'ROD' }]);
    });
    it('沒有對手價：關閉「下單前確認」也要先問；不同意就不送', async () => {
        m.settings.confirmManualOrders = false;
        await placeStockExitByShares(etf, 'Sell', 1000, account);
        expect(m.confirm).not.toHaveBeenCalled();
        m.stock.mockClear();
        m.snapshots.mockResolvedValue([{ code: '00679B', datetime: '2026-10-08 10:00:00', buy_price: 0, sell_price: 27.52, close: 27.51 }]);
        m.confirm.mockResolvedValue(false);
        await expect(placeStockExitByShares(etf, 'Sell', 1000, account)).rejects.toThrow();
        expect(m.confirm).toHaveBeenCalledOnce();
        expect(asked()).toContain('沒有買賣報價');
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('先算價、先確認，確定要送才跑 beforeOrders（取消停損停利）', async () => {
        const order: string[] = [];
        const beforeOrders = vi.fn(async () => { order.push('stops'); });
        m.confirm.mockResolvedValue(false);
        await expect(placeStockExitByShares(etf, 'Sell', 1000, account, { beforeOrders })).rejects.toBeTruthy();
        m.snapshots.mockRejectedValue(new Error('offline'));
        await expect(placeStockExitByShares({ ...etf, reference: 0 }, 'Sell', 1000, account, { beforeOrders })).rejects.toMatchObject({ mutationNotStarted: true });
        expect(beforeOrders).not.toHaveBeenCalled();
        m.confirm.mockImplementation(async () => { order.push('confirm'); return true; });
        m.stock.mockImplementation(async () => { order.push('order'); return {}; });
        await placeStockExitByShares(etf, 'Sell', 1000, account, { beforeOrders });
        expect(order).toEqual(['confirm', 'stops', 'order']);
        m.stock.mockClear();
        await expect(placeStockExitByShares(etf, 'Sell', 1000, account, { beforeOrders: async () => { throw new Error('blocked'); } })).rejects.toThrow('blocked');
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('完全沒有價格：不送並說明', async () => {
        m.snapshots.mockResolvedValue([]);
        await expect(placeStockExitByShares({ ...etf, reference: 0 }, 'Sell', 1000, account)).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.stock).not.toHaveBeenCalled();
    });
    it('市價鍵（閃電）：改送限價 IOC；沒有對手價時先確認', async () => {
        m.settings.confirmManualOrders = false;
        await placeQuickOrder(etf, 'Buy', null, 2);
        expect(sent()).toMatchObject([{ price_type: 'LMT', price: 28.35, quantity: 2, order_type: 'IOC' }]);
        expect(m.confirm).not.toHaveBeenCalled();
        m.snapshots.mockResolvedValue([]);
        await placeQuickOrder(etf, 'Buy', null, 2);
        expect(m.confirm).toHaveBeenCalledOnce();
        expect(sent()[1]).toMatchObject({ price: 30.8 });
    });
    it('一般股票不變：市價 IOC，不查報價', async () => {
        await placeQuickOrder(contract, 'Sell', null, 1);
        expect(sent()).toMatchObject([{ price_type: 'MKT', order_type: 'IOC' }]);
        expect(m.snapshots).not.toHaveBeenCalled();
    });
});

describe('分盤集合競價的股票：只收限價 ROD', () => {
    const p = { code: '3593', security_type: 'STK', exchange: 'TSE', limit_down: 18, limit_up: 22, reference: 20, disposition_match_interval_min: 30 } as unknown as ContractBase & { limit_down: number; limit_up: number };
    const sent = () => m.stock.mock.calls.map(c => c[1]);
    it('平倉鍵與市價鍵：漲跌停價限價 ROD，確認視窗說明等下一次撮合', async () => {
        await placeStockExitByShares(p, 'Sell', 2200, account);
        expect(sent()).toMatchObject([
            { price_type: 'LMT', price: 18, quantity: 2, order_type: 'ROD' },
            { price_type: 'LMT', price: 18, quantity: 200, order_type: 'ROD', order_lot: 'IntradayOdd' }]);
        expect(JSON.stringify(m.confirm.mock.calls)).toContain('約每 30 分鐘');
        m.stock.mockClear(); m.confirm.mockClear();
        await placeQuickOrder(p, 'Buy', null, 1);
        expect(sent()).toMatchObject([{ price_type: 'LMT', price: 22, order_type: 'ROD' }]);
        expect(JSON.stringify(m.confirm.mock.calls)).toContain('約每 30 分鐘');
    });
    it('前一筆平倉還在等下一次撮合：再按平倉不會重複送出', async () => {
        const row = (over: Record<string, unknown>) => ({ account, contract: { code: '3594' },
            order: { id: 'c1', action: 'Sell', order_lot: 'Common', quantity: 2, account }, status: { status: 'Submitted', order_quantity: 2, deal_quantity: 0, cancel_quantity: 0, ...over } });
        const q = { ...p, code: '3594' };
        m.stock.mockResolvedValue({ order: { id: 'c1' }, status: { status: 'PendingSubmit' } });
        await placeStockExitByShares(q, 'Sell', 2000, account);
        expect(m.stock).toHaveBeenCalledOnce();
        // sent, not in the order list yet
        const beforeOrders = vi.fn(async () => undefined);
        await expect(placeStockExitByShares(q, 'Sell', 2000, account, { beforeOrders })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('2000 股') });
        m.trades = [row({})];
        await expect(placeStockExitByShares(q, 'Sell', 2000, account)).rejects.toThrow('先到委託刪單');
        expect(beforeOrders).not.toHaveBeenCalled();
        expect(m.stock).toHaveBeenCalledOnce();
        expect(m.confirm).toHaveBeenCalledOnce();
        // cancelled: it can be closed again; the other side is not in the way
        m.trades = [row({ status: 'Cancelled', cancel_quantity: 2 })];
        await placeStockExitByShares(q, 'Buy', 2000, account);
        await placeStockExitByShares(q, 'Sell', 2000, account);
        expect(m.stock).toHaveBeenCalledTimes(3);
    });
    it('自己選的限價 IOC：送出前就說明原因', async () => {
        await expect(placeQuickOrder(p, 'Sell', 20, 1, { orderType: 'IOC' })).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.stock).not.toHaveBeenCalled();
        expect(m.confirm).not.toHaveBeenCalled();
    });
});
