// src/lib/vol-profile-book.test.ts — 分價量表：歷史接即時不重複、不漏算；少了多少；查哪一天
import { describe, expect, it } from 'vitest';
import type { SseTick } from './types/market';
import type { HistoryTicks } from './types/tick';
import { addLive, historyDates, historyMicros, mergeHistory, newVolBook, PENDING_MAX, shortOf, tickMicros, type VolBook } from './vol-profile-book';

const hist = (rows: [string, number, number, number][]): HistoryTicks => ({
    datetime: rows.map((r) => r[0]),
    close: rows.map((r) => r[1]),
    volume: rows.map((r) => r[2]),
    tick_type: rows.map((r) => r[3]),
    bid_price: [], bid_volume: [], ask_price: [], ask_volume: [],
});
const live = (time: string, close: number, volume: number, tick_type: number, total_volume = 0): SseTick => ({
    code: '2330', date: '2026/12/29', time, open: '0', high: '0', low: '0', close: String(close), volume, total_volume, tick_type,
});
const levels = (b: VolBook) => Object.fromEntries([...b.levels].map(([p, lv]) => [p, [lv.buy, lv.sell]]));

describe('成交時間', () => {
    it('歷史和即時的寫法換成同一個微秒數；小數可以沒有、可以比六位長', () => {
        expect(historyMicros('2026-12-29 10:15:30.123456')).toBe(tickMicros('2026/12/29', '10:15:30.123456'));
        expect(tickMicros('2026-12-29', '10:15:30') + 5).toBe(tickMicros('2026-12-29', '10:15:30.000005'));
        expect(tickMicros('2026-12-29', '10:15:30.1234567')).toBe(tickMicros('2026-12-29', '10:15:30.123456'));
        expect(tickMicros('', '10:15:30')).toBeNaN();
        expect(historyMicros(undefined)).toBeNaN();
    });
});

describe('股票：用累計量去重', () => {
    const h = hist([
        ['2026-12-29 09:00:00.000100', 1000, 50, 1],
        ['2026-12-29 09:00:01.000000', 1005, 10, 2],
        ['2026-12-29 09:00:02.000000', 1005, 4, 0],
    ]);
    it('歷史回來之前收到的即時逐筆先放著；接上之後重疊的不算，比歷史新的才算', () => {
        const b = newVolBook(true);
        expect(addLive(b, live('09:00:01.000000', 1005, 10, 2, 60))).toBe(false);
        expect(addLive(b, live('09:00:02.000000', 1005, 4, 0, 64))).toBe(false);
        expect(addLive(b, live('09:00:03.000000', 1010, 6, 1, 70))).toBe(false);
        mergeHistory(b, h);
        expect(b.sum).toBe(70);
        expect(levels(b)).toEqual({ 1000: [50, 0], 1005: [2, 12], 1010: [6, 0] });
        expect(shortOf(b)).toBe(0);
    });
    it('歷史裡的時間跟即時差一點點也認得出來（不看時間，看累計量）', () => {
        const b = newVolBook(true);
        mergeHistory(b, h);
        expect(addLive(b, live('09:00:02.400000', 1005, 4, 0, 64))).toBe(false);
        expect(addLive(b, live('09:00:02.400000', 1005, 3, 1, 67))).toBe(true);
        expect(b.sum).toBe(67);
    });
    it('重送的、晚到的不算；累計量跳得比這一筆多，就是中間有沒收到的', () => {
        const b = newVolBook(true);
        mergeHistory(b, h);
        expect(addLive(b, live('09:00:05.000000', 1010, 5, 1, 69))).toBe(true);
        expect(addLive(b, live('09:00:05.000000', 1010, 5, 1, 69))).toBe(false);
        expect(shortOf(b)).toBe(0);
        // 斷線時成交了 200 張
        expect(addLive(b, live('09:10:00.000000', 1015, 1, 1, 270))).toBe(true);
        expect(shortOf(b)).toBe(200);
    });
    it('查不到歷史：只有打開以後的，少了多少寫出來', () => {
        const b = newVolBook(true);
        addLive(b, live('10:00:00.000000', 1000, 3, 1, 50_003));
        mergeHistory(b, null);
        expect(b.sum).toBe(3);
        expect(shortOf(b)).toBe(50_000);
    });
    it('差不到 0.5% 不算少', () => {
        const b = newVolBook(true);
        mergeHistory(b, hist([['2026-12-29 09:00:00.000000', 1000, 1000, 1]]));
        addLive(b, live('09:01:00.000000', 1000, 1, 1, 1004));
        expect(shortOf(b)).toBe(0);
    });
});

