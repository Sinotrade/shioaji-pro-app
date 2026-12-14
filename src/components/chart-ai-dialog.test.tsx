// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartAiDialog, type ChartAiCachedEntry, type ChartAiCaptureOptions } from './chart-ai-dialog';
import type {
    ChartAiFibProposal,
    ChartAiProvidersResponse,
    ChartAnalysisRecordDetail,
    ChartAnalysisRecordSummary,
    ChartAnalysisResponse,
} from '../lib/chart-ai';
import { loadChartAiPrefs } from '../lib/chart-ai';
import { resetChartAiRegistryForTest } from '../lib/chart-ai-registry';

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
                { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
                { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
                { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] },
            ],
            reason: '',
        },
        {
            id: 'gemini_api',
            label: 'Gemini API',
            available: true,
            supports_vision: true,
            supports_effort: false,
            default_model: 'gemini-2.5-flash',
            models: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', efforts: [] }],
            reason: '',
        },
    ],
};

function makeResponse(overrides?: Partial<ChartAnalysisResponse>): ChartAnalysisResponse {
    return {
        provider: 'agy',
        provider_label: 'AGY (Antigravity CLI)',
        model: 'gemini-4-neon-low',
        summary: {
            bias: 'bearish',
            direction: '短線轉弱偏空（跌回 **37,245** 下方）',
            short_plan: '反彈不過 **37,215～37,245** 偏空，目標 **37,034**，停損 **37,255**',
            long_plan: '先觀望，站穩 **37,250** 之上再考慮偏多',
        },
        analysis: '',
        used_screenshot: true,
        bar_count: 60,
        duration_seconds: 4.2,
        generated_at: '2026-12-14T10:30:00+08:00',
        usage: null,
        warnings: [],
        ...overrides,
    };
}

function Harness({
    open = true,
    hasBars = true,
    initialCache = null,
    contextKey = '2330|5m|all',
    hasAiFib = false,
    onApplyFib,
    onClearAiFib,
    onDockToAgent,
}: {
    open?: boolean;
    hasBars?: boolean;
    initialCache?: ChartAiCachedEntry | null;
    contextKey?: string;
    hasAiFib?: boolean;
    onApplyFib?: (fib: ChartAiFibProposal) => boolean;
    onClearAiFib?: () => number;
    onDockToAgent?: () => void;
}) {
    const [cached, setCached] = useState<ChartAiCachedEntry | null>(initialCache);
    return (
        <ChartAiDialog
            open={open}
            onClose={() => {}}
            onDockToAgent={onDockToAgent}
            contextKey={contextKey}
            symbol="2330"
            name="台積電"
            interval="5m"
            sessionMode="all"
            hasBars={hasBars}
            cachedResult={cached}
            onResult={setCached}
            hasAiFib={hasAiFib}
            onApplyFib={onApplyFib}
            onClearAiFib={onClearAiFib}
            captureSnapshot={(options: ChartAiCaptureOptions) => ({
                screenshotUrl: options.includeScreenshot ? 'data:image/png;base64,FAKE' : null,
                payload: {
                    symbol: '2330',
                    name: '台積電',
                    security_type: 'STK',
                    exchange: 'TSE',
                    interval: '5m',
                    session_mode: 'all',
                    provider: options.provider,
                    model: options.model,
                    effort: options.effort,
                    focus: options.focus,
                    custom_prompt: options.customPrompt,
                    candles: [{ time: 1765674000, open: 1000, high: 1010, low: 995, close: 1008, volume: 120 }],
                    indicators: [],
                    drawings: [],
                    screenshot_data_url: options.includeScreenshot ? 'data:image/png;base64,FAKE' : null,
                },
            })}
        />
    );
}

function makeRecordSummary(overrides?: Partial<ChartAnalysisRecordSummary>): ChartAnalysisRecordSummary {
    return {
        id: 'rec-default-1',
        created_at: '2026-12-14T10:30:00+08:00',
        updated_at: '2026-12-14T10:30:00+08:00',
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
        bias: 'bearish',
        custom_prompt: '',
        quote_close: 1008,
        quote_change_rate: 0.8,
        summary: {
            bias: 'bearish',
            direction: '短線轉弱偏空（跌回 **37,245** 下方）',
            short_plan: '反彈不過 **37,215～37,245** 偏空',
            long_plan: '先觀望',
        },
        fib_retracement: null,
        has_analysis: true,
        used_screenshot: true,
        has_screenshot: true,
        bar_count: 60,
        duration_seconds: 4.2,
        generated_at: '2026-12-14T10:30:00+08:00',
        warnings: [],
        pinned: false,
        note: '',
        ...overrides,
    };
}

