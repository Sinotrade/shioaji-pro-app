import { describe, expect, it } from 'vitest';
import { clampKbarsRange } from './shioaji';

describe('clampKbarsRange 歷史資料下限', () => {
    it('股票、ETF、指數：起點早於 2020-03-02 改成下限', () => {
        for (const type of ['STK', 'IND']) {
            expect(clampKbarsRange(type, '2019-12-01', '2020-06-01')).toEqual({ start: '2020-03-02', end: '2020-06-01' });
        }
    });

    it('期貨：起點早於 2020-03-22 改成下限', () => {
        expect(clampKbarsRange('FUT', '2020-03-02', '2020-06-01')).toEqual({ start: '2020-03-22', end: '2020-06-01' });
    });

    it('整段早於下限：不送請求', () => {
        expect(clampKbarsRange('STK', '2019-01-01', '2020-03-01')).toBeNull();
        expect(clampKbarsRange('FUT', '2020-01-01', '2020-03-21')).toBeNull();
    });

    it('不早於下限的維持不變（含剛好等於下限、結束日等於下限）', () => {
        expect(clampKbarsRange('STK', '2020-03-02', '2020-04-01')).toEqual({ start: '2020-03-02', end: '2020-04-01' });
        expect(clampKbarsRange('STK', '2024-01-01', '2024-03-31')).toEqual({ start: '2024-01-01', end: '2024-03-31' });
        expect(clampKbarsRange('STK', '2019-01-01', '2020-03-02')).toEqual({ start: '2020-03-02', end: '2020-03-02' });
    });

    it('選擇權不套用', () => {
        expect(clampKbarsRange('OPT', '2019-01-01', '2019-02-01')).toEqual({ start: '2019-01-01', end: '2019-02-01' });
    });
});
