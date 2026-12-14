import { getApiBase } from './runtime';

export type ChartAiProviderId = 'auto' | 'agy' | 'gemini_api';
export type ChartAiConcreteProviderId = 'agy' | 'gemini_api';
export type ChartAiEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type ChartAiFocus = 'overview' | 'entry_exit' | 'structure' | 'risk';

export interface ChartAiModelOption {
    id: string;
    label: string;
    efforts?: ChartAiEffort[];
}

export interface ChartAiProviderInfo {
    id: ChartAiConcreteProviderId;
    label: string;
    available: boolean;
    supports_vision: boolean;
    supports_effort: boolean;
    default_model: string;
    models: ChartAiModelOption[];
    reason: string;
}

export interface ChartAiProvidersResponse {
    default_provider: ChartAiConcreteProviderId | null;
    providers: ChartAiProviderInfo[];
}

export interface ChartAiCandlePayload {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export interface ChartAiQuoteSummary {
    close?: number;
    open?: number;
    high?: number;
    low?: number;
    change_price?: number;
    change_rate?: number;
    volume?: number;
    total_volume?: number;
    buy_price?: number;
    sell_price?: number;
    datetime?: string;
}

export interface ChartAiVisibleRange {
    from_time?: number;
    to_time?: number;
    bar_count: number;
    high?: number;
    low?: number;
}

export interface ChartAiIndicatorValue {
    label: string;
    latest: string;
    recent: (number | null)[];
}

export interface ChartAiIndicatorSnapshot {
    type: string;
    label: string;
    category: string;
    params: Record<string, number | string>;
    values: ChartAiIndicatorValue[];
}

export interface ChartAiDrawingAnchor {
    time: number;
    price: number;
}

export interface ChartAiDrawingSnapshot {
    tool: string;
    label: string;
    text: string;
    anchors: ChartAiDrawingAnchor[];
}

export interface ChartAiHigherTimeframe {
    interval: string;
    candles: ChartAiCandlePayload[];
    ma: Record<string, number>;
}

export interface ChartAnalysisRequest {
    symbol: string;
    name: string;
    security_type: string;
    exchange: string;
    interval: string;
    session_mode: 'all' | 'day';
    provider: ChartAiProviderId;
    model: string;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    custom_prompt: string;
    quote?: ChartAiQuoteSummary;
    visible_range?: ChartAiVisibleRange;
    candles: ChartAiCandlePayload[];
    indicators: ChartAiIndicatorSnapshot[];
    drawings: ChartAiDrawingSnapshot[];
    higher_timeframes?: ChartAiHigherTimeframe[];
    screenshot_data_url?: string | null;
}

export interface ChartAiSummary {
    bias: 'bullish' | 'bearish' | 'neutral';
    direction: string;
    short_plan: string;
    long_plan: string;
}

export interface ChartAiFibAnchor {
    time: number;
    price: number;
    label?: string;
}

export interface ChartAiFibProposal {
    trend: 'up' | 'down';
    start: ChartAiFibAnchor;
    end: ChartAiFibAnchor;
    reason?: string;
}

export interface ChartAnalysisResponse {
    provider: ChartAiConcreteProviderId;
    provider_label: string;
    model: string;
    summary?: ChartAiSummary | null;
    fib_retracement?: ChartAiFibProposal | null;
    analysis: string;
    used_screenshot: boolean;
    bar_count: number;
    duration_seconds: number;
    generated_at: string;
    usage: Record<string, unknown> | null;
    warnings: string[];
}

export interface ChartAiPrefs {
    provider: ChartAiProviderId;
    modelByProvider: Partial<Record<ChartAiConcreteProviderId, string>>;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    includeScreenshot: boolean;
}

export const CHART_AI_FOCUS_OPTIONS: { id: ChartAiFocus; label: string }[] = [
    { id: 'overview', label: '綜合盤勢' },
    { id: 'entry_exit', label: '進出場' },
    { id: 'structure', label: '型態結構' },
    { id: 'risk', label: '風險檢核' },
];

export const CHART_AI_EFFORT_OPTIONS: { id: ChartAiEffort; label: string }[] = [
    { id: 'low', label: '快速（Low）' },
    { id: 'medium', label: '均衡（Medium）' },
    { id: 'high', label: '深度（High）' },
    { id: 'xhigh', label: '極高（XHigh）' },
];

const PREFS_STORAGE_KEY = 'fubon.chartAi.prefs.v1';
const VALID_PROVIDERS: ChartAiProviderId[] = ['auto', 'agy', 'gemini_api'];
const VALID_EFFORTS: ChartAiEffort[] = ['low', 'medium', 'high', 'xhigh'];
const VALID_FOCUSES: ChartAiFocus[] = ['overview', 'entry_exit', 'structure', 'risk'];

const LEGACY_EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh)$/;

export function resolveModelAndEffort(
    providerInfo: ChartAiProviderInfo | null,
    rawModel: string,
    prefEffort: ChartAiEffort,
): { model: string; availableEfforts: ChartAiEffort[]; effectiveEffort: ChartAiEffort } {
    const models = providerInfo?.models ?? [];
    let model = rawModel;
    let effort = prefEffort;

    if (model && !models.some((m) => m.id === model)) {
        const legacyMatch = LEGACY_EFFORT_SUFFIX_RE.exec(model);
        if (legacyMatch) {
            const [, baseId, suffixEffort] = legacyMatch;
            const candidate = models.find((m) => m.id === baseId);
            if (candidate) {
                model = baseId!;
                if (candidate.efforts?.includes(suffixEffort as ChartAiEffort)) {
                    effort = suffixEffort as ChartAiEffort;
                }
            }
        }
    }

    let availableEfforts: ChartAiEffort[] = [];
    if (providerInfo?.supports_effort) {
        if (!model) {
            availableEfforts = ['low', 'medium', 'high', 'xhigh'];
        } else {
            const matched = models.find((m) => m.id === model);
            availableEfforts = matched?.efforts ? [...matched.efforts] : [];
        }
    }

    let effectiveEffort = effort;
    if (availableEfforts.length > 0 && !availableEfforts.includes(effort)) {
        effectiveEffort = effort === 'xhigh' && availableEfforts.includes('high')
            ? 'high'
            : availableEfforts[0]!;
    }

    return { model, availableEfforts, effectiveEffort };
}

