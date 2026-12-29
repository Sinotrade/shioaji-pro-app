// 價格顯示幾位小數：照商品的跳動單位，價格高於與低於 500、級距表有沒有到都各驗一次。
// 每一筆同時寫出 fmtPrice 之後的文字，改規則時看得出畫面會變成什麼
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase, ContractInfo } from '../types/contract';

vi.mock('../shioaji', () => ({ fetchTickBands: () => new Promise(() => {}) })); // 不連線：級距表由測試灌
import { clearTickBands, setTickBands } from '../tick-bands';
import { fmtPrice } from './format';
import { ladderPriceDecimals, priceDecimals } from './price-decimals';

const of = (security_type: string, extra: Partial<ContractInfo> = {}) => ({ code: 'X', exchange: 'TAIFEX', target_code: null, security_type, ...extra }) as unknown as ContractBase;
const show = (contract: ContractBase, price: number) => fmtPrice(price, priceDecimals(contract, price));

beforeEach(() => {
    clearTickBands();
    setTickBands('stock_fut', [{ min: 0, max: 10, tick: 0.01 }, { min: 10, max: 50, tick: 0.05 }, { min: 50, max: 100, tick: 0.1 }, { min: 100, max: 500, tick: 0.5 }, { min: 500, max: 2500, tick: 1 }, { min: 2500, max: null, tick: 5 }]);
});
afterEach(() => clearTickBands());

describe('priceDecimals', () => {
    it.each([
        [0.0001, 1.082, '1.0820'], [0.0001, 612.34, '612.3400'],
        [0.05, 45.1, '45.10'], [0.05, 2345.1, '2,345.10'],
        [0.01, 9.5, '9.50'], [0.01, 612.1, '612.10'],
        [1, 123, '123.00'], [1, 23286, '23,286'],
        [0.2, 412.8, '412.80'], [0.2, 2101, '2,101.0'], // 金融期
    ])('期貨、選擇權跳 %s：%s 寫 %s（低於 500 至少 2 位，500 以上照跳動單位）', (tick, price, expected) => {
        expect(show(of('FUT', { tick }), price)).toBe(expected);
        expect(show(of('OPT', { tick }), price)).toBe(expected);
    });

    it('台股照原本：低於 500 兩位、500 以上依級距（股票、權證、ETF）', () => {
        const stock = of('STK', { code: '2454', exchange: 'TSE' });
        expect([369.5, 499.5, 500, 612, 1205].map(p => show(stock, p))).toEqual(['369.50', '499.50', '500', '612', '1,205']);
        expect(show(of('WRT', { code: '030001', exchange: 'TSE' }), 1.23)).toBe('1.23');
        expect(show(of('STK', { code: '00878', exchange: 'TSE' }), 23.4)).toBe('23.40');
    });

    it('美股：1 美元以上 2 位、未滿 1 美元 4 位；指數固定 2 位', () => {
        const us = of('STK', { code: 'AAPL', exchange: 'NASDAQ', region: 'US' });
        expect([348.5, 612, 0.5123, 0.5].map(p => show(us, p))).toEqual(['348.50', '612.00', '0.5123', '0.5000']);
        expect(show(of('IND', { code: 'IX0001', exchange: 'TSE' }), 23456.7)).toBe('23,456.70');
        expect(show(of('IND', { code: 'SPX', region: 'US' }), 0.5)).toBe('0.50');
    });

    it('組合單沒有跳動單位：負價、正價的文字和 fmtPrice 的預設相同', () => {
        const combo = of('FUT', { code: 'TXFA7/B7' });
        for (const p of [-12, -0.5, 0, 35, -600, 600, -612.5]) expect(show(combo, p)).toBe(fmtPrice(p));
        expect([-12, -600].map(p => show(combo, p))).toEqual(['-12.00', '-600']);
    });

    it('級距表還沒到：照合約上的跳動單位；到了以後照價位查表', () => {
        const contract = of('FUT', { tick: 0.0001, tick_rule: 'late' });
        expect(show(contract, 1.082)).toBe('1.0820');
        setTickBands('late', [{ min: 0, max: 1, tick: 0.0001 }, { min: 1, max: null, tick: 0.001 }]);
        expect(show(contract, 1.082)).toBe('1.082');
        expect(show(contract, 0.982)).toBe('0.9820');
        // 合約也沒有跳動單位：和 fmtPrice 的預設相同，不猜
        expect(show(of('FUT', { tick_rule: 'missing' }), 1.082)).toBe('1.08');
    });

    it('個股期依級距表：500、2500 兩個分界', () => {
        const contract = of('FUT', { tick: 1, tick_rule: 'stock_fut', underlying_kind: 'S' });
        expect([9.5, 45.05, 99.9, 499.5, 500, 2499, 2500].map(p => show(contract, p))).toEqual(['9.50', '45.05', '99.90', '499.50', '500', '2,499', '2,500']);
    });
});

describe('ladderPriceDecimals（閃電價梯）', () => {
    const ladder = (contract: ContractBase, price: number) => fmtPrice(price, ladderPriceDecimals(contract, price));

    it.each([0.0001, 0.001, 0.005, 0.0099])('期貨、選擇權跳 %s（小於 0.01）：維持 fmtPrice 的預設，不補小數位', tick => {
        for (const contract of [of('FUT', { tick }), of('OPT', { tick })]) {
            expect([1.0821, 1.1, 612.1, 612.3456].map(p => ladder(contract, p))).toEqual(['1.08', '1.10', '612.1', '612.35']);
        }
    });

    it.each([0.01, 0.05, 0.2, 1])('跳 %s（0.01 以上，剛好 0.01 也算）：和報價板同一條規則', tick => {
        const contract = of('FUT', { tick });
        for (const p of [9.5, 45.1, 612.1, 2345.1, 23286]) expect(ladder(contract, p)).toBe(show(contract, p));
        expect(ladder(of('FUT', { tick: 0.01 }), 612.1)).toBe('612.10');
    });

    it('跳動單位取不到或級距表還沒到：維持 fmtPrice 的預設；到了以後看那個價位的跳動', () => {
        for (const contract of [of('FUT'), of('FUT', { tick: 0 }), of('FUT', { tick: 0.05, tick_rule: 'late' })]) expect(ladder(contract, 2345.1)).toBe('2,345.1');
        setTickBands('late', [{ min: 0, max: 1000, tick: 0.0001 }, { min: 1000, max: null, tick: 0.05 }]);
        expect([612.1, 2345.1].map(p => ladder(of('FUT', { tick: 0.05, tick_rule: 'late' }), p))).toEqual(['612.1', '2,345.10']);
    });

    it('台股的跳動都在 0.01 以上：和報價板相同', () => {
        const stock = of('STK', { code: '2454', exchange: 'TSE' });
        for (const p of [9.51, 499.5, 500, 1205]) expect(ladder(stock, p)).toBe(show(stock, p));
    });
});
