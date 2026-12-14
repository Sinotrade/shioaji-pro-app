// src/lib/chart-ai-registry.ts — K 線圖 AI 分析來源註冊表與共享結果快取

import { useSyncExternalStore } from 'react';
import type {
    ChartAiEffort,
    ChartAiFibProposal,
    ChartAiFocus,
    ChartAiProviderId,
    ChartAnalysisRecordSummary,
    ChartAnalysisRequest,
    ChartAnalysisResponse,
} from './chart-ai';

export const OPEN_ASSISTANT_PANEL_EVENT = 'fubon:open-assistant-panel';

export interface ChartAiCaptureOptions {
    provider: ChartAiProviderId;
    model: string;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    customPrompt: string;
    includeScreenshot: boolean;
}

export interface ChartAiCaptureResult {
    payload: ChartAnalysisRequest;
    screenshotUrl: string | null;
}

export interface ChartAiCachedMeta {
    security_type: string;
    exchange: string;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    custom_prompt: string;
    quote_close: number | null;
    quote_change_rate: number | null;
}

export interface ChartAiCachedEntry {
    key: string;
    result: ChartAnalysisResponse;
    screenshot: string | null;
    meta?: ChartAiCachedMeta;
}

export interface ChartAiSourceMeta {
    id: string;
    contextKey: string;
    symbol: string;
    name?: string;
    interval: string;
    sessionMode: 'all' | 'day';
    hasBars: boolean;
    hasAiFib?: boolean;
}

export interface ChartAiSource extends ChartAiSourceMeta {
    captureSnapshot: (options: ChartAiCaptureOptions) => ChartAiCaptureResult | null;
    applyFib?: (fib: ChartAiFibProposal) => boolean;
    clearAiFib?: () => number;
}

export interface ChartAiTrigger {
    seq: number;
    sourceId: string;
}

export interface ChartAiRegistrySnapshot {
    sources: ChartAiSource[];
    activeSourceId: string | null;
    trigger: ChartAiTrigger | null;
    cachedByKey: ReadonlyMap<string, ChartAiCachedEntry>;
    records: ChartAnalysisRecordSummary[];
    recordsTotal: number;
    recordsLoaded: boolean;
}

interface SourceRecord {
    token: symbol;
    meta: ChartAiSourceMeta;
    captureSnapshot: (options: ChartAiCaptureOptions) => ChartAiCaptureResult | null;
    applyFib?: (fib: ChartAiFibProposal) => boolean;
    clearAiFib?: () => number;
    sourceObj: ChartAiSource;
}

const MAX_CACHED_RESULTS = 20;

const sourceMap = new Map<string, SourceRecord>();
const cachedMap = new Map<string, ChartAiCachedEntry>();
const listeners = new Set<() => void>();

let activeSourceId: string | null = null;
let trigger: ChartAiTrigger | null = null;
let triggerSeq = 0;
let agentMountCount = 0;
let records: ChartAnalysisRecordSummary[] = [];
let recordsTotal = 0;
let recordsLoaded = false;

function makeSnapshot(): ChartAiRegistrySnapshot {
    return {
        sources: Array.from(sourceMap.values(), (rec) => rec.sourceObj),
        activeSourceId,
        trigger,
        cachedByKey: new Map(cachedMap),
        records,
        recordsTotal,
        recordsLoaded,
    };
}

let snapshot: ChartAiRegistrySnapshot = makeSnapshot();

function notify() {
    snapshot = makeSnapshot();
    listeners.forEach((listener) => listener());
}

function sameMeta(a: ChartAiSourceMeta, b: ChartAiSourceMeta): boolean {
    return (
        a.id === b.id &&
        a.contextKey === b.contextKey &&
        a.symbol === b.symbol &&
        a.name === b.name &&
        a.interval === b.interval &&
        a.sessionMode === b.sessionMode &&
        a.hasBars === b.hasBars &&
        Boolean(a.hasAiFib) === Boolean(b.hasAiFib)
    );
}

/** 要求 App 開啟或聚焦「AI Agent」面板。 */
export function openAssistantPanel(): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(OPEN_ASSISTANT_PANEL_EVENT));
}

