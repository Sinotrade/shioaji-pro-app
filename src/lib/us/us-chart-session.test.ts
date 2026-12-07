// 美股圖表的五個盤別（全時段／一般盤／盤前／盤後／夜盤）：框架、session 篩選、
// 跨午夜夜盤的交易日、舊設定遷移，台股不受影響。
import { beforeEach, describe, expect, it } from 'vitest';
import {
    normalizeChartSessionMode,
    normalizeIntradaySessionMode,
    parseChartSessionMode,
    parseIntradaySessionMode,
    pickIntradayWindow,
    sessionMinutes,
    sessionWindowFor,
} from '../intraday-session';
import { candleBarTime, candleMinuteLabel, usChartTrade } from '../chart-trade';
import { aggregate } from '../utils/kbars';
import { popoutSessionFromQuery } from '../workspace';
import {
    US_ALL_SESSIONS_LABEL,
    US_CHART_SESSIONS,
    usChartSessionOf,
    usReferenceCutoff,
    usChartSessionValue,
    usIntradaySessionValue,
    usKbarSessions,
    usSessionKind,
} from './us-chart-session';
import { getUsExtendedBars, recordUsTick, resetUsQuotesForTest, usTradeDateOf, type UsTradingSession } from './us-quotes';
import { usKbarsBody } from './us-history';
import { usMarketPhase } from './us-session-view';

// 2026-12-07（一）是第一個有夜盤的交易日；夜盤從 12-06（日）21:00 ET 開始。
// 圖表時間軸：紐約牆鐘當 UTC 編碼的秒數。
const D7 = Date.UTC(2026, 11, 7) / 1000;
const hm = (day: number, h: number, m: number, s = 0) => day + h * 3600 + m * 60 + s;
const DAY = 86400;
/** 紐約牆鐘（12 月是 EST，UTC−5）→ epoch ms */
const etMs = (iso: string) => Date.parse(`${iso}-05:00`);

describe('US chart session picks', () => {
    it('lists five picks with a single, renameable label for all sessions', () => {
        expect(US_CHART_SESSIONS.map((s) => s.key)).toEqual(['all', 'regular', 'pre', 'after', 'overnight']);
        expect(US_CHART_SESSIONS.map((s) => s.label)).toEqual([US_ALL_SESSIONS_LABEL, '一般盤', '盤前', '盤後', '夜盤']);
    });

    it('maps stored values both ways; regular stays the stored default', () => {
        expect(usChartSessionOf(undefined)).toBe('regular');
        expect(usChartSessionOf('all')).toBe('regular'); // K 線的預設值（台股全盤）
        expect(usChartSessionOf('auto')).toBe('regular'); // 走勢的預設值
        expect(usChartSessionOf('day')).toBe('regular');
        expect(usChartSessionOf('night')).toBe('regular'); // 台股夜盤不帶到美股
        expect(usChartSessionOf('pre')).toBe('pre');
        expect(usChartSessionOf('after')).toBe('after');
        expect(usChartSessionOf('overnight')).toBe('overnight');
        expect(usChartSessionValue('regular')).toBe('all');
        expect(usIntradaySessionValue('regular')).toBe('auto');
        for (const s of ['all', 'pre', 'after', 'overnight'] as const) {
            expect(usChartSessionOf(usChartSessionValue(s))).toBe(s);
            expect(usChartSessionOf(usIntradaySessionValue(s))).toBe(s);
        }
    });

    it('migrates the old 含盤前盤後 value (ext) to all sessions', () => {
        expect(usChartSessionOf('ext')).toBe('all');
        expect(parseChartSessionMode('ext')).toBe('ext');
        expect(parseIntradaySessionMode('ext')).toBe('ext');
        expect(usSessionKind(usChartSessionOf('ext'))).toBe('US_ALL');
        // 彈出視窗的 URL 也認新值
        expect(popoutSessionFromQuery(new URLSearchParams({ session: 'overnight' }))).toMatchObject({ chartSession: 'overnight', intradaySession: 'overnight' });
        expect(popoutSessionFromQuery(new URLSearchParams({ session: 'ext' }))).toMatchObject({ chartSession: 'ext', intradaySession: 'ext' });
    });

    it('accepts the new values when parsing saved layouts, rejects unknown ones', () => {
        for (const v of ['pre', 'after', 'overnight']) {
            expect(parseChartSessionMode(v)).toBe(v);
            expect(parseIntradaySessionMode(v)).toBe(v);
        }
        expect(parseChartSessionMode('night')).toBeUndefined();
        expect(parseIntradaySessionMode('foo')).toBeUndefined();
    });

    it('leaves Taiwan contracts alone: US-only values fall back to the Taiwan default', () => {
        for (const v of ['ext', 'pre', 'after', 'overnight'] as const) {
            expect(normalizeChartSessionMode(v, false)).toBe('all');
            expect(normalizeIntradaySessionMode(v, false)).toBe('auto');
        }
        expect(normalizeChartSessionMode('day', false)).toBe('day');
        expect(normalizeIntradaySessionMode('night', false)).toBe('night');
        // 美股：只認美股的值，台股的日盤／夜盤鎖定回一般盤
        expect(normalizeIntradaySessionMode('night', true)).toBe('auto');
        expect(normalizeChartSessionMode('day', true)).toBe('all');
        expect(normalizeChartSessionMode('overnight', true)).toBe('overnight');
    });
});

