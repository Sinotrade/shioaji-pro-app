import { afterEach, describe, expect, it } from 'vitest';
import type { ContractBase } from '../types/contract';
import { clearTickBands, setTickBands } from '../tick-bands';
import { outsideLimit } from './limit-range';

const now = Date.parse('2026-12-22T10:00:00+08:00');
const stk = { code: '2330', security_type: 'STK', exchange: 'TSE', reference: 1000, limit_up: 1100, limit_down: 900, update_date: '2026-12-22' } as unknown as ContractBase;
const fut = { ...stk, code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', tick: 1, reference: 38000, limit_up: 41800, limit_down: 34200 } as unknown as ContractBase;
const at = (c: ContractBase, trigger: number, ticks: number) => outsideLimit(c, trigger, ticks, now);

afterEach(() => clearTickBands());

describe('outsideLimit', () => {
    it('inside or exactly at the limit: nothing to say', () => {
        expect(at(stk, 1090, 2)).toBeNull();
        expect(at(stk, 910, -2)).toBeNull();
    });
    it('a stock over 漲停: the ticks that reach it', () => {
        expect(at(stk, 1090, 3)).toMatchObject({ price: 1105, side: 'up', limit: 1100, ticks: 2, text: '限價 1,105 高於今天漲停 1,100，今天觸發時不會送出' });
    });
    it('the trigger itself outside: ticks back to the limit', () => {
        expect(at(stk, 1110, 0)).toMatchObject({ side: 'up', ticks: -2 });
    });
    it('no ticks within 50 reach the limit: none offered', () => {
        expect(at(fut, 42000, 0)).toMatchObject({ side: 'up', limit: 41800, ticks: null });
    });
    it('futures: the limits may widen; a price no stage allows is not sent', () => {
        expect(at(fut, 41799, 2)).toMatchObject({ ticks: 1, text: '限價 41,801 高於今天漲停 41,800，期交所沒有放寬漲跌幅時會被退單' });
        expect(at(fut, 99999, 0)!.text).toContain('今天觸發時不會送出');
    });
    it('limits of another day, or none: not known, nothing said', () => {
        expect(at({ ...stk, update_date: '2026-12-21' } as ContractBase, 1200, 0)).toBeNull();
        expect(at({ ...stk, limit_up: 0, limit_down: 0 } as ContractBase, 1200, 0)).toBeNull();
    });
    it('a banded product waits for its tick table', () => {
        const banded = { ...fut, tick_rule: 'r' } as ContractBase;
        expect(at(banded, 41799, 2)).toBeNull();
        setTickBands('r', [{ min: 0, max: null, tick: 1 }] as never);
        expect(at(banded, 41799, 2)).toMatchObject({ ticks: 1 });
    });
    it('options at night: the limits are still the day session\'s, nothing said (#659)', () => {
        const opt = { ...fut, code: 'TXO38000A7', security_type: 'OPT', reference: 500, limit_up: 4300, limit_down: 0.1 } as unknown as ContractBase;
        const when = (c: ContractBase, t: string, updated = '2026-12-22') =>
            outsideLimit({ ...c, update_date: updated } as ContractBase, 4300, 1, Date.parse(`${t}+08:00`));
        expect(when(opt, '2026-12-22T14:59:00')).toMatchObject({ side: 'up', limit: 4300 });
        expect(when(opt, '2026-12-22T15:00:00')).toBeNull();
        expect(when(opt, '2026-12-23T02:00:00')).toBeNull();
        expect(when(opt, '2026-12-23T07:44:00', '2026-12-23')).toBeNull();
        expect(when(opt, '2026-12-23T07:45:00', '2026-12-23')).toMatchObject({ side: 'up' });
        const f = { ...fut, limit_up: 4300, limit_down: 3700 } as unknown as ContractBase;
        expect(when(f, '2026-12-22T15:00:00')).toMatchObject({ side: 'up', limit: 4300 });
    });
});
