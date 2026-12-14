import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    AlertTriangle,
    ArrowLeft,
    ChartNoAxesGantt,
    Check,
    Copy,
    Download,
    Image as ImageIcon,
    Loader2,
    RefreshCw,
    Star,
    Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
    buildAnalysisExportFilename,
    deleteChartAnalysisRecord,
    downloadAnalysisMarkdown,
    fetchChartAnalysisRecord,
    fetchChartAnalysisRecords,
    formatAnalysisForCopy,
    formatAnalysisRecordMarkdown,
    formatFibPrice,
    formatRecordTimestamp,
    getChartAiFocusLabel,
    stripInlineMarkdown,
    updateChartAnalysisRecord,
    type ChartAiFibProposal,
    type ChartAnalysisRecordDetail,
    type ChartAnalysisRecordSummary,
} from '../lib/chart-ai';
import {
    patchChartAiRecord,
    removeChartAiRecord,
    setChartAiRecords,
} from '../lib/chart-ai-registry';
import {
    ChartAiFibCard,
    ChartAiNoteEditor,
    ChartAiSummaryView,
} from './chart-ai-result-view';
import * as styles from './chart-ai-dialog.css';

export interface ChartAiHistoryProps {
    active: boolean;
    compact?: boolean;
    expanded?: boolean;
    currentSymbol?: string;
    currentContextKey?: string;
    selectedRecordId: string | null;
    onSelectRecordId: (id: string | null) => void;
    onApplyFib?: (fib: ChartAiFibProposal) => boolean;
    hasAiFib?: boolean;
    onClearAiFib?: () => number;
    onRecordDeleted?: (id: string) => void;
}

