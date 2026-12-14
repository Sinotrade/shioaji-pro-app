// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { IChartApi } from 'lightweight-charts';
import { buildChartAnalysisPayload, buildHigherTimeframes, captureChartScreenshot } from './chart-ai-snapshot';
import type { MinuteHistory } from './chart-minute-history';
import { DEFAULT_DRAWING_STYLE, type Drawing } from './chart-drawings';
import type { IndicatorInstance } from './indicator-defs';
import type { Candle } from './types/market';

function makeBars(count: number): Candle[] {
    const start = 1765674000;
    return Array.from({ length: count }, (_, idx) => {
        const base = 1000 + idx;
        return {
            time: start + idx * 300,
            open: base,
            high: base + 5,
            low: base - 3,
            close: base + 2,
            volume: 100 + idx,
        };
    });
}

describe('chart-ai-snapshot', () => {
    it('slices visible logical range expanding toward 120 optimal context bars and filters indicators/drawings', () => {
        const bars = makeBars(80);
        const chart = {
            timeScale: () => ({
                getVisibleLogicalRange: () => ({ from: 50, to: 69 }),
            }),
        } as unknown as IChartApi;

        const instances: IndicatorInstance[] = [
            { id: 'ma5', type: 'sma', params: { period: 5 }, colors: {} },
            { id: 'ma20-hidden', type: 'sma', params: { period: 20 }, colors: {}, hidden: true },
            { id: 'ema-other-tf', type: 'ema', params: { period: 12 }, colors: {}, visibleTf: [60] },
        ];
        const drawings: Drawing[] = [
            {
                id: 'd1',
                tool: 'horizontal',
                anchors: [{ time: bars[60]!.time, price: 1060 }],
                style: DEFAULT_DRAWING_STYLE,
                locked: false,
                hidden: false,
                createdAt: 1,
                updatedAt: 1,
                name: '壓力線',
            },
            {
                id: 'd2',
                tool: 'horizontal',
                anchors: [{ time: bars[55]!.time, price: 1020 }],
                style: DEFAULT_DRAWING_STYLE,
                locked: false,
                hidden: true,
                createdAt: 1,
                updatedAt: 1,
                name: '隱藏線',
            },
        ];

        const payload = buildChartAnalysisPayload({
            contract: { code: '2330', name: '台積電', security_type: 'STK', exchange: 'TSE', target_code: null },
            interval: '5m',
            sessionMode: 'all',
            bars,
            chart,
            instances,
            tfMinutes: 5,
            drawings,
            quote: {
                tick: {
                    code: '2330',
                    date: '2026-12-14',
                    time: '10:00:00',
                    open: '1050',
                    high: '1074',
                    low: '1047',
                    close: '1071',
                    price_chg: '21',
                    pct_chg: '2.0',
                    volume: 15,
                    total_volume: 12345,
                    tick_type: 1,
                },
                bidask: {
                    code: '2330',
                    date: '2026-12-14',
                    time: '10:00:00',
                    bid_price: ['1070'],
                    bid_volume: [10],
                    ask_price: ['1071'],
                    ask_volume: [12],
                },
                lastDir: 1,
                seq: 1,
                flashSeq: 1,
            },
            provider: 'auto',
            effort: 'low',
            focus: 'overview',
            customPrompt: '  觀察壓力位  ',
            screenshotDataUrl: 'data:image/png;base64,AAA=',
        });

        // Indices 0..69 -> expanded toward MIN_OPTIMAL_CANDLES (120) so all 70 available bars are included
        expect(payload.candles).toHaveLength(70);
        expect(payload.candles[0]!.time).toBe(bars[0]!.time);
        expect(payload.candles.at(-1)!.time).toBe(bars[69]!.time);
        expect(payload.visible_range).toEqual({
            from_time: bars[50]!.time,
            to_time: bars[69]!.time,
            bar_count: 20,
            high: bars[69]!.high,
            low: bars[50]!.low,
        });
        expect(payload.indicators).toHaveLength(1);
        expect(payload.indicators[0]!.label).toBe('MA(5)');
        expect(payload.indicators[0]!.values[0]!.recent).toHaveLength(6);
        expect(payload.drawings).toHaveLength(1);
        expect(payload.drawings[0]!.label).toBe('壓力線');
        expect(payload.quote?.close).toBe(1071);
        expect(payload.quote?.buy_price).toBe(1070);
        expect(payload.quote?.sell_price).toBe(1071);
        expect(payload.custom_prompt).toBe('觀察壓力位');
    });

    it('falls back to tail 120 candles when logical range is unavailable', () => {
        const bars = makeBars(150);
        const payload = buildChartAnalysisPayload({
            contract: { code: 'TXFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'TXFL6' },
            interval: '15m',
            sessionMode: 'day',
            bars,
            chart: null,
            instances: [],
            tfMinutes: 15,
            drawings: [],
            provider: 'agy',
            focus: 'risk',
        });

        expect(payload.candles).toHaveLength(120);
        expect(payload.candles[0]!.time).toBe(bars[30]!.time);
        expect(payload.visible_range).toBeUndefined();
    });

    it('automatically guarantees at least 120 context candles when zoomed in tightly, and preserves up to 240 when zoomed out wide', () => {
        const bars = makeBars(260);
        const contract = { code: 'TMFR1', security_type: 'FUT', exchange: 'TAIFEX', target_code: 'TMFL6' } as const;

        const tightChart = {
            timeScale: () => ({
                getVisibleLogicalRange: () => ({ from: 245, to: 259 }),
            }),
        } as unknown as IChartApi;
        const tight = buildChartAnalysisPayload({
            contract,
            interval: '5m',
            sessionMode: 'all',
            bars,
            chart: tightChart,
            instances: [],
            tfMinutes: 5,
            drawings: [],
            provider: 'agy',
            focus: 'overview',
        });
        expect(tight.visible_range?.bar_count).toBe(15);
        expect(tight.candles).toHaveLength(120);
        expect(tight.candles[0]!.time).toBe(bars[140]!.time);
        expect(tight.candles.at(-1)!.time).toBe(bars[259]!.time);

        const wideChart = {
            timeScale: () => ({
                getVisibleLogicalRange: () => ({ from: 0, to: 259 }),
            }),
        } as unknown as IChartApi;
        const wide = buildChartAnalysisPayload({
            contract,
            interval: '5m',
            sessionMode: 'all',
            bars,
            chart: wideChart,
            instances: [],
            tfMinutes: 5,
            drawings: [],
            provider: 'agy',
            focus: 'overview',
        });
        expect(wide.visible_range?.bar_count).toBe(260);
        expect(wide.candles).toHaveLength(240);
        expect(wide.candles[0]!.time).toBe(bars[20]!.time);
        expect(wide.candles.at(-1)!.time).toBe(bars[259]!.time);
    });

    it('aggregates higher timeframes (15m/60m) with moving averages from cached bars', () => {
        // 120 bars of 5m aligned on close-label-right buckets (01:05..11:00) -> 40 bars of 15m and 10 bars of 60m
        const aligned = makeBars(120).map((b) => ({ ...b, time: b.time + 300 }));
        const cache = new Map<number, MinuteHistory>([
            [5, { resolution: 5, days: 5, includePreviousNight: false, raw: aligned }],
        ]);

        const htf = buildHigherTimeframes(aligned, 5, cache);
        expect(htf.map((item) => item.interval)).toEqual(['15m', '60m']);
        expect(htf[0]!.candles).toHaveLength(20);
        expect(htf[0]!.ma.MA5).toBeTypeOf('number');
        expect(htf[0]!.ma.MA20).toBeTypeOf('number');
        expect(htf[1]!.candles).toHaveLength(10);
        expect(htf[1]!.ma.MA5).toBeTypeOf('number');
        expect(htf[1]!.ma.MA20).toBeUndefined();
    });

    it('composites chart screenshot onto solid background and scales down wide canvases', () => {
        const fillRect = vi.fn();
        const drawImage = vi.fn();
        const fakeCtx = {
            fillStyle: '',
            fillRect,
            drawImage,
        };
        const outCanvas = {
            width: 0,
            height: 0,
            getContext: () => fakeCtx,
            toDataURL: vi.fn(() => 'data:image/png;base64,COMPOSITED'),
        };
        const createSpy = vi.spyOn(document, 'createElement').mockReturnValue(outCanvas as unknown as HTMLElement);
        const sourceCanvas = { width: 2560, height: 1000 } as HTMLCanvasElement;
        const chart = { takeScreenshot: () => sourceCanvas } as unknown as IChartApi;

        const dataUrl = captureChartScreenshot(chart, '#373735');
        expect(dataUrl).toBe('data:image/png;base64,COMPOSITED');
        expect(outCanvas.width).toBe(1280);
        expect(outCanvas.height).toBe(500);
        expect(fakeCtx.fillStyle).toBe('#373735');
        expect(fillRect).toHaveBeenCalledWith(0, 0, 1280, 500);
        expect(drawImage).toHaveBeenCalledWith(sourceCanvas, 0, 0, 1280, 500);
        createSpy.mockRestore();

        expect(captureChartScreenshot(null, '#373735')).toBeNull();
        expect(captureChartScreenshot({} as IChartApi, '#373735')).toBeNull();
    });

    it('rounds fractional float drawing anchors, slices oversized text/label, and caps visible bar_count at 10000', () => {
        const bars = makeBars(120);
        const hugeChart = {
            timeScale: () => ({
                getVisibleLogicalRange: () => ({ from: -10000, to: 10150 }),
            }),
        } as unknown as IChartApi;
        const hugeBars = Array.from({ length: 10_050 }, (_, idx) => ({
            time: 1765674000 + idx * 60,
            open: 25000,
            high: 25010,
            low: 24990,
            close: 25005,
            volume: 100,
        }));

        const payload = buildChartAnalysisPayload({
            contract: { code: 'TXFR1', name: '台指期', security_type: 'FUT', exchange: 'TAIFEX', target_code: null },
            interval: '5m',
            sessionMode: 'all',
            bars: hugeBars,
            chart: hugeChart,
            instances: [],
            tfMinutes: 5,
            drawings: [
                {
                    id: 'd-float',
                    tool: 'text',
                    name: '名稱'.repeat(50),
                    text: '備註'.repeat(200),
                    anchors: [
                        { time: bars[10]!.time + 45.67, price: 25123.5 },
                        { time: Number.NaN, price: 25000 },
                    ],
                    style: DEFAULT_DRAWING_STYLE,
                    locked: false,
                    hidden: false,
                    createdAt: 1,
                    updatedAt: 1,
                },
            ],
            provider: 'agy',
            focus: 'overview',
        });

        expect(payload.visible_range?.bar_count).toBe(10_000);
        expect(payload.drawings).toHaveLength(1);
        expect(payload.drawings[0]!.anchors).toEqual([
            { time: bars[10]!.time + 46, price: 25123.5 },
        ]);
        expect(payload.drawings[0]!.label.length).toBeLessThanOrEqual(64);
        expect(payload.drawings[0]!.text.length).toBeLessThanOrEqual(240);
    });
});
