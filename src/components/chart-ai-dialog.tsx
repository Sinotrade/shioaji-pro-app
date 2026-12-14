import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
    AlertTriangle,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    Image as ImageIcon,
    Loader2,
    RefreshCw,
    Sparkles,
    X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SelectControl, SelectOption } from '@/components/ui/select-control';
import { TerminalDialog } from './terminal-dialog';
import {
    CHART_AI_EFFORT_OPTIONS,
    CHART_AI_FOCUS_OPTIONS,
    fetchChartAiProviders,
    formatAnalysisForCopy,
    loadChartAiPrefs,
    requestChartAnalysis,
    resolveModelAndEffort,
    saveChartAiPrefs,
    type ChartAiConcreteProviderId,
    type ChartAiEffort,
    type ChartAiFocus,
    type ChartAiPrefs,
    type ChartAiProviderId,
    type ChartAiProviderInfo,
    type ChartAiProvidersResponse,
    type ChartAnalysisRequest,
    type ChartAnalysisResponse,
} from '../lib/chart-ai';
import * as styles from './chart-ai-dialog.css';

export interface ChartAiCaptureOptions {
    provider: ChartAiProviderId;
    model: string;
    effort: ChartAiEffort;
    focus: ChartAiFocus;
    customPrompt: string;
    includeScreenshot: boolean;
}

export interface ChartAiCachedEntry {
    key: string;
    result: ChartAnalysisResponse;
    screenshot: string | null;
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
    captureSnapshot: (options: ChartAiCaptureOptions) => {
        payload: ChartAnalysisRequest;
        screenshotUrl: string | null;
    } | null;
    cachedResult: ChartAiCachedEntry | null;
    onResult: (entry: ChartAiCachedEntry) => void;
}

