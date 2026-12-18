import { describe, expect, it } from 'vitest';
import { futuresTitleTag, msToNextTaipeiDay } from './futures-title';
import type { ContractInfo } from './types/contract';

const fut = (over: Partial<ContractInfo>): ContractInfo => ({
    code: 'TMFR1', name: '微型臺指期貨 近月', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'TMFL6',
    currency: 'TWD', limit_up: 0, limit_down: 0, reference: 0, day_trade: 'No', update_date: '',
    category: 'TMF', margin_trading_balance: 0, short_selling_balance: 0,
    delivery_month: '202612', delivery_date: '2026/12/16', last_trading_date: '2026-12-16', ...over,
});
// 2026-12-01 10:00 台北
const DEC1 = Date.parse('2026-12-01T10:00:00+08:00');

describe('futuresTitleTag', () => {
    it('連續月：月份＋到期日', () => {
        expect(futuresTitleTag(fut({}), { month: true }, DEC1)).toEqual(['202612', '12/16 到期']);
    });
    it('最後交易日當天（台北日期）顯示今日結算', () => {
        const c = fut({ delivery_month: '202611', last_trading_date: '2026-11-18', delivery_date: '2026/11/18' });
        // 台北 11/18 00:30 ＝ UTC 11/17
        expect(futuresTitleTag(c, { month: true }, Date.parse('2026-11-18T00:30:00+08:00'))).toEqual(['202611', '11/18 今日結算']);
        expect(futuresTitleTag(c, { month: true }, Date.parse('2026-11-17T23:59:00+08:00'))).toEqual(['202611', '11/18 到期']);
    });
    it('沒有最後交易日時用交割日（兩種日期格式）', () => {
        expect(futuresTitleTag(fut({ last_trading_date: undefined, delivery_date: '2026/12/16' }), { month: true }, DEC1)).toEqual(['202612', '12/16 到期']);
        expect(futuresTitleTag(fut({ last_trading_date: undefined, delivery_date: '2027-01-20' }), { month: true }, DEC1)).toEqual(['202612', '1/20 到期']);
    });
    it('名稱已含月份時不重複月份', () => {
        expect(futuresTitleTag(fut({ code: 'TXFL6', name: '臺股期貨202612', target_code: null }), { month: true }, DEC1)).toEqual(['12/16 到期']);
    });
    it('只要到期日（閃電下單）', () => {
        expect(futuresTitleTag(fut({}), { month: false }, DEC1)).toEqual(['12/16 到期']);
    });
    it('已過最後交易日顯示已到期', () => {
        expect(futuresTitleTag(fut({ code: 'TXFK6', target_code: null, delivery_month: '202611', last_trading_date: '2026-11-18' }), { month: false }, DEC1)).toEqual(['11/18 已到期']);
    });
    it('連續月別名對到已過期的月份（換月未更新）不顯示', () => {
        expect(futuresTitleTag(fut({ delivery_month: '202611', last_trading_date: '2026-11-18' }), { month: true }, DEC1)).toBeNull();
    });
    it('沒有日期只有月份；都沒有回傳 null', () => {
        expect(futuresTitleTag(fut({ last_trading_date: undefined, delivery_date: undefined }), { month: true }, DEC1)).toEqual(['202612']);
        expect(futuresTitleTag(fut({ last_trading_date: undefined, delivery_date: undefined }), { month: false }, DEC1)).toBeNull();
        expect(futuresTitleTag(fut({ last_trading_date: 'bad', delivery_date: undefined, delivery_month: undefined }), { month: true }, DEC1)).toBeNull();
    });
    it('股票、選擇權、組合商品不顯示', () => {
        expect(futuresTitleTag(fut({ security_type: 'STK' }), { month: true }, DEC1)).toBeNull();
        expect(futuresTitleTag(fut({ security_type: 'OPT' }), { month: true }, DEC1)).toBeNull();
        expect(futuresTitleTag(fut({ combo: { code: 'TXFL6/A7', legs: [], combo_type: 'x' } }), { month: true }, DEC1)).toBeNull();
        expect(futuresTitleTag(null, { month: true }, DEC1)).toBeNull();
    });
});

describe('msToNextTaipeiDay', () => {
    it('算到下一個台北午夜', () => {
        expect(msToNextTaipeiDay(Date.parse('2026-12-01T23:59:00+08:00'))).toBe(60_000);
    });
});