describe('期貨、選擇權：用成交時間去重', () => {
    const h = hist([
        ['2026-12-29 08:45:00.000000', 23000, 30, 1],
        ['2026-12-29 08:45:01.500000', 23001, 2, 1],
        ['2026-12-29 08:45:01.500000', 23002, 1, 2],
    ]);
    it('不比歷史最後一筆新的不算；同一個時間對掉歷史裡同樣的筆數，多出來的才算', () => {
        const b = newVolBook(false);
        addLive(b, live('08:45:00.000000', 23000, 30, 1, 30));
        addLive(b, live('08:45:01.500000', 23001, 2, 1, 32));
        addLive(b, live('08:45:01.500000', 23002, 1, 2, 33));
        addLive(b, live('08:45:01.500000', 23002, 4, 2, 37));
        mergeHistory(b, h);
        expect(b.sum).toBe(37);
        expect(levels(b)).toEqual({ 23000: [30, 0], 23001: [2, 0], 23002: [0, 5] });
        // 之後同一個時間的第二筆照樣算
        expect(addLive(b, live('08:45:02.000000', 23003, 1, 1))).toBe(true);
        expect(addLive(b, live('08:45:02.000000', 23003, 1, 1))).toBe(true);
        expect(addLive(b, live('08:45:01.900000', 23003, 1, 1))).toBe(false);
        expect(b.sum).toBe(39);
    });
    it('累計量不拿來對（夜盤、日盤怎麼算沒寫清楚），少了多少一律是 0', () => {
        const b = newVolBook(false);
        mergeHistory(b, null);
        addLive(b, live('09:00:00.000000', 23000, 1, 1, 90_000));
        expect(shortOf(b)).toBe(0);
    });
});

describe('其他', () => {
    it('價格或量是 0 的不算；不明的內外各算一半', () => {
        const b = newVolBook(false);
        mergeHistory(b, hist([['2026-12-29 09:00:00.000000', 0, 5, 1], ['2026-12-29 09:00:01.000000', 100, 0, 1], ['2026-12-29 09:00:02.000000', 100, 3, 0]]));
        expect(levels(b)).toEqual({ 100: [1.5, 1.5] });
        expect(b.sum).toBe(3);
    });
    it('歷史還沒回來時先收的筆數有上限', () => {
        const b = newVolBook(false);
        for (let i = 0; i < PENDING_MAX + 5; i++) addLive(b, live('09:00:00.000000', 100, 1, 1));
        expect(b.pending).toHaveLength(PENDING_MAX);
    });
});

describe('要查哪一天的歷史逐筆', () => {
    const at = (iso: string) => Date.parse(`${iso}+08:00`);
    it('股票只查今天', () => {
        expect(historyDates(false, at('2026-12-29T16:00:00'))).toEqual(['2026-12-29']);
    });
    it('期貨白天只查今天（不多用一次查詢）', () => {
        expect(historyDates(true, at('2026-12-29T10:00:00'))).toEqual(['2026-12-29']);
        expect(historyDates(true, at('2026-12-29T03:00:00'))).toEqual(['2026-12-29']);
    });
    it('15:00 以後是下一個交易日的夜盤；週五晚上、週六凌晨是下週一', () => {
        expect(historyDates(true, at('2026-12-29T15:00:00'))).toEqual(['2026-12-30', '2026-12-29']);
        expect(historyDates(true, at('2027-01-01T20:00:00'))).toEqual(['2027-01-04', '2027-01-01']);
        expect(historyDates(true, at('2027-01-02T01:00:00'))).toEqual(['2027-01-04', '2027-01-02']);
    });
});
