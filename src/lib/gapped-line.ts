// src/lib/gapped-line.ts — series primitive：繪製會「斷開」的折線
// （例如 SuperTrend 的上軌／下軌、或含 NaN 空窗的自訂指標）。
// lightweight-charts v5 的 LineSeries 遇到 WhitespaceData（{ time }）時仍會
// 用直線把前後兩段連起來；這裡用附掛在透明 anchor LineSeries 上的 primitive
// 逐段繪製，保留原本的座標軸自動縮放、legend 讀值與 priceLine 能力。

import {
    LineSeries,
    LineStyle,
    LineType,
    type IChartApi,
    type IPrimitivePaneRenderer,
    type IPrimitivePaneView,
    type ISeriesApi,
    type ISeriesPrimitive,
    type LineWidth,
    type PrimitivePaneViewZOrder,
    type SeriesAttachedParameter,
    type SeriesDataItemTypeMap,
    type SeriesType,
    type Time,
} from 'lightweight-charts';
import type { PlotKind } from './indicator-defs';
import type { IndicatorPoint } from './indicators';

export interface GappedLineOptions {
    points: readonly IndicatorPoint[];
    color: string;
    lineWidth: number;
    lineStyle: 'solid' | 'dashed';
    lineType: 'simple' | 'step';
}

/** 檢查序列是否在有效數值之間夾帶缺值（單純開頭或結尾缺值不會產生跨段連線） */
export function hasLineGaps(pts: readonly IndicatorPoint[]): boolean {
    let seenValue = false;
    let seenGapAfterValue = false;
    for (const p of pts) {
        if (p.value !== undefined && Number.isFinite(p.value)) {
            if (seenGapAfterValue) return true;
            seenValue = true;
        } else if (seenValue) {
            seenGapAfterValue = true;
        }
    }
    return false;
}

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

interface Segment {
    xs: number[];
    ys: number[];
}

class GappedLineRenderer implements IPrimitivePaneRenderer {
    constructor(
        private readonly _opts: GappedLineOptions,
        private readonly _series: ISeriesApi<SeriesType> | null,
        private readonly _chart: IChartApi | null,
    ) {}

    draw(target: DrawTarget): void {
        const series = this._series;
        const chart = this._chart;
        if (!series || !chart) return;
        const o = this._opts;
        if (o.points.length === 0) return;
        const ts = chart.timeScale();

        target.useBitmapCoordinateSpace((scope) => {
            const ctx = scope.context;
            const hr = scope.horizontalPixelRatio;
            const vr = scope.verticalPixelRatio;

            const segs: Segment[] = [];
            let cur: Segment | null = null;
            for (const pt of o.points) {
                if (pt.value === undefined || !Number.isFinite(pt.value)) {
                    cur = null;
                    continue;
                }
                const x = ts.timeToCoordinate(pt.time as Time);
                const y = series.priceToCoordinate(pt.value);
                if (x === null || y === null) {
                    cur = null;
                    continue;
                }
                if (!cur) {
                    cur = { xs: [], ys: [] };
                    segs.push(cur);
                }
                cur.xs.push(x * hr);
                cur.ys.push(y * vr);
            }
            if (segs.length === 0) return;

            const barSpacing = ts.options?.()?.barSpacing ?? 6;
            const halfBar = Math.max(hr, (barSpacing * hr) / 2);

            ctx.strokeStyle = o.color;
            ctx.lineWidth = Math.max(1, Math.round(o.lineWidth * vr));
            ctx.lineCap = 'butt';
            ctx.lineJoin = 'round';
            ctx.setLineDash(o.lineStyle === 'dashed' ? [4 * hr, 4 * hr] : []);

            for (const s of segs) {
                const n = s.xs.length;
                ctx.beginPath();
                if (n === 1) {
                    ctx.moveTo(s.xs[0]! - halfBar, s.ys[0]!);
                    ctx.lineTo(s.xs[0]! + halfBar, s.ys[0]!);
                } else if (o.lineType === 'step') {
                    ctx.moveTo(s.xs[0]!, s.ys[0]!);
                    for (let i = 1; i < n; i++) {
                        ctx.lineTo(s.xs[i]!, s.ys[i - 1]!);
                        ctx.lineTo(s.xs[i]!, s.ys[i]!);
                    }
                } else {
                    ctx.moveTo(s.xs[0]!, s.ys[0]!);
                    for (let i = 1; i < n; i++) {
                        ctx.lineTo(s.xs[i]!, s.ys[i]!);
                    }
                }
                ctx.stroke();
            }
            ctx.setLineDash([]);
        });
    }
}

class GappedLineView implements IPrimitivePaneView {
    constructor(private readonly _line: GappedLinePrimitive) {}

    zOrder(): PrimitivePaneViewZOrder {
        return 'normal';
    }

    renderer(): IPrimitivePaneRenderer {
        return new GappedLineRenderer(
            this._line.options,
            this._line.series,
            this._line.chart,
        );
    }
}

export class GappedLinePrimitive implements ISeriesPrimitive<Time> {
    series: ISeriesApi<SeriesType> | null = null;
    chart: IChartApi | null = null;
    private readonly _views: GappedLineView[];
    private _requestUpdate: (() => void) | null = null;

    constructor(public options: GappedLineOptions) {
        this._views = [new GappedLineView(this)];
    }

    attached(param: SeriesAttachedParameter<Time>): void {
        this.series = param.series;
        this.chart = param.chart;
        this._requestUpdate = param.requestUpdate;
    }

    detached(): void {
        this.series = null;
        this.chart = null;
        this._requestUpdate = null;
    }

    applyOptions(opts: Partial<GappedLineOptions>): void {
        this.options = { ...this.options, ...opts };
        this._requestUpdate?.();
    }

    paneViews(): readonly IPrimitivePaneView[] {
        return this._views;
    }
}

/** 建立指標折線序列；若資料含內部缺值則改以 GappedLinePrimitive 分段繪製 */
export function addIndicatorLineSeries(
    chart: IChartApi,
    pane: number,
    pts: IndicatorPoint[],
    lineData: SeriesDataItemTypeMap['Line'][],
    opts: {
        color: string;
        width: LineWidth;
        dashed: boolean;
        plot: PlotKind;
        extraOptions?: Record<string, unknown>;
    },
): ISeriesApi<'Line'> {
    const gapped = opts.plot !== 'circles' && hasLineGaps(pts);
    const s = chart.addSeries(
        LineSeries,
        {
            color: opts.color,
            lineWidth: opts.width,
            lineStyle: opts.dashed ? LineStyle.Dashed : LineStyle.Solid,
            lineType:
                opts.plot === 'step' ? LineType.WithSteps : LineType.Simple,
            crosshairMarkerVisible: false,
            ...(opts.plot === 'circles'
                ? {
                      lineVisible: false,
                      pointMarkersVisible: true,
                      pointMarkersRadius: 1.5,
                  }
                : gapped
                  ? { lineVisible: false }
                  : {}),
            ...opts.extraOptions,
        },
        pane,
    );
    s.setData(lineData);
    if (gapped) {
        s.attachPrimitive(
            new GappedLinePrimitive({
                points: pts,
                color: opts.color,
                lineWidth: opts.width,
                lineStyle: opts.dashed ? 'dashed' : 'solid',
                lineType: opts.plot === 'step' ? 'step' : 'simple',
            }),
        );
    }
    return s;
}
