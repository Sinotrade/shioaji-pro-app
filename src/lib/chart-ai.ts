import { useSyncExternalStore } from 'react';
import { fibLevelPrice } from './chart-drawing-fib';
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
    save?: boolean;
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
    record_id?: string | null;
    saved_at?: string | null;
}

export interface ChartAiPrefs {
    provider: ChartAiProviderId;
    modelByProvider: Partial<Record<ChartAiConcreteProviderId, string>>;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    includeScreenshot: boolean;
    autoSave: boolean;
}

export interface ChartAnalysisRecordSummary {
    id: string;
    created_at: string;
    updated_at: string;
    symbol: string;
    name: string;
    security_type: string;
    exchange: string;
    interval: string;
    session_mode: 'all' | 'day';
    context_key: string;
    provider: ChartAiConcreteProviderId;
    provider_label: string;
    model: string;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    bias: 'bullish' | 'bearish' | 'neutral';
    custom_prompt: string;
    quote_close: number | null;
    quote_change_rate: number | null;
    summary: ChartAiSummary | null;
    fib_retracement: ChartAiFibProposal | null;
    has_analysis: boolean;
    used_screenshot: boolean;
    has_screenshot: boolean;
    bar_count: number;
    duration_seconds: number;
    generated_at: string;
    warnings: string[];
    pinned: boolean;
    note: string;
}

export interface ChartAnalysisRecordDetail extends ChartAnalysisRecordSummary {
    analysis: string;
    usage: Record<string, unknown> | null;
    screenshot_data_url: string | null;
}

export interface ChartAnalysisRecordListResponse {
    total: number;
    items: ChartAnalysisRecordSummary[];
}

export interface ChartAnalysisRecordCreatePayload {
    symbol: string;
    name: string;
    security_type: string;
    exchange: string;
    interval: string;
    session_mode: 'all' | 'day';
    provider: ChartAiConcreteProviderId;
    provider_label: string;
    model: string;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    custom_prompt: string;
    quote_close?: number | null;
    quote_change_rate?: number | null;
    summary?: ChartAiSummary | null;
    fib_retracement?: ChartAiFibProposal | null;
    analysis: string;
    used_screenshot: boolean;
    bar_count: number;
    duration_seconds: number;
    generated_at: string;
    usage?: Record<string, unknown> | null;
    warnings?: string[];
    screenshot_data_url?: string | null;
    note?: string;
    pinned?: boolean;
}

export interface ChartAnalysisRecordUpdatePayload {
    note?: string;
    pinned?: boolean;
}

export interface ChartAnalysisRecordsQuery {
    symbol?: string;
    interval?: string;
    context_key?: string;
    bias?: 'bullish' | 'bearish' | 'neutral';
    pinned_only?: boolean;
    q?: string;
    limit?: number;
    offset?: number;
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

export function getChartAiFocusLabel(focus: ChartAiFocus | string): string {
    return CHART_AI_FOCUS_OPTIONS.find((item) => item.id === focus)?.label ?? focus;
}

function taipeiDateParts(date: Date): { year: string; month: string; day: string; hour: string; minute: string } {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).formatToParts(date);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    const rawHour = part('hour');
    return {
        year: part('year'),
        month: part('month'),
        day: part('day'),
        hour: rawHour === '24' ? '00' : rawHour,
        minute: part('minute'),
    };
}

export function formatRecordTimestamp(iso: string, mode: 'short' | 'full' = 'short'): string {
    const cleaned = iso.trim();
    if (!cleaned) return '—';
    const date = new Date(cleaned);
    if (Number.isNaN(date.getTime())) return cleaned;
    const { year, month, day, hour, minute } = taipeiDateParts(date);
    return mode === 'full'
        ? `${year}/${month}/${day} ${hour}:${minute}`
        : `${month}/${day} ${hour}:${minute}`;
}