describe('time frames (New York wall clock)', () => {
    const frame = (kind: Parameters<typeof sessionWindowFor>[0], t: number) => {
        const w = sessionWindowFor(kind, t);
        return [w.start, w.end];
    };

    it('all sessions: previous day 21:00 to 20:00, continuous across midnight', () => {
        const D6 = D7 - DAY;
        expect(frame('US_ALL', hm(D7, 10, 0))).toEqual([hm(D6, 21, 0), hm(D7, 20, 0)]);
        // 夜盤 21:00 之後是下一個交易日的框架
        expect(frame('US_ALL', hm(D6, 22, 30))).toEqual([hm(D6, 21, 0), hm(D7, 20, 0)]);
        expect(frame('US_ALL', hm(D7, 0, 30))).toEqual([hm(D6, 21, 0), hm(D7, 20, 0)]);
        // 20:00 的盤後寬限還是當天
        expect(frame('US_ALL', hm(D7, 20, 2))).toEqual([hm(D6, 21, 0), hm(D7, 20, 0)]);
        expect(frame('US_ALL', hm(D7, 21, 0, 30))).toEqual([hm(D7, 21, 0), hm(D7 + DAY, 20, 0)]);
        expect(sessionMinutes(sessionWindowFor('US_ALL', hm(D7, 10, 0)))).toHaveLength(23 * 60);
    });

    it('overnight 21:00–04:00, pre 04:00–09:30, regular 09:30–16:00, after 16:00–20:00', () => {
        const D6 = D7 - DAY;
        expect(frame('US_NIGHT', hm(D6, 23, 0))).toEqual([hm(D6, 21, 0), hm(D7, 4, 0)]);
        expect(frame('US_NIGHT', hm(D7, 3, 0))).toEqual([hm(D6, 21, 0), hm(D7, 4, 0)]);
        expect(frame('US_NIGHT', hm(D7, 4, 2))).toEqual([hm(D6, 21, 0), hm(D7, 4, 0)]); // 收盤寬限
        expect(frame('US_PRE', hm(D7, 5, 0))).toEqual([hm(D7, 4, 0), hm(D7, 9, 30)]);
        expect(frame('US', hm(D7, 10, 0))).toEqual([hm(D7, 9, 30), hm(D7, 16, 0)]);
        expect(frame('US_AFTER', hm(D7, 17, 0))).toEqual([hm(D7, 16, 0), hm(D7, 20, 0)]);
    });

    it('labels each trade into its frame: 21:00 opens at 21:01, the overnight close prints at 04:00', () => {
        const D6 = D7 - DAY;
        expect(candleMinuteLabel('US_ALL', hm(D6, 21, 0))).toBe(hm(D6, 21, 1));
        expect(candleMinuteLabel('US_NIGHT', hm(D6, 21, 0))).toBe(hm(D6, 21, 1));
        expect(candleMinuteLabel('US_NIGHT', hm(D7, 0, 0, 30))).toBe(hm(D7, 0, 1));
        expect(candleMinuteLabel('US_NIGHT', hm(D7, 4, 0, 5))).toBe(hm(D7, 4, 0));
        expect(candleMinuteLabel('US_PRE', hm(D7, 4, 0))).toBe(hm(D7, 4, 1));
        expect(candleMinuteLabel('US_PRE', hm(D7, 9, 30, 0.5))).toBe(hm(D7, 9, 30));
        expect(candleMinuteLabel('US_AFTER', hm(D7, 16, 0, 20))).toBe(hm(D7, 16, 1));
        expect(candleMinuteLabel('US_AFTER', hm(D7, 20, 1))).toBe(hm(D7, 20, 0));
        // 一般盤不變
        expect(candleMinuteLabel('US', hm(D7, 9, 30))).toBe(hm(D7, 9, 31));
        expect(candleMinuteLabel('US', hm(D7, 16, 0, 1))).toBe(hm(D7, 16, 0));
    });

    it('auto-picks the frame of the latest bar; an overnight bar after 21:00 opens the next trading day', () => {
        const D6 = D7 - DAY;
        const w = pickIntradayWindow('US_ALL', [hm(D7 - 3 * DAY, 19, 0), hm(D6, 21, 1)], 'ext', hm(D6, 21, 2));
        expect([w.start, w.end]).toEqual([hm(D6, 21, 0), hm(D7, 20, 0)]);
    });

    it('leaves Taiwan frames unchanged', () => {
        const d = Date.UTC(2026, 11, 7) / 1000;
        expect(frame('STK', hm(d, 10, 0))).toEqual([hm(d, 9, 0), hm(d, 13, 30)]);
        expect(frame('FUT', hm(d, 10, 0))).toEqual([hm(d, 8, 45), hm(d, 13, 45)]);
        expect(frame('FUT', hm(d, 16, 0))).toEqual([hm(d, 15, 0), hm(d + DAY, 5, 0)]);
    });
});

