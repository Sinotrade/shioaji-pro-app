import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
    AlertTriangle,
    BookmarkCheck,
    BookmarkPlus,
    ChartNoAxesGantt,
    Check,
    Copy,
    Download,
    Image as ImageIcon,
    Loader2,
    Maximize2,
    Minimize2,
    PanelRight,
    RefreshCw,
    Sparkles,
    Star,
    Trash2,
    X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SelectControl, SelectOption } from '@/components/ui/select-control';
import { TerminalDialog } from './terminal-dialog';
import { cn } from '@/lib/utils';
import {
    buildAnalysisExportFilename,
    CHART_AI_EFFORT_OPTIONS,
    CHART_AI_FOCUS_OPTIONS,
    downloadAnalysisMarkdown,
    fetchChartAiProviders,
    fetchChartAnalysisRecords,
    formatAnalysisForCopy,
    formatAnalysisRecordMarkdown,
    formatRecordTimestamp,
    getChartAiFocusLabel,
    requestChartAnalysis,
    resolveModelAndEffort,
    saveChartAnalysisRecord,
    stripInlineMarkdown,
    updateChartAiPrefs,
    updateChartAnalysisRecord,
    useChartAiPrefs,
    type ChartAiConcreteProviderId,
    type ChartAiEffort,
    type ChartAiFibProposal,
    type ChartAiFocus,
    type ChartAiProviderId,
    type ChartAiProviderInfo,
    type ChartAiProvidersResponse,
    type ChartAnalysisRecordSummary,
    type ChartAnalysisResponse,
} from '../lib/chart-ai';
import {
    getCachedChartAiResult,
    setCachedChartAiResult,
    setChartAiRecords,
    upsertChartAiRecord,
    useChartAiRegistry,
    type ChartAiCachedEntry,
    type ChartAiCachedMeta,
    type ChartAiCaptureOptions,
    type ChartAiCaptureResult,
} from '../lib/chart-ai-registry';
import { ChartAiHistory } from './chart-ai-history';
import {
    ChartAiFibCard,
    ChartAiNoteEditor,
    ChartAiSummaryView,
    ChartAiTabsBar,
    type ChartAiTab,
} from './chart-ai-result-view';
import * as styles from './chart-ai-dialog.css';

export type { ChartAiCaptureOptions, ChartAiCachedEntry, ChartAiCaptureResult };

export interface ChartAiWorkspaceProps {
    active: boolean;
    autoRunOnActivate?: boolean;
    triggerSeq?: number;
    expanded?: boolean;
    compact?: boolean;
    contextKey: string;
    symbol: string;
    name?: string;
    interval: string;
    sessionMode: 'all' | 'day';
    hasBars: boolean;
    captureSnapshot: (options: ChartAiCaptureOptions) => ChartAiCaptureResult | null;
    cachedResult: ChartAiCachedEntry | null;
    onResult: (entry: ChartAiCachedEntry) => void;
    hasAiFib?: boolean;
    onApplyFib?: (fib: ChartAiFibProposal) => boolean;
    onClearAiFib?: () => number;
    abortActionRef?: MutableRefObject<(() => void) | null>;
}

export interface ChartAiDialogProps {
    open: boolean;
    onClose: () => void;
    contextKey: string;
    symbol: string;
    name?: string;
    interval: string;
    sessionMode: 'all' | 'day';
    hasBars: boolean;
    captureSnapshot: (options: ChartAiCaptureOptions) => ChartAiCaptureResult | null;
    cachedResult: ChartAiCachedEntry | null;
    onResult: (entry: ChartAiCachedEntry) => void;
    hasAiFib?: boolean;
    onApplyFib?: (fib: ChartAiFibProposal) => boolean;
    onClearAiFib?: () => number;
    defaultExpanded?: boolean;
    onDockToAgent?: () => void;
}

const DEFAULT_MODEL_VALUE = '__default__';

