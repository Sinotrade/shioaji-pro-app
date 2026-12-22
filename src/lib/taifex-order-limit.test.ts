import { describe, expect, it } from 'vitest';
import { conditionLimitProblem, entryLimitNotice, exitLimitNotice, exitLimitProblem, flattenPrice, lotBound, lotLimitProblem, taifexSession } from './taifex-order-limit';

const c = (root: string, kind?: string, st: 'FUT' | 'OPT' | 'STK' = 'FUT') => ({ code: `${root}A7`, root, security_type: st, ...(kind ? { underlying_kind: kind } : {}) });
const TXF = c('TXF', 'I');
const at = (d: string) => Date.parse(`${d}:00+08:00`);

describe('盤別：台指、長日盤（匯率、黃金）、東證', () => {
    it.each([
        ['TXF', 'I', '2026-12-22T08:44', 'day', false],
        ['TXF', 'I', '2026-12-22T08:45', 'day', true],
        ['TXF', 'I', '2026-12-22T13:44', 'day', true],
        ['TXF', 'I', '2026-12-22T13:45', 'night', false],
        ['TXF', 'I', '2026-12-22T14:55', 'night', false],
        ['TXF', 'I', '2026-12-22T15:00', 'night', true],
        ['TXF', 'I', '2026-12-23T04:59', 'night', true],
        ['TXF', 'I', '2026-12-23T05:00', 'day', false],
        ['TXF', 'I', '2026-12-26T04:00', 'night', true], // 週六凌晨＝週五夜盤
        ['TXF', 'I', '2026-12-26T10:00', 'day', false],
        ['TXF', 'I', '2026-12-28T03:00', 'day', false], // 週一凌晨沒有夜盤
        ['RHF', 'E', '2026-12-22T16:00', 'day', true],
        ['GDF', undefined, '2026-12-22T16:14', 'day', true],
        ['RHF', 'E', '2026-12-22T16:15', 'night', false],
        ['RHF', 'E', '2026-12-22T17:25', 'night', true],
        ['TJF', 'I', '2026-12-22T08:10', 'day', true],
        ['TJF', 'I', '2026-12-22T15:30', 'day', true],
        ['CDF', 'S', '2026-12-22T15:30', 'night', false], // 台積電期貨夜盤 17:25 開盤
        ['CDF', 'S', '2026-12-22T17:25', 'night', true],
        ['DVF', 'S', '2026-12-22T13:45', 'day', false], // 其他股票期貨沒有夜盤：下一盤是日盤
        ['DVF', 'S', '2026-12-23T02:00', 'day', false],
        ['CDO', 'S', '2026-12-22T18:00', 'day', false], // 股票選擇權沒有夜盤
        ['TX4', 'I', '2026-12-22T15:00', 'night', true], // 週選擇權
        ['UDF', 'I', '2026-12-22T15:00', 'night', true],
    ] as const)('%s %s %s → %s，盤中 %s', (root, kind, time, session, trading) => {
        expect(taifexSession(c(root, kind), at(time))).toEqual({ session, trading });
    });
});

it('限價與範圍市價上限：期貨 100、選擇權 200、股票類 499、類別不明取 499', () => {
    expect([lotBound(TXF), lotBound(c('TXO', 'I', 'OPT')), lotBound(c('CDF', 'S')), lotBound(c('CDO', 'S', 'OPT')), lotBound(c('XXF'))]).toEqual([100, 200, 499, 499, 499]);
});

it('股票不受這個規定影響', () => {
    const s = c('233', undefined, 'STK');
    expect(lotLimitProblem(s, { price_type: 'MKT', quantity: 1000 })).toBeNull();
    expect(exitLimitProblem(s, { price_type: 'MKT', quantity: 1000 })).toBeNull();
    expect(conditionLimitProblem(s, { entry: true, quantity: 1000, market: true })).toBeNull();
});

it('沒有夜盤的股票期貨：收盤後的單算下一個日盤，上限 10 口', () => {
    const stock = c('DVF', 'S');
    expect(lotLimitProblem(stock, { price_type: 'MKT', quantity: 10 }, at('2026-12-22T14:00'))).toBeNull();
    expect(lotLimitProblem(stock, { price_type: 'MKT', quantity: 11 }, at('2026-12-22T14:00'))).toContain('日盤');
});

