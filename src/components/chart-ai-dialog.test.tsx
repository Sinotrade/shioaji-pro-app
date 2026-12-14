// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChartAiDialog, type ChartAiCachedEntry, type ChartAiCaptureOptions } from './chart-ai-dialog';
import type { ChartAiFibProposal, ChartAiProvidersResponse, ChartAnalysisResponse } from '../lib/chart-ai';
import { loadChartAiPrefs } from '../lib/chart-ai';
import { resetChartAiRegistryForTest } from '../lib/chart-ai-registry';

const mocks = vi.hoisted(() => ({
    fetchProviders: vi.fn(),
    requestAnalysis: vi.fn(),
}));

vi.mock('../lib/chart-ai', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/chart-ai')>();
    return {
        ...actual,
        fetchChartAiProviders: (...args: unknown[]) => mocks.fetchProviders(...args),
        requestChartAnalysis: (...args: unknown[]) => mocks.requestAnalysis(...args),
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

beforeEach(() => {
    localStorage.clear();
    mocks.fetchProviders.mockReset().mockResolvedValue(providersFixture);
    mocks.requestAnalysis.mockReset().mockResolvedValue(makeResponse());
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
});
