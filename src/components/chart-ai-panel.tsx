// src/components/chart-ai-panel.tsx — 整合於「AI Agent」工作區面板內的 K 線 AI 判讀檢視

import { useEffect, useRef, useState } from 'react';
import { Maximize2, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SelectControl, SelectOption } from '@/components/ui/select-control';
import {
    markChartAiAgentMounted,
    setActiveChartAiSource,
    setCachedChartAiResult,
    setChartAiRecords,
    useChartAiRegistry,
} from '../lib/chart-ai-registry';
import { fetchChartAnalysisRecords } from '../lib/chart-ai';
import { ChartAiDialog, ChartAiWorkspace } from './chart-ai-dialog';
import { ChartAiHistory } from './chart-ai-history';
import { ChartAiTabsBar, type ChartAiTab } from './chart-ai-result-view';
import * as dialogStyles from './chart-ai-dialog.css';
import * as styles from './chart-ai-panel.css';

export function ChartAiPanel() {
    const { sources, activeSourceId, trigger, cachedByKey, recordsTotal, recordsLoaded } = useChartAiRegistry();
    const [zoomOpen, setZoomOpen] = useState(false);
    const [runSeq, setRunSeq] = useState(0);
    const [emptyTab, setEmptyTab] = useState<ChartAiTab>('live');
    const [emptySelectedRecordId, setEmptySelectedRecordId] = useState<string | null>(null);
    const lastTriggerSeqRef = useRef(trigger?.seq ?? 0);

    useEffect(() => markChartAiAgentMounted(), []);

    useEffect(() => {
        if (!trigger || trigger.seq <= lastTriggerSeqRef.current) return;
        lastTriggerSeqRef.current = trigger.seq;
        setRunSeq(trigger.seq);
    }, [trigger]);

    const activeSource = sources.find((s) => s.id === activeSourceId) ?? sources[0] ?? null;

    useEffect(() => {
        if (activeSource || recordsLoaded) return;
        const controller = new AbortController();
        void fetchChartAnalysisRecords({ limit: 50 }, controller.signal)
            .then((data) => {
                if (controller.signal.aborted) return;
                setChartAiRecords(data.items, data.total);
            })
            .catch(() => {
                // Silent prefetch failure should not break empty-state rendering.
            });
        return () => controller.abort();
    }, [activeSource, recordsLoaded]);

    const cachedEntry = activeSource ? (cachedByKey.get(activeSource.contextKey) ?? null) : null;

    return (
        <div className={dialogStyles.panelShell}>
            <div className={styles.topBar}>
                <div className={styles.topLeft}>
                    <Sparkles size={13} className={dialogStyles.titleIcon} aria-hidden />
                    {sources.length > 1 && activeSource ? (
                        <SelectControl
                            aria-label="分析目標 K 線"
                            className={dialogStyles.panelSelectTrigger}
                            value={activeSource.id}
                            onValueChange={(id) => setActiveChartAiSource(id)}
                        >
                            {sources.map((s) => (
                                <SelectOption key={s.id} value={s.id}>
                                    {`${s.symbol}${s.name ? ` ${s.name}` : ''} · ${s.interval} · ${s.sessionMode === 'day' ? '日盤' : '全盤'}`}
                                </SelectOption>
                            ))}
                        </SelectControl>
                    ) : activeSource ? (
                        <>
                            <span className={styles.targetLabel}>
                                {activeSource.symbol}{activeSource.name ? ` ${activeSource.name}` : ''}
                            </span>
                            <span className={dialogStyles.contextBadge}>
                                {activeSource.interval} · {activeSource.sessionMode === 'day' ? '僅日盤' : '全盤'}
                            </span>
                        </>
                    ) : (
                        <span className={styles.mutedLabel}>尚未偵測到 K 線圖</span>
                    )}
                </div>

                {activeSource && (
                    <Button
                        size="compact"
                        variant="outline"
                        className={dialogStyles.headerActionBtn}
                        aria-label="放大檢視 AI 分析"
                        title="在放大視窗中檢視"
                        onClick={() => setZoomOpen(true)}
                    >
                        <Maximize2 size={12} /> 放大
                    </Button>
                )}
            </div>

            {!activeSource ? (
                <>
                    <ChartAiTabsBar
                        activeTab={emptyTab}
                        onTabChange={(tab) => {
                            setEmptyTab(tab);
                            if (tab === 'history') setEmptySelectedRecordId(null);
                        }}
                        recordsTotal={recordsTotal}
                    />
                    {emptyTab === 'history' ? (
                        <ChartAiHistory
                            active={true}
                            compact={true}
                            selectedRecordId={emptySelectedRecordId}
                            onSelectRecordId={setEmptySelectedRecordId}
                        />
                    ) : (
                        <div className={dialogStyles.panelEmptyState}>
                            請先在版面中開啟至少一個「K 線圖」面板，即可在此常駐檢視並一鍵執行 AI K 線分析。
                        </div>
                    )}
                </>
            ) : (
                <ChartAiWorkspace
                    active={true}
                    autoRunOnActivate={false}
                    triggerSeq={runSeq}
                    compact={true}
                    contextKey={activeSource.contextKey}
                    symbol={activeSource.symbol}
                    name={activeSource.name}
                    interval={activeSource.interval}
                    sessionMode={activeSource.sessionMode}
                    hasBars={activeSource.hasBars}
                    captureSnapshot={activeSource.captureSnapshot}
                    cachedResult={cachedEntry}
                    onResult={setCachedChartAiResult}
                    hasAiFib={activeSource.hasAiFib}
                    onApplyFib={activeSource.applyFib}
                    onClearAiFib={activeSource.clearAiFib}
                />
            )}

            <div className={dialogStyles.footer}>
                <span>僅供本機技術結構參考，不構成投資建議或自動下單依據。</span>
            </div>

            {zoomOpen && activeSource && (
                <ChartAiDialog
                    open={zoomOpen}
                    onClose={() => setZoomOpen(false)}
                    defaultExpanded={true}
                    contextKey={activeSource.contextKey}
                    symbol={activeSource.symbol}
                    name={activeSource.name}
                    interval={activeSource.interval}
                    sessionMode={activeSource.sessionMode}
                    hasBars={activeSource.hasBars}
                    captureSnapshot={activeSource.captureSnapshot}
                    cachedResult={cachedEntry}
                    onResult={setCachedChartAiResult}
                    hasAiFib={activeSource.hasAiFib}
                    onApplyFib={activeSource.applyFib}
                    onClearAiFib={activeSource.clearAiFib}
                />
            )}
        </div>
    );
}
