import type { ComponentPropsWithoutRef } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
    ChartNoAxesGantt,
    Check,
    ChevronDown,
    ChevronUp,
    History,
    NotebookPen,
    Sparkles,
    Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
    formatFibPrice,
    type ChartAiFibProposal,
    type ChartAiSummary,
} from '../lib/chart-ai';
import { fibLevelPrice } from '../lib/chart-drawing-fib';
import * as styles from './chart-ai-dialog.css';

export type ChartAiTab = 'live' | 'history';

const MARKDOWN_DISALLOWED = ['img'];
const MARKDOWN_COMPONENTS: Components = {
    a: ({ href, children, ...rest }: ComponentPropsWithoutRef<'a'>) => (
        <a {...rest} href={href} target="_blank" rel="noopener noreferrer">
            {children}
        </a>
    ),
};

export interface ChartAiTabsBarProps {
    activeTab: ChartAiTab;
    onTabChange: (tab: ChartAiTab) => void;
    recordsTotal: number;
}

export function ChartAiTabsBar({ activeTab, onTabChange, recordsTotal }: ChartAiTabsBarProps) {
    return (
        <div className={styles.tabsBar}>
            <div className={styles.tabsGroup} role="tablist" aria-label="AI K 線分析分頁">
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'live'}
                    className={styles.tabBtn[activeTab === 'live' ? 'active' : 'normal']}
                    onClick={() => onTabChange('live')}
                >
                    <Sparkles size={12} aria-hidden />
                    <span>即時分析</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'history'}
                    className={styles.tabBtn[activeTab === 'history' ? 'active' : 'normal']}
                    onClick={() => onTabChange('history')}
                >
                    <History size={12} aria-hidden />
                    <span>分析記錄</span>
                    {recordsTotal > 0 && (
                        <span className={styles.tabBadge} data-testid="chart-ai-records-count">
                            {recordsTotal}
                        </span>
                    )}
                </button>
            </div>
        </div>
    );
}

export interface ChartAiSummaryViewProps {
    summary?: ChartAiSummary | null;
    analysis: string;
    showDetails: boolean;
    onToggleDetails: () => void;
}