function makeRecordDetail(overrides?: Partial<ChartAnalysisRecordDetail>): ChartAnalysisRecordDetail {
    return {
        ...makeRecordSummary(overrides),
        analysis: '詳細歷史分析內容',
        usage: null,
        screenshot_data_url: 'data:image/png;base64,FAKE',
        ...overrides,
    };
}

beforeEach(() => {
    localStorage.clear();
    mocks.fetchProviders.mockReset().mockResolvedValue(providersFixture);
    mocks.requestAnalysis.mockReset().mockResolvedValue(makeResponse());
    mocks.fetchRecords.mockReset().mockResolvedValue({ total: 0, items: [] });
    mocks.fetchRecord.mockReset().mockResolvedValue(makeRecordDetail());
    mocks.saveRecord.mockReset().mockResolvedValue(makeRecordDetail({ id: 'rec-manual-1' }));
    mocks.updateRecord.mockReset().mockImplementation(async (id: string, patch: { note?: string; pinned?: boolean }) => (
        makeRecordSummary({
            id,
            ...(patch.note !== undefined ? { note: patch.note } : {}),
            ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        })
    ));
    mocks.deleteRecord.mockReset().mockImplementation(async (id: string) => ({ deleted: true, id }));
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

describe('ChartAiDialog', () => {
    it('renders 3-line bearish summary in order (方向 → 做空 → 做多), collapses details, and copies formatted summary', async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText },
            configurable: true,
        });
        mocks.requestAnalysis.mockResolvedValueOnce(
            makeResponse({ analysis: '補充：量能略萎縮。' }),
        );

        render(<Harness />);

        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: '開始分析' }));
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1));

        const summaryEl = await screen.findByTestId('chart-ai-summary');
        const labels = Array.from(summaryEl.querySelectorAll('span'))
            .map((el) => el.textContent)
            .filter((txt): txt is string => ['方向：', '做空：', '做多：'].includes(txt ?? ''));
        expect(labels).toEqual(['方向：', '做空：', '做多：']);
        expect(summaryEl.querySelector('strong')?.textContent).toBe('37,245');

        // Details are collapsed by default
        expect(screen.queryByText('補充：量能略萎縮。')).toBeNull();
        await user.click(screen.getByRole('button', { name: '展開詳細補充' }));
        expect(screen.getByText('補充：量能略萎縮。')).toBeDefined();

        // Updating cachedResult via onResult must not re-fetch providers.
        expect(mocks.fetchProviders).toHaveBeenCalledTimes(1);

        await user.click(screen.getByRole('button', { name: '複製報告' }));
        expect(writeText).toHaveBeenCalledWith(
            [
                '- 方向：短線轉弱偏空（跌回 **37,245** 下方）',
                '- 做空：反彈不過 **37,215～37,245** 偏空，目標 **37,034**，停損 **37,255**',
                '- 做多：先觀望，站穩 **37,250** 之上再考慮偏多',
                '',
                '補充：量能略萎縮。',
            ].join('\n'),
        );
        expect(await screen.findByText('已複製')).toBeDefined();
    });

    it('orders bullish summary as 方向 → 做多 → 做空 and handles legacy saved full model IDs', async () => {
        localStorage.setItem(
            'fubon.chartAi.prefs.v1',
            JSON.stringify({
                provider: 'agy',
                modelByProvider: { agy: 'gemini-4-neon-high' },
                effort: 'low',
                focus: 'overview',
                includeScreenshot: true,
            }),
        );
        mocks.requestAnalysis.mockResolvedValueOnce(
            makeResponse({
                summary: {
                    bias: 'bullish',
                    direction: '突破站穩 **1,060** 偏多',
                    short_plan: '先觀望，跌破 **1,040** 再轉看空',
                    long_plan: '回測 **1,055** 不破可偏多，目標 **1,085**',
                },
            }),
        );

        const user = userEvent.setup();
        render(<Harness />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: '開始分析' }));
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis.mock.calls[0]![0]).toMatchObject({
            model: 'gemini-4-neon',
            effort: 'high',
        });

        const summaryEl = await screen.findByTestId('chart-ai-summary');
        const labels = Array.from(summaryEl.querySelectorAll('span'))
            .map((el) => el.textContent)
            .filter((txt): txt is string => ['方向：', '做空：', '做多：'].includes(txt ?? ''));
        expect(labels).toEqual(['方向：', '做多：', '做空：']);
    });

    it('filters effort options per model and hides effort selector for models without effort variants', async () => {
        const user = userEvent.setup();
        render(<Harness />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        // Pick Gemini 4 Neon (supports XHigh)
        await user.click(screen.getByRole('combobox', { name: 'AI 模型' }));
        await user.click(await screen.findByRole('option', { name: 'Gemini 4 Neon' }));
        await user.click(screen.getByRole('combobox', { name: '推理強度' }));
        expect(await screen.findByRole('option', { name: '極高（XHigh）' })).toBeDefined();
        await user.click(screen.getByRole('option', { name: '極高（XHigh）' }));

        // Switch to Gemini 4 Carbon (no XHigh -> steps down to High)
        await user.click(screen.getByRole('combobox', { name: 'AI 模型' }));
        await user.click(await screen.findByRole('option', { name: 'Gemini 4 Carbon' }));
        expect(screen.getByRole('combobox', { name: '推理強度' }).textContent).toContain('深度（High）');
        await user.click(screen.getByRole('combobox', { name: '推理強度' }));
        expect(screen.queryByRole('option', { name: '極高（XHigh）' })).toBeNull();
        await user.keyboard('{Escape}');

        // Switch to Orchestrator (no effort support -> hides effort selector)
        await user.click(screen.getByRole('combobox', { name: 'AI 模型' }));
        await user.click(await screen.findByRole('option', { name: 'Orchestrator (Neon)' }));
        expect(screen.queryByRole('combobox', { name: '推理強度' })).toBeNull();
    });

    it('uses cached result on reopen without firing another analysis', async () => {
        const cached: ChartAiCachedEntry = {
            key: '2330|5m|all',
            result: makeResponse({ summary: null, analysis: '### 快取報告\n直接顯示' }),
            screenshot: 'data:image/png;base64,FAKE',
        };
        render(<Harness initialCache={cached} />);

        expect(await screen.findByText('快取報告')).toBeDefined();
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();
    });

    it('switches focus without auto-running, triggers on 開始分析／Enter, and cancels in-flight requests', async () => {
        const user = userEvent.setup();
        render(<Harness />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        const entryExitBtn = screen.getByRole('button', { name: '進出場' });
        await user.click(entryExitBtn);
        expect(entryExitBtn.getAttribute('aria-pressed')).toBe('true');
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: '開始分析' }));
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis.mock.calls[0]![0].focus).toBe('entry_exit');

        const input = screen.getByRole('textbox', { name: '補充分析問題' });
        await user.type(input, '成交量足夠嗎？{Enter}');
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(2));
        expect(mocks.requestAnalysis.mock.calls[1]![0].custom_prompt).toBe('成交量足夠嗎？');

        let capturedSignal: AbortSignal | undefined;
        mocks.requestAnalysis.mockImplementationOnce((_payload: unknown, signal?: AbortSignal) => {
            capturedSignal = signal;
            return new Promise(() => {});
        });
        await user.click(screen.getByRole('button', { name: '重新分析' }));
        const cancelBtn = await screen.findByRole('button', { name: '取消' });
        await user.click(cancelBtn);
        expect(capturedSignal?.aborted).toBe(true);
    });

    it('displays error and alternative retry button when selected engine fails, and falls back legacy gemini_cli prefs', async () => {
        const user = userEvent.setup();
        // Legacy saved gemini_cli falls back cleanly to auto
        localStorage.setItem(
            'fubon.chartAi.prefs.v1',
            JSON.stringify({ provider: 'gemini_cli' }),
        );
        expect(loadChartAiPrefs().provider).toBe('auto');

        localStorage.setItem(
            'fubon.chartAi.prefs.v1',
            JSON.stringify({
                provider: 'gemini_api',
                modelByProvider: {},
                effort: 'low',
                focus: 'overview',
                includeScreenshot: true,
            }),
        );
        mocks.requestAnalysis.mockRejectedValueOnce(new Error('Gemini API 金鑰無效或無權限，請檢查 GEMINI_API_KEY'));
        mocks.requestAnalysis.mockResolvedValueOnce(makeResponse({ provider: 'agy', summary: null, analysis: '改用 AGY 成功' }));

        render(<Harness />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        await user.click(screen.getByRole('button', { name: '開始分析' }));
        expect(await screen.findByRole('alert')).toBeDefined();
        expect(screen.getByText(/Gemini API 金鑰無效或無權限/)).toBeDefined();
        expect(screen.queryByRole('button', { name: /Gemini CLI/ })).toBeNull();

        await user.click(screen.getByRole('button', { name: '改用 AGY (Antigravity CLI) 重試' }));
        expect(await screen.findByText('改用 AGY 成功')).toBeDefined();
    });

    it('guards against missing bars without calling analysis endpoint', async () => {
        render(<Harness hasBars={false} />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();
        expect(screen.getByText(/目前圖表尚無 K 線資料/)).toBeDefined();
        expect((screen.getByRole('button', { name: '開始分析' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('toggles expanded dialog view via 放大 / 還原 and docks via 固定到 AI Agent', async () => {
        const user = userEvent.setup();
        const onDockToAgent = vi.fn();
        render(<Harness onDockToAgent={onDockToAgent} />);

        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis).not.toHaveBeenCalled();

        const expandBtn = screen.getByRole('button', { name: '放大視窗' });
        expect(expandBtn.getAttribute('aria-pressed')).toBe('false');
        expect(expandBtn.textContent).toContain('放大');

        await user.click(expandBtn);
        const restoreBtn = screen.getByRole('button', { name: '還原視窗大小' });
        expect(restoreBtn.getAttribute('aria-pressed')).toBe('true');
        expect(restoreBtn.textContent).toContain('還原');

        await user.click(restoreBtn);
        expect(screen.getByRole('button', { name: '放大視窗' }).getAttribute('aria-pressed')).toBe('false');

        await user.click(screen.getByRole('button', { name: '固定到 AI Agent' }));
        expect(onDockToAgent).toHaveBeenCalledTimes(1);
    });

    it('renders Fibonacci proposal card on normal analysis without auto-drawing, and applies/clears via buttons', async () => {
        const user = userEvent.setup();
        const fibProposal: ChartAiFibProposal = {
            trend: 'up',
            start: { time: 1765674000, price: 1000, label: '12-14 09:00' },
            end: { time: 1765677600, price: 1050, label: '12-14 10:00' },
            reason: '日內起漲低點至早盤高點',
        };
        mocks.requestAnalysis.mockResolvedValueOnce(makeResponse({ fib_retracement: fibProposal }));
        const onApplyFib = vi.fn(() => true);
        const onClearAiFib = vi.fn(() => 1);

        const { rerender } = render(<Harness hasAiFib={false} onApplyFib={onApplyFib} onClearAiFib={onClearAiFib} />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));

        await user.click(screen.getByRole('button', { name: '開始分析' }));
        const fibCard = await screen.findByTestId('chart-ai-fib-card');
        expect(fibCard.textContent).toContain('上升回撤');
        expect(fibCard.textContent).toContain('1,000 (12-14 09:00) → 1,050 (12-14 10:00)');
        expect(fibCard.textContent).toContain('0.382 1,030.9 · 0.5 1,025 · 0.618 1,019.1');
        expect(onApplyFib).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: '套用費波那契到圖表' }));
        expect(onApplyFib).toHaveBeenCalledWith(fibProposal);
        expect((await screen.findByRole('status')).textContent).toContain('已於圖表畫出 AI 費波那契');

        rerender(<Harness hasAiFib={true} onApplyFib={onApplyFib} onClearAiFib={onClearAiFib} />);
        expect(screen.getByRole('button', { name: '更新圖表費波那契' })).toBeDefined();

        await user.click(screen.getByRole('button', { name: '清除 AI 費波那契' }));
        expect(onClearAiFib).toHaveBeenCalledTimes(1);
        expect((await screen.findByRole('status')).textContent).toContain('已清除圖表上的 AI 費波那契');
    });

    it('runs structure analysis and auto-applies Fibonacci when AI 畫費波那契 is clicked, or warns when missing', async () => {
        const user = userEvent.setup();
        const fibProposal: ChartAiFibProposal = {
            trend: 'down',
            start: { time: 1765674000, price: 37300, label: '12-14 09:00' },
            end: { time: 1765677600, price: 37100, label: '12-14 10:00' },
            reason: '早盤高點跌至低點',
        };
        mocks.requestAnalysis
            .mockResolvedValueOnce(makeResponse({ fib_retracement: fibProposal }))
            .mockResolvedValueOnce(makeResponse({ fib_retracement: null }));
        const onApplyFib = vi.fn(() => true);

        render(<Harness onApplyFib={onApplyFib} />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));

        await user.click(screen.getByRole('button', { name: 'AI 畫費波那契' }));
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis.mock.calls[0]![0]).toMatchObject({ focus: 'structure' });
        expect(onApplyFib).toHaveBeenCalledWith(fibProposal);
        expect((await screen.findByRole('status')).textContent).toContain('已於圖表畫出 AI 費波那契');

        await user.click(screen.getByRole('button', { name: 'AI 畫費波那契' }));
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(2));
        expect(onApplyFib).toHaveBeenCalledTimes(1);
        expect((await screen.findByRole('status')).textContent).toContain('未回傳明確的費波那契波段起訖點');
    });

    it('auto-saves analysis by default, supports star/note updates, and allows manual save when autoSave is off', async () => {
        const user = userEvent.setup();
        mocks.requestAnalysis
            .mockResolvedValueOnce(makeResponse({ record_id: 'rec-auto-1', saved_at: '2026-12-14T10:30:01+08:00' }))
            .mockResolvedValueOnce(makeResponse({ record_id: null, saved_at: null }));
        mocks.saveRecord.mockResolvedValueOnce(
            makeRecordDetail({ id: 'rec-manual-9', symbol: '2330', analysis: '' }),
        );

        render(<Harness />);
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));

        const autoSaveCheckbox = screen.getByRole('checkbox', { name: '自動記錄' });
        expect(autoSaveCheckbox.getAttribute('aria-checked')).toBe('true');

        await user.click(screen.getByRole('button', { name: '開始分析' }));
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(1));
        expect(mocks.requestAnalysis.mock.calls[0]![0]).toMatchObject({ save: true });
        expect(await screen.findByTestId('chart-ai-saved-badge')).toBeDefined();
        expect(screen.getByTestId('chart-ai-records-count').textContent).toBe('1');

        // Toggle star and save trade note
        await user.click(screen.getByRole('button', { name: '加入星標' }));
        await waitFor(() => expect(mocks.updateRecord).toHaveBeenCalledWith('rec-auto-1', { pinned: true }));
        expect((await screen.findByRole('button', { name: '取消星標' })).getAttribute('aria-pressed')).toBe('true');

        const noteBox = screen.getByRole('textbox', { name: '交易備註' });
        await user.type(noteBox, '跌破 37245 可放空');
        await user.click(screen.getByRole('button', { name: '儲存備註' }));
        await waitFor(() =>
            expect(mocks.updateRecord).toHaveBeenCalledWith('rec-auto-1', { note: '跌破 37245 可放空' }),
        );
        expect(await screen.findByText('已儲存備註')).toBeDefined();

        // Turn off 自動記錄 -> sends save: false, shows 儲存記錄 button, then manual save works
        await user.click(autoSaveCheckbox);
        await user.click(screen.getByRole('button', { name: '重新分析' }));
        await waitFor(() => expect(mocks.requestAnalysis).toHaveBeenCalledTimes(2));
        expect(mocks.requestAnalysis.mock.calls[1]![0]).toMatchObject({ save: false });

        const manualSaveBtn = await screen.findByRole('button', { name: '儲存記錄' });
        await user.click(manualSaveBtn);
        await waitFor(() => expect(mocks.saveRecord).toHaveBeenCalledTimes(1));
        expect(await screen.findByTestId('chart-ai-saved-badge')).toBeDefined();
        expect(screen.getByTestId('chart-ai-records-count').textContent).toBe('2');
    });

    it('shows 上次記錄 in empty state for matching contextKey and opens its detail directly', async () => {
        const user = userEvent.setup();
        const priorRecord = makeRecordSummary({
            id: 'rec-prior-1',
            context_key: '2330|5m|all',
            summary: {
                bias: 'bullish',
                direction: '守穩 **1,050** 偏多續攻',
                short_plan: '觀望',
                long_plan: '回測偏多',
            },
        });
        mocks.fetchRecords.mockResolvedValue({ total: 1, items: [priorRecord] });
        mocks.fetchRecord.mockResolvedValueOnce(
            makeRecordDetail({
                ...priorRecord,
                analysis: '完整歷史文字補充',
                screenshot_data_url: 'data:image/png;base64,HISTORICAL',
            }),
        );

        render(<Harness />);
        const lastCard = await screen.findByTestId('chart-ai-last-record');
        expect(lastCard.textContent).toContain('上次記錄');
        expect(lastCard.textContent).toContain('守穩 1,050 偏多續攻');

        await user.click(screen.getByRole('button', { name: '檢視該筆記錄' }));
        await waitFor(() => expect(mocks.fetchRecord).toHaveBeenCalledWith('rec-prior-1', expect.any(AbortSignal)));

        expect(await screen.findByRole('button', { name: '返回清單' })).toBeDefined();
        await user.click(screen.getByRole('button', { name: '檢視截圖' }));
        const img = await screen.findByAltText('2330 歷史分析圖表截圖');
        expect(img.getAttribute('src')).toBe('data:image/png;base64,HISTORICAL');
    });

    it('filters history records, enforces chart context match for Fibonacci apply, and handles two-step delete', async () => {
        const user = userEvent.setup();
        const fibProposal: ChartAiFibProposal = {
            trend: 'up',
            start: { time: 1765674000, price: 1000, label: '09:00' },
            end: { time: 1765677600, price: 1050, label: '10:00' },
        };
        const matchRec = makeRecordSummary({
            id: 'rec-match',
            symbol: '2330',
            context_key: '2330|5m|all',
            fib_retracement: fibProposal,
        });
        const otherRec = makeRecordSummary({
            id: 'rec-other',
            symbol: 'TXFR1',
            name: '台指期',
            interval: '15m',
            context_key: 'TXFR1|15m|all',
            fib_retracement: fibProposal,
        });
        mocks.fetchRecords.mockResolvedValue({ total: 2, items: [matchRec, otherRec] });
        const onApplyFib = vi.fn(() => true);

        render(
            <Harness
                initialCache={{
                    key: '2330|5m|all',
                    result: makeResponse({ record_id: 'rec-match', saved_at: '2026-12-14T10:30:00+08:00' }),
                    screenshot: null,
                }}
                onApplyFib={onApplyFib}
            />,
        );
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));

        await user.click(screen.getByRole('tab', { name: /分析記錄/ }));
        const listItems = await screen.findAllByTestId('chart-ai-history-item');
        expect(listItems).toHaveLength(2);

        // Filter by symbol & pinned & keyword
        await user.click(screen.getByRole('button', { name: '僅看 2330' }));
        await waitFor(() =>
            expect(mocks.fetchRecords).toHaveBeenLastCalledWith(
                expect.objectContaining({ symbol: '2330' }),
                expect.any(AbortSignal),
            ),
        );
        await user.click(screen.getByRole('button', { name: '星標' }));
        await waitFor(() =>
            expect(mocks.fetchRecords).toHaveBeenLastCalledWith(
                expect.objectContaining({ symbol: '2330', pinned_only: true }),
                expect.any(AbortSignal),
            ),
        );
        await user.type(screen.getByRole('textbox', { name: '搜尋分析記錄' }), '突破{Enter}');
        await waitFor(() =>
            expect(mocks.fetchRecords).toHaveBeenLastCalledWith(
                expect.objectContaining({ q: '突破' }),
                expect.any(AbortSignal),
            ),
        );

        // Open non-matching context record -> no apply button, shows mismatch hint
        mocks.fetchRecord.mockResolvedValueOnce(makeRecordDetail(otherRec));
        await user.click(screen.getByText(/TXFR1 台指期/));
        expect(await screen.findByText(/目前圖表商品或週期與此記錄不同/)).toBeDefined();
        expect(screen.queryByRole('button', { name: '套用費波那契到圖表' })).toBeNull();

        // Back to list and open matching record -> can apply Fib
        await user.click(screen.getByRole('button', { name: '返回清單' }));
        mocks.fetchRecord.mockResolvedValueOnce(makeRecordDetail(matchRec));
        const listEl = await screen.findByTestId('chart-ai-history-list');
        await user.click(within(listEl).getByText(/2330 台積電/));
        await user.click(await screen.findByRole('button', { name: '套用費波那契到圖表' }));
        expect(onApplyFib).toHaveBeenCalledWith(fibProposal);

        // Back to list and test two-step inline delete on rec-match, verifying live cache record_id clears
        await user.click(screen.getByRole('button', { name: '返回清單' }));
        await user.click(await screen.findByRole('button', { name: '刪除 2330 記錄' }));
        await user.click(screen.getByRole('button', { name: '確認刪除' }));
        await waitFor(() => expect(mocks.deleteRecord).toHaveBeenCalledWith('rec-match'));

        await user.click(screen.getByRole('tab', { name: /即時分析/ }));
        expect(await screen.findByRole('button', { name: '儲存記錄' })).toBeDefined();
    });

    it('does not overwrite newly active chart when an earlier handleManualSave resolves late', async () => {
        const user = userEvent.setup();
        mocks.fetchProviders.mockResolvedValue(providersFixture);
        mocks.fetchRecords.mockResolvedValue({ total: 0, items: [] });

        let resolveSave!: (rec: ChartAnalysisRecordDetail) => void;
        mocks.saveRecord.mockImplementation(
            () =>
                new Promise<ChartAnalysisRecordDetail>((resolve) => {
                    resolveSave = resolve;
                }),
        );

        const recA = makeRecordDetail({
            id: 'rec-late-a',
            symbol: '2330',
            context_key: '2330|5m|all',
        });
        const resA = makeResponse({
            summary: { bias: 'bullish', direction: 'CHART_A_DIRECTION', short_plan: 'A', long_plan: 'A' },
        });
        const resB = makeResponse({
            summary: { bias: 'bearish', direction: 'CHART_B_DIRECTION', short_plan: 'B', long_plan: 'B' },
        });

        const { rerender } = render(
            <ChartAiDialog
                open={true}
                onClose={() => {}}
                contextKey="2330|5m|all"
                symbol="2330"
                name="台積電"
                interval="5m"
                sessionMode="all"
                hasBars={true}
                cachedResult={{ key: '2330|5m|all', result: resA, screenshot: null }}
                onResult={vi.fn()}
                captureSnapshot={() => null}
            />,
        );
        await waitFor(() => expect(mocks.fetchProviders).toHaveBeenCalledTimes(1));
        expect(screen.getByText(/CHART_A_DIRECTION/)).toBeDefined();

        // Trigger manual save on Chart A, then switch dialog context to Chart B before it settles
        await user.click(screen.getByRole('button', { name: '儲存記錄' }));
        expect(mocks.saveRecord).toHaveBeenCalledTimes(1);

        rerender(
            <ChartAiDialog
                open={true}
                onClose={() => {}}
                contextKey="TXFR1|15m|all"
                symbol="TXFR1"
                name="台指期"
                interval="15m"
                sessionMode="all"
                hasBars={true}
                cachedResult={{ key: 'TXFR1|15m|all', result: resB, screenshot: null }}
                onResult={vi.fn()}
                captureSnapshot={() => null}
            />,
        );
        expect(screen.getByText(/CHART_B_DIRECTION/)).toBeDefined();

        // Late resolution for Chart A must NOT replace Chart B's view
        resolveSave(recA);
        await waitFor(() => expect(screen.getByRole('button', { name: '儲存記錄' })).toBeDefined());
        expect(screen.getByText(/CHART_B_DIRECTION/)).toBeDefined();
        expect(screen.queryByText(/CHART_A_DIRECTION/)).toBeNull();
    });
});