describe('session filter (session field, never the clock)', () => {
    const meta = (session: UsTradingSession, iso: string) => {
        const ms = etMs(iso);
        return { ts: ms, tsUs: ms * 1000, session, price: '100', volume: 10 };
    };
    const accepted = (pick: Parameters<typeof usChartTrade>[1], session: UsTradingSession, iso: string) =>
        usChartTrade(meta(session, iso), pick) !== null;

    it('each pick takes only its own sessions', () => {
        const night = ['Overnight', '2026-12-06T22:00:00'] as const;
        const pre = ['PreMarket', '2026-12-07T05:00:00'] as const;
        const reg = ['Regular', '2026-12-07T10:00:00'] as const;
        const cross = ['AfterHours', '2026-12-07T16:00:01'] as const; // 收盤競價
        const after = ['AfterHours', '2026-12-07T17:00:00'] as const;
        const unknown = ['Unknown', '2026-12-07T10:00:00'] as const;
        const table: [Parameters<typeof usChartTrade>[1], boolean[]][] = [
            //                night  pre    reg    cross  after  unknown
            ['all', [true, true, true, true, true, false]],
            ['regular', [false, false, true, true, false, false]],
            ['pre', [false, true, false, false, false, false]],
            ['after', [false, false, false, false, true, false]],
            ['overnight', [true, false, false, false, false, false]],
        ];
        for (const [pick, want] of table) {
            expect([night, pre, reg, cross, after, unknown].map(([s, t]) => accepted(pick, s, t)), pick).toEqual(want);
        }
    });

    it('all sessions label a boundary print by its own session, like the single-session frames and the live cache', () => {
        // 夜盤晚到的 04:00:05 → 04:00（夜盤最後一根），不是盤前第一根 04:01
        const late = usChartTrade(meta('Overnight', '2026-12-07T04:00:05'), 'all')!;
        expect(candleMinuteLabel('US_ALL', late.time)).toBe(hm(D7, 4, 0));
        expect(candleMinuteLabel('US_NIGHT', usChartTrade(meta('Overnight', '2026-12-07T04:00:05'), 'overnight')!.time)).toBe(hm(D7, 4, 0));
        // 盤前晚到的 09:30:00.5 → 09:30；盤前第一筆 04:00:00 → 04:01
        expect(candleMinuteLabel('US_ALL', usChartTrade(meta('PreMarket', '2026-12-07T09:30:00.500'), 'all')!.time)).toBe(hm(D7, 9, 30));
        expect(candleMinuteLabel('US_ALL', usChartTrade(meta('PreMarket', '2026-12-07T04:00:00'), 'all')!.time)).toBe(hm(D7, 4, 1));
        // 一般盤、收盤競價、盤後照舊
        expect(candleMinuteLabel('US_ALL', usChartTrade(meta('Regular', '2026-12-07T09:30:00'), 'all')!.time)).toBe(hm(D7, 9, 31));
        expect(candleMinuteLabel('US_ALL', usChartTrade(meta('AfterHours', '2026-12-07T16:00:01'), 'all')!.time)).toBe(hm(D7, 16, 0));
        expect(candleMinuteLabel('US_ALL', usChartTrade(meta('AfterHours', '2026-12-07T16:00:20'), 'all')!.time)).toBe(hm(D7, 16, 1));
    });

    it('asks history for the sessions of the pick; regular keeps the default body', () => {
        expect(usKbarSessions('regular')).toBeUndefined();
        expect(usKbarSessions('all')).toEqual(['Overnight', 'PreMarket', 'Regular', 'AfterHours']);
        expect(usKbarSessions('pre')).toEqual(['PreMarket']);
        expect(usKbarSessions('after')).toEqual(['AfterHours']);
        expect(usKbarSessions('overnight')).toEqual(['Overnight']);
        const AAPL = { code: 'AAPL', exchange: 'NASDAQ' } as const;
        expect(usKbarsBody(AAPL, '2026-12-07', '2026-12-07')).not.toHaveProperty('sessions');
        expect(usKbarsBody(AAPL, '2026-12-07', '2026-12-07', ['Overnight'])).toMatchObject({ sessions: ['Overnight'] });
    });
});

