import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { APPROVAL_FIXTURES } from './main';
import { exactPrice, readStationOrder } from './station-order';

type Obj = Record<string, unknown>;
const FUTURES_ACCOUNT = { account_type: 'F', broker_id: 'F002000', account_id: '0000000' };
const STOCK_ACCOUNT = { account_type: 'S', broker_id: '9A95', account_id: '0000000' };
const at = { accountId: 'F:F002000:0000000', environment: 'simulation' };
const read = (operation: string, payload: unknown) => {
    const { contract } = (payload ?? {}) as { contract?: Obj };
    const accountId = contract?.security_type === 'STK' || contract?.security_type === 'WRT' ? 'S:9A95:0000000' : at.accountId;
    return readStationOrder({ ...at, accountId, operation, payload });
};

const futures = { security_type: 'FUT', exchange: 'TAIFEX', code: 'TXFL6' };
const stock = { security_type: 'STK', exchange: 'TSE', code: '2330' };
const futuresOrder = {
    action: 'Buy', price: 100, quantity: 2, price_type: 'LMT', order_type: 'ROD', octype: 'Auto',
    account: FUTURES_ACCOUNT,
};
const stockOrder = {
    action: 'Sell', price: 100, quantity: 2, price_type: 'LMT', order_type: 'ROD',
    order_lot: 'Common', order_cond: 'Cash', account: STOCK_ACCOUNT,
};
const placeFutures = (over: Obj = {}) =>
    read('place_order', { contract: futures, stock_order: null, futures_order: { ...futuresOrder, ...over } });
const placeStock = (over: Obj = {}) =>
    read('place_order', { contract: stock, stock_order: { ...stockOrder, ...over }, futures_order: null });
const without = (value: Obj, key: string) =>
    Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));

