import { describe, expect, it } from 'vitest';
import {
    DEFAULT_SETTINGS,
    alertLine,
    evaluate,
    makeAlert,
    normDate,
    noticeTtlLabel,
    normSettings,
    parseLevels,
    readingFromIndex,
    readingFromTick,
    twParts,
    windowState,
    type DayState,
} from './opt-alert';
import type { SseIndexQuote, SseTick } from './types/market';

/** 台北時間 → epoch ms */
const tw = (y: number, mo: number, d: number, h: number, mi: number) => Date.UTC(y, mo - 1, d, h - 8, mi);
const WED = (h: number, mi: number) => tw(2026, 12, 16, h, mi);
const THU = (h: number, mi: number) => tw(2026, 12, 17, h, mi);

describe('設定', () => {
    it('門檻：逗號、頓號、全形 % 都認；去重排序；超出範圍的丟掉；最多 8 級', () => {
        expect(parseLevels('3, 5、8％')).toEqual([3, 5, 8]);
        expect(parseLevels('8,3,3,abc,0,50,2.5')).toEqual([2.5, 3, 8]);
        expect(parseLevels('1 2 3 4 5 6 7 8 9 10')).toHaveLength(8);
        expect(parseLevels('')).toEqual([]);
    });

    it('存壞的設定用預設補；時間格式不對、星期超出範圍都不收', () => {
        expect(normSettings(null)).toEqual(DEFAULT_SETTINGS);
        const s = normSettings({ enabled: false, source: 'txf', days: [5, 3, 3, 9, 1.5], start: '9:00', end: '10:30', downLevelsPct: [5, 3], upText: '  請注意  ' });
        expect(s.enabled).toBe(false);
        expect(s.source).toBe('txf');
        expect(s.days).toEqual([3, 5]);
        expect(s.start).toBe('08:45');
        expect(s.end).toBe('10:30');
        expect(s.downLevelsPct).toEqual([3, 5]);
        expect(s.upText).toBe('請注意');
        expect(normSettings({ source: 'xx' }).source).toBe('index');
    });

    it('通知停留：只收選單上的秒數，其他的回到預設 0（按 X 才關）', () => {
        expect(DEFAULT_SETTINGS.noticeTtlSeconds).toBe(0);
        expect(normSettings({ noticeTtlSeconds: 30 }).noticeTtlSeconds).toBe(30);
        expect(normSettings({ noticeTtlSeconds: 7 }).noticeTtlSeconds).toBe(0);
        expect(normSettings({ noticeTtlSeconds: '30' }).noticeTtlSeconds).toBe(0);
        expect(noticeTtlLabel(0)).toBe('不會自己消失（按 X 才關）');
        expect(noticeTtlLabel(15)).toBe('15 秒後自己消失');
        expect(noticeTtlLabel(120)).toBe('2 分鐘後自己消失');
    });

    it('預設：關著；週三、週五 08:45～11:00，跌漲各 3、5、8%', () => {
        expect(DEFAULT_SETTINGS.enabled).toBe(false);
        expect(DEFAULT_SETTINGS.days).toEqual([3, 5]);
        expect([DEFAULT_SETTINGS.start, DEFAULT_SETTINGS.end]).toEqual(['08:45', '11:00']);
        expect(DEFAULT_SETTINGS.downText).toBe('請注意 buy call');
        expect(DEFAULT_SETTINGS.upText).toBe('請注意 buy put');
        // 舊版存著的「請注意 sell call」（當初打錯）換成新的預設；自己改過的字照留
        expect(normSettings({ upText: '請注意 sell call' }).upText).toBe('請注意 buy put');
        expect(normSettings({ upText: '自己寫的' }).upText).toBe('自己寫的');
    });
});

describe('時間窗（台北時間）', () => {
    it('台北的日期、星期、時刻', () => {
        expect(twParts(WED(9, 30))).toMatchObject({ date: '2026-12-16', weekday: 3, hhmm: '09:30' });
        expect(twParts(tw(2026, 12, 17, 0, 5))).toMatchObject({ date: '2026-12-17', weekday: 4, hhmm: '00:05' });
    });

    it('星期與時間都對才監看；頭尾都算', () => {
        const s = { ...DEFAULT_SETTINGS, enabled: true };
        expect(windowState(s, WED(8, 44))).toBe('before');
        expect(windowState(s, WED(8, 45))).toBe('on');
        expect(windowState(s, WED(11, 0))).toBe('on');
        expect(windowState(s, WED(11, 1))).toBe('after');
        expect(windowState(s, THU(9, 30))).toBe('day');
        expect(windowState({ ...s, enabled: false }, WED(9, 30))).toBe('off');
    });
});