describe('overnight belongs to the next trading day', () => {
    it('trading day changes at 21:00 ET, not 20:00', () => {
        expect(usTradeDateOf(etMs('2026-12-06T21:00:00') * 1000, 'Overnight')).toBe('2026-12-07');
        expect(usTradeDateOf(etMs('2026-12-06T23:59:59') * 1000, 'Overnight')).toBe('2026-12-07');
        expect(usTradeDateOf(etMs('2026-12-07T03:59:00') * 1000, 'Overnight')).toBe('2026-12-07');
        // 20:00–21:00 是維護暫停，還是當天
        expect(usTradeDateOf(etMs('2026-12-07T20:30:00') * 1000, 'Overnight')).toBe('2026-12-07');
    });

    it('the market clock: 20:00–21:00 is a pause of the same trading day, overnight starts at 21:00', () => {
        expect(usMarketPhase(etMs('2026-12-07T20:30:00'))).toEqual({ phase: 'closed', date: '2026-12-07', lastPost: '2026-12-07' });
        expect(usMarketPhase(etMs('2026-12-07T21:00:00'))).toEqual({ phase: 'overnight', date: '2026-12-08', lastPost: '2026-12-07' });
        // 週日 20:30 還沒開，21:00 夜盤開始
        expect(usMarketPhase(etMs('2026-12-06T20:30:00')).phase).toBe('closed');
        expect(usMarketPhase(etMs('2026-12-06T21:00:00'))).toEqual({ phase: 'overnight', date: '2026-12-07', lastPost: '2026-12-04' });
    });

    it('daily bars put the 21:00–24:00 overnight minutes on the next trading day', () => {
        const D6 = D7 - DAY;
        const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 1 });
        const minutes = [bar(hm(D6, 21, 1), 10), bar(hm(D7, 0, 1), 11), bar(hm(D7, 10, 0), 12), bar(hm(D7, 19, 59), 13)];
        expect(aggregate(minutes, 1440, 3 * 3600).map((b) => [b.time, b.open, b.close, b.volume])).toEqual([[D7, 10, 13, 4]]);
        expect(candleBarTime('US_ALL', hm(D6, 22, 0), 1440)).toBe(D7);
        expect(candleBarTime('US_NIGHT', hm(D6, 22, 0), 1440)).toBe(D7);
        // 台股照舊依日曆日
        expect(aggregate(minutes, 1440).map((b) => b.time)).toEqual([D6, D7]);
    });
});

describe('history and live agree', () => {
    beforeEach(resetUsQuotesForTest);

    it('keeps overnight trades in the live fallback bars, labelled like the history', () => {
        const D6 = D7 - DAY;
        const rec = (iso: string, session: UsTradingSession, price: string) => {
            const ms = etMs(iso);
            recordUsTick({ key: 'US:QQQ', price, session, freshness: null, ts: ms, tsUs: ms * 1000, volume: 5 });
        };
        rec('2026-12-06T21:00:00', 'Overnight', '500');
        rec('2026-12-07T04:00:05', 'Overnight', '501'); // 夜盤晚到的最後一筆：歸 04:00
        rec('2026-12-07T04:00:05', 'PreMarket', '502'); // 盤前第一分：04:01
        rec('2026-12-07T10:00:00', 'Regular', '503'); // 一般盤不在這裡
        expect(getUsExtendedBars('US:QQQ').map((b) => b.time)).toEqual([hm(D6, 21, 1), hm(D7, 4, 0), hm(D7, 4, 1)]);
        expect(getUsExtendedBars('US:QQQ', ['Overnight']).map((b) => b.close)).toEqual([500, 501]);
        expect(getUsExtendedBars('US:QQQ', ['PreMarket']).map((b) => b.close)).toEqual([502]);
    });
});

describe('usReferenceCutoff', () => {
    // 參考價退路：找「這個交易日開始（前一天 21:00）之前」最後一根一般盤收盤，
    // 不能用盤別框架的開始（盤後從當天 16:00 開始，會拿到當天收盤）
    it('cuts at the start of the trading day for every single-session frame', () => {
        for (const kind of ['US', 'US_PRE', 'US_AFTER', 'US_NIGHT', 'US_ALL'] as const) {
            const win = sessionWindowFor(kind, hm(D7, 17, 0));
            expect(usReferenceCutoff(win)).toBe(hm(D7 - DAY, 21, 0));
        }
    });
});