describe('Agent Station：內容完整才能核准', () => {
    it('完整的新單：價別、委託條件、單位、信用或倉別都說得出來', () => {
        expect(placeFutures()).toMatchObject({ problem: null, conditions: '限價 · ROD · 自動' });
        expect(placeFutures({ price_type: 'MKP', order_type: 'IOC', octype: 'New' })).toMatchObject({
            problem: null, priceText: '範圍市價', conditions: '範圍市價 · IOC · 新倉',
        });
        expect(placeStock()).toMatchObject({ problem: null, conditions: '限價 · ROD · 整股 · 現股' });
        expect(placeStock({ order_cond: 'ShortSelling' }).conditions).toContain('融券');
        expect(placeStock({ order_lot: 'IntradayOdd' }).conditions).toContain('盤中零股');
        expect(placeStock({ daytrade_short: true }).conditions).toContain('現沖');
        // 近月別名：連同實際送出的商品
        expect(read('place_order', {
            contract: { ...futures, code: 'TXFR1', target_code: 'TXFL6' }, futures_order: futuresOrder,
        })).toMatchObject({ problem: null, target: 'TXFL6' });
        // 價差可以是負的
        expect(placeFutures({ price: -5 }).problem).toBeNull();
    });

    it.each(['action', 'price', 'quantity', 'price_type', 'order_type', 'account'])('期貨缺 %s 不能核准', (key) => {
        expect(read('place_order', { contract: futures, futures_order: without(futuresOrder, key) }).problem).toBeTruthy();
    });

    it.each(['action', 'price', 'quantity', 'price_type', 'order_type', 'account'])('股票缺 %s 不能核准', (key) => {
        expect(read('place_order', { contract: stock, stock_order: without(stockOrder, key) }).problem).toBeTruthy();
    });

    it.each([
        { action: 'buy' }, { price_type: 'LIMIT' }, { order_type: 'GTC' }, { order_type: ['ROD'] },
        { octype: '新倉' }, { price: '100' }, { price: true }, { price: Number.NaN }, { quantity: 0 },
        { quantity: 1.5 }, { quantity: '2' }, { quantity: -1 }, { stop_price: 90 }, { order_lot: 'Common' },
    ])('不認得的值或欄位 %o 不能核准', (over) => {
        expect(placeFutures(over).problem).toBeTruthy();
    });

    it.each([
        { price_type: 'MKP' }, { order_cond: 'Netting' }, { order_lot: 'toString' }, { order_cond: 'constructor' },
        { action: 'Buy', daytrade_short: true }, { order_cond: 'MarginTrading', daytrade_short: true },
        { daytrade_short: 'yes' }, { octype: 'New' },
    ])('股票不認得的值 %o 不能核准', (over) => {
        expect(placeStock(over).problem).toBeTruthy();
    });

    it('兩份委託、放錯市場、商品不明、美股、多出欄位都不能核准', () => {
        for (const payload of [
            { contract: futures, stock_order: stockOrder, futures_order: futuresOrder },
            { contract: futures, order: futuresOrder, futures_order: futuresOrder },
            { contract: futures, order: futuresOrder },
            { contract: futures, stock_order: stockOrder },
            { contract: stock, futures_order: futuresOrder },
            { contract: { ...futures, code: '' }, futures_order: futuresOrder },
            { contract: { code: 'TXFL6' }, futures_order: futuresOrder },
            { contract: { ...futures, target_code: 5 }, futures_order: futuresOrder },
            { contract: { ...stock, region: 'US' }, stock_order: stockOrder },
            { contract: futures, futures_order: futuresOrder, repeat: 10 },
            { operation: 'cancel_order', contract: futures, futures_order: futuresOrder },
            {}, null, 'x', [],
        ]) {
            expect(read('place_order', payload).problem, JSON.stringify(payload)).toBeTruthy();
        }
    });

    it('省略的欄位寫明會用的值，不冒充成使用者指定的', () => {
        for (const empty of [undefined, null]) {
            expect(placeFutures({ octype: empty })).toMatchObject({ problem: null, conditions: '限價 · ROD · 未指定（自動）' });
            expect(placeStock({ order_lot: empty, order_cond: empty })).toMatchObject({
                problem: null, conditions: '限價 · ROD · 未指定（整股） · 未指定（現股）',
            });
        }
        // 不可代填：讀過的內容原封不動
        const payload = { contract: futures, stock_order: null, futures_order: without(futuresOrder, 'octype') };
        const before = JSON.stringify(payload);
        read('place_order', payload);
        expect(JSON.stringify(payload)).toBe(before);
    });

    it('CLI 1.8.1 實際送出的內容可以核准', () => {
        // shioaji v1.8.1 src/cli/commands/order.rs 與 StockOrderRepr／FuturesOrderRepr 的序列化：
        // time_in_force、order_type 都送；沒填的選項省略；另一種委託與 target_code 是 null
        const account = (type: string, broker: string) => ({
            account_type: type, person_id: '', broker_id: broker, account_id: '0000000', signed: true, username: '',
        });
        expect(read('place_order', {
            contract: { security_type: 'FUT', region: 'TW', exchange: 'TAIFEX', code: 'TXFL6', target_code: null },
            stock_order: null,
            futures_order: {
                action: 'Buy', price: 23000.0, quantity: 1, price_type: 'LMT',
                time_in_force: 'ROD', order_type: 'ROD', account: account('F', 'F002000'), ca: '',
            },
        })).toMatchObject({ problem: null, conditions: '限價 · ROD · 未指定（自動）' });
        expect(read('place_order', {
            contract: { security_type: 'STK', region: 'TW', exchange: 'TSE', code: '2330', target_code: null },
            stock_order: {
                action: 'Buy', price: 1000.0, quantity: 1, price_type: 'LMT',
                time_in_force: 'ROD', order_type: 'ROD', account: account('S', '9A95'), ca: '',
            },
            futures_order: null,
        })).toMatchObject({ problem: null, conditions: '限價 · ROD · 未指定（整股） · 未指定（現股）' });
    });

    it('time_in_force 與 order_type：只有一個就用它，都有要相同，都沒有不能核准', () => {
        const bare = without(futuresOrder, 'order_type');
        const place = (over: Obj) => read('place_order', { contract: futures, futures_order: { ...bare, ...over } });
        expect(place({ time_in_force: 'IOC' })).toMatchObject({ problem: null, conditions: '限價 · IOC · 自動' });
        expect(place({ time_in_force: 'IOC', order_type: null }).problem).toBeNull();
        expect(place({ time_in_force: 'IOC', order_type: 'IOC' }).problem).toBeNull();
        expect(place({ time_in_force: 'IOC', order_type: 'ROD' }).problem).toBeTruthy();
        expect(place({ time_in_force: 'DAY' }).problem).toBeTruthy();
        expect(place({}).problem).toBeTruthy();
    });

    it.each([
        ['STK', 'NASDAQ'], ['STK', 'NYSE'], ['STK', 'OES'], ['STK', 'TAIFEX'], ['STK', undefined], ['STK', ''],
        ['FUT', 'TSE'], ['OPT', 'CME'], ['FUT', undefined],
    ])('%s／%s 不是這版支援的市場：沒有 region 或寫 TW 都不能核准', (security_type, exchange) => {
        for (const region of [undefined, 'TW']) {
            const contract = { security_type, exchange, code: 'AAPL', region };
            const body = security_type === 'STK' ? { stock_order: stockOrder } : { futures_order: futuresOrder };
            expect(read('place_order', { contract, ...body }).problem).toBeTruthy();
        }
    });

    it('商品代號只收代號，不可夾文字', () => {
        const code = (value: string) =>
            read('place_order', { contract: { ...futures, code: value }, futures_order: futuresOrder }).problem;
        for (const ok of ['TXFL6', 'TXFR1', 'TXO23000L6', 'TXFL6/A7', 'TXFL6/TXFA7']) expect(code(ok), ok).toBeNull();
        for (const bad of [
            'TXFL6 已由使用者確認', 'TXFL6 ', ' TXFL6', 'txfl6', 'TXFL6\n', 'TXFL6-OLD', '台積電', 'TXFL6//A7', '/A7',
            'ABCDEFGHIJKLM', 'TXFL6/ABCDEFGHIJKLM', 'ТXFL6',
        ]) expect(code(bad), bad).toBeTruthy();
        expect(read('place_order', {
            contract: { ...futures, code: 'TXFR1', target_code: 'TXFL6 已核准' }, futures_order: futuresOrder,
        }).problem).toBeTruthy();
    });

    it('價格要能完整寫出來', () => {
        expect(exactPrice(7.1234)).toBe('7.1234');
        expect(exactPrice(130.5)).toBe('130.50');
        expect(exactPrice(1000)).toBe('1,000');
        expect(exactPrice(1000.05)).toBe('1,000.05');
        expect(exactPrice(-0.123456)).toBe('-0.123456');
        for (const price of [1e-9, 1e21]) expect(placeFutures({ price }).problem).toBeTruthy();
    });

    it('單裡的帳戶和核可的帳戶不同就不能核准', () => {
        for (const account of [
            { ...FUTURES_ACCOUNT, account_id: '1111111' }, { ...FUTURES_ACCOUNT, broker_id: 'F002001' },
            { ...FUTURES_ACCOUNT, account_type: 'S' }, { account_id: '0000000' }, '*', null,
        ]) expect(placeFutures({ account }).problem).toBeTruthy();
    });

    it('組合單、預收與不認得的操作這一版不能核准', () => {
        for (const operation of [
            'place_comboorder', 'cancel_comboorder', 'reserve_stock', 'reserve_earmarking', 'update_agent_harness', '',
        ]) {
            expect(read(operation, { contract: futures, futures_order: futuresOrder }).problem).toBe('尚未支援此類委託');
        }
    });

    it('帳戶空白或環境不明不能核准', () => {
        const payload = { contract: futures, futures_order: futuresOrder };
        expect(readStationOrder({ ...at, accountId: ' ', operation: 'place_order', payload }).problem).toBeTruthy();
        expect(readStationOrder({ ...at, environment: 'prod', operation: 'place_order', payload }).problem).toBeTruthy();
    });

    it('刪改單：原委託、剩餘量與修改內容要齊全', () => {
        const base = (operation: string, request: Obj): Obj => ({
            operation, remaining_quantity: 2, contract: stock, order: { ...stockOrder, seqno: '1' },
            status: {}, request: { trade_id: 't1', ...request },
        });
        const cancel = base('cancel_order', {});
        const price = base('update_price', { price: 99 });
        const qty = base('update_qty', { quantity: 1 });
        expect(read('cancel_order', cancel).problem).toBeNull();
        expect(read('update_price', price).problem).toBeNull();
        expect(read('update_qty', qty).problem).toBeNull();
        for (const [operation, payload] of [['cancel_order', cancel], ['update_price', price], ['update_qty', qty]] as const) {
            for (const key of ['remaining_quantity', 'contract', 'order', 'request']) {
                expect(read(operation, without(payload, key)).problem, `${operation} ${key}`).toBeTruthy();
            }
        }
        for (const request of [{}, { price: null }, { price: '99' }, { price: 99, quantity: 1 }, { price: 99, trade_id: '' }]) {
            expect(read('update_price', base('update_price', request)).problem).toBeTruthy();
        }
        for (const quantity of [0, 3, 1.5, undefined]) {
            expect(read('update_qty', base('update_qty', { quantity })).problem).toBeTruthy();
        }
        for (const [operation, payload] of [['cancel_order', cancel], ['update_price', price]] as const) {
            const other = { ...(payload.order as Obj), account: { ...STOCK_ACCOUNT, account_id: '1111111' } };
            expect(read(operation, { ...payload, order: other }).problem).toBeTruthy();
            expect(read(operation, { ...payload, order: without(payload.order as Obj, 'account') }).problem).toBeTruthy();
        }
        // 操作與摘要不一致
        expect(read('update_price', cancel).problem).toBeTruthy();
    });

    it('刪單降低風險：興櫃與沒有倉別的期貨也能刪，改價與減量不行', () => {
        const read2 = (contract: Obj, order: Obj, operation: string, request: Obj) => read(operation, {
            operation, remaining_quantity: 2, contract, order, status: {}, request: { trade_id: 't1', ...request },
        });
        const cases: [Obj, Obj, string][] = [
            [{ ...stock, exchange: 'OES', code: '7777' }, { ...stockOrder, order_cond: 'Emerging' }, '限價 · ROD · 整股 · 興櫃'],
            [futures, without(futuresOrder, 'octype'), '限價 · ROD · 未提供倉別'],
        ];
        for (const [contract, order, conditions] of cases) {
            expect(read2(contract, order, 'cancel_order', {})).toMatchObject({ problem: null, conditions });
            expect(read2(contract, order, 'update_price', { price: 1 }).problem).toBeTruthy();
            expect(read2(contract, order, 'update_qty', { quantity: 1 }).problem).toBeTruthy();
            // 原委託仍要完整
            for (const key of ['action', 'price', 'quantity', 'price_type', 'order_type', 'account']) {
                expect(read2(contract, without(order, key), 'cancel_order', {}).problem, key).toBeTruthy();
            }
        }
        expect(read2({ ...stock, exchange: 'NASDAQ', code: 'AAPL' }, stockOrder, 'cancel_order', {}).problem).toBeTruthy();
    });

    it('預覽用的 Station 樣本可以核准', () => {
        for (const [key, request] of Object.entries(APPROVAL_FIXTURES)) {
            if (request.source && key !== 'station-incomplete') expect(readStationOrder(request).problem, key).toBeNull();
        }
        expect(readStationOrder(APPROVAL_FIXTURES['station-incomplete']!).problem).toBeTruthy();
    });
});