export function ChartAiHistory({
    active,
    compact = false,
    expanded = false,
    currentSymbol,
    currentContextKey,
    selectedRecordId,
    onSelectRecordId,
    onApplyFib,
    hasAiFib = false,
    onClearAiFib,
    onRecordDeleted,
}: ChartAiHistoryProps) {
    const [scope, setScope] = useState<'all' | 'symbol'>('all');
    const [pinnedOnly, setPinnedOnly] = useState(false);
    const [searchInput, setSearchInput] = useState('');
    const [debouncedQ, setDebouncedQ] = useState('');
    const [reloadTick, setReloadTick] = useState(0);

    const [items, setItems] = useState<ChartAnalysisRecordSummary[]>([]);
    const [listTotal, setListTotal] = useState(0);
    const [listLoading, setListLoading] = useState(false);
    const [listError, setListError] = useState<string | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    const [detail, setDetail] = useState<ChartAnalysisRecordDetail | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [detailError, setDetailError] = useState<string | null>(null);
    const [showScreenshot, setShowScreenshot] = useState(false);
    const [showDetails, setShowDetails] = useState(false);
    const [copied, setCopied] = useState(false);
    const [confirmDetailDelete, setConfirmDetailDelete] = useState(false);
    const [fibStatus, setFibStatus] = useState<{ kind: 'applied' | 'cleared' | 'warn'; text: string } | null>(null);

    const [noteDraft, setNoteDraft] = useState('');
    const [noteBaseline, setNoteBaseline] = useState('');
    const [noteSaving, setNoteSaving] = useState(false);
    const [noteSavedNotice, setNoteSavedNotice] = useState(false);
    const [noteError, setNoteError] = useState<string | null>(null);

    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const noteNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const selectedRecordIdRef = useRef<string | null>(selectedRecordId);
    selectedRecordIdRef.current = selectedRecordId;

    useEffect(() => () => {
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        if (noteNoticeTimerRef.current) clearTimeout(noteNoticeTimerRef.current);
    }, []);

    useEffect(() => {
        if (!currentSymbol && scope === 'symbol') {
            setScope('all');
        }
    }, [currentSymbol, scope]);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setDebouncedQ(searchInput.trim());
        }, 220);
        return () => window.clearTimeout(timer);
    }, [searchInput]);

    const activeFilterSymbol = scope === 'symbol' && currentSymbol ? currentSymbol : undefined;
    const isUnfiltered = !activeFilterSymbol && !pinnedOnly && !debouncedQ;

    // Fetch records list when history tab is active on the list view.
    useEffect(() => {
        if (!active || selectedRecordId !== null) return;
        const controller = new AbortController();
        setListLoading(true);
        setListError(null);
        setConfirmDeleteId(null);

        void fetchChartAnalysisRecords(
            {
                symbol: activeFilterSymbol,
                pinned_only: pinnedOnly || undefined,
                q: debouncedQ || undefined,
                limit: 50,
            },
            controller.signal,
        )
            .then((data) => {
                if (controller.signal.aborted) return;
                setItems(data.items);
                setListTotal(data.total);
                if (isUnfiltered) {
                    setChartAiRecords(data.items, data.total);
                }
                setListLoading(false);
            })
            .catch((err) => {
                if (controller.signal.aborted) return;
                setListLoading(false);
                if (err instanceof Error && err.name === 'AbortError') return;
                setListError(err instanceof Error ? err.message : String(err));
            });

        return () => controller.abort();
    }, [active, selectedRecordId, activeFilterSymbol, pinnedOnly, debouncedQ, isUnfiltered, reloadTick]);

    // Fetch record detail when a specific record ID is opened.
    useEffect(() => {
        if (!active || !selectedRecordId) {
            setDetail(null);
            setDetailError(null);
            setDetailLoading(false);
            return;
        }
        const controller = new AbortController();
        setDetailLoading(true);
        setDetailError(null);
        setShowScreenshot(false);
        setShowDetails(false);
        setConfirmDetailDelete(false);
        setFibStatus(null);
        setNoteError(null);
        setNoteSavedNotice(false);

        void fetchChartAnalysisRecord(selectedRecordId, controller.signal)
            .then((record) => {
                if (controller.signal.aborted) return;
                setDetail(record);
                setNoteDraft(record.note);
                setNoteBaseline(record.note);
                setDetailLoading(false);
            })
            .catch((err) => {
                if (controller.signal.aborted) return;
                setDetailLoading(false);
                if (err instanceof Error && err.name === 'AbortError') return;
                setDetailError(err instanceof Error ? err.message : String(err));
            });

        return () => controller.abort();
    }, [active, selectedRecordId, reloadTick]);

    const handleTogglePin = useCallback(async (record: Pick<ChartAnalysisRecordSummary, 'id' | 'pinned'>) => {
        setBusyId(record.id);
        setActionError(null);
        try {
            const updated = await updateChartAnalysisRecord(record.id, { pinned: !record.pinned });
            patchChartAiRecord(record.id, {
                pinned: updated.pinned,
                note: updated.note,
                updated_at: updated.updated_at,
            });
            setItems((prev) => {
                if (pinnedOnly && !updated.pinned) {
                    return prev.filter((item) => item.id !== record.id);
                }
                return prev.map((item) => (item.id === record.id ? updated : item));
            });
            setDetail((prev) => (prev && prev.id === record.id ? { ...prev, ...updated } : prev));
        } catch (err) {
            setActionError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusyId(null);
        }
    }, [pinnedOnly]);

    const handleDelete = useCallback(async (recordId: string, returnToList: boolean) => {
        setBusyId(recordId);
        setActionError(null);
        try {
            await deleteChartAnalysisRecord(recordId);
            setConfirmDeleteId(null);
            setConfirmDetailDelete(false);
            setItems((prev) => prev.filter((item) => item.id !== recordId));
            setListTotal((prev) => Math.max(0, prev - 1));
            removeChartAiRecord(recordId);
            onRecordDeleted?.(recordId);
            if (returnToList && selectedRecordIdRef.current === recordId) {
                onSelectRecordId(null);
            }
        } catch (err) {
            setActionError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusyId(null);
        }
    }, [onRecordDeleted, onSelectRecordId]);

    const handleSaveNote = useCallback(async () => {
        if (!detail) return;
        const targetId = detail.id;
        setNoteSaving(true);
        setNoteError(null);
        setNoteSavedNotice(false);
        try {
            const updated = await updateChartAnalysisRecord(targetId, { note: noteDraft });
            patchChartAiRecord(targetId, {
                note: updated.note,
                pinned: updated.pinned,
                updated_at: updated.updated_at,
            });
            setDetail((prev) => (prev && prev.id === targetId ? { ...prev, ...updated } : prev));
            setItems((prev) => prev.map((item) => (item.id === targetId ? updated : item)));
            if (selectedRecordIdRef.current === targetId) {
                setNoteDraft(updated.note);
                setNoteBaseline(updated.note);
                setNoteSavedNotice(true);
                if (noteNoticeTimerRef.current) clearTimeout(noteNoticeTimerRef.current);
                noteNoticeTimerRef.current = setTimeout(() => setNoteSavedNotice(false), 2000);
            }
        } catch (err) {
            if (selectedRecordIdRef.current === targetId) {
                setNoteError(err instanceof Error ? err.message : String(err));
            }
        } finally {
            setNoteSaving(false);
        }
    }, [detail, noteDraft]);

    const handleCopyDetail = async () => {
        if (!detail) return;
        const text = formatAnalysisForCopy({
            provider: detail.provider,
            provider_label: detail.provider_label,
            model: detail.model,
            summary: detail.summary,
            fib_retracement: detail.fib_retracement,
            analysis: detail.analysis,
            used_screenshot: detail.used_screenshot,
            bar_count: detail.bar_count,
            duration_seconds: detail.duration_seconds,
            generated_at: detail.generated_at,
            usage: detail.usage,
            warnings: detail.warnings,
        });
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

    const handleExportDetail = () => {
        if (!detail) return;
        const markdown = formatAnalysisRecordMarkdown({
            symbol: detail.symbol,
            name: detail.name,
            interval: detail.interval,
            session_mode: detail.session_mode,
            generated_at: detail.generated_at || detail.created_at,
            focus: detail.focus,
            provider_label: detail.provider_label,
            model: detail.model,
            quote_close: detail.quote_close,
            quote_change_rate: detail.quote_change_rate,
            custom_prompt: detail.custom_prompt,
            summary: detail.summary,
            fib_retracement: detail.fib_retracement,
            analysis: detail.analysis,
            note: noteDraft.trim() || detail.note,
            bar_count: detail.bar_count,
            duration_seconds: detail.duration_seconds,
            used_screenshot: detail.used_screenshot,
        });
        const filename = buildAnalysisExportFilename(
            detail.symbol,
            detail.interval,
            detail.generated_at || detail.created_at,
        );
        downloadAnalysisMarkdown(markdown, filename);
    };

    const hasFilters = Boolean(activeFilterSymbol || pinnedOnly || debouncedQ);
    const canApplyDetailFib = useMemo(() => (
        Boolean(detail && onApplyFib && currentContextKey && detail.context_key === currentContextKey)
    ), [detail, onApplyFib, currentContextKey]);

    if (selectedRecordId !== null) {
        return (
            <>
                <div className={styles.detailTopBar}>
                    <div className={styles.detailTopLeft}>
                        <Button
                            size="compact"
                            variant="outline"
                            onClick={() => onSelectRecordId(null)}
                        >
                            <ArrowLeft size={12} aria-hidden />
                            返回清單
                        </Button>
                        {detail && (
                            <>
                                <span className={styles.historySymbol}>
                                    {detail.symbol}{detail.name ? ` ${detail.name}` : ''}
                                </span>
                                <span className={styles.contextBadge}>
                                    {detail.interval} · {detail.session_mode === 'day' ? '僅日盤' : '全盤'}
                                </span>
                                <span className={styles.contextBadge}>
                                    {getChartAiFocusLabel(detail.focus)}
                                </span>
                            </>
                        )}
                    </div>
                    {detail && (
                        <div className={styles.metaActions}>
                            <Button
                                size="compact"
                                variant="outline"
                                className={detail.pinned ? styles.starBtnActive : undefined}
                                aria-pressed={detail.pinned}
                                aria-label={detail.pinned ? '取消星標' : '加入星標'}
                                disabled={busyId === detail.id}
                                onClick={() => void handleTogglePin(detail)}
                            >
                                <Star size={12} fill={detail.pinned ? 'currentColor' : 'none'} aria-hidden />
                                {detail.pinned ? '已星標' : '星標'}
                            </Button>
                            <Button size="compact" variant="outline" onClick={() => void handleCopyDetail()}>
                                {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                                {copied ? '已複製' : '複製報告'}
                            </Button>
                            <Button size="compact" variant="outline" onClick={handleExportDetail}>
                                <Download size={12} aria-hidden />
                                匯出 .md
                            </Button>
                            {confirmDetailDelete ? (
                                <>
                                    <Button
                                        size="compact"
                                        variant="destructive"
                                        disabled={busyId === detail.id}
                                        onClick={() => void handleDelete(detail.id, true)}
                                    >
                                        確認刪除
                                    </Button>
                                    <Button
                                        size="compact"
                                        variant="ghost"
                                        disabled={busyId === detail.id}
                                        onClick={() => setConfirmDetailDelete(false)}
                                    >
                                        取消
                                    </Button>
                                </>
                            ) : (
                                <Button
                                    size="compact"
                                    variant="ghost"
                                    aria-label="刪除分析記錄"
                                    onClick={() => setConfirmDetailDelete(true)}
                                >
                                    <Trash2 size={12} aria-hidden />
                                    刪除
                                </Button>
                            )}
                        </div>
                    )}
                </div>

                <div className={cn(styles.body, compact && styles.panelBody, expanded && styles.expandedBody)}>
                    {detailLoading && (
                        <div className={styles.statusBar} role="status">
                            <span className={styles.statusLeft}>
                                <Loader2 size={14} className={`${styles.spinner} animate-spin`} aria-hidden />
                                正在載入分析記錄…
                            </span>
                        </div>
                    )}

                    {(detailError || actionError) && (
                        <div className={styles.errorBox} role="alert">
                            <div className={styles.statusLeft}>
                                <AlertTriangle size={14} aria-hidden />
                                <span>{detailError || actionError}</span>
                            </div>
                            {detailError && (
                                <div className={styles.errorActions}>
                                    <Button
                                        size="compact"
                                        variant="outline"
                                        onClick={() => setReloadTick((t) => t + 1)}
                                    >
                                        重新載入
                                    </Button>
                                    <Button
                                        size="compact"
                                        variant="outline"
                                        onClick={() => onSelectRecordId(null)}
                                    >
                                        返回清單
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}

                    {fibStatus && (
                        <div className={styles.fibStatus[fibStatus.kind]} role="status">
                            {fibStatus.text}
                        </div>
                    )}

                    {detail && (
                        <>
                            <div className={styles.metaRow}>
                                <div className={styles.metaItems}>
                                    <span>{formatRecordTimestamp(detail.generated_at || detail.created_at, 'full')}</span>
                                    <span>{detail.provider_label}</span>
                                    {detail.model && <span>模型 {detail.model}</span>}
                                    {detail.quote_close !== null && (
                                        <span>當時報價 {formatFibPrice(detail.quote_close)}</span>
                                    )}
                                    <span>{detail.bar_count} 根 K 棒</span>
                                    <span>{detail.used_screenshot ? '含截圖判讀' : '純數值分析'}</span>
                                    <span>{detail.duration_seconds}s</span>
                                </div>
                                {detail.screenshot_data_url && (
                                    <div className={styles.metaActions}>
                                        <Button
                                            size="compact"
                                            variant="outline"
                                            onClick={() => setShowScreenshot((prev) => !prev)}
                                        >
                                            <ImageIcon size={12} aria-hidden />
                                            {showScreenshot ? '隱藏截圖' : '檢視截圖'}
                                        </Button>
                                    </div>
                                )}
                            </div>

                            {detail.custom_prompt && (
                                <div className={styles.detailPromptBox}>
                                    當時提問：{detail.custom_prompt}
                                </div>
                            )}

                            {detail.warnings.length > 0 && (
                                <div className={styles.warningBox}>
                                    {detail.warnings.join('；')}
                                </div>
                            )}

                            {showScreenshot && detail.screenshot_data_url && (
                                <div className={styles.screenshotWrap}>
                                    <img
                                        src={detail.screenshot_data_url}
                                        alt={`${detail.symbol} 歷史分析圖表截圖`}
                                        className={styles.screenshotImg}
                                    />
                                </div>
                            )}

                            <ChartAiSummaryView
                                summary={detail.summary}
                                analysis={detail.analysis}
                                showDetails={showDetails}
                                onToggleDetails={() => setShowDetails((prev) => !prev)}
                            />

                            {detail.fib_retracement && (
                                <ChartAiFibCard
                                    fib={detail.fib_retracement}
                                    hasAiFib={hasAiFib}
                                    onApplyClick={canApplyDetailFib && onApplyFib
                                        ? (fib) => {
                                            const ok = onApplyFib(fib);
                                            setFibStatus(
                                                ok
                                                    ? {
                                                        kind: 'applied',
                                                        text: '已於圖表畫出 AI 費波那契（可拖曳微調或按 Cmd/Ctrl+Z 復原）',
                                                    }
                                                    : {
                                                        kind: 'warn',
                                                        text: '畫圖物件已達上限，請先刪除部分畫線後再套用。',
                                                    },
                                            );
                                        }
                                        : undefined}
                                    onClearClick={canApplyDetailFib && onClearAiFib
                                        ? () => {
                                            const cleared = onClearAiFib();
                                            if (cleared > 0) {
                                                setFibStatus({
                                                    kind: 'cleared',
                                                    text: '已清除圖表上的 AI 費波那契。',
                                                });
                                            } else if (hasAiFib) {
                                                setFibStatus({
                                                    kind: 'warn',
                                                    text: '圖表上的 AI 費波那契已鎖定，請先解鎖再清除。',
                                                });
                                            }
                                        }
                                        : undefined}
                                    mismatchHint={!canApplyDetailFib
                                        ? (currentContextKey
                                            ? '目前圖表商品或週期與此記錄不同，請切換至對應圖表後再套用費波那契。'
                                            : '請先開啟對應圖表後再套用費波那契。')
                                        : undefined}
                                />
                            )}

                            <ChartAiNoteEditor
                                draft={noteDraft}
                                baseline={noteBaseline}
                                saving={noteSaving}
                                savedNotice={noteSavedNotice}
                                error={noteError}
                                onChange={setNoteDraft}
                                onSave={() => void handleSaveNote()}
                            />
                        </>
                    )}
                </div>
            </>
        );
    }

    return (
        <>
            <div className={styles.historyFilters}>
                {currentSymbol && (
                    <div className={styles.focusGroup} role="group" aria-label="記錄商品範圍">
                        <Button
                            size="compact"
                            variant="outline"
                            aria-pressed={scope === 'all'}
                            className={styles.focusBtn[scope === 'all' ? 'active' : 'normal']}
                            onClick={() => setScope('all')}
                        >
                            全部
                        </Button>
                        <Button
                            size="compact"
                            variant="outline"
                            aria-pressed={scope === 'symbol'}
                            className={styles.focusBtn[scope === 'symbol' ? 'active' : 'normal']}
                            onClick={() => setScope('symbol')}
                        >
                            僅看 {currentSymbol}
                        </Button>
                    </div>
                )}

                <Button
                    size="compact"
                    variant="outline"
                    className={pinnedOnly ? styles.starBtnActive : undefined}
                    aria-pressed={pinnedOnly}
                    onClick={() => setPinnedOnly((prev) => !prev)}
                >
                    <Star size={12} fill={pinnedOnly ? 'currentColor' : 'none'} aria-hidden />
                    星標
                </Button>

                <div className={styles.historySearchWrap}>
                    <Input
                        aria-label="搜尋分析記錄"
                        className={styles.historySearchInput}
                        value={searchInput}
                        placeholder="搜尋代號、方向或備註…"
                        onChange={(e) => setSearchInput(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                setDebouncedQ(searchInput.trim());
                            }
                        }}
                    />
                </div>

                <Button
                    size="compact-icon"
                    variant="outline"
                    className={styles.headerActionBtn}
                    aria-label="重新整理記錄"
                    title="重新整理記錄"
                    onClick={() => setReloadTick((t) => t + 1)}
                >
                    <RefreshCw size={12} aria-hidden />
                </Button>
            </div>

            <div className={cn(styles.body, compact && styles.panelBody, expanded && styles.expandedBody)}>
                {listLoading && (
                    <div className={styles.statusBar} role="status">
                        <span className={styles.statusLeft}>
                            <Loader2 size={14} className={`${styles.spinner} animate-spin`} aria-hidden />
                            正在載入分析記錄…
                        </span>
                    </div>
                )}

                {(listError || actionError) && (
                    <div className={styles.errorBox} role="alert">
                        <div className={styles.statusLeft}>
                            <AlertTriangle size={14} aria-hidden />
                            <span>{listError || actionError}</span>
                        </div>
                        {listError && (
                            <div className={styles.errorActions}>
                                <Button
                                    size="compact"
                                    variant="outline"
                                    onClick={() => setReloadTick((t) => t + 1)}
                                >
                                    重試
                                </Button>
                            </div>
                        )}
                    </div>
                )}

                {!listLoading && !listError && items.length === 0 && (
                    <div className={styles.emptyWrap}>
                        <div className={styles.emptyText}>
                            {hasFilters
                                ? '找不到符合篩選條件的分析記錄。'
                                : '尚無分析記錄。在「即時分析」執行分析後會自動記錄於此。'}
                        </div>
                    </div>
                )}

                {items.length > 0 && (
                    <div className={styles.historyList} data-testid="chart-ai-history-list">
                        {items.map((item) => {
                            const tone: 'bull' | 'bear' | 'neutral' =
                                item.bias === 'bullish' ? 'bull' : item.bias === 'bearish' ? 'bear' : 'neutral';
                            const previewText = stripInlineMarkdown(item.summary?.direction || '')
                                || (item.has_analysis ? '含詳細文字分析（點擊檢視）' : '無文字摘要');
                            const isConfirming = confirmDeleteId === item.id;
                            const isBusy = busyId === item.id;

                            return (
                                <div
                                    key={item.id}
                                    className={styles.historyCard}
                                    data-testid="chart-ai-history-item"
                                >
                                    <button
                                        type="button"
                                        className={styles.historyCardMain}
                                        onClick={() => onSelectRecordId(item.id)}
                                    >
                                        <div className={styles.historyCardTop}>
                                            <span className={styles.briefDot[tone]} aria-hidden />
                                            <span className={styles.historySymbol}>
                                                {item.symbol}{item.name ? ` ${item.name}` : ''}
                                            </span>
                                            <span className={styles.contextBadge}>
                                                {item.interval} · {item.session_mode === 'day' ? '僅日盤' : '全盤'}
                                            </span>
                                            <span className={styles.contextBadge}>
                                                {getChartAiFocusLabel(item.focus)}
                                            </span>
                                            {item.has_screenshot && (
                                                <span className={styles.historyIconTag} title="含圖表截圖">
                                                    <ImageIcon size={11} aria-hidden />
                                                </span>
                                            )}
                                            {item.fib_retracement && (
                                                <span className={styles.historyIconTag} title="含費波那契建議">
                                                    <ChartNoAxesGantt size={11} aria-hidden />
                                                </span>
                                            )}
                                            <span className={styles.historyTime}>
                                                {formatRecordTimestamp(item.created_at)}
                                            </span>
                                        </div>
                                        <div className={styles.historySummary}>{previewText}</div>
                                        {item.note.trim() && (
                                            <div className={styles.historyNotePreview}>
                                                備註：{item.note.trim()}
                                            </div>
                                        )}
                                    </button>

                                    <div className={styles.historyCardActions}>
                                        <Button
                                            size="compact-icon"
                                            variant="outline"
                                            className={cn(
                                                styles.closeBtn,
                                                item.pinned && styles.starBtnActive,
                                            )}
                                            aria-pressed={item.pinned}
                                            aria-label={item.pinned ? '取消星標' : '加入星標'}
                                            title={item.pinned ? '取消星標' : '加入星標'}
                                            disabled={isBusy}
                                            onClick={() => void handleTogglePin(item)}
                                        >
                                            <Star
                                                size={12}
                                                fill={item.pinned ? 'currentColor' : 'none'}
                                                aria-hidden
                                            />
                                        </Button>

                                        {isConfirming ? (
                                            <>
                                                <Button
                                                    size="compact"
                                                    variant="destructive"
                                                    disabled={isBusy}
                                                    onClick={() => void handleDelete(item.id, false)}
                                                >
                                                    確認刪除
                                                </Button>
                                                <Button
                                                    size="compact"
                                                    variant="ghost"
                                                    disabled={isBusy}
                                                    onClick={() => setConfirmDeleteId(null)}
                                                >
                                                    取消
                                                </Button>
                                            </>
                                        ) : (
                                            <Button
                                                size="compact-icon"
                                                variant="ghost"
                                                className={styles.closeBtn}
                                                aria-label={`刪除 ${item.symbol} 記錄`}
                                                title="刪除記錄"
                                                disabled={isBusy}
                                                onClick={() => setConfirmDeleteId(item.id)}
                                            >
                                                <Trash2 size={12} aria-hidden />
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                        {listTotal > items.length && (
                            <div className={styles.emptyText}>
                                顯示最新 {items.length} / {listTotal} 筆記錄
                            </div>
                        )}
                    </div>
                )}
            </div>
        </>
    );
}