/** 共用 AI K 線判讀工作區（可嵌入彈窗或 AI Agent 工作區面板）。 */
export function ChartAiWorkspace({
    active,
    autoRunOnActivate = false,
    triggerSeq = 0,
    expanded = false,
    compact = false,
    contextKey,
    symbol,
    name,
    interval,
    sessionMode,
    hasBars,
    captureSnapshot,
    cachedResult,
    onResult,
    hasAiFib = false,
    onApplyFib,
    onClearAiFib,
    abortActionRef,
}: ChartAiWorkspaceProps) {
    const { records, recordsTotal, recordsLoaded } = useChartAiRegistry();
    const [activeTab, setActiveTab] = useState<ChartAiTab>('live');
    const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
    const prefs = useChartAiPrefs();
    const [customPrompt, setCustomPrompt] = useState('');
    const [providersResp, setProvidersResp] = useState<ChartAiProvidersResponse | null>(null);
    const [providersError, setProvidersError] = useState<string | null>(null);
    const [loadingProviders, setLoadingProviders] = useState(false);
    const [analyzing, setAnalyzing] = useState(false);
    const [elapsedSec, setElapsedSec] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [failedProvider, setFailedProvider] = useState<ChartAiConcreteProviderId | null>(null);
    const [result, setResult] = useState<ChartAnalysisResponse | null>(() => (
        cachedResult?.key === contextKey ? cachedResult.result : null
    ));
    const [screenshotUrl, setScreenshotUrl] = useState<string | null>(() => (
        cachedResult?.key === contextKey ? cachedResult.screenshot : null
    ));
    const [showScreenshot, setShowScreenshot] = useState(false);
    const [showDetails, setShowDetails] = useState(false);
    const [copied, setCopied] = useState(false);
    const [fibStatus, setFibStatus] = useState<{ kind: 'applied' | 'cleared' | 'warn'; text: string } | null>(null);
    const [savingManual, setSavingManual] = useState(false);
    const [togglingPin, setTogglingPin] = useState(false);
    const [liveNoteDraft, setLiveNoteDraft] = useState('');
    const [liveNoteBaseline, setLiveNoteBaseline] = useState('');
    const [liveNoteSaving, setLiveNoteSaving] = useState(false);
    const [liveNoteSavedNotice, setLiveNoteSavedNotice] = useState(false);
    const [liveRecordError, setLiveRecordError] = useState<string | null>(null);

    const abortRef = useRef<AbortController | null>(null);
    const autoRanKeyRef = useRef<string | null>(null);
    const lastTriggerSeqRef = useRef(0);
    const pendingTriggerRef = useRef(false);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const noteNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const activeRecordIdRef = useRef<string | null>(null);
    const liveMetaRef = useRef<ChartAiCachedMeta | undefined>(
        cachedResult?.key === contextKey ? cachedResult.meta : undefined,
    );
    const captureRef = useRef(captureSnapshot);
    captureRef.current = captureSnapshot;
    const onResultRef = useRef(onResult);
    onResultRef.current = onResult;
    const onApplyFibRef = useRef(onApplyFib);
    onApplyFibRef.current = onApplyFib;
    const cachedResultRef = useRef(cachedResult);
    cachedResultRef.current = cachedResult;
    const contextKeyRef = useRef(contextKey);
    contextKeyRef.current = contextKey;
    const resultRef = useRef(result);
    resultRef.current = result;

    const applyFibProposal = useCallback((fib: ChartAiFibProposal) => {
        const ok = onApplyFibRef.current?.(fib) ?? false;
        setFibStatus(
            ok
                ? { kind: 'applied', text: '已於圖表畫出 AI 費波那契（可拖曳微調或按 Cmd/Ctrl+Z 復原）' }
                : { kind: 'warn', text: '畫圖物件已達上限，請先刪除部分畫線後再套用。' },
        );
    }, []);

    const handleClearAiFib = () => {
        const cleared = onClearAiFib?.() ?? 0;
        if (cleared > 0) {
            setFibStatus({ kind: 'cleared', text: '已清除圖表上的 AI 費波那契。' });
        } else if (hasAiFib) {
            setFibStatus({ kind: 'warn', text: '圖表上的 AI 費波那契已鎖定，請先解鎖再清除。' });
        }
    };

    const updatePrefs = updateChartAiPrefs;

    // Synchronize cached result when symbol/timeframe/session context changes.
    useEffect(() => {
        if (cachedResult?.key === contextKey) {
            setResult(cachedResult.result);
            setScreenshotUrl(cachedResult.screenshot);
            liveMetaRef.current = cachedResult.meta;
        } else {
            setResult(null);
            setScreenshotUrl(null);
            liveMetaRef.current = undefined;
        }
        setShowDetails(false);
        setError(null);
        setFailedProvider(null);
        setLiveRecordError(null);
    }, [cachedResult, contextKey]);

    const liveRecordId = result?.record_id ?? null;
    const liveRecord = useMemo(
        () => (liveRecordId ? records.find((r) => r.id === liveRecordId) ?? null : null),
        [liveRecordId, records],
    );
    const livePinned = liveRecord?.pinned ?? false;

    useEffect(() => {
        if (activeRecordIdRef.current !== liveRecordId) {
            activeRecordIdRef.current = liveRecordId;
            const nextNote = liveRecord?.note ?? '';
            setLiveNoteDraft(nextNote);
            setLiveNoteBaseline(nextNote);
            setLiveNoteSavedNotice(false);
            setLiveRecordError(null);
            return;
        }
        if (liveRecord && liveRecord.note !== liveNoteBaseline) {
            setLiveNoteDraft((prev) => (prev === liveNoteBaseline ? liveRecord.note : prev));
            setLiveNoteBaseline(liveRecord.note);
        }
    }, [liveRecordId, liveRecord, liveNoteBaseline]);

    useEffect(() => {
        setFibStatus(null);
    }, [contextKey]);

    // Abort in-flight request cleanly if caller switches context before completion.
    useEffect(() => () => {
        abortRef.current?.abort();
        setAnalyzing(false);
    }, [contextKey]);

    useEffect(() => {
        if (!analyzing) {
            setElapsedSec(0);
            return;
        }
        const started = Date.now();
        const timer = window.setInterval(() => {
            setElapsedSec(Math.floor((Date.now() - started) / 1000));
        }, 500);
        return () => window.clearInterval(timer);
    }, [analyzing]);

    useEffect(() => () => {
        abortRef.current?.abort();
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        if (noteNoticeTimerRef.current) clearTimeout(noteNoticeTimerRef.current);
    }, []);

    useEffect(() => {
        if (!abortActionRef) return;
        abortActionRef.current = () => {
            abortRef.current?.abort();
            setAnalyzing(false);
        };
        return () => {
            abortActionRef.current = null;
        };
    }, [abortActionRef]);

    const resolvedProviderInfo: ChartAiProviderInfo | null = useMemo(() => {
        if (!providersResp) return null;
        const targetId = prefs.provider === 'auto'
            ? providersResp.default_provider
            : prefs.provider;
        if (!targetId) return null;
        return providersResp.providers.find((p) => p.id === targetId) ?? null;
    }, [prefs.provider, providersResp]);

    const {
        model: currentModel,
        availableEfforts,
        effectiveEffort,
    } = useMemo(() => resolveModelAndEffort(
        resolvedProviderInfo,
        resolvedProviderInfo ? (prefs.modelByProvider[resolvedProviderInfo.id] ?? '') : '',
        prefs.effort,
    ), [resolvedProviderInfo, prefs.modelByProvider, prefs.effort]);

    const runAnalysis = useCallback(async (
        override?: Partial<ChartAiCaptureOptions>,
        providersOverride?: ChartAiProvidersResponse,
        opts?: { applyFibOnSuccess?: boolean },
    ) => {
        if (!hasBars) {
            setError('目前圖表尚無 K 線資料，請等待載入或更新歷史後再分析。');
            return;
        }
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;

        const activeProviders = providersOverride ?? providersResp;
        const targetProvider = override?.provider ?? prefs.provider;
        const concreteProviderId: ChartAiConcreteProviderId | null = targetProvider === 'auto'
            ? (activeProviders?.default_provider ?? null)
            : targetProvider;
        const targetInfo = concreteProviderId
            ? activeProviders?.providers.find((p) => p.id === concreteProviderId) ?? null
            : null;
        const resolved = resolveModelAndEffort(
            targetInfo,
            override?.model ?? (concreteProviderId ? prefs.modelByProvider[concreteProviderId] ?? '' : ''),
            override?.effort ?? prefs.effort,
        );
        const targetModel = resolved.model;
        const targetEffort = resolved.effectiveEffort;
        const targetFocus = override?.focus ?? prefs.focus;
        const targetPrompt = override?.customPrompt ?? customPrompt;
        const targetScreenshot = (override?.includeScreenshot ?? prefs.includeScreenshot)
            && (targetInfo ? targetInfo.supports_vision : true);
        const targetAutoSave = prefs.autoSave;

        const captured = captureRef.current({
            provider: targetProvider,
            model: targetModel,
            effort: targetEffort,
            focus: targetFocus,
            customPrompt: targetPrompt,
            includeScreenshot: targetScreenshot,
        });
        if (!captured || captured.payload.candles.length === 0) {
            setError('目前圖表尚無可分析的 K 線資料。');
            return;
        }

        setActiveTab('live');
        setSelectedRecordId(null);
        setAnalyzing(true);
        setError(null);
        setFailedProvider(null);
        setFibStatus(null);
        setLiveRecordError(null);
        setShowScreenshot(false);
        setShowDetails(false);
        try {
            const response = await requestChartAnalysis(
                { ...captured.payload, save: targetAutoSave },
                controller.signal,
            );
            if (abortRef.current !== controller) return;
            const meta: ChartAiCachedMeta = {
                security_type: captured.payload.security_type,
                exchange: captured.payload.exchange,
                effort: captured.payload.effort,
                focus: captured.payload.focus,
                custom_prompt: captured.payload.custom_prompt,
                quote_close:
                    captured.payload.quote?.close
                    ?? captured.payload.candles[captured.payload.candles.length - 1]?.close
                    ?? null,
                quote_change_rate: captured.payload.quote?.change_rate ?? null,
            };
            liveMetaRef.current = meta;
            const nextEntry: ChartAiCachedEntry = {
                key: contextKey,
                result: response,
                screenshot: captured.screenshotUrl,
                meta,
            };
            setResult(response);
            setScreenshotUrl(captured.screenshotUrl);
            setCachedChartAiResult(nextEntry);
            onResultRef.current(nextEntry);
            if (response.record_id) {
                const savedAt = response.saved_at || response.generated_at;
                const recordSummary: ChartAnalysisRecordSummary = {
                    id: response.record_id,
                    created_at: savedAt,
                    updated_at: savedAt,
                    symbol: captured.payload.symbol,
                    name: captured.payload.name,
                    security_type: captured.payload.security_type,
                    exchange: captured.payload.exchange,
                    interval: captured.payload.interval,
                    session_mode: captured.payload.session_mode,
                    context_key: contextKey,
                    provider: response.provider,
                    provider_label: response.provider_label,
                    model: response.model,
                    effort: captured.payload.effort,
                    focus: captured.payload.focus,
                    bias: response.summary?.bias ?? 'neutral',
                    custom_prompt: captured.payload.custom_prompt,
                    quote_close: meta.quote_close,
                    quote_change_rate: meta.quote_change_rate,
                    summary: response.summary ?? null,
                    fib_retracement: response.fib_retracement ?? null,
                    has_analysis: Boolean(response.analysis.trim()),
                    used_screenshot: response.used_screenshot,
                    has_screenshot: Boolean(captured.screenshotUrl),
                    bar_count: response.bar_count,
                    duration_seconds: response.duration_seconds,
                    generated_at: response.generated_at,
                    warnings: response.warnings,
                    pinned: false,
                    note: '',
                };
                upsertChartAiRecord(recordSummary);
            }
            if (opts?.applyFibOnSuccess) {
                if (response.fib_retracement) {
                    applyFibProposal(response.fib_retracement);
                } else {
                    setFibStatus({
                        kind: 'warn',
                        text: 'AI 本次未回傳明確的費波那契波段起訖點，可調整圖表範圍後再試。',
                    });
                }
            }
        } catch (err) {
            if (abortRef.current !== controller) return;
            if (err instanceof DOMException && err.name === 'AbortError') return;
            if (err instanceof Error && err.name === 'AbortError') return;
            const message = err instanceof Error ? err.message : String(err);
            setError(message);
            setFailedProvider(concreteProviderId);
        } finally {
            if (abortRef.current === controller) {
                setAnalyzing(false);
            }
        }
    }, [applyFibProposal, contextKey, customPrompt, hasBars, prefs, providersResp]);

    const runAnalysisRef = useRef(runAnalysis);
    runAnalysisRef.current = runAnalysis;

    // Fetch local providers when activated (without firing duplicate provider calls on context switches).
    useEffect(() => {
        if (!active) {
            abortRef.current?.abort();
            autoRanKeyRef.current = null;
            return;
        }
        const controller = new AbortController();
        setLoadingProviders(true);
        setProvidersError(null);
        void fetchChartAiProviders(controller.signal)
            .then((data) => {
                if (controller.signal.aborted) return;
                setProvidersResp(data);
                setLoadingProviders(false);
            })
            .catch((err) => {
                if (controller.signal.aborted) return;
                setLoadingProviders(false);
                if (err instanceof Error && err.name === 'AbortError') return;
                setProvidersError(err instanceof Error ? err.message : String(err));
            });
        return () => controller.abort();
    }, [active]);

    // Prefetch persisted analysis records count/summary on activation.
    useEffect(() => {
        if (!active || recordsLoaded) return;
        const controller = new AbortController();
        void fetchChartAnalysisRecords({ limit: 50 }, controller.signal)
            .then((data) => {
                if (controller.signal.aborted) return;
                setChartAiRecords(data.items, data.total);
            })
            .catch(() => {
                // Silent background prefetch failure should not disturb live analysis.
            });
        return () => controller.abort();
    }, [active, recordsLoaded]);

    // Trigger analysis once ready: explicit triggerSeq or uncached modal activation.
    useEffect(() => {
        if (!active) return;
        if (triggerSeq > lastTriggerSeqRef.current) {
            lastTriggerSeqRef.current = triggerSeq;
            pendingTriggerRef.current = true;
        }
        if (!providersResp || loadingProviders) return;

        if (pendingTriggerRef.current) {
            pendingTriggerRef.current = false;
            if (hasBars) {
                autoRanKeyRef.current = contextKey;
                void runAnalysisRef.current(undefined, providersResp);
            }
            return;
        }

        const hasCached = cachedResultRef.current?.key === contextKey;
        if (autoRunOnActivate && hasBars && !hasCached && autoRanKeyRef.current !== contextKey) {
            autoRanKeyRef.current = contextKey;
            void runAnalysisRef.current(undefined, providersResp);
        }
    }, [active, autoRunOnActivate, triggerSeq, contextKey, hasBars, providersResp, loadingProviders]);

    const cancelAnalysis = () => {
        abortRef.current?.abort();
        setAnalyzing(false);
    };

    const handleCopy = async () => {
        if (!result) return;
        const text = formatAnalysisForCopy(result);
        if (!text) return;
        try {
            await navigator.clipboard?.writeText(text);
            setCopied(true);
            if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
            copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
        } catch {
            // Clipboard unavailable in restricted contexts.
        }
    };

    const handleManualSave = async () => {
        if (!result || result.record_id || savingManual) return;
        const targetContextKey = contextKey;
        const targetResult = result;
        const targetScreenshot = screenshotUrl;
        const meta = liveMetaRef.current;
        setSavingManual(true);
        setLiveRecordError(null);
        try {
            const created = await saveChartAnalysisRecord({
                symbol,
                name: name ?? '',
                security_type: meta?.security_type ?? '',
                exchange: meta?.exchange ?? '',
                interval,
                session_mode: sessionMode,
                provider: targetResult.provider,
                provider_label: targetResult.provider_label,
                model: targetResult.model,
                effort: meta?.effort ?? prefs.effort,
                focus: meta?.focus ?? prefs.focus,
                custom_prompt: meta?.custom_prompt ?? '',
                quote_close: meta?.quote_close ?? null,
                quote_change_rate: meta?.quote_change_rate ?? null,
                summary: targetResult.summary ?? null,
                fib_retracement: targetResult.fib_retracement ?? null,
                analysis: targetResult.analysis,
                used_screenshot: targetResult.used_screenshot,
                bar_count: targetResult.bar_count,
                duration_seconds: targetResult.duration_seconds,
                generated_at: targetResult.generated_at,
                usage: targetResult.usage,
                warnings: targetResult.warnings,
                screenshot_data_url: targetScreenshot,
                note: '',
                pinned: false,
            });
            const { analysis: _analysis, usage: _usage, screenshot_data_url: _shot, ...summaryRecord } = created;
            upsertChartAiRecord(summaryRecord);

            const updatedResult: ChartAnalysisResponse = {
                ...targetResult,
                record_id: created.id,
                saved_at: created.created_at,
            };
            const nextEntry: ChartAiCachedEntry = {
                key: targetContextKey,
                result: updatedResult,
                screenshot: targetScreenshot,
                meta,
            };
            const isStillActive = contextKeyRef.current === targetContextKey && resultRef.current === targetResult;
            if (isStillActive) {
                setResult(updatedResult);
                setCachedChartAiResult(nextEntry);
                onResultRef.current(nextEntry);
            } else if (getCachedChartAiResult(targetContextKey)?.result === targetResult) {
                setCachedChartAiResult(nextEntry);
            }
        } catch (err) {
            if (contextKeyRef.current === targetContextKey && resultRef.current === targetResult) {
                setLiveRecordError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            setSavingManual(false);
        }
    };

    const handleToggleLivePin = async () => {
        const targetRecordId = result?.record_id;
        if (!targetRecordId || togglingPin) return;
        setTogglingPin(true);
        setLiveRecordError(null);
        try {
            const updated = await updateChartAnalysisRecord(targetRecordId, {
                pinned: !livePinned,
            });
            upsertChartAiRecord(updated);
        } catch (err) {
            if (resultRef.current?.record_id === targetRecordId) {
                setLiveRecordError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            setTogglingPin(false);
        }
    };

    const handleSaveLiveNote = async () => {
        const targetRecordId = result?.record_id;
        if (!targetRecordId || liveNoteSaving) return;
        setLiveNoteSaving(true);
        setLiveRecordError(null);
        setLiveNoteSavedNotice(false);
        try {
            const updated = await updateChartAnalysisRecord(targetRecordId, {
                note: liveNoteDraft,
            });
            upsertChartAiRecord(updated);
            if (resultRef.current?.record_id === targetRecordId) {
                setLiveNoteDraft(updated.note);
                setLiveNoteBaseline(updated.note);
                setLiveNoteSavedNotice(true);
                if (noteNoticeTimerRef.current) clearTimeout(noteNoticeTimerRef.current);
                noteNoticeTimerRef.current = setTimeout(() => setLiveNoteSavedNotice(false), 2000);
            }
        } catch (err) {
            if (resultRef.current?.record_id === targetRecordId) {
                setLiveRecordError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            setLiveNoteSaving(false);
        }
    };

    const handleExportLive = () => {
        if (!result) return;
        const meta = liveMetaRef.current;
        const markdown = formatAnalysisRecordMarkdown({
            symbol,
            name,
            interval,
            session_mode: sessionMode,
            generated_at: result.generated_at,
            focus: meta?.focus ?? prefs.focus,
            provider_label: result.provider_label,
            model: result.model,
            quote_close: meta?.quote_close ?? null,
            quote_change_rate: meta?.quote_change_rate ?? null,
            custom_prompt: meta?.custom_prompt ?? '',
            summary: result.summary,
            fib_retracement: result.fib_retracement,
            analysis: result.analysis,
            note: result.record_id ? (liveNoteDraft.trim() || liveRecord?.note || '') : '',
            bar_count: result.bar_count,
            duration_seconds: result.duration_seconds,
            used_screenshot: result.used_screenshot,
        });
        const filename = buildAnalysisExportFilename(symbol, interval, result.generated_at);
        downloadAnalysisMarkdown(markdown, filename);
    };

    const handleRecordDeleted = useCallback((deletedId: string) => {
        if (result?.record_id === deletedId) {
            const cleared: ChartAnalysisResponse = {
                ...result,
                record_id: null,
                saved_at: null,
            };
            const nextEntry: ChartAiCachedEntry = {
                key: contextKey,
                result: cleared,
                screenshot: screenshotUrl,
                meta: liveMetaRef.current,
            };
            setResult(cleared);
            setCachedChartAiResult(nextEntry);
            onResultRef.current(nextEntry);
        }
    }, [contextKey, result, screenshotUrl]);

    const handleTabChange = (tab: ChartAiTab) => {
        setActiveTab(tab);
        if (tab === 'history') {
            setSelectedRecordId(null);
        }
    };

    const latestContextRecord = useMemo(
        () => records.find((r) => r.context_key === contextKey) ?? null,
        [records, contextKey],
    );

    const supportsVision = resolvedProviderInfo ? resolvedProviderInfo.supports_vision : true;
    const showEffortSelect = availableEfforts.length > 0 || (!providersResp && prefs.provider === 'auto');
    const effortOptions = availableEfforts.length > 0
        ? CHART_AI_EFFORT_OPTIONS.filter((opt) => availableEfforts.includes(opt.id))
        : CHART_AI_EFFORT_OPTIONS;
    const availableAlternatives = (providersResp?.providers ?? []).filter(
        (p) => p.available && p.id !== failedProvider,
    );

    const activeEngineLabel = resolvedProviderInfo?.label
        ?? (prefs.provider === 'auto' ? '自動選擇' : prefs.provider);
    const selectCls = compact ? styles.panelSelectTrigger : styles.selectTrigger;

    return (
        <>
            <ChartAiTabsBar
                activeTab={activeTab}
                onTabChange={handleTabChange}
                recordsTotal={recordsTotal}
            />

            {activeTab === 'history' ? (
                <ChartAiHistory
                    active={active && activeTab === 'history'}
                    compact={compact}
                    expanded={expanded}
                    currentSymbol={symbol}
                    currentContextKey={contextKey}
                    selectedRecordId={selectedRecordId}
                    onSelectRecordId={setSelectedRecordId}
                    onApplyFib={onApplyFib}
                    hasAiFib={hasAiFib}
                    onClearAiFib={onClearAiFib}
                    onRecordDeleted={handleRecordDeleted}
                />
            ) : (
                <>
                    <div className={styles.controls}>
                <div className={styles.controlRow}>
                    <label className={styles.controlField}>
                        <span>引擎</span>
                        <SelectControl
                            aria-label="AI 引擎"
                            className={selectCls}
                            value={prefs.provider}
                            onValueChange={(value) => {
                                const nextProvider = value as ChartAiProviderId;
                                updatePrefs((prev) => ({ ...prev, provider: nextProvider }));
                            }}
                        >
                            <SelectOption value="auto">
                                {providersResp?.default_provider
                                    ? `自動（${providersResp.providers.find((p) => p.id === providersResp.default_provider)?.label ?? providersResp.default_provider}）`
                                    : '自動選擇'}
                            </SelectOption>
                            {(providersResp?.providers ?? [
                                { id: 'agy', label: 'AGY (Antigravity CLI)', available: true },
                                { id: 'gemini_api', label: 'Gemini API', available: false },
                            ]).map((p) => (
                                <SelectOption key={p.id} value={p.id}>
                                    {p.available ? p.label : `${p.label}（未就緒）`}
                                </SelectOption>
                            ))}
                        </SelectControl>
                    </label>

                    <label className={styles.controlField}>
                        <span>模型</span>
                        <SelectControl
                            aria-label="AI 模型"
                            className={selectCls}
                            value={currentModel || DEFAULT_MODEL_VALUE}
                            disabled={!resolvedProviderInfo}
                            onValueChange={(value) => {
                                if (!resolvedProviderInfo) return;
                                const modelValue = value === DEFAULT_MODEL_VALUE ? '' : value;
                                updatePrefs((prev) => ({
                                    ...prev,
                                    modelByProvider: {
                                        ...prev.modelByProvider,
                                        [resolvedProviderInfo.id]: modelValue,
                                    },
                                }));
                            }}
                        >
                            <SelectOption value={DEFAULT_MODEL_VALUE}>
                                {resolvedProviderInfo?.default_model
                                    ? `預設（${resolvedProviderInfo.default_model}）`
                                    : '預設模型'}
                            </SelectOption>
                            {(resolvedProviderInfo?.models ?? []).map((m) => (
                                <SelectOption key={m.id} value={m.id}>
                                    {m.label}
                                </SelectOption>
                            ))}
                        </SelectControl>
                    </label>

                    {showEffortSelect && (
                        <label className={styles.controlField}>
                            <span>推理</span>
                            <SelectControl
                                aria-label="推理強度"
                                className={selectCls}
                                value={effectiveEffort}
                                onValueChange={(value) => {
                                    updatePrefs((prev) => ({
                                        ...prev,
                                        effort: value as ChartAiEffort,
                                    }));
                                }}
                            >
                                {effortOptions.map((opt) => (
                                    <SelectOption key={opt.id} value={opt.id}>
                                        {opt.label}
                                    </SelectOption>
                                ))}
                            </SelectControl>
                        </label>
                    )}

                    <label
                        className={styles.checkboxLabel}
                        data-disabled={!supportsVision ? 'true' : undefined}
                        title={supportsVision ? '將目前圖表畫面與 K 線數值一併送交分析' : '目前選用引擎不支援視覺讀圖'}
                    >
                        <Checkbox
                            aria-label="附帶圖表截圖"
                            checked={supportsVision && prefs.includeScreenshot}
                            disabled={!supportsVision}
                            onCheckedChange={(checked) => {
                                updatePrefs((prev) => ({
                                    ...prev,
                                    includeScreenshot: checked === true,
                                }));
                            }}
                        />
                        <span>附帶圖表截圖</span>
                    </label>

                    <label
                        className={styles.checkboxLabel}
                        title="分析完成後自動寫入本機 SQLite 分析記錄"
                    >
                        <Checkbox
                            aria-label="自動記錄"
                            checked={prefs.autoSave}
                            onCheckedChange={(checked) => {
                                updatePrefs((prev) => ({
                                    ...prev,
                                    autoSave: checked === true,
                                }));
                            }}
                        />
                        <span>自動記錄</span>
                    </label>
                </div>

                <div className={styles.controlRow}>
                    <div className={styles.focusGroup} role="group" aria-label="分析視角">
                        {CHART_AI_FOCUS_OPTIONS.map((opt) => (
                            <Button
                                key={opt.id}
                                size="compact"
                                variant="outline"
                                aria-pressed={prefs.focus === opt.id}
                                className={styles.focusBtn[prefs.focus === opt.id ? 'active' : 'normal']}
                                onClick={() => {
                                    updatePrefs((prev) => ({ ...prev, focus: opt.id }));
                                }}
                            >
                                {opt.label}
                            </Button>
                        ))}
                    </div>
                    {onApplyFib && (
                        <div className={styles.fibToolGroup}>
                            <Button
                                size="compact"
                                variant="outline"
                                className={styles.fibActionBtn}
                                disabled={!hasBars || analyzing}
                                title="請 AI 辨識目前畫面波段並自動畫出費波那契回撤"
                                onClick={() => {
                                    void runAnalysis(
                                        {
                                            focus: 'structure',
                                            customPrompt:
                                                customPrompt.trim()
                                                || '請針對目前畫面最具代表性的波段，標示費波那契回撤起訖點。',
                                        },
                                        undefined,
                                        { applyFibOnSuccess: true },
                                    );
                                }}
                            >
                                <ChartNoAxesGantt size={12} aria-hidden />
                                AI 畫費波那契
                            </Button>
                            {hasAiFib && onClearAiFib && (
                                <Button
                                    size="compact"
                                    variant="ghost"
                                    disabled={analyzing}
                                    title="清除圖表上未鎖定的 AI 費波那契"
                                    onClick={handleClearAiFib}
                                >
                                    <Trash2 size={12} aria-hidden />
                                    清除 AI 費波那契
                                </Button>
                            )}
                        </div>
                    )}
                </div>

                <div className={styles.promptRow}>
                    <Input
                        aria-label="補充分析問題"
                        className={styles.promptInput}
                        value={customPrompt}
                        maxLength={500}
                        placeholder="補充問題（選填，例如：這波突破有效嗎？支撐與停損怎麼看？）"
                        onChange={(e) => setCustomPrompt(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing && hasBars) {
                                e.preventDefault();
                                void runAnalysis();
                            }
                        }}
                    />
                    {analyzing ? (
                        <Button size="sm" variant="outline" onClick={cancelAnalysis}>
                            取消
                        </Button>
                    ) : (
                        <Button
                            size="sm"
                            variant="default"
                            disabled={!hasBars}
                            onClick={() => void runAnalysis()}
                        >
                            <RefreshCw size={13} />
                            {result ? '重新分析' : '開始分析'}
                        </Button>
                    )}
                </div>

                {resolvedProviderInfo && !resolvedProviderInfo.available && resolvedProviderInfo.reason && (
                    <div className={styles.providerHint}>{resolvedProviderInfo.reason}</div>
                )}
                {providersError && (
                    <div className={styles.providerHint}>無法讀取本機引擎清單：{providersError}</div>
                )}
            </div>

            <div className={cn(styles.body, compact && styles.panelBody, expanded && styles.expandedBody)}>
                {(loadingProviders || analyzing) && (
                    <div className={styles.statusBar} role="status">
                        <span className={styles.statusLeft}>
                            <Loader2 size={14} className={`${styles.spinner} animate-spin`} aria-hidden />
                            {loadingProviders && !analyzing
                                ? '正在檢查本機 AI 引擎…'
                                : `正在以 ${activeEngineLabel} 分析 ${symbol}（${elapsedSec}s）…`}
                        </span>
                        {analyzing && (
                            <Button size="compact" variant="ghost" onClick={cancelAnalysis}>
                                停止
                            </Button>
                        )}
                    </div>
                )}

                {error && (
                    <div className={styles.errorBox} role="alert">
                        <div className={styles.statusLeft}>
                            <AlertTriangle size={14} aria-hidden />
                            <span>{error}</span>
                        </div>
                        {availableAlternatives.length > 0 && (
                            <div className={styles.errorActions}>
                                {availableAlternatives.map((alt) => (
                                    <Button
                                        key={alt.id}
                                        size="compact"
                                        variant="outline"
                                        onClick={() => {
                                            updatePrefs((prev) => ({ ...prev, provider: alt.id }));
                                            void runAnalysis({ provider: alt.id });
                                        }}
                                    >
                                        改用 {alt.label} 重試
                                    </Button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {fibStatus && (
                    <div className={styles.fibStatus[fibStatus.kind]} role="status">
                        {fibStatus.text}
                    </div>
                )}

                {result && (
                    <>
                        <div className={styles.metaRow}>
                            <div className={styles.metaItems}>
                                {result.generated_at && (
                                    <span>{formatRecordTimestamp(result.generated_at)}</span>
                                )}
                                <span>{result.provider_label}</span>
                                {result.model && <span>模型 {result.model}</span>}
                                <span>{result.bar_count} 根 K 棒</span>
                                <span>{result.used_screenshot ? '含截圖判讀' : '純數值分析'}</span>
                                <span>{result.duration_seconds}s</span>
                            </div>
                            <div className={styles.metaActions}>
                                {screenshotUrl && (
                                    <Button
                                        size="compact"
                                        variant="outline"
                                        onClick={() => setShowScreenshot((prev) => !prev)}
                                    >
                                        <ImageIcon size={12} />
                                        {showScreenshot ? '隱藏截圖' : '檢視截圖'}
                                    </Button>
                                )}
                                {result.record_id ? (
                                    <>
                                        <span className={styles.savedBadge} data-testid="chart-ai-saved-badge">
                                            <BookmarkCheck size={11} aria-hidden />
                                            已記錄
                                        </span>
                                        <Button
                                            size="compact"
                                            variant="outline"
                                            className={livePinned ? styles.starBtnActive : undefined}
                                            aria-pressed={livePinned}
                                            aria-label={livePinned ? '取消星標' : '加入星標'}
                                            title={livePinned ? '取消星標' : '加入星標（永久保留）'}
                                            disabled={togglingPin}
                                            onClick={() => void handleToggleLivePin()}
                                        >
                                            <Star size={12} fill={livePinned ? 'currentColor' : 'none'} aria-hidden />
                                            {livePinned ? '已星標' : '星標'}
                                        </Button>
                                    </>
                                ) : (
                                    <Button
                                        size="compact"
                                        variant="outline"
                                        disabled={savingManual}
                                        onClick={() => void handleManualSave()}
                                    >
                                        <BookmarkPlus size={12} aria-hidden />
                                        {savingManual ? '儲存中…' : '儲存記錄'}
                                    </Button>
                                )}
                                <Button size="compact" variant="outline" onClick={handleExportLive}>
                                    <Download size={12} aria-hidden />
                                    匯出 .md
                                </Button>
                                <Button size="compact" variant="outline" onClick={() => void handleCopy()}>
                                    {copied ? <Check size={12} /> : <Copy size={12} />}
                                    {copied ? '已複製' : '複製報告'}
                                </Button>
                            </div>
                        </div>

                        {liveRecordError && (
                            <div className={styles.errorBox} role="alert">
                                <div className={styles.statusLeft}>
                                    <AlertTriangle size={14} aria-hidden />
                                    <span>{liveRecordError}</span>
                                </div>
                            </div>
                        )}

                        {result.warnings.length > 0 && (
                            <div className={styles.warningBox}>
                                {result.warnings.join('；')}
                            </div>
                        )}

                        {showScreenshot && screenshotUrl && (
                            <div className={styles.screenshotWrap}>
                                <img
                                    src={screenshotUrl}
                                    alt={`${symbol} 送交分析的圖表截圖`}
                                    className={styles.screenshotImg}
                                />
                            </div>
                        )}

                        <ChartAiSummaryView
                            summary={result.summary}
                            analysis={result.analysis}
                            showDetails={showDetails}
                            onToggleDetails={() => setShowDetails((prev) => !prev)}
                        />

                        {result.fib_retracement && (
                            <ChartAiFibCard
                                fib={result.fib_retracement}
                                hasAiFib={hasAiFib}
                                onApplyClick={onApplyFib ? applyFibProposal : undefined}
                                onClearClick={onClearAiFib ? handleClearAiFib : undefined}
                            />
                        )}

                        {result.record_id && (
                            <ChartAiNoteEditor
                                draft={liveNoteDraft}
                                baseline={liveNoteBaseline}
                                saving={liveNoteSaving}
                                savedNotice={liveNoteSavedNotice}
                                error={null}
                                onChange={setLiveNoteDraft}
                                onSave={() => void handleSaveLiveNote()}
                            />
                        )}
                    </>
                )}

                {!analyzing && !loadingProviders && !error && !result && (
                    <div className={styles.emptyWrap}>
                        <div className={styles.emptyText}>
                            {hasBars
                                ? '請選擇分析引擎或視角，按「開始分析」取得技術分析報告。'
                                : '目前圖表尚無 K 線資料，待歷史資料載入後即可一鍵分析。'}
                        </div>
                        {latestContextRecord && (() => {
                            const tone: 'bull' | 'bear' | 'neutral' =
                                latestContextRecord.bias === 'bullish'
                                    ? 'bull'
                                    : latestContextRecord.bias === 'bearish'
                                        ? 'bear'
                                        : 'neutral';
                            const previewText = stripInlineMarkdown(latestContextRecord.summary?.direction || '')
                                || (latestContextRecord.has_analysis ? '含詳細文字分析' : '點擊檢視歷史分析');
                            return (
                                <div className={styles.lastRecordCard} data-testid="chart-ai-last-record">
                                    <div className={styles.lastRecordHeader}>
                                        <span className={styles.lastRecordTitle}>
                                            <span>上次記錄</span>
                                            <span className={styles.contextBadge}>
                                                {getChartAiFocusLabel(latestContextRecord.focus)}
                                            </span>
                                        </span>
                                        <span className={styles.historyTime}>
                                            {formatRecordTimestamp(latestContextRecord.created_at)}
                                        </span>
                                    </div>
                                    <div className={styles.lastRecordSummary}>
                                        <span className={styles.briefDot[tone]} aria-hidden />
                                        <span className={styles.lastRecordSummaryText}>{previewText}</span>
                                    </div>
                                    <div>
                                        <Button
                                            size="compact"
                                            variant="outline"
                                            onClick={() => {
                                                setSelectedRecordId(latestContextRecord.id);
                                                setActiveTab('history');
                                            }}
                                        >
                                            檢視該筆記錄
                                        </Button>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                )}
            </div>
                </>
            )}
        </>
    );
}

/** 可放大／固定到 AI Agent 的 K 線 AI 分析彈窗。 */
export function ChartAiDialog({
    open,
    onClose,
    contextKey,
    symbol,
    name,
    interval,
    sessionMode,
    hasBars,
    captureSnapshot,
    cachedResult,
    onResult,
    hasAiFib,
    onApplyFib,
    onClearAiFib,
    defaultExpanded = false,
    onDockToAgent,
}: ChartAiDialogProps) {
    const [expanded, setExpanded] = useState(defaultExpanded);
    const abortWorkspaceRef = useRef<(() => void) | null>(null);

    useEffect(() => {
        if (open) setExpanded(defaultExpanded);
    }, [open, defaultExpanded]);

    const handleClose = () => {
        abortWorkspaceRef.current?.();
        onClose();
    };

    const handleDock = () => {
        abortWorkspaceRef.current?.();
        onDockToAgent?.();
    };

    return (
        <TerminalDialog
            open={open}
            onClose={handleClose}
            title={`AI K 線分析 ${symbol}`}
            className={cn(styles.dialog, expanded && styles.dialogExpanded)}
        >
            <div className={styles.header}>
                <div className={styles.titleGroup}>
                    <Sparkles size={16} className={styles.titleIcon} aria-hidden />
                    <span className={styles.titleText}>
                        AI K 線分析 · {symbol}{name ? ` ${name}` : ''}
                    </span>
                    <span className={styles.contextBadge}>
                        {interval} · {sessionMode === 'day' ? '僅日盤' : '全盤'}
                    </span>
                </div>
                <div className={styles.headerActions}>
                    {onDockToAgent && (
                        <Button
                            size="compact"
                            variant="outline"
                            className={styles.headerActionBtn}
                            onClick={handleDock}
                            title="固定到工作區 AI Agent 面板（可拖拉縮放並排看盤）"
                        >
                            <PanelRight size={13} />
                            固定到 AI Agent
                        </Button>
                    )}
                    <Button
                        size="compact"
                        variant="outline"
                        className={styles.headerActionBtn}
                        aria-pressed={expanded}
                        aria-label={expanded ? '還原視窗大小' : '放大視窗'}
                        title={expanded ? '還原視窗大小' : '放大視窗檢視'}
                        onClick={() => setExpanded((prev) => !prev)}
                    >
                        {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                        {expanded ? '還原' : '放大'}
                    </Button>
                    <Button
                        size="compact-icon"
                        variant="ghost"
                        className={styles.closeBtn}
                        onClick={handleClose}
                        aria-label="關閉 AI K 線分析"
                    >
                        <X size={15} />
                    </Button>
                </div>
            </div>

            <ChartAiWorkspace
                active={open}
                autoRunOnActivate={false}
                expanded={expanded}
                contextKey={contextKey}
                symbol={symbol}
                name={name}
                interval={interval}
                sessionMode={sessionMode}
                hasBars={hasBars}
                captureSnapshot={captureSnapshot}
                cachedResult={cachedResult}
                onResult={onResult}
                hasAiFib={hasAiFib}
                onApplyFib={onApplyFib}
                onClearAiFib={onClearAiFib}
                abortActionRef={abortWorkspaceRef}
            />

            <div className={styles.footer}>
                <span>僅供本機技術結構參考，不構成投資建議或自動下單依據。</span>
                <span>按 Esc 關閉</span>
            </div>
        </TerminalDialog>
    );
}