/** 註冊／更新已掛載的 K 線圖來源；僅中繼資料變動時通知訂閱者以避免無謂重繪。 */
export function registerChartAiSource(source: ChartAiSource): () => void {
    const token = Symbol(source.id);
    const meta: ChartAiSourceMeta = {
        id: source.id,
        contextKey: source.contextKey,
        symbol: source.symbol,
        ...(source.name ? { name: source.name } : {}),
        interval: source.interval,
        sessionMode: source.sessionMode,
        hasBars: source.hasBars,
        ...(source.hasAiFib !== undefined ? { hasAiFib: source.hasAiFib } : {}),
    };

    const existing = sourceMap.get(source.id);
    if (existing) {
        const capabilitiesChanged =
            Boolean(existing.sourceObj.applyFib) !== Boolean(source.applyFib) ||
            Boolean(existing.sourceObj.clearAiFib) !== Boolean(source.clearAiFib);
        existing.token = token;
        existing.captureSnapshot = source.captureSnapshot;
        existing.applyFib = source.applyFib;
        existing.clearAiFib = source.clearAiFib;
        if (sameMeta(existing.meta, meta) && !capabilitiesChanged) {
            return () => {
                const cur = sourceMap.get(source.id);
                if (!cur || cur.token !== token) return;
                sourceMap.delete(source.id);
                if (activeSourceId === source.id) {
                    activeSourceId = sourceMap.keys().next().value ?? null;
                }
                notify();
            };
        }
        existing.meta = meta;
        existing.sourceObj = {
            ...meta,
            captureSnapshot: (options) => existing.captureSnapshot(options),
            ...(source.applyFib ? { applyFib: (fib) => existing.applyFib?.(fib) ?? false } : {}),
            ...(source.clearAiFib ? { clearAiFib: () => existing.clearAiFib?.() ?? 0 } : {}),
        };
    } else {
        const record: SourceRecord = {
            token,
            meta,
            captureSnapshot: source.captureSnapshot,
            applyFib: source.applyFib,
            clearAiFib: source.clearAiFib,
            sourceObj: {
                ...meta,
                captureSnapshot: (options) => record.captureSnapshot(options),
                ...(source.applyFib ? { applyFib: (fib) => record.applyFib?.(fib) ?? false } : {}),
                ...(source.clearAiFib ? { clearAiFib: () => record.clearAiFib?.() ?? 0 } : {}),
            },
        };
        sourceMap.set(source.id, record);
    }

    notify();

    return () => {
        const cur = sourceMap.get(source.id);
        if (!cur || cur.token !== token) return;
        sourceMap.delete(source.id);
        if (activeSourceId === source.id) {
            activeSourceId = sourceMap.keys().next().value ?? null;
        }
        notify();
    };
}

/** 指定目前 AI Agent 面板選用的 K 線來源 ID。 */
export function setActiveChartAiSource(sourceId: string | null): void {
    if (activeSourceId === sourceId) return;
    activeSourceId = sourceId;
    notify();
}

/** 由 K 線工具列觸發：切換對象並在 AI Agent 面板內立即執行分析。 */
export function triggerChartAiAnalysis(sourceId: string): void {
    activeSourceId = sourceId;
    triggerSeq += 1;
    trigger = { seq: triggerSeq, sourceId };
    notify();
}

/** 追蹤 AI Agent 面板目前是否開啟（計數器支援多處或 StrictMode 掛載）。 */
export function markChartAiAgentMounted(): () => void {
    agentMountCount += 1;
    let active = true;
    return () => {
        if (!active) return;
        active = false;
        agentMountCount = Math.max(0, agentMountCount - 1);
    };
}

export function isChartAiAgentOpen(): boolean {
    return agentMountCount > 0;
}

export function getCachedChartAiResult(key: string): ChartAiCachedEntry | null {
    return cachedMap.get(key) ?? null;
}

export function setCachedChartAiResult(entry: ChartAiCachedEntry): void {
    if (cachedMap.has(entry.key)) {
        cachedMap.delete(entry.key);
    }
    cachedMap.set(entry.key, entry);
    while (cachedMap.size > MAX_CACHED_RESULTS) {
        const oldestKey = cachedMap.keys().next().value;
        if (oldestKey === undefined) break;
        cachedMap.delete(oldestKey);
    }
    notify();
}

export function setChartAiRecords(items: ChartAnalysisRecordSummary[], total: number): void {
    records = [...items];
    recordsTotal = Math.max(0, total);
    recordsLoaded = true;
    notify();
}

export function upsertChartAiRecord(item: ChartAnalysisRecordSummary): void {
    const idx = records.findIndex((r) => r.id === item.id);
    if (idx >= 0) {
        records = records.map((r, i) => (i === idx ? item : r));
    } else {
        records = [item, ...records];
        recordsTotal = Math.max(records.length, recordsTotal + 1);
    }
    notify();
}

export function patchChartAiRecord(
    id: string,
    patch: Partial<Pick<ChartAnalysisRecordSummary, 'note' | 'pinned' | 'updated_at'>>,
): void {
    let changed = false;
    records = records.map((r) => {
        if (r.id !== id) return r;
        changed = true;
        return { ...r, ...patch };
    });
    if (changed) notify();
}

export function removeChartAiRecord(id: string): void {
    const existed = records.some((r) => r.id === id);
    if (existed) {
        records = records.filter((r) => r.id !== id);
        recordsTotal = Math.max(records.length, recordsTotal - 1);
    } else if (recordsTotal > 0) {
        recordsTotal = Math.max(0, recordsTotal - 1);
    }
    for (const [key, entry] of cachedMap.entries()) {
        if (entry.result.record_id === id) {
            cachedMap.set(key, {
                ...entry,
                result: { ...entry.result, record_id: null, saved_at: null },
            });
        }
    }
    notify();
}

function subscribeRegistry(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getRegistrySnapshot(): ChartAiRegistrySnapshot {
    return snapshot;
}

export function useChartAiRegistry(): ChartAiRegistrySnapshot {
    return useSyncExternalStore(
        subscribeRegistry,
        getRegistrySnapshot,
        getRegistrySnapshot,
    );
}

/** 僅供單元測試重置模組狀態。 */
export function resetChartAiRegistryForTest(): void {
    sourceMap.clear();
    cachedMap.clear();
    activeSourceId = null;
    trigger = null;
    triggerSeq = 0;
    agentMountCount = 0;
    records = [];
    recordsTotal = 0;
    recordsLoaded = false;
    notify();
}