export function formatFibPrice(value: number): string {
    if (!Number.isFinite(value)) return '—';
    if (Math.abs(value) >= 1000) {
        return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
    }
    if (Math.abs(value) >= 10) {
        return Number(value.toFixed(2)).toString();
    }
    return Number(value.toFixed(4)).toString();
}

export function formatAnalysisForCopy(result: ChartAnalysisResponse): string {
    const lines: string[] = [];
    const s = result.summary;
    if (s) {
        lines.push(`- 方向：${s.direction}`);
        if (s.bias === 'bearish') {
            if (s.short_plan) lines.push(`- 做空：${s.short_plan}`);
            if (s.long_plan) lines.push(`- 做多：${s.long_plan}`);
        } else {
            if (s.long_plan) lines.push(`- 做多：${s.long_plan}`);
            if (s.short_plan) lines.push(`- 做空：${s.short_plan}`);
        }
    } else if (!result.fib_retracement) {
        return result.analysis;
    }
    const fib = result.fib_retracement;
    if (fib) {
        const startLabel = fib.start.label ? ` (${fib.start.label})` : '';
        const endLabel = fib.end.label ? ` (${fib.end.label})` : '';
        lines.push(
            `- 費波那契（${fib.trend === 'up' ? '上升回撤' : '下跌反彈'}）：${formatFibPrice(fib.start.price)}${startLabel} → ${formatFibPrice(fib.end.price)}${endLabel}`,
        );
    }
    if (result.analysis.trim()) {
        lines.push('', result.analysis.trim());
    }
    return lines.join('\n');
}

export function defaultChartAiPrefs(): ChartAiPrefs {
    return {
        provider: 'auto',
        modelByProvider: {},
        effort: 'low',
        focus: 'overview',
        includeScreenshot: true,
    };
}

export function loadChartAiPrefs(): ChartAiPrefs {
    const fallback = defaultChartAiPrefs();
    try {
        const raw = localStorage.getItem(PREFS_STORAGE_KEY);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw) as Partial<ChartAiPrefs> | null;
        if (!parsed || typeof parsed !== 'object') return fallback;
        const modelByProvider: Partial<Record<ChartAiConcreteProviderId, string>> = {};
        if (parsed.modelByProvider && typeof parsed.modelByProvider === 'object') {
            for (const key of ['agy', 'gemini_api'] as const) {
                const value = parsed.modelByProvider[key];
                if (typeof value === 'string') modelByProvider[key] = value;
            }
        }
        return {
            provider: VALID_PROVIDERS.includes(parsed.provider as ChartAiProviderId)
                ? (parsed.provider as ChartAiProviderId)
                : fallback.provider,
            modelByProvider,
            effort: VALID_EFFORTS.includes(parsed.effort as ChartAiEffort)
                ? (parsed.effort as ChartAiEffort)
                : fallback.effort,
            focus: VALID_FOCUSES.includes(parsed.focus as ChartAiFocus)
                ? (parsed.focus as ChartAiFocus)
                : fallback.focus,
            includeScreenshot: typeof parsed.includeScreenshot === 'boolean'
                ? parsed.includeScreenshot
                : fallback.includeScreenshot,
        };
    } catch {
        return fallback;
    }
}

export function saveChartAiPrefs(prefs: ChartAiPrefs): void {
    try {
        localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
        // Ignore storage quota / privacy mode failures.
    }
}

async function parseErrorMessage(res: Response): Promise<string> {
    let text = '';
    try {
        const data = (await res.json()) as {
            detail?: unknown;
            message?: unknown;
        };
        if (typeof data.detail === 'string') {
            text = data.detail;
        } else if (Array.isArray(data.detail)) {
            text = data.detail
                .map((item) => {
                    if (typeof item === 'string') return item;
                    if (item && typeof item === 'object' && 'msg' in item) {
                        const loc = Array.isArray((item as { loc?: unknown }).loc)
                            ? (item as { loc: unknown[] }).loc.slice(1).join('.')
                            : '';
                        const msg = String((item as { msg: unknown }).msg);
                        return loc ? `${loc}: ${msg}` : msg;
                    }
                    return '';
                })
                .filter(Boolean)
                .join('；');
        } else if (typeof data.message === 'string') {
            text = data.message;
        }
    } catch {
        // Non-JSON response body.
    }
    return text.trim() || `${res.status} ${res.statusText}`.trim() || 'AI 分析請求失敗';
}

export async function fetchChartAiProviders(signal?: AbortSignal): Promise<ChartAiProvidersResponse> {
    const res = await fetch(`${getApiBase()}/api/v1/ai/providers`, {
        method: 'GET',
        signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return res.json() as Promise<ChartAiProvidersResponse>;
}

export async function requestChartAnalysis(
    payload: ChartAnalysisRequest,
    signal?: AbortSignal,
): Promise<ChartAnalysisResponse> {
    const res = await fetch(`${getApiBase()}/api/v1/ai/chart-analysis`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return res.json() as Promise<ChartAnalysisResponse>;
}