const DEFAULT_MODEL_VALUE = '__default__';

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
}: ChartAiDialogProps) {
    const [prefs, setPrefs] = useState<ChartAiPrefs>(loadChartAiPrefs);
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

    const abortRef = useRef<AbortController | null>(null);
    const autoRanKeyRef = useRef<string | null>(null);
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const captureRef = useRef(captureSnapshot);
    captureRef.current = captureSnapshot;
    const onResultRef = useRef(onResult);
    onResultRef.current = onResult;
    const cachedResultRef = useRef(cachedResult);
    cachedResultRef.current = cachedResult;

    const updatePrefs = useCallback((updater: (prev: ChartAiPrefs) => ChartAiPrefs) => {
        setPrefs((prev) => {
            const next = updater(prev);
            saveChartAiPrefs(next);
            return next;
        });
    }, []);

    // Keep cached result synced when symbol/timeframe/session context changes.
    useEffect(() => {
        if (cachedResult?.key === contextKey) {
            setResult(cachedResult.result);
            setScreenshotUrl(cachedResult.screenshot);
        } else {
            setResult(null);
            setScreenshotUrl(null);
        }
        setShowDetails(false);
        setError(null);
        setFailedProvider(null);
    }, [cachedResult, contextKey]);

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
    }, []);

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

        setAnalyzing(true);
        setError(null);
        setFailedProvider(null);
        setShowScreenshot(false);
        setShowDetails(false);
        try {
            const response = await requestChartAnalysis(captured.payload, controller.signal);
            if (abortRef.current !== controller) return;
            setResult(response);
            setScreenshotUrl(captured.screenshotUrl);
            onResultRef.current({
                key: contextKey,
                result: response,
                screenshot: captured.screenshotUrl,
            });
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
    }, [contextKey, customPrompt, hasBars, prefs, providersResp]);

    const runAnalysisRef = useRef(runAnalysis);
    runAnalysisRef.current = runAnalysis;

    // Fetch available AI providers whenever dialog opens; auto-run once per context if uncached.
    useEffect(() => {
        if (!open) {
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
                const hasCached = cachedResultRef.current?.key === contextKey;
                if (hasBars && !hasCached && autoRanKeyRef.current !== contextKey) {
                    autoRanKeyRef.current = contextKey;
                    void runAnalysisRef.current(undefined, data);
                }
            })
            .catch((err) => {
                if (controller.signal.aborted) return;
                setLoadingProviders(false);
                if (err instanceof Error && err.name === 'AbortError') return;
                setProvidersError(err instanceof Error ? err.message : String(err));
            });
        return () => controller.abort();
    }, [open, contextKey, hasBars]);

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

    return (
        <TerminalDialog
            open={open}
            onClose={() => {
                abortRef.current?.abort();
                onClose();
            }}
            title={`AI K 線分析 ${symbol}`}
            className={styles.dialog}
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
                <Button
                    size="compact-icon"
                    variant="ghost"
                    className={styles.closeBtn}
                    onClick={() => {
                        abortRef.current?.abort();
                        onClose();
                    }}
                    aria-label="關閉 AI K 線分析"
                >
                    <X size={15} />
                </Button>
            </div>

            <div className={styles.controls}>
                <div className={styles.controlRow}>
                    <label className={styles.controlField}>
                        <span>引擎</span>
                        <SelectControl
                            aria-label="AI 引擎"
                            className={styles.selectTrigger}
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
                                { id: 'gemini_cli', label: 'Gemini CLI', available: false },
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
                            className={styles.selectTrigger}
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
                                className={styles.selectTrigger}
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
                                    if (hasBars) {
                                        autoRanKeyRef.current = contextKey;
                                        void runAnalysis({ focus: opt.id });
                                    }
                                }}
                            >
                                {opt.label}
                            </Button>
                        ))}
                    </div>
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

            <div className={styles.body}>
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

                {result && (
                    <>
                        <div className={styles.metaRow}>
                            <div className={styles.metaItems}>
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
                                <Button size="compact" variant="outline" onClick={() => void handleCopy()}>
                                    {copied ? <Check size={12} /> : <Copy size={12} />}
                                    {copied ? '已複製' : '複製報告'}
                                </Button>
                            </div>
                        </div>

                        {result.warnings.length > 0 && (
                            <div className={styles.warningBox}>
                                {result.warnings.join('；')}
                            </div>
                        )}

                        {showScreenshot && screenshotUrl && (
                            <div className={styles.screenshotWrap}>
                                <img
                                    src={screenshotUrl}
                                    alt={`${symbol} ${interval} 送交分析的圖表截圖`}
                                    className={styles.screenshotImg}
                                />
                            </div>
                        )}

                        {result.summary ? (
                            <>
                                {(() => {
                                    const s = result.summary;
                                    const dirTone: 'bull' | 'bear' | 'neutral' =
                                        s.bias === 'bullish' ? 'bull' : s.bias === 'bearish' ? 'bear' : 'neutral';
                                    const rows: { key: string; label: string; tone: 'bull' | 'bear' | 'neutral'; text: string }[] = [
                                        { key: 'direction', label: '方向', tone: dirTone, text: s.direction },
                                    ];
                                    if (s.bias === 'bearish') {
                                        if (s.short_plan) rows.push({ key: 'short', label: '做空', tone: 'bear', text: s.short_plan });
                                        if (s.long_plan) rows.push({ key: 'long', label: '做多', tone: 'bull', text: s.long_plan });
                                    } else {
                                        if (s.long_plan) rows.push({ key: 'long', label: '做多', tone: 'bull', text: s.long_plan });
                                        if (s.short_plan) rows.push({ key: 'short', label: '做空', tone: 'bear', text: s.short_plan });
                                    }
                                    return (
                                        <div className={styles.briefList} data-testid="chart-ai-summary">
                                            {rows.map((row) => (
                                                <div key={row.key} className={styles.briefRow}>
                                                    <span className={styles.briefDot[row.tone]} aria-hidden />
                                                    <span className={styles.briefLabel[row.tone]}>{row.label}：</span>
                                                    <div className={styles.briefContent}>
                                                        <Markdown remarkPlugins={[remarkGfm]}>{row.text}</Markdown>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    );
                                })()}

                                {result.analysis.trim() && (
                                    <>
                                        <div className={styles.detailsToggle}>
                                            <Button
                                                size="compact"
                                                variant="ghost"
                                                onClick={() => setShowDetails((prev) => !prev)}
                                            >
                                                {showDetails ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                                {showDetails ? '收合詳細補充' : '展開詳細補充'}
                                            </Button>
                                        </div>
                                        {showDetails && (
                                            <div className={styles.markdownBody}>
                                                <Markdown remarkPlugins={[remarkGfm]}>{result.analysis}</Markdown>
                                            </div>
                                        )}
                                    </>
                                )}
                            </>
                        ) : (
                            <div className={styles.markdownBody}>
                                <Markdown remarkPlugins={[remarkGfm]}>{result.analysis}</Markdown>
                            </div>
                        )}
                    </>
                )}

                {!analyzing && !loadingProviders && !error && !result && (
                    <div className={styles.emptyState}>
                        {hasBars
                            ? '請選擇分析引擎或視角，按「開始分析」取得技術分析報告。'
                            : '目前圖表尚無 K 線資料，待歷史資料載入後即可一鍵分析。'}
                    </div>
                )}
            </div>

            <div className={styles.footer}>
                <span>僅供本機技術結構參考，不構成投資建議或自動下單依據。</span>
                <span>按 Esc 關閉</span>
            </div>
        </TerminalDialog>
    );
}
