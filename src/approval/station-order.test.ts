import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import { APPROVAL_FIXTURES } from './main';
import { readStationOrder } from './station-order';

type Obj = Record<string, unknown>;
const at = { accountId: 'F:F002000:0000000', environment: 'simulation' };
const read = (operation: string, payload: unknown) => readStationOrder({ ...at, operation, payload });

const futures = { security_type: 'FUT', exchange: 'TAIFEX', code: 'TXFL6' };
const stock = { security_type: 'STK', exchange: 'TSE', code: '2330' };
const futuresOrder = {
    action: 'Buy', price: 100, quantity: 2, price_type: 'LMT', order_type: 'ROD', octype: 'Auto',
};
const stockOrder = {
    action: 'Sell', price: 100, quantity: 2, price_type: 'LMT', order_type: 'ROD',
    order_lot: 'Common', order_cond: 'Cash',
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

    it.each(['action', 'price', 'quantity', 'price_type', 'order_type', 'octype'])('期貨缺 %s 不能核准', (key) => {
        expect(read('place_order', { contract: futures, futures_order: without(futuresOrder, key) }).problem).toBeTruthy();
    });

    it.each(['action', 'price', 'quantity', 'price_type', 'order_type', 'order_lot', 'order_cond'])('股票缺 %s 不能核准', (key) => {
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
        // 操作與摘要不一致
        expect(read('update_price', cancel).problem).toBeTruthy();
    });

    it('預覽用的 Station 樣本可以核准', () => {
        for (const [key, request] of Object.entries(APPROVAL_FIXTURES)) {
            if (request.source && key !== 'station-incomplete') expect(readStationOrder(request).problem, key).toBeNull();
        }
        expect(readStationOrder(APPROVAL_FIXTURES['station-incomplete']!).problem).toBeTruthy();
    });
});