describe('行情 → 漲跌幅', () => {
    it('加權指數：跟昨收比；日期格式都認；缺值不算', () => {
        const q = { code: '001', exchange: 'TSE', date: '2026/12/16', time: '09:30:05.000000', reference: '28000', open: '', high: '', low: '', close: '27000' } as SseIndexQuote;
        const r = readingFromIndex(q)!;
        expect(r.pct).toBeCloseTo(-3.5714, 3);
        expect(r.date).toBe('2026-12-16');
        expect(r.time).toBe('09:30:05');
        expect(readingFromIndex({ ...q, reference: '0' })).toBeNull();
        expect(readingFromIndex(undefined)).toBeNull();
        expect(normDate('20261216')).toBe('2026-12-16');
    });

    it('台指期：用行情帶的漲跌幅；沒帶就用漲跌回推；試撮不算', () => {
        const t = { code: 'TXFR1', date: '2026-12-16', time: '08:46:00', open: '', high: '', low: '', close: '27000', volume: 1, total_volume: 1, tick_type: 1, pct_chg: '-3.2' } as SseTick;
        expect(readingFromTick(t)!.pct).toBeCloseTo(-3.2, 6);
        expect(readingFromTick({ ...t, pct_chg: undefined, price_chg: '-1000' })!.pct).toBeCloseTo(-3.5714, 3);
        expect(readingFromTick({ ...t, pct_chg: undefined })).toBeNull();
        expect(readingFromTick({ ...t, simtrade: true })).toBeNull();
    });
});

describe('跌破／漲破', () => {
    const s = DEFAULT_SETTINGS;
    const fresh: DayState = { date: '2026-12-16', downLevelsPct: [], upLevelsPct: [] };

    it('一級一級跳，每級一天只跳一次；漲跌分開算', () => {
        let day = fresh;
        const step = (pct: number) => {
            const r = evaluate(day, pct, s);
            day = r.day;
            return r.fired;
        };
        expect(step(-2.99)).toEqual([]);
        expect(step(-3)).toEqual([{ dir: 'down', levelPct: 3 }]);
        expect(step(-3.5)).toEqual([]);
        expect(step(-2)).toEqual([]);
        expect(step(-3.2)).toEqual([]); // 回到 3% 以內再跌破也不再跳
        expect(step(-5.01)).toEqual([{ dir: 'down', levelPct: 5 }]);
        expect(step(3.1)).toEqual([{ dir: 'up', levelPct: 3 }]);
        expect(day).toEqual({ date: '2026-12-16', downLevelsPct: [3, 5], upLevelsPct: [3] });
    });

    it('一次跨好幾級只跳最深的那一級，淺的也記成跳過', () => {
        const r = evaluate(fresh, -8.4, s);
        expect(r.fired).toEqual([{ dir: 'down', levelPct: 8 }]);
        expect(r.day.downLevelsPct).toEqual([3, 5, 8]);
    });

    it('通知的字：時間、指數、漲跌幅、跌破幾 %、自己設的字', () => {
        const r = { pct: -3.12, value: 27512.3, date: '2026-12-16', time: '09:12:05' };
        const a = makeAlert({ dir: 'down', levelPct: 3 }, r, s, WED(9, 12));
        expect(a.id).toBe('2026-12-16:down:3');
        expect(alertLine(a)).toBe('09:12 加權指數 27,512.30（−3.12%，跌破 3%）　請注意 buy call');
        const b = makeAlert({ dir: 'up', levelPct: 5 }, { ...r, pct: 5.2 }, { ...s, source: 'txf', upText: '' }, WED(10, 1));
        expect(alertLine(b)).toBe('10:01 台指期近月 27,512.30（+5.20%，漲破 5%）');
    });
});