const plain = (t: string | null) => t?.replace(/[\u2060-\u2064]/g, '');
it('平倉超過上限：說明原因、部位還在、還有幾口；反手寫持有的口數', () => {
    const night = at('2026-12-22T21:00');
    expect(exitLimitProblem(TXF, { price_type: 'MKT', quantity: 5 }, night)).toBeNull();
    expect(plain(exitLimitProblem(TXF, { price_type: 'MKT', quantity: 6 }, night))).toMatch(/夜盤市價單每筆最多 5 口.*仍有 6 口/);
    expect(plain(exitLimitProblem(TXF, { price_type: 'MKT', quantity: 6, held: 3 }, night))).toContain('仍有 3 口');
    expect(plain(exitLimitProblem(TXF, { price_type: 'MKP', quantity: 101 }, night))).toContain('100 口');
});

it('全平並取消：盤中範圍市價，盤前（日盤、夜盤 15:00、夜盤 17:25）市價；超過上限就說送不出去', () => {
    expect(flattenPrice(TXF, 11, at('2026-12-22T10:00'))).toEqual({ futuresPriceType: 'MKP' });
    expect(flattenPrice(TXF, 6, at('2026-12-22T15:00'))).toEqual({ futuresPriceType: 'MKP' });
    expect(flattenPrice(TXF, 5, at('2026-12-22T14:59'))).toEqual({ futuresPriceType: 'MKT' });
    expect(flattenPrice(TXF, 6, at('2026-12-22T14:59'))).toMatchObject({ problem: expect.stringContaining('5 口') });
    expect(flattenPrice(TXF, 10, at('2026-12-22T08:35'))).toEqual({ futuresPriceType: 'MKT' });
    expect(flattenPrice(TXF, 11, at('2026-12-22T08:35'))).toMatchObject({ problem: expect.stringContaining('10 口') });
    expect(flattenPrice(c('RHF', 'E'), 5, at('2026-12-22T17:20'))).toEqual({ futuresPriceType: 'MKT' });
});

it('條件單：市價進場依有效期內的盤別判斷，平倉用途只提醒', () => {
    const day = at('2026-12-22T10:00');
    const night = at('2026-12-22T21:00');
    const entry = (quantity: number, untilMs: number | undefined, now: number) => conditionLimitProblem(TXF, { entry: true, market: true, quantity, untilMs }, now);
    expect(entry(8, at('2026-12-22T13:45'), day)).toBeNull();
    expect(entry(11, undefined, day)).toContain('範圍市價');
    expect(entry(8, at('2026-12-23T05:00'), night)).toContain('夜盤');
    expect(entry(8, at('2026-12-23T13:45'), night)).toBeNull(); // 明天日盤送得出去
    expect(conditionLimitProblem(TXF, { entry: true, market: true, quantity: 8, atMs: night }, day)).toContain('夜盤');
    expect(conditionLimitProblem(TXF, { entry: true, market: true, quantity: 8, atMs: day }, day)).toBeNull();
    expect(conditionLimitProblem(TXF, { entry: false, market: true, quantity: 60 }, day)).toBeNull();
    expect(conditionLimitProblem(TXF, { entry: false, market: true, quantity: 101 }, day)).toContain('100 口');
    expect([exitLimitNotice(TXF, 5), entryLimitNotice(TXF, 5)]).toEqual([null, null]);
    expect(exitLimitNotice(TXF, 6)).toContain('不會送出');
});

it('收盤後還不收單時，6～10 口不當成超過夜盤上限（不收單另有說明）', () => {
    const at8 = (time: string) => lotLimitProblem(TXF, { price_type: 'MKT', quantity: 8 }, at(time));
    expect(at8('2026-12-22T13:45')).toBeNull();
    expect(at8('2026-12-22T14:49')).toBeNull();
    expect(at8('2026-12-22T14:50')).toContain('夜盤');
});
