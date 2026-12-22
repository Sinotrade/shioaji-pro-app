// #659 選擇權夜盤的參考價、漲跌停不是這個時段的：各面板共用的判斷
import { expect, it } from 'vitest';
import {
    beyondWidenedLimits, inNightSession, limitsCurrent, limitStateOf, nextSessionValuesChange,
    sessionLimits, sessionReference, sessionValuesKnown, windowValues,
} from './limit-state';
import type { ContractInfo } from './types/contract';

const at = (s: string) => Date.parse(`${s}+08:00`);
const TXO = { code: 'TXO28000A7', exchange: 'TAIFEX', security_type: 'OPT', reference: 500, limit_up: 3300, limit_down: 0.1, tick: 1, update_date: '2026-12-22' } as ContractInfo;
const TXF = { ...TXO, code: 'TXFA7', security_type: 'FUT', reference: 28000, limit_up: 30800, limit_down: 25200 } as ContractInfo;
const STOCK = { ...TXO, code: '2330', exchange: 'TSE', security_type: 'STK' } as ContractInfo;

it.each([
    ['2026-12-22T07:44', false],
    ['2026-12-22T07:45', true],
    ['2026-12-22T14:59', true],
    ['2026-12-22T15:00', false],
    ['2026-12-23T02:00', false],
    ['2026-12-23T09:00', false], // 早上還沒換成新的商品資料
])('option values at %s: known = %s', (time, known) => {
    const now = at(time);
    expect(sessionValuesKnown(TXO, now)).toBe(known);
    expect(sessionLimits(TXO, now)).toEqual(known ? { up: 3300, down: 0.1 } : { up: 0, down: 0 });
    expect(sessionReference(TXO, now)).toBe(known ? 500 : null);
    expect(limitsCurrent(TXO, now)).toBe(known);
    expect(limitStateOf(TXO, 3300, now)).toBe(known ? 'up' : null);
});

it('futures and stocks keep their values at night, as before', () => {
    for (const c of [TXF, STOCK]) {
        const now = at('2026-12-22T20:00');
        expect(sessionValuesKnown(c, now)).toBe(true);
        expect(sessionLimits(c, now).up).toBe(c.limit_up);
        expect(sessionReference(c, now)).toBe(c.reference);
        expect(limitsCurrent(c, now)).toBe(true);
        expect(limitStateOf(c, c.limit_up, now)).toBe('up');
        expect(nextSessionValuesChange(c, now)).toBeNull();
    }
    expect(limitsCurrent(TXF, at('2026-12-23T02:00'))).toBe(true);
    expect(limitsCurrent(TXF, at('2026-12-23T09:00'))).toBe(false);
    expect(beyondWidenedLimits(TXF, 99999, at('2026-12-22T20:00'))).toBe(true);
});

it('an option without update_date goes by the time alone', () => {
    expect(sessionValuesKnown({ security_type: 'OPT' }, at('2026-12-22T10:00'))).toBe(true);
    expect(sessionValuesKnown({ security_type: 'OPT' }, at('2026-12-22T20:00'))).toBe(false);
});

it('the next change is 07:45 or 15:00', () => {
    expect(nextSessionValuesChange(TXO, at('2026-12-22T02:00'))).toBe(at('2026-12-22T07:45'));
    expect(nextSessionValuesChange(TXO, at('2026-12-22T10:00'))).toBe(at('2026-12-22T15:00'));
    expect(nextSessionValuesChange(TXO, at('2026-12-31T20:00'))).toBe(at('2027-01-01T07:45'));
});

it('a chart uses the values of the session it draws, whatever the time is', () => {
    const start = (s: string) => ({ start: Date.parse(`${s}Z`) / 1000 }); // 圖表的牆鐘秒數
    expect(windowValues(TXO, start('2026-12-22T08:45:00'))).toEqual({ up: 3300, down: 0.1, reference: 500 });
    expect(windowValues(TXO, start('2026-12-22T15:00:00'))).toEqual({ up: 0, down: 0, reference: null });
    expect(windowValues(TXF, start('2026-12-22T15:00:00')).reference).toBe(28000);
});

it('a quote belongs to tonight from the last 15:00 on', () => {
    expect(inNightSession(at('2026-12-22T13:44'), at('2026-12-22T15:01'))).toBe(false);
    expect(inNightSession(at('2026-12-22T15:00'), at('2026-12-22T15:01'))).toBe(true);
    expect(inNightSession(at('2026-12-22T22:00'), at('2026-12-23T02:00'))).toBe(true);
    expect(inNightSession(at('2026-12-22T13:44'), at('2026-12-23T02:00'))).toBe(false);
    expect(inNightSession(Number.NaN)).toBe(false);
});
