import type { IChartApi } from 'lightweight-charts';
import {
    drawingLabel,
    type Drawing,
} from './chart-drawings';
import type { MinuteHistory } from './chart-minute-history';
import {
    DEF_BY_TYPE,
    instanceLabel,
    type IndicatorInstance,
} from './indicator-defs';
import type { QuoteState } from './stream';
import type { ContractBase, SecurityType } from './types/contract';
import type { Candle } from './types/market';
import { aggregate } from './utils/kbars';
import type {
    ChartAiDrawingSnapshot,
    ChartAiEffort,
    ChartAiFocus,
    ChartAiHigherTimeframe,
    ChartAiIndicatorSnapshot,
    ChartAiIndicatorValue,
    ChartAiProviderId,
    ChartAiQuoteSummary,
    ChartAiVisibleRange,
    ChartAnalysisRequest,
} from './chart-ai';

const MAX_CONTEXT_LOOKBACK = 40;
const MIN_OPTIMAL_CANDLES = 120;
const MAX_SENT_CANDLES = 240;
const FALLBACK_CANDLE_COUNT = 120;
const MAX_INDICATORS = 20;
const MAX_DRAWINGS = 30;
const MAX_SCREENSHOT_WIDTH = 1280;

function finiteNumber(value: unknown): number | undefined {
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

function formatIndicatorValue(value: number, precision?: number): string {
    if (precision !== undefined) return value.toFixed(precision);
    if (Math.abs(value) >= 10000) return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
    if (Math.abs(value) >= 100) return value.toFixed(1);
    return value.toFixed(2);
}

/** Capture chart canvas onto an opaque themed background so transparent dark charts remain readable. */
export function captureChartScreenshot(chart: IChartApi | null, backgroundColor: string): string | null {
    if (!chart || typeof chart.takeScreenshot !== 'function' || typeof document === 'undefined') {
        return null;
    }
    try {
        const source = chart.takeScreenshot();
        if (!source || !source.width || !source.height) return null;
        const scale = source.width > MAX_SCREENSHOT_WIDTH ? MAX_SCREENSHOT_WIDTH / source.width : 1;
        const width = Math.max(1, Math.round(source.width * scale));
        const height = Math.max(1, Math.round(source.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.fillStyle = backgroundColor;
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(source, 0, 0, width, height);
        return canvas.toDataURL('image/png');
    } catch {
        return null;
    }
}

function buildQuoteSummary(quote?: QuoteState): ChartAiQuoteSummary | undefined {
    if (!quote) return undefined;
    const bidPrice = finiteNumber(quote.bidask?.bid_price?.[0]);
    const askPrice = finiteNumber(quote.bidask?.ask_price?.[0]);
    if (quote.tick) {
        const t = quote.tick;
        const dt = [t.date, t.time].filter(Boolean).join(' ').trim();
        return {
            close: finiteNumber(t.close),
            open: finiteNumber(t.open),
            high: finiteNumber(t.high),
            low: finiteNumber(t.low),
            change_price: finiteNumber(t.price_chg),
            change_rate: finiteNumber(t.pct_chg),
            volume: finiteNumber(t.volume),
            total_volume: finiteNumber(t.total_volume),
            buy_price: bidPrice,
            sell_price: askPrice,
            datetime: dt || undefined,
        };
    }
    if (quote.index) {
        const idx = quote.index;
        const dt = (idx.datetime || [idx.date, idx.time].filter(Boolean).join(' ')).trim();
        const close = finiteNumber(idx.close);
        const reference = finiteNumber(idx.reference);
        const changePrice = close !== undefined && reference !== undefined ? close - reference : undefined;
        const changeRate = changePrice !== undefined && reference ? (changePrice / reference) * 100 : undefined;
        return {
            close,
            open: finiteNumber(idx.open),
            high: finiteNumber(idx.high),
            low: finiteNumber(idx.low),
            change_price: changePrice,
            change_rate: changeRate,
            volume: finiteNumber(idx.vol_sum ?? idx.volume),
            datetime: dt || undefined,
        };
    }
    return undefined;
}

function sliceChartCandles(
    bars: readonly Candle[],
    chart: IChartApi | null,
): { candles: Candle[]; visibleRange?: ChartAiVisibleRange } {
    if (bars.length === 0) return { candles: [] };
    let visStart = Math.max(0, bars.length - FALLBACK_CANDLE_COUNT);
    let visEnd = bars.length - 1;
    let hasLogicalRange = false;
    try {
        const range = chart?.timeScale?.()?.getVisibleLogicalRange?.();
        if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
            const startIdx = Math.max(0, Math.floor(range.from));
            const endIdx = Math.min(bars.length - 1, Math.ceil(range.to));
            if (endIdx >= startIdx) {
                visStart = startIdx;
                visEnd = endIdx;
                hasLogicalRange = true;
            }
        }
    } catch {
        // Fallback to recent tail bars when chart timeScale is unavailable.
    }

    const visibleSlice = bars.slice(visStart, visEnd + 1);
    let visibleHigh = -Infinity;
    let visibleLow = Infinity;
    for (const bar of visibleSlice) {
        if (bar.high > visibleHigh) visibleHigh = bar.high;
        if (bar.low < visibleLow) visibleLow = bar.low;
    }

    const visibleRange: ChartAiVisibleRange | undefined = hasLogicalRange && visibleSlice.length > 0
        ? {
              from_time: visibleSlice[0]!.time,
              to_time: visibleSlice[visibleSlice.length - 1]!.time,
              bar_count: Math.min(visibleSlice.length, 10_000),
              high: Number.isFinite(visibleHigh) ? visibleHigh : undefined,
              low: Number.isFinite(visibleLow) ? visibleLow : undefined,
          }
        : undefined;

    const desiredStart = Math.min(
        visStart - MAX_CONTEXT_LOOKBACK,
        visEnd - MIN_OPTIMAL_CANDLES + 1,
    );
    const rawStart = hasLogicalRange
        ? Math.max(0, desiredStart)
        : Math.max(0, bars.length - FALLBACK_CANDLE_COUNT);
    const boundedStart = Math.max(rawStart, visEnd - MAX_SENT_CANDLES + 1);
    return {
        candles: bars.slice(boundedStart, visEnd + 1),
        visibleRange,
    };
}

function buildIndicatorSnapshots(
    bars: readonly Candle[],
    instances: readonly IndicatorInstance[],
    tfMinutes: number,
    cutoffTime: number,
): ChartAiIndicatorSnapshot[] {
    if (bars.length === 0) return [];
    const mutableBars = bars as Candle[];
    const snapshots: ChartAiIndicatorSnapshot[] = [];
    for (const inst of instances) {
        if (snapshots.length >= MAX_INDICATORS) break;
        if (inst.hidden) continue;
        if (inst.visibleTf && !inst.visibleTf.includes(tfMinutes)) continue;
        const def = DEF_BY_TYPE.get(inst.type);
        if (!def) continue;

        const params: Record<string, number> = {};
        for (const p of def.params) {
            params[p.key] = inst.params[p.key] ?? p.def;
        }
        let out: Record<string, { time: number; value?: number }[]>;
        try {
            out = def.compute(mutableBars, params);
        } catch {
            continue;
        }

        const values: ChartAiIndicatorValue[] = [];
        for (const output of def.outputs.slice(0, 12)) {
            const pts = out[output.key];
            if (!pts) continue;
            const scoped = pts.filter((pt) => pt.time <= cutoffTime);
            const recent = scoped.slice(-6).map((pt) => (
                pt.value !== undefined && Number.isFinite(pt.value) ? pt.value : null
            ));
            let latestNum: number | undefined;
            for (let i = scoped.length - 1; i >= 0; i--) {
                const candidate = scoped[i]?.value;
                if (candidate !== undefined && Number.isFinite(candidate)) {
                    latestNum = candidate;
                    break;
                }
            }
            values.push({
                label: output.label,
                latest: latestNum !== undefined
                    ? (inst.type === 'volume'
                        ? latestNum.toLocaleString('en-US', {
                              minimumFractionDigits: inst.precision ?? 0,
                              maximumFractionDigits: inst.precision ?? 0,
                          })
                        : formatIndicatorValue(latestNum, inst.precision))
                    : '—',
                recent,
            });
        }
        snapshots.push({
            type: inst.type,
            label: instanceLabel(inst),
            category: def.category,
            params,
            values,
        });
    }
    return snapshots;
}

function buildDrawingSnapshots(drawings: readonly Drawing[]): ChartAiDrawingSnapshot[] {
    const out: ChartAiDrawingSnapshot[] = [];
    for (const d of drawings) {
        if (out.length >= MAX_DRAWINGS) break;
        if (d.hidden) continue;
        const anchors = d.anchors
            .slice(0, 6)
            .filter((a) => Number.isFinite(a.time) && Number.isFinite(a.price))
            .map((a) => ({
                time: Math.round(a.time),
                price: a.price,
            }));
        out.push({
            tool: d.tool.slice(0, 32),
            label: drawingLabel(d).slice(0, 64),
            text: (d.text ?? '').slice(0, 240),
            anchors,
        });
    }
    return out;
}

function computeMovingAverages(bars: readonly Candle[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const period of [5, 10, 20, 60, 200]) {
        if (bars.length < period) continue;
        let sum = 0;
        for (let i = bars.length - period; i < bars.length; i++) {
            sum += bars[i]!.close;
        }
        out[`MA${period}`] = Number((sum / period).toFixed(4));
    }
    return out;
}

function higherTimeframeTargets(tfMinutes: number): { minutes: number; label: string }[] {
    if (tfMinutes <= 5) return [{ minutes: 15, label: '15m' }, { minutes: 60, label: '60m' }];
    if (tfMinutes <= 30) return [{ minutes: 60, label: '60m' }];
    if (tfMinutes < 240) return [{ minutes: 240, label: '4h' }];
    return [];
}

/** Aggregate cached or current bars into up to two higher timeframes without network calls. */
export function buildHigherTimeframes(
    bars: readonly Candle[],
    tfMinutes: number,
    historyCache?: Map<number, MinuteHistory>,
    sessionType?: SecurityType,
): ChartAiHigherTimeframe[] {
    const targets = higherTimeframeTargets(tfMinutes);
    if (targets.length === 0) return [];

    const candidates: { resolution: number; raw: readonly Candle[]; prefer: boolean }[] = [];
    if (historyCache) {
        for (const entry of historyCache.values()) {
            if (entry.raw.length > 0) {
                candidates.push({ resolution: entry.resolution, raw: entry.raw, prefer: false });
            }
        }
    }
    if (bars.length > 0) {
        candidates.push({ resolution: tfMinutes, raw: bars, prefer: true });
    }

    const out: ChartAiHigherTimeframe[] = [];
    for (const target of targets) {
        let bestAgg: Candle[] | null = null;
        let bestPrefer = false;
        for (const candidate of candidates) {
            if (target.minutes % candidate.resolution !== 0) continue;
            const agg = candidate.resolution === target.minutes
                ? [...candidate.raw]
                : aggregate([...candidate.raw], target.minutes, sessionType);
            if (agg.length < 5) continue;
            if (
                !bestAgg
                || agg.length > bestAgg.length
                || (agg.length === bestAgg.length && candidate.prefer && !bestPrefer)
            ) {
                bestAgg = agg;
                bestPrefer = candidate.prefer;
            }
        }
        if (!bestAgg) continue;
        out.push({
            interval: target.label,
            candles: bestAgg.slice(-20).map((bar) => ({
                time: bar.time,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
                volume: Number.isFinite(bar.volume) ? bar.volume : 0,
            })),
            ma: computeMovingAverages(bestAgg),
        });
    }
    return out;
}

export function buildChartAnalysisPayload(args: {
    contract: ContractBase & { name?: string };
    interval: string;
    sessionMode: 'all' | 'day';
    bars: readonly Candle[];
    chart: IChartApi | null;
    instances: readonly IndicatorInstance[];
    tfMinutes: number;
    drawings: readonly Drawing[];
    historyCache?: Map<number, MinuteHistory>;
    sessionType?: SecurityType;
    quote?: QuoteState;
    provider: ChartAiProviderId;
    model?: string;
    effort?: ChartAiEffort;
    focus: ChartAiFocus;
    customPrompt?: string;
    screenshotDataUrl?: string | null;
}): ChartAnalysisRequest {
    const { candles, visibleRange } = sliceChartCandles(args.bars, args.chart);
    const cutoffTime = candles[candles.length - 1]?.time ?? 0;

    return {
        symbol: args.contract.code,
        name: args.contract.name ?? '',
        security_type: args.contract.security_type ?? '',
        exchange: args.contract.exchange ?? '',
        interval: args.interval,
        session_mode: args.sessionMode,
        provider: args.provider,
        model: (args.model ?? '').trim(),
        effort: args.effort ?? 'low',
        focus: args.focus,
        custom_prompt: (args.customPrompt ?? '').trim(),
        quote: buildQuoteSummary(args.quote),
        visible_range: visibleRange,
        candles: candles.map((bar) => ({
            time: bar.time,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: Number.isFinite(bar.volume) ? bar.volume : 0,
        })),
        indicators: buildIndicatorSnapshots(args.bars, args.instances, args.tfMinutes, cutoffTime),
        drawings: buildDrawingSnapshots(args.drawings),
        higher_timeframes: buildHigherTimeframes(args.bars, args.tfMinutes, args.historyCache, args.sessionType),
        screenshot_data_url: args.screenshotDataUrl ?? null,
    };
}