export function stripInlineMarkdown(text: string): string {
    return text
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export interface FormatAnalysisRecordMarkdownArgs {
    symbol: string;
    name?: string;
    interval: string;
    session_mode: 'all' | 'day';
    generated_at: string;
    focus: ChartAiFocus;
    provider_label: string;
    model?: string;
    quote_close?: number | null;
    quote_change_rate?: number | null;
    custom_prompt?: string;
    summary?: ChartAiSummary | null;
    fib_retracement?: ChartAiFibProposal | null;
    analysis: string;
    note?: string;
    bar_count?: number;
    duration_seconds?: number;
    used_screenshot?: boolean;
}

export function formatAnalysisRecordMarkdown(args: FormatAnalysisRecordMarkdownArgs): string {
    const titleName = args.name ? ` ${args.name}` : '';
    const lines: string[] = [
        `# ${args.symbol}${titleName} · AI K 線分析記錄`,
        '',
        `- 時間：${formatRecordTimestamp(args.generated_at, 'full')}`,
        `- 週期：${args.interval}（${args.session_mode === 'day' ? '僅日盤' : '全盤'}）`,
        `- 視角：${getChartAiFocusLabel(args.focus)}`,
        `- 引擎：${args.provider_label}${args.model ? ` / ${args.model}` : ''}`,
    ];
    if (args.quote_close !== undefined && args.quote_close !== null && Number.isFinite(args.quote_close)) {
        const rateText =
            args.quote_change_rate !== undefined
            && args.quote_change_rate !== null
            && Number.isFinite(args.quote_change_rate)
                ? ` (${args.quote_change_rate >= 0 ? '+' : ''}${args.quote_change_rate.toFixed(2)}%)`
                : '';
        lines.push(`- 當時報價：${formatFibPrice(args.quote_close)}${rateText}`);
    }
    if (args.bar_count !== undefined) {
        const modeText = args.used_screenshot ? '含截圖判讀' : '純數值分析';
        const durText = args.duration_seconds !== undefined ? ` / ${args.duration_seconds}s` : '';
        lines.push(`- 範圍：${args.bar_count} 根 K 棒（${modeText}${durText}）`);
    }
    if (args.custom_prompt?.trim()) {
        lines.push(`- 提問：${args.custom_prompt.trim()}`);
    }

    if (args.summary) {
        lines.push('', '## 判讀重點', `- 方向：${args.summary.direction}`);
        if (args.summary.bias === 'bearish') {
            if (args.summary.short_plan) lines.push(`- 做空：${args.summary.short_plan}`);
            if (args.summary.long_plan) lines.push(`- 做多：${args.summary.long_plan}`);
        } else {
            if (args.summary.long_plan) lines.push(`- 做多：${args.summary.long_plan}`);
            if (args.summary.short_plan) lines.push(`- 做空：${args.summary.short_plan}`);
        }
    }

    if (args.fib_retracement) {
        const fib = args.fib_retracement;
        const startLabel = fib.start.label ? ` (${fib.start.label})` : '';
        const endLabel = fib.end.label ? ` (${fib.end.label})` : '';
        const levels = [0.382, 0.5, 0.618]
            .map((lvl) => `${lvl} ${formatFibPrice(fibLevelPrice(fib.start.price, fib.end.price, lvl, false))}`)
            .join(' · ');
        lines.push(
            '',
            '## 費波那契建議',
            `- 方向：${fib.trend === 'up' ? '上升回撤' : '下跌反彈'}`,
            `- 區間：${formatFibPrice(fib.start.price)}${startLabel} → ${formatFibPrice(fib.end.price)}${endLabel}`,
            `- 關鍵價位：${levels}`,
        );
        if (fib.reason?.trim()) {
            lines.push(`- 依據：${fib.reason.trim()}`);
        }
    }

    if (args.analysis.trim()) {
        lines.push('', '## 詳細分析', '', args.analysis.trim());
    }

    if (args.note?.trim()) {
        lines.push('', '## 交易備註', '', args.note.trim());
    }

    lines.push('');
    return lines.join('\n');
}

export function buildAnalysisExportFilename(symbol: string, interval: string, iso: string): string {
    const cleanPart = (raw: string, fallback: string) =>
        raw.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || fallback;
    const sym = cleanPart(symbol, 'chart');
    const iv = cleanPart(interval, 'bar');
    const date = new Date(iso);
    let stamp = 'record';
    if (!Number.isNaN(date.getTime())) {
        const { year, month, day, hour, minute } = taipeiDateParts(date);
        stamp = `${year}${month}${day}-${hour}${minute}`;
    }
    return `fubon-ai-${sym}-${iv}-${stamp}.md`;
}

export function downloadAnalysisMarkdown(markdown: string, filename: string): void {
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function defaultChartAiPrefs(): ChartAiPrefs {
    return {
        provider: 'auto',
        modelByProvider: {},
        effort: 'low',
        focus: 'overview',
        includeScreenshot: true,
        autoSave: true,
    };
}

const SERVER_DEFAULT_PREFS: ChartAiPrefs = defaultChartAiPrefs();
const prefsListeners = new Set<() => void>();
let cachedPrefsRaw: string | null | undefined;
let cachedPrefsSnapshot: ChartAiPrefs = SERVER_DEFAULT_PREFS;

function parseChartAiPrefs(raw: string | null): ChartAiPrefs {
    const fallback = defaultChartAiPrefs();
    if (!raw) return fallback;
    try {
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
            autoSave: typeof parsed.autoSave === 'boolean'
                ? parsed.autoSave
                : fallback.autoSave,
        };
    } catch {
        return fallback;
    }
}

function readRawPrefs(): string | null {
    try {
        return localStorage.getItem(PREFS_STORAGE_KEY);
    } catch {
        return null;
    }
}

function getChartAiPrefsSnapshot(): ChartAiPrefs {
    const raw = readRawPrefs();
    if (raw !== cachedPrefsRaw) {
        cachedPrefsRaw = raw;
        cachedPrefsSnapshot = parseChartAiPrefs(raw);
    }
    return cachedPrefsSnapshot;
}

function subscribeChartAiPrefs(listener: () => void): () => void {
    prefsListeners.add(listener);
    return () => {
        prefsListeners.delete(listener);
    };
}

function notifyPrefsListeners(): void {
    prefsListeners.forEach((listener) => listener());
}

try {
    window.addEventListener('storage', (e) => {
        if (e.key !== PREFS_STORAGE_KEY && e.key !== null) return;
        cachedPrefsRaw = undefined;
        getChartAiPrefsSnapshot();
        notifyPrefsListeners();
    });
} catch {
    // Ignore non-browser environments without window storage events.
}

export function loadChartAiPrefs(): ChartAiPrefs {
    return getChartAiPrefsSnapshot();
}

export function saveChartAiPrefs(prefs: ChartAiPrefs): void {
    const serialized = JSON.stringify(prefs);
    cachedPrefsSnapshot = prefs;
    try {
        localStorage.setItem(PREFS_STORAGE_KEY, serialized);
        cachedPrefsRaw = serialized;
    } catch {
        cachedPrefsRaw = readRawPrefs();
    }
    notifyPrefsListeners();
}

export function updateChartAiPrefs(updater: (prev: ChartAiPrefs) => ChartAiPrefs): void {
    const next = updater(getChartAiPrefsSnapshot());
    saveChartAiPrefs(next);
}

export function useChartAiPrefs(): ChartAiPrefs {
    return useSyncExternalStore(
        subscribeChartAiPrefs,
        getChartAiPrefsSnapshot,
        () => SERVER_DEFAULT_PREFS,
    );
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

export async function fetchChartAnalysisRecords(
    query: ChartAnalysisRecordsQuery = {},
    signal?: AbortSignal,
): Promise<ChartAnalysisRecordListResponse> {
    const params = new URLSearchParams();
    if (query.symbol) params.set('symbol', query.symbol);
    if (query.interval) params.set('interval', query.interval);
    if (query.context_key) params.set('context_key', query.context_key);
    if (query.bias) params.set('bias', query.bias);
    if (query.pinned_only) params.set('pinned_only', 'true');
    if (query.q) params.set('q', query.q);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.offset !== undefined) params.set('offset', String(query.offset));
    const qs = params.toString();
    const url = `${getApiBase()}/api/v1/ai/chart-analyses${qs ? `?${qs}` : ''}`;
    const res = await fetch(url, { method: 'GET', signal });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return res.json() as Promise<ChartAnalysisRecordListResponse>;
}

export async function fetchChartAnalysisRecord(
    id: string,
    signal?: AbortSignal,
): Promise<ChartAnalysisRecordDetail> {
    const res = await fetch(`${getApiBase()}/api/v1/ai/chart-analyses/${encodeURIComponent(id)}`, {
        method: 'GET',
        signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return res.json() as Promise<ChartAnalysisRecordDetail>;
}

export async function saveChartAnalysisRecord(
    payload: ChartAnalysisRecordCreatePayload,
    signal?: AbortSignal,
): Promise<ChartAnalysisRecordDetail> {
    const res = await fetch(`${getApiBase()}/api/v1/ai/chart-analyses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return res.json() as Promise<ChartAnalysisRecordDetail>;
}

export async function updateChartAnalysisRecord(
    id: string,
    patch: ChartAnalysisRecordUpdatePayload,
    signal?: AbortSignal,
): Promise<ChartAnalysisRecordSummary> {
    const res = await fetch(`${getApiBase()}/api/v1/ai/chart-analyses/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
        signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return res.json() as Promise<ChartAnalysisRecordSummary>;
}

export async function deleteChartAnalysisRecord(
    id: string,
    signal?: AbortSignal,
): Promise<{ deleted: boolean; id: string }> {
    const res = await fetch(`${getApiBase()}/api/v1/ai/chart-analyses/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        signal,
    });
    if (!res.ok) throw new Error(await parseErrorMessage(res));
    return res.json() as Promise<{ deleted: boolean; id: string }>;
}
