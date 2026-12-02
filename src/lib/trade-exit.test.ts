import { beforeEach, describe, expect, it, vi } from 'vitest';
import { operationNotice } from '../test/operation-notice';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
const m = vi.hoisted(() => ({ base: 'fixture', live: 'live', confirm: vi.fn(), stock: vi.fn(), future: vi.fn(), fetch: vi.fn(), cancel: vi.fn(), health: vi.fn(), continuous: false, risk: vi.fn(), accounts: [] as Account[], selected: undefined as Account | undefined }));
vi.mock('./runtime', () => ({ getApiBase: () => m.base }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts, selectedStock: m.selected, selectedFutures: m.selected?.account_type === 'F' ? m.selected : undefined }) }));
vi.mock('./activity', () => ({ trackActivity: vi.fn() }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('./risk', () => ({ dailyLossLimitReached: () => false, checkOrderAllowed: m.risk, getRiskSettings: () => ({ confirmManualOrders: true }) }));
vi.mock('./stream', () => ({ getStreamStatus: () => m.live }));
vi.mock('./shioaji', () => ({ placeStockOrder: m.stock, placeFuturesOrder: m.future, fetchTrades: m.fetch, cancelOrder: m.cancel, cancelOrders: (ids: string[]) => Promise.allSettled(ids.map(id => m.cancel(id))), fetchTradeCacheHealth: m.health }));
vi.mock('./trading-state', () => ({ tradeCacheContinuous: () => m.continuous }));
const lock = vi.hoisted(() => ({ blocked: false }));
vi.mock('./app-lock', () => ({ isAppAccessBlocked: () => lock.blocked, APP_LOCKED_MESSAGE: '應用程式已鎖定，這筆沒有送出' }));
import { placeStockExitByShares, placeQuickOrder, cancelAllOrders, onNotice } from './trade';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';
const account = { account_type:'S', account_id:'a', broker_id:'b', signed:true, person_id:'fixture', username:'fixture' };
const contract = { code:'2330',security_type:'STK',exchange:'TSE',limit_down:90,limit_up:110 } as ContractBase & {limit_down:number;limit_up:number};
beforeEach(() => { vi.clearAllMocks(); m.continuous=false; m.health.mockReset().mockResolvedValue({ state: 'Healthy', reasons: [] }); m.base='fixture'; m.live='live'; m.accounts=[account]; m.selected=account; m.risk.mockReturnValue(null); m.confirm.mockResolvedValue(true); m.stock.mockResolvedValue({}); m.future.mockResolvedValue({}); });
beforeEach(() => { forgetServerInfo(m.base); lock.blocked = false; });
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
it('app lock engaged while the first leg waits for transport: nothing is sent', async () => {
    m.stock.mockImplementation(async (_c, _o, _a, opts) => {
        opts.beforeDispatch();
        return {};
    });
    let calls = 0;
    const err = await placeStockExitByShares(contract, 'Sell', 1500, account, {
        isAccountCurrent: () => { if (++calls > 1) lock.blocked = true; return true; },
    }).then(() => null, e => e);
    expect(err).toMatchObject({ mutationNotStarted: true });
    expect(String(err.message)).toContain('應用程式已鎖定');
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
        expect(operationNotice(notice, '🚨 全部刪單')).toMatchObject({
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

// 應用程式鎖（A18）：按下確認之後、送出之前被鎖住，手動單不送；自動單（停損停利、觸價）照送
describe('locked between confirmation and dispatch', () => {
    // 送單 stub 照真的流程先跑 beforeDispatch（丟出錯誤就不送）
    const dispatched = vi.fn();
    beforeEach(() => {
        dispatched.mockClear();
        m.stock.mockImplementation(async (_contract, _order, _account, opts) => { opts?.beforeDispatch?.(); dispatched(); return {}; });
        m.confirm.mockImplementation(async () => { lock.blocked = true; return true; });
    });
    it('a manual order confirmed just before locking is not sent', async () => {
        await expect(placeQuickOrder(contract, 'Buy', 100, 1)).rejects.toMatchObject({ mutationNotStarted: true, message: '應用程式已鎖定，這筆沒有送出' });
        expect(dispatched).not.toHaveBeenCalled();
    });
    it('automatic orders still go out while locked', async () => {
        lock.blocked = true;
        await placeQuickOrder(contract, 'Sell', 100, 1, { source: 'auto' });
        expect(dispatched).toHaveBeenCalledOnce();
    });
    it('a manual split exit (inner legs are auto) is stopped before any leg', async () => {
        await expect(placeStockExitByShares(contract, 'Sell', 1500, account)).rejects.toMatchObject({ mutationNotStarted: true });
        expect(m.stock).not.toHaveBeenCalled();
    });
});
