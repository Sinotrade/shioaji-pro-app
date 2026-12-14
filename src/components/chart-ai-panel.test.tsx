// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartAiPanel } from './chart-ai-panel';
import type {
    ChartAiFibProposal,
    ChartAiProvidersResponse,
    ChartAnalysisRecordDetail,
    ChartAnalysisRecordSummary,
    ChartAnalysisResponse,
} from '../lib/chart-ai';
import {
    isChartAiAgentOpen,
    registerChartAiSource,
    resetChartAiRegistryForTest,
    setCachedChartAiResult,
    triggerChartAiAnalysis,
    type ChartAiCaptureOptions,
} from '../lib/chart-ai-registry';
import { panelUnavailable } from '../lib/fubon-support';
import type { ServerInfo } from '../lib/shioaji';

const mocks = vi.hoisted(() => ({
    fetchProviders: vi.fn(),
    requestAnalysis: vi.fn(),
    fetchRecords: vi.fn(),
    fetchRecord: vi.fn(),
    saveRecord: vi.fn(),
    updateRecord: vi.fn(),
    deleteRecord: vi.fn(),
}));

vi.mock('../lib/chart-ai', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/chart-ai')>();
    return {
        ...actual,
        fetchChartAiProviders: (...args: unknown[]) => mocks.fetchProviders(...args),
        requestChartAnalysis: (...args: unknown[]) => mocks.requestAnalysis(...args),
        fetchChartAnalysisRecords: (...args: unknown[]) => mocks.fetchRecords(...args),
        fetchChartAnalysisRecord: (...args: unknown[]) => mocks.fetchRecord(...args),
        saveChartAnalysisRecord: (...args: unknown[]) => mocks.saveRecord(...args),
        updateChartAnalysisRecord: (...args: unknown[]) => mocks.updateRecord(...args),
        deleteChartAnalysisRecord: (...args: unknown[]) => mocks.deleteRecord(...args),
    };
});

