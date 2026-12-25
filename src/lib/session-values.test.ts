// #659 選擇權夜盤的參考價、漲跌停不是這個時段的：各面板共用的判斷
import { expect, it } from 'vitest';
import {
    beyondWidenedLimits, lastOpen, limitProblem, nextOpen, limitsCurrent, limitStateOf, nextSessionChange, nextSessionValuesChange, optionTypoAgainst,
    sessionLimits, sessionReference, sessionStart, sessionValuesKnown, windowValues,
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

it('圖上設的價位：股票照漲跌停；期貨盤中會放寬，只擋放寬後也到不了的；不是這個時段的值不擋', () => {
    const now = at('2026-12-22T10:00');
    expect(limitProblem(STOCK, 3300, now)).toBeNull();
    expect(limitProblem(STOCK, 3305, now)).toBe('超出漲停價 3,300');
    expect(limitProblem(STOCK, 0.05, now)).toBe('超出跌停價 0.10');
    expect(limitProblem(TXF, 31000, now)).toBeNull(); // 第一階段漲停是 30,800
    expect(limitProblem(TXF, 99999, now)).toBe('離參考價 28,000 太遠');
    expect(limitProblem(TXO, 99999, at('2026-12-22T20:00'))).toBeNull();
    expect(limitProblem({ security_type: 'STK' }, 5, now)).toBeNull();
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

it('values of another day are not used: the snapshot of the drawn session decides, otherwise unknown', () => {
    const win = (from: string, to: string, night = false) => ({ start: Date.parse(`${from}Z`) / 1000, end: Date.parse(`${to}Z`) / 1000, night });
    const day = win('2026-12-22T09:00:00', '2026-12-22T13:30:00');
    // 12/23 08:15, a stock: the contract already carries the values of 12/23
    const c = { ...STOCK, reference: 2145, limit_up: 2355, limit_down: 1935, update_date: '2026-12-23' } as ContractInfo;
    const snap = (datetime: string, close: number, change_price: number) => ({ datetime, close, change_price });
    expect(windowValues(c, day, { snapshot: snap('2026-12-22T14:30:00', 2145, -50) })).toEqual({ up: 0, down: 0, reference: 2195 });
    expect(windowValues(c, day)).toEqual({ up: 0, down: 0, reference: null });
    expect(windowValues(c, day, { snapshot: snap('2026-12-21T14:30:00', 2195, 10) })).toEqual({ up: 0, down: 0, reference: null });
    const today = win('2026-12-23T09:00:00', '2026-12-23T13:30:00');
    expect(windowValues(c, today, { snapshot: snap('2026-12-22T14:30:00', 2145, -50) })).toEqual({ up: 2355, down: 1935, reference: 2145 });
    // ex-dividend: the reference is not the close of the day before
    expect(windowValues({ ...c, reference: 2140 }, today, { snapshot: snap('2026-12-23T09:01:00', 2150, 10) }).reference).toBe(2140);
    // futures at 14:55: the values were already replaced for the night, still dated 12/22
    const futDay = win('2026-12-22T08:45:00', '2026-12-22T13:45:00');
    expect(windowValues(TXF, futDay, { snapshot: snap('2026-12-22T13:44:59', 27900, 400) }, at('2026-12-22T14:50'))).toEqual({ up: 0, down: 0, reference: 27500 });
    expect(windowValues(TXF, futDay, { snapshot: snap('2026-12-22T15:00:01', 27950, -50) }, at('2026-12-22T15:01'))).toEqual({ up: 0, down: 0, reference: null });
    expect(windowValues(TXF, futDay, {}, at('2026-12-22T14:00')).reference).toBe(28000);
    expect(windowValues(TXF, futDay, {}, at('2026-12-22T14:50')).reference).toBeNull();
    // the last trade of that session is as good as its snapshot
    const tick = { close: '27900', price_chg: '400', date: '2026-12-22', time: '13:44:59' };
    expect(windowValues(TXF, futDay, { tick }, at('2026-12-22T14:50')).reference).toBe(27500);
    // emerging stocks trade until 15:00
    expect(windowValues(c, day, { snapshot: snap('2026-12-22T14:59:00', 2145, -50) }).reference).toBe(2195);
    // the night of 12/22 belongs to 12/23
    const night = win('2026-12-22T15:00:00', '2026-12-23T05:00:00', true);
    expect(windowValues({ ...TXF, update_date: '2026-12-23' }, night).reference).toBe(28000);
    expect(windowValues({ ...TXF, update_date: '2026-12-23' }, futDay).reference).toBeNull();
});

it('the session now started at the last 08:45 or 15:00', () => {
    expect(sessionStart(at('2026-12-22T14:59'))).toBe(at('2026-12-22T08:45'));
    expect(sessionStart(at('2026-12-22T15:00'))).toBe(at('2026-12-22T15:00'));
    expect(sessionStart(at('2027-01-01T02:00'))).toBe(at('2026-12-31T15:00'));
    expect(sessionStart(at('2026-12-23T08:44'))).toBe(at('2026-12-22T15:00'));
});

it.each([
    ['OPT', '2026-12-22T14:00', '2026-12-22T15:00'], ['FUT', '2026-12-22T15:00', '2026-12-23T08:45'],
    ['FUT', '2026-12-23T02:00', '2026-12-23T08:45'], ['STK', '2026-12-22T13:00', '2026-12-22T13:45'],
    ['STK', '2026-12-22T13:45', '2026-12-23T08:45'],
] as const)('%s: after %s the session changes at %s', (type, now, change) => {
    expect(nextSessionChange(type, at(now))).toBe(at(change));
});

const NIGHT = at('2026-12-22T21:00');
const tick = (close: number, time = '20:59:00', patch = {}) => ({ tick: { close: String(close), date: '2026-12-22', time, ...patch } });
const book = (bid: number, ask: number, patch = {}) => ({ bidask: { bid_price: [String(bid)], ask_price: [String(ask)], date: '2026-12-22', time: '20:59:00', ...patch } });

it.each([
    [500, 5000, true], [500, 50, true], [500, 4990, false], [500, 51, false], // 10 倍
    [2, 50, false], [5, 105, false], [5, 106, true], [101, 1, false], [102, 1, true], // 而且差超過 100 點
])('option typo at night: live %s, price %s -> refused %s', (live, price, refused) => {
    expect(optionTypoAgainst(TXO, price, tick(live), NIGHT)).toBe(refused ? live : null);
});

it('a typo is far from every live price known: last trade, bid and ask of this session', () => {
    const against = (price: number, quote: Parameters<typeof optionTypoAgainst>[2], now = NIGHT) => optionTypoAgainst(TXO, price, quote, now);
    const moved = { ...tick(10), ...book(118, 122) }; // 很久沒成交，行情已經走遠
    expect(against(120, moved)).toBeNull();
    expect(against(1300, moved)).toBe(122);
    expect(against(9000, { ...tick(20, '13:44:00'), ...book(38, 42) })).toBe(42); // 日盤的成交不算
    expect(against(450, { ...tick(40, '13:44:00'), ...book(0, 46) })).toBeNull(); // 只剩賣價可比，不到 10 倍
    expect(against(9000, book(0.1, 3000))).toBeNull();
    expect(against(9000, { ...tick(20, undefined, { simtrade: true }), ...book(38, 42, { simtrade: true }) })).toBeNull();
    expect(against(9000, undefined)).toBeNull();
    expect(against(9000, tick(20), at('2026-12-23T02:00'))).toBe(20); // 過午夜還是同一個夜盤
    expect(against(9000, tick(20), at('2026-12-23T09:00'))).toBeNull(); // 昨晚的不能和今天比
});

it('valid day limits, and other products, are not compared with the live price', () => {
    expect(optionTypoAgainst(TXO, 9000, tick(20, '09:59:00'), at('2026-12-22T10:00'))).toBeNull();
    expect(optionTypoAgainst(TXF, 9000, tick(20), NIGHT)).toBeNull();
});

const GOLD = { security_type: 'FUT', underlying_kind: 'C', category: 'TGF' } as const;
const STOCK_FUTURE = { security_type: 'FUT', underlying_kind: 'S', underlying_code: '2330' } as const;
it.each([
    ['台指期', TXF, '2026-12-22T14:00', '2026-12-22T08:45', '2026-12-22T15:00'],
    ['台指期', TXF, '2026-12-23T02:00', '2026-12-22T15:00', '2026-12-23T08:45'],
    ['個股期', STOCK_FUTURE, '2026-12-22T20:00', '2026-12-22T08:45', '2026-12-23T08:45'], // 晚上仍是日盤的價
    ['股票', STOCK, '2026-12-23T08:59', '2026-12-22T09:00', '2026-12-23T09:00'],
    ['股票', STOCK, '2026-12-20T12:00', '2026-12-18T09:00', '2026-12-21T09:00'], // 週日
    ['選擇權', TXO, '2026-12-21T08:00', '2026-12-18T15:00', '2026-12-21T08:45'], // 週一早上
    ['黃金', GOLD, '2026-12-22T15:05', '2026-12-22T08:45', '2026-12-22T17:25'], // 日盤到 16:15，15:00 沒有開盤
    ['黃金', GOLD, '2026-12-22T17:30', '2026-12-22T17:25', '2026-12-23T08:45'],
    ['東證', { security_type: 'FUT', underlying_kind: 'I', root: 'TJF' }, '2026-12-22T08:10', '2026-12-22T08:00', '2026-12-22T17:25'],
] as const)('%s: last and next open (%#)', (_, contract, now, last, next) => {
    expect(lastOpen(contract, at(now))).toBe(at(last));
    expect(nextOpen(contract, at(now))).toBe(at(next));
});
