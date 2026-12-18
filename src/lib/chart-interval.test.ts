// src/lib/chart-interval.test.ts — K 線週期 id、自訂分鐘、常用週期偏好（#444）
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CHART_BUCKET_ANCHOR_KEY,
    CHART_INTERVAL_CHIPS_KEY,
    CHART_INTERVALS_KEY,
    customMinutesInterval,
    fetchDaysFor,
    getChartBucketAnchor,
    getChartFavorites,
    getChartIntervalChips,
    intervalLabel,
    intervalMinutes,
    isChartInterval,
    reloadChartIntervalPrefsForTest,
    resetChartFavorites,
    setChartBucketAnchor,
    setChartFavorites,
    setChartIntervalChips,
} from './chart-interval';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
});

beforeEach(() => {
    store.clear();
    reloadChartIntervalPrefsForTest();
});

describe('interval ids', () => {
    it('accepts the old values, 30m and any 1–240 minute id', () => {
        for (const v of ['1m', '5m', '15m', '60m', '1D', '30m', '3m', '45m', '240m']) expect(isChartInterval(v)).toBe(true);
    });
    it('rejects malformed or out-of-range ids', () => {
        for (const v of ['0m', '241m', '05m', '3M', '1d', '3h', '1W', ' 3m', '3', 3, null, undefined, '1.5m']) expect(isChartInterval(v)).toBe(false);
    });
    it('labels and minutes', () => {
        expect(intervalLabel('5m')).toBe('5分');
        expect(intervalLabel('1D')).toBe('日K');
        expect(intervalMinutes('45m')).toBe(45);
        expect(intervalMinutes('1D')).toBe(1440);
    });
    it('parses custom minute input', () => {
        expect(customMinutesInterval(' 3 ')).toBe('3m');
        expect(customMinutesInterval('240')).toBe('240m');
        for (const v of ['0', '241', '1.5', '-3', '', 'abc', '3m']) expect(customMinutesInterval(v)).toBeNull();
    });
    it('keeps the old fetch ranges for the old intervals', () => {
        expect([1, 5, 15, 60, 1440].map((m) => fetchDaysFor(m, false))).toEqual([3, 10, 20, 60, 240]);
        expect([1, 5, 15, 60, 1440].map((m) => fetchDaysFor(m, true))).toEqual([4, 10, 20, 60, 120]);
        expect(fetchDaysFor(3, false)).toBe(10);
        expect(fetchDaysFor(30, false)).toBe(30);
        expect(fetchDaysFor(90, false)).toBe(90);
        expect(fetchDaysFor(240, false)).toBe(120);
    });
});

describe('favorites preference', () => {
    it('defaults to the old toolbar row and 0 chips', () => {
        expect(getChartFavorites()).toEqual(['1m', '5m', '15m', '60m', '1D']);
        expect(getChartIntervalChips()).toBe(0);
    });
    it('stores cleaned favorites (dedupe, invalid dropped, max 12)', () => {
        setChartFavorites(['3m', '3m', 'x' as never, '1D', ...Array.from({ length: 20 }, (_, i) => `${i + 100}m` as const)]);
        const got = getChartFavorites();
        expect(got.slice(0, 3)).toEqual(['3m', '1D', '100m']);
        expect(got).toHaveLength(12);
        expect(JSON.parse(store.get(CHART_INTERVALS_KEY)!)).toEqual(got);
    });
    it('ignores an empty list and falls back on a broken stored value', () => {
        setChartFavorites([]);
        expect(getChartFavorites()).toEqual(['1m', '5m', '15m', '60m', '1D']);
        store.set(CHART_INTERVALS_KEY, '{bad');
        reloadChartIntervalPrefsForTest();
        expect(getChartFavorites()).toEqual(['1m', '5m', '15m', '60m', '1D']);
    });
    it('chips are 0–5 and reset clears both keys', () => {
        setChartIntervalChips(3);
        expect(store.get(CHART_INTERVAL_CHIPS_KEY)).toBe('3');
        setChartIntervalChips(9);
        expect(getChartIntervalChips()).toBe(3);
        setChartFavorites(['3m']);
        resetChartFavorites();
        expect(getChartIntervalChips()).toBe(0);
        expect(store.has(CHART_INTERVALS_KEY)).toBe(false);
        expect(store.has(CHART_INTERVAL_CHIPS_KEY)).toBe(false);
    });
});

describe('bucket anchor preference (#421)', () => {
    it('defaults to clock; session is stored, clock removes the key', () => {
        expect(CHART_BUCKET_ANCHOR_KEY).toBe('sj-pro-chart-bucket-anchor');
        expect(getChartBucketAnchor()).toBe('clock');
        setChartBucketAnchor('session');
        expect(store.get(CHART_BUCKET_ANCHOR_KEY)).toBe('session');
        expect(getChartBucketAnchor()).toBe('session');
        setChartBucketAnchor('clock');
        expect(store.has(CHART_BUCKET_ANCHOR_KEY)).toBe(false);
        expect(getChartBucketAnchor()).toBe('clock');
    });
    it('unknown stored values read as clock; reset of favorites keeps the anchor', () => {
        store.set(CHART_BUCKET_ANCHOR_KEY, 'open');
        reloadChartIntervalPrefsForTest();
        expect(getChartBucketAnchor()).toBe('clock');
        setChartBucketAnchor('session');
        resetChartFavorites();
        expect(getChartBucketAnchor()).toBe('session');
    });
});
