// 圖表元件測試共用：lightweight-charts 假實作與 1 分 K fixture
import { vi } from 'vitest';

export interface FakeSeries {
    kind: string;
    setData: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    last: unknown[];
    // applyOptions 合併後的選項（baseValue 等）與建立過的 price line
    options: Record<string, any>;
    priceLines: Record<string, any>[];
}

export const created: FakeSeries[] = [];
// 圖表訂閱的 crosshair 回呼（測試用來模擬游標移動／離開）
export const crosshairHandlers: ((param: any) => void)[] = [];
// 圖表訂閱的可視範圍回呼（測試用來模擬捲到最左邊觸發往前翻頁）
export const rangeHandlers: ((range: { from: number; to: number } | null) => void)[] = [];
// chart.priceScale(id, pane).applyOptions 收到的選項（依呼叫順序；測試用來檢查價格座標模式）
export const priceScaleOptions: { id: string; pane: number; options: Record<string, any> }[] = [];

function chain(): any {
    const f: any = function () {
        return chain();
    };
    return new Proxy(f, {
        get: (_t, p) => {
            if (p === 'then') return undefined;
            if (p === Symbol.toPrimitive) return () => 0;
            if (p === 'getVisibleLogicalRange' || p === 'getVisibleRange')
                return () => null;
            if (p === 'coordinateToPrice' || p === 'priceToCoordinate')
                return () => null;
            if (p === 'panes') return () => [chain(), chain()];
            if (p === 'width' || p === 'height') return () => 500;
            return chain();
        },
        apply: () => chain(),
    });
}

export function makeSeries(kind: string): any {
    const s: FakeSeries = {
        kind,
        last: [],
        setData: vi.fn((d: unknown[]) => {
            s.last = d;
        }),
        update: vi.fn(),
        options: {},
        priceLines: [],
    };
    created.push(s);
    return new Proxy(s as any, {
        get: (t, p) => {
            if (p in t) return t[p];
            if (p === 'data') return () => s.last;
            if (p === 'dataByIndex') return () => null;
            if (p === 'applyOptions')
                return (o: Record<string, any>) => Object.assign(s.options, o);
            if (p === 'createPriceLine')
                return (o: Record<string, any>) => {
                    s.priceLines.push(o);
                    return new Proxy(chain(), {
                        get: (t, q) => (q === 'applyOptions' ? (next: Record<string, any>) => Object.assign(o, next) : t[q]),
                    });
                };
            return chain();
        },
    });
}

export function makeChart(): any {
    return new Proxy(
        {},
        {
            get: (_t, p) => {
                if (p === 'addSeries')
                    return (type: { kind: string }, options?: Record<string, any>) => {
                        const series = makeSeries(type.kind);
                        series.applyOptions({ ...options });
                        return series;
                    };
                if (p === 'subscribeCrosshairMove')
                    return (fn: (param: any) => void) => {
                        crosshairHandlers.push(fn);
                    };
                if (p === 'timeScale')
                    return () =>
                        new Proxy(chain(), {
                            get: (t, q) =>
                                q === 'subscribeVisibleLogicalRangeChange'
                                    ? (fn: (range: any) => void) => {
                                          rangeHandlers.push(fn);
                                      }
                                    : t[q],
                        });
                // 主圖＋一個副圖（指標重建時把副圖的價格軸設回線性，#415）
                if (p === 'panes') return () => [chain(), chain()];
                if (p === 'priceScale')
                    return (id: string, pane = 0) =>
                        new Proxy(chain(), {
                            get: (t, q) =>
                                q === 'applyOptions'
                                    ? (o: Record<string, any>) => {
                                          priceScaleOptions.push({ id, pane, options: o });
                                      }
                                    : t[q],
                        });
                if (p === 'then') return undefined;
                return chain();
            },
        },
    );
}

export function lwMock() {
    const k = (kind: string) => ({ kind });
    return {
        createChart: () => makeChart(),
        BarSeries: k('Bar'),
        BaselineSeries: k('Baseline'),
        CandlestickSeries: k('Candlestick'),
        HistogramSeries: k('Histogram'),
        LineSeries: k('Line'),
        AreaSeries: k('Area'),
        ColorType: { Solid: 'solid' },
        LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3, SparseDotted: 4 },
        CrosshairMode: { Normal: 0, Magnet: 1, Hidden: 2 },
        PriceScaleMode: { Normal: 0, Logarithmic: 1, Percentage: 2 },
        TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 },
        LastPriceAnimationMode: { Disabled: 0 },
        LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
        createSeriesMarkers: () => chain(),
    };
}

// ---- fixtures ----
const pad = (n: number) => String(n).padStart(2, '0');
export function isoFrom(sec: number) {
    const d = new Date(sec * 1000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00`;
}
export const T = (s: string) => Date.parse(`${s}Z`) / 1000;

// 1-min kbars at labels (fromExcl, toIncl], price fn by label
export function kbars(
    ranges: [string, string, (t: number) => number][],
) {
    const k = {
        datetime: [] as string[],
        Open: [] as number[],
        High: [] as number[],
        Low: [] as number[],
        Close: [] as number[],
        Volume: [] as number[],
        Amount: [] as number[],
    };
    for (const [a, b, px] of ranges) {
        for (let t = T(a) + 60; t <= T(b); t += 60) {
            const p = px(t);
            k.datetime.push(isoFrom(t).replace('T', ' '));
            k.Open.push(p);
            k.High.push(p);
            k.Low.push(p);
            k.Close.push(p);
            k.Volume.push(10);
            k.Amount.push(p * 10);
        }
    }
    return k;
}

// ---- 逐筆成交通知（stream.onAnyTick）：行情 store 每 50ms 才通知一次 React，K 線逐筆從這裡收 ----
export const tickTap = new Set<(tick: any) => void>();
/** vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig())) */
export function streamMock<M extends object>(actual: M): M {
    return {
        ...actual,
        onAnyTick: (listener: (tick: any) => void) => {
            tickTap.add(listener);
            return () => {
                tickTap.delete(listener);
            };
        },
    };
}
/** 送一筆成交給逐筆通知（真的 stream 只送非試撮、量 > 0 的成交） */
export function emitTick(tick: any) {
    if (tick.simtrade || !(tick.volume > 0)) return;
    tickTap.forEach((l) => l(tick));
}