export function ChartAiSummaryView({
    summary,
    analysis,
    showDetails,
    onToggleDetails,
}: ChartAiSummaryViewProps) {
    if (!summary) {
        return (
            <div className={styles.markdownBody}>
                <Markdown remarkPlugins={[remarkGfm]} disallowedElements={MARKDOWN_DISALLOWED} components={MARKDOWN_COMPONENTS}>{analysis}</Markdown>
            </div>
        );
    }

    const dirTone: 'bull' | 'bear' | 'neutral' =
        summary.bias === 'bullish' ? 'bull' : summary.bias === 'bearish' ? 'bear' : 'neutral';
    const rows: { key: string; label: string; tone: 'bull' | 'bear' | 'neutral'; text: string }[] = [
        { key: 'direction', label: '方向', tone: dirTone, text: summary.direction },
    ];
    if (summary.bias === 'bearish') {
        if (summary.short_plan) rows.push({ key: 'short', label: '做空', tone: 'bear', text: summary.short_plan });
        if (summary.long_plan) rows.push({ key: 'long', label: '做多', tone: 'bull', text: summary.long_plan });
    } else {
        if (summary.long_plan) rows.push({ key: 'long', label: '做多', tone: 'bull', text: summary.long_plan });
        if (summary.short_plan) rows.push({ key: 'short', label: '做空', tone: 'bear', text: summary.short_plan });
    }

    return (
        <>
            <div className={styles.briefList} data-testid="chart-ai-summary">
                {rows.map((row) => (
                    <div key={row.key} className={styles.briefRow}>
                        <span className={styles.briefDot[row.tone]} aria-hidden />
                        <span className={styles.briefLabel[row.tone]}>{row.label}：</span>
                        <div className={styles.briefContent}>
                            <Markdown remarkPlugins={[remarkGfm]} disallowedElements={MARKDOWN_DISALLOWED} components={MARKDOWN_COMPONENTS}>{row.text}</Markdown>
                        </div>
                    </div>
                ))}
            </div>

            {analysis.trim() && (
                <>
                    <div className={styles.detailsToggle}>
                        <Button size="compact" variant="ghost" onClick={onToggleDetails}>
                            {showDetails ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                            {showDetails ? '收合詳細補充' : '展開詳細補充'}
                        </Button>
                    </div>
                    {showDetails && (
                        <div className={styles.markdownBody}>
                            <Markdown remarkPlugins={[remarkGfm]} disallowedElements={MARKDOWN_DISALLOWED} components={MARKDOWN_COMPONENTS}>{analysis}</Markdown>
                        </div>
                    )}
                </>
            )}
        </>
    );
}

export interface ChartAiFibCardProps {
    fib: ChartAiFibProposal;
    hasAiFib?: boolean;
    onApplyClick?: (fib: ChartAiFibProposal) => void;
    onClearClick?: () => void;
    mismatchHint?: string;
}

export function ChartAiFibCard({
    fib,
    hasAiFib = false,
    onApplyClick,
    onClearClick,
    mismatchHint,
}: ChartAiFibCardProps) {
    const startLabel = fib.start.label ? ` (${fib.start.label})` : '';
    const endLabel = fib.end.label ? ` (${fib.end.label})` : '';
    const keyLevels = [0.382, 0.5, 0.618].map((lvl) => ({
        lvl,
        price: fibLevelPrice(fib.start.price, fib.end.price, lvl, false),
    }));

    return (
        <div className={styles.fibCard} data-testid="chart-ai-fib-card">
            <div className={styles.fibCardHeader}>
                <div className={styles.fibCardTitle}>
                    <ChartNoAxesGantt size={13} aria-hidden />
                    <span>費波那契建議</span>
                    <span className={styles.fibTrendBadge[fib.trend]}>
                        {fib.trend === 'up' ? '上升回撤' : '下跌反彈'}
                    </span>
                </div>
                {onApplyClick && (
                    <div className={styles.fibCardActions}>
                        <Button
                            size="compact"
                            variant="outline"
                            className={styles.fibActionBtn}
                            onClick={() => onApplyClick(fib)}
                        >
                            <ChartNoAxesGantt size={12} aria-hidden />
                            {hasAiFib ? '更新圖表費波那契' : '套用費波那契到圖表'}
                        </Button>
                        {hasAiFib && onClearClick && (
                            <Button size="compact" variant="ghost" onClick={onClearClick}>
                                <Trash2 size={12} aria-hidden />
                                清除
                            </Button>
                        )}
                    </div>
                )}
            </div>
            <div className={styles.fibAnchorRow}>
                {`${formatFibPrice(fib.start.price)}${startLabel} → ${formatFibPrice(fib.end.price)}${endLabel}`}
            </div>
            <div className={styles.fibLevelsRow}>
                {keyLevels.map((item) => `${item.lvl} ${formatFibPrice(item.price)}`).join(' · ')}
            </div>
            {fib.reason && <div className={styles.fibReason}>{fib.reason}</div>}
            {mismatchHint && <div className={styles.fibMismatchHint}>{mismatchHint}</div>}
        </div>
    );
}

export interface ChartAiNoteEditorProps {
    draft: string;
    baseline: string;
    saving: boolean;
    savedNotice: boolean;
    error: string | null;
    onChange: (value: string) => void;
    onSave: () => void;
}

export function ChartAiNoteEditor({
    draft,
    baseline,
    saving,
    savedNotice,
    error,
    onChange,
    onSave,
}: ChartAiNoteEditorProps) {
    const dirty = draft.trim() !== baseline.trim();

    return (
        <div className={styles.noteCard} data-testid="chart-ai-note-editor">
            <div className={styles.noteHeader}>
                <span className={styles.noteTitle}>
                    <NotebookPen size={12} aria-hidden />
                    <span>交易備註</span>
                </span>
                <span className={styles.noteHint}>Cmd/Ctrl+Enter 儲存</span>
            </div>
            <Textarea
                aria-label="交易備註"
                className={styles.noteTextarea}
                value={draft}
                maxLength={2000}
                placeholder="記錄觀察想法、事後驗證結果或加減碼紀律…"
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !saving && dirty) {
                        e.preventDefault();
                        onSave();
                    }
                }}
            />
            <div className={styles.noteFooter}>
                <div>
                    {error && <span className={styles.noteStatusErr}>{error}</span>}
                    {!error && savedNotice && (
                        <span className={styles.noteStatusOk}>已儲存備註</span>
                    )}
                </div>
                <Button
                    size="compact"
                    variant="outline"
                    disabled={saving || !dirty}
                    onClick={onSave}
                >
                    {savedNotice && !dirty ? <Check size={12} aria-hidden /> : null}
                    {saving ? '儲存中…' : '儲存備註'}
                </Button>
            </div>
        </div>
    );
}