const providersFixture: ChartAiProvidersResponse = {
    default_provider: 'agy',
    providers: [
        {
            id: 'agy',
            label: 'AGY (Antigravity CLI)',
            available: true,
            supports_vision: true,
            supports_effort: true,
            default_model: '',
            models: [
                { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high'] },
            ],
            reason: '',
        },
    ],
};

function makeResponse(symbol = '2330', text = '短線震盪整理'): ChartAnalysisResponse {
    return {
        provider: 'agy',
        provider_label: 'AGY (Antigravity CLI)',
        model: 'gemini-4-neon-low',
        summary: {
            bias: 'neutral',
            direction: `${symbol} ${text}`,
            short_plan: '觀望',
            long_plan: '回測守穩再看多',
        },
        analysis: '',
        used_screenshot: false,
        bar_count: 60,
        duration_seconds: 1.5,
        generated_at: '2026-12-14T13:20:00+08:00',
        usage: null,
        warnings: [],
    };
}

function registerSampleChart(
    id: string,
    symbol: string,
    name: string,
    interval = '5m',
    fibHooks?: {
        hasAiFib?: boolean;
        applyFib?: (fib: ChartAiFibProposal) => boolean;
        clearAiFib?: () => number;
    },
) {
    return registerChartAiSource({
        id,
        contextKey: `${symbol}|${interval}|all`,
        symbol,
        name,
        interval,
        sessionMode: 'all',
        hasBars: true,
        ...(fibHooks?.hasAiFib !== undefined ? { hasAiFib: fibHooks.hasAiFib } : {}),
        ...(fibHooks?.applyFib ? { applyFib: fibHooks.applyFib } : {}),
        ...(fibHooks?.clearAiFib ? { clearAiFib: fibHooks.clearAiFib } : {}),
        captureSnapshot: (options: ChartAiCaptureOptions) => ({
            screenshotUrl: null,
            payload: {
                symbol,
                name,
                security_type: 'STK',
                exchange: 'TSE',
                interval,
                session_mode: 'all',
                provider: options.provider,
                model: options.model,
                effort: options.effort,
                focus: options.focus,
                custom_prompt: options.customPrompt,
                candles: [{ time: 1765674000, open: 1000, high: 1010, low: 995, close: 1008, volume: 120 }],
                indicators: [],
                drawings: [],
                screenshot_data_url: null,
            },
        }),
    });
}

function makePanelRecordSummary(overrides?: Partial<ChartAnalysisRecordSummary>): ChartAnalysisRecordSummary {
    return {
        id: 'panel-rec-1',
        created_at: '2026-12-14T13:20:00+08:00',
        updated_at: '2026-12-14T13:20:00+08:00',
        symbol: '2330',
        name: '台積電',
        security_type: 'STK',
        exchange: 'TSE',
        interval: '5m',
        session_mode: 'all',
        context_key: '2330|5m|all',
        provider: 'agy',
        provider_label: 'AGY (Antigravity CLI)',
        model: 'gemini-4-neon-low',
        effort: 'low',
        focus: 'overview',
        bias: 'neutral',
        custom_prompt: '',
        quote_close: 1008,
        quote_change_rate: 0.4,
        summary: {
            bias: 'neutral',
            direction: '2330 短線震盪整理',
            short_plan: '觀望',
            long_plan: '回測守穩再看多',
        },
        fib_retracement: null,
        has_analysis: true,
        used_screenshot: false,
        has_screenshot: false,
        bar_count: 60,
        duration_seconds: 1.5,
        generated_at: '2026-12-14T13:20:00+08:00',
        warnings: [],
        pinned: false,
        note: '',
        ...overrides,
    };
}

function makePanelRecordDetail(overrides?: Partial<ChartAnalysisRecordDetail>): ChartAnalysisRecordDetail {
    return {
        ...makePanelRecordSummary(overrides),
        analysis: '面板無 K 線時亦可檢視歷史完整文字',
        usage: null,
        screenshot_data_url: null,
        ...overrides,
    };
}

beforeEach(() => {
    localStorage.clear();
    mocks.fetchProviders.mockReset().mockResolvedValue(providersFixture);
    mocks.requestAnalysis.mockReset().mockImplementation(async (payload: { symbol: string }) => (
        makeResponse(payload.symbol)
    ));
    mocks.fetchRecords.mockReset().mockResolvedValue({ total: 0, items: [] });
    mocks.fetchRecord.mockReset().mockResolvedValue(makePanelRecordDetail());
    mocks.saveRecord.mockReset().mockResolvedValue(makePanelRecordDetail({ id: 'panel-rec-saved' }));
    mocks.updateRecord.mockReset().mockResolvedValue(makePanelRecordSummary());
    mocks.deleteRecord.mockReset().mockResolvedValue({ deleted: true, id: 'panel-rec-1' });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
});

afterEach(() => {
    cleanup();
    resetChartAiRegistryForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('ChartAiPanel & assistant availability', () => {
    it('enables assistant panel for Fubon Web mode', () => {
        expect(panelUnavailable('assistant', { broker: 'fubon', mode: 'paper' } as ServerInfo)).toBeUndefined();
    });

    it('renders empty state when no K-line chart is registered', () => {
        render(<ChartAiPanel />);
        expect(isChartAiAgentOpen()).toBe(true);
        expect(screen.getByText('尚未偵測到 K 線圖')).toBeDefined();
        expect(screen.getByText(/請先在版面中開啟至少一個「K 線圖」面板/)).toBeDefined();
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();
    });

    it('shows shared cache immediately without auto-running, and runs on click', async () => {
        const user = userEvent.setup();
        setCachedChartAiResult({
            key: '2330|5m|all',
            result: makeResponse('2330', '共享快取結果'),
            screenshot: null,
        });
        registerSampleChart('chart-1', '2330', '台積電');

        render(<ChartAiPanel />);

        expect(await screen.findByText(/2330 共享快取結果/)).toBeDefined();
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        mocks.requestAnalysis.mockResolvedValueOnce(makeResponse('2330', '重新整理判讀'));
        await user.click(screen.getByRole('button', { name: '重新分析' }));
        expect(await screen.findByText(/2330 重新整理判讀/)).toBeDefined();
        expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1);
    });

    it('switches among multiple charts, runs on toolbar trigger, and opens expanded zoom dialog', async () => {
        const user = userEvent.setup();
        registerSampleChart('chart-a', '2330', '台積電', '5m');
        registerSampleChart('chart-b', 'TXFR1', '台指期', '15m');
        setCachedChartAiResult({
            key: 'TXFR1|15m|all',
            result: makeResponse('TXFR1', '夜盤震盪'),
            screenshot: null,
        });

        render(<ChartAiPanel />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        const selector = screen.getByRole('combobox', { name: '分析目標 K 線' });
        await user.click(selector);
        await user.click(await screen.findByRole('option', { name: /TXFR1/ }));
        expect(await screen.findByText(/TXFR1 夜盤震盪/)).toBeDefined();

        // Simulate clicking "AI 分析" on chart-a while AI Agent panel is open.
        mocks.requestAnalysis.mockResolvedValueOnce(makeResponse('2330', '由工具列觸發即時分析'));
        act(() => {
            triggerChartAiAnalysis('chart-a');
        });
        expect(await screen.findByText(/2330 由工具列觸發即時分析/)).toBeDefined();
        expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1);

        // Open expanded modal directly from panel zoom button (uses shared cache without extra API call).
        await user.click(screen.getByRole('button', { name: '放大檢視 AI 分析' }));
        expect(await screen.findByRole('dialog', { name: 'AI K 線分析 2330' })).toBeDefined();
        expect(screen.getByRole('button', { name: '還原視窗大小' }).getAttribute('aria-pressed')).toBe('true');
        expect(screen.queryByRole('button', { name: '固定到 AI Agent' })).toBeNull();
        expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1);
    });

    it('forwards applyFib and clearAiFib across ChartAiPanel and its expanded zoom dialog', async () => {
        const user = userEvent.setup();
        const applyFib = vi.fn(() => true);
        const clearAiFib = vi.fn(() => 1);
        const fibProposal: ChartAiFibProposal = {
            trend: 'up',
            start: { time: 1765674000, price: 25000, label: '09:00' },
            end: { time: 1765675800, price: 25200, label: '09:30' },
        };
        setCachedChartAiResult({
            key: 'TXFR1|5m|all',
            result: { ...makeResponse('TXFR1', '多方格局'), fib_retracement: fibProposal },
            screenshot: null,
        });
        registerSampleChart('chart-fib', 'TXFR1', '台指期', '5m', {
            hasAiFib: false,
            applyFib,
            clearAiFib,
        });

        render(<ChartAiPanel />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));

        // Apply directly from the panel card
        await user.click(screen.getByRole('button', { name: '套用費波那契到圖表' }));
        expect(applyFib).toHaveBeenCalledWith(fibProposal);

        // Simulate source notifying panel that AI Fib now exists on the chart
        act(() => {
            registerSampleChart('chart-fib', 'TXFR1', '台指期', '5m', {
                hasAiFib: true,
                applyFib,
                clearAiFib,
            });
        });

        // Expanded zoom dialog sees the updated hasAiFib state and clearAiFib handler
        await user.click(screen.getByRole('button', { name: '放大檢視 AI 分析' }));
        const dialog = await screen.findByRole('dialog', { name: 'AI K 線分析 TXFR1' });
        expect(dialog).toBeDefined();
        const clearButtons = screen.getAllByRole('button', { name: '清除 AI 費波那契' });
        await user.click(clearButtons[clearButtons.length - 1]!);
        expect(clearAiFib).toHaveBeenCalledTimes(1);
    });

    it('allows browsing and opening historical analysis records even when no chart is registered', async () => {
        const user = userEvent.setup();
        const saved = makePanelRecordSummary({ id: 'panel-empty-rec', symbol: '2330', name: '台積電' });
        mocks.fetchRecords.mockResolvedValue({ total: 1, items: [saved] });
        mocks.fetchRecord.mockResolvedValueOnce(
            makePanelRecordDetail({ ...saved, analysis: '歷史完整復盤內容' }),
        );

        render(<ChartAiPanel />);
        expect(await screen.findByText('尚未偵測到 K 線圖')).toBeDefined();
        expect(await screen.findByTestId('chart-ai-records-count')).toBeDefined();

        await user.click(screen.getByRole('tab', { name: /分析記錄/ }));
        await user.click(await screen.findByText(/2330 台積電/));
        await waitFor(() => expect(mocks.fetchRecord).toHaveBeenCalledWith('panel-empty-rec', expect.any(AbortSignal)));
        await user.click(await screen.findByRole('button', { name: '展開詳細補充' }));
        expect(screen.getByText('歷史完整復盤內容')).toBeDefined();
    });

    it('synchronizes prefs changes between docked ChartAiPanel and zoomed ChartAiDialog', async () => {
        const user = userEvent.setup();
        registerSampleChart('chart-sync', '2330', '台積電', '5m');

        render(<ChartAiPanel />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));

        // Open zoomed dialog while docked panel stays mounted
        await user.click(screen.getByRole('button', { name: '放大檢視 AI 分析' }));
        await screen.findByRole('dialog', { name: 'AI K 線分析 2330' });

        // Both docked panel (aria-hidden behind modal) and zoomed dialog render the same checkboxes
        const autoSaveBoxes = screen.getAllByRole('checkbox', { name: '自動記錄', hidden: true });
        expect(autoSaveBoxes).toHaveLength(2);
        expect(autoSaveBoxes[0]!.getAttribute('aria-checked')).toBe('true');
        expect(autoSaveBoxes[1]!.getAttribute('aria-checked')).toBe('true');

        // Uncheck in zoomed dialog (last element) -> docked panel updates too
        await user.click(autoSaveBoxes[1]!);
        expect(autoSaveBoxes[0]!.getAttribute('aria-checked')).toBe('false');
        expect(autoSaveBoxes[1]!.getAttribute('aria-checked')).toBe('false');

        // Switch focus in zoomed dialog -> docked panel focus button mirrors pressed state
        const entryButtons = screen.getAllByRole('button', { name: '進出場', hidden: true });
        expect(entryButtons).toHaveLength(2);
        await user.click(entryButtons[1]!);
        expect(entryButtons[0]!.getAttribute('aria-pressed')).toBe('true');
        expect(entryButtons[1]!.getAttribute('aria-pressed')).toBe('true');

        // Close zoomed dialog and toggle screenshot in docked panel -> keeps autoSave=false & focus='entry_exit'
        await user.click(screen.getByRole('button', { name: '關閉 AI K 線分析' }));
        await user.click(screen.getByRole('checkbox', { name: '附帶圖表截圖' }));
        expect(screen.getByRole('checkbox', { name: '自動記錄' }).getAttribute('aria-checked')).toBe('false');
        expect(screen.getByRole('button', { name: '進出場' }).getAttribute('aria-pressed')).toBe('true');
    });
});
