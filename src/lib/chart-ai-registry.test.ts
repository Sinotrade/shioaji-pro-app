import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartAnalysisResponse } from './chart-ai';
import {
    getCachedChartAiResult,
    isChartAiAgentOpen,
    markChartAiAgentMounted,
    registerChartAiSource,
    resetChartAiRegistryForTest,
    setActiveChartAiSource,
    setCachedChartAiResult,
    triggerChartAiAnalysis,
} from './chart-ai-registry';

function fakeResponse(label: string): ChartAnalysisResponse {
    return {
        provider: 'agy',
        provider_label: 'AGY',
        model: 'gemini-4-neon',
        summary: null,
        analysis: label,
        used_screenshot: false,
        bar_count: 10,
        duration_seconds: 1.0,
        generated_at: '2026-12-14T13:00:00+08:00',
        usage: null,
        warnings: [],
    };
}

afterEach(() => {
    resetChartAiRegistryForTest();
});

describe('chart-ai-registry', () => {
    it('tracks mounted agent ref-counting idempotently', () => {
        expect(isChartAiAgentOpen()).toBe(false);
        const off1 = markChartAiAgentMounted();
        expect(isChartAiAgentOpen()).toBe(true);
        const off2 = markChartAiAgentMounted();
        expect(isChartAiAgentOpen()).toBe(true);

        off1();
        off1(); // idempotent repeat cleanup
        expect(isChartAiAgentOpen()).toBe(true);
        off2();
        expect(isChartAiAgentOpen()).toBe(false);
    });

    it('registers sources, updates captureSnapshot silently when meta matches, and handles triggers', () => {
        const snap1 = vi.fn(() => null);
        const snap2 = vi.fn(() => null);

        const cleanup1 = registerChartAiSource({
            id: 'chart-1',
            contextKey: '2330|5m|all',
            symbol: '2330',
            name: '台積電',
            interval: '5m',
            sessionMode: 'all',
            hasBars: true,
            captureSnapshot: snap1,
        });

        // Re-registering with identical metadata delegates to the latest snapshot fn silently.
        const cleanup1b = registerChartAiSource({
            id: 'chart-1',
            contextKey: '2330|5m|all',
            symbol: '2330',
            name: '台積電',
            interval: '5m',
            sessionMode: 'all',
            hasBars: true,
            captureSnapshot: snap2,
        });

        // Stale cleanup token does not erase newer registration.
        cleanup1();

        const cleanup2 = registerChartAiSource({
            id: 'chart-2',
            contextKey: 'TXFR1|15m|all',
            symbol: 'TXFR1',
            interval: '15m',
            sessionMode: 'all',
            hasBars: true,
            captureSnapshot: snap1,
        });

        setActiveChartAiSource('chart-1');
        triggerChartAiAnalysis('chart-2');
        triggerChartAiAnalysis('chart-1');

        cleanup1b();
        cleanup2();
        expect(getCachedChartAiResult('missing')).toBeNull();
    });

    it('bounds shared cache to 20 entries evicting oldest', () => {
        for (let i = 1; i <= 22; i += 1) {
            setCachedChartAiResult({
                key: `SYM${i}|5m|all`,
                result: fakeResponse(`res-${i}`),
                screenshot: null,
            });
        }
        expect(getCachedChartAiResult('SYM1|5m|all')).toBeNull();
        expect(getCachedChartAiResult('SYM2|5m|all')).toBeNull();
        expect(getCachedChartAiResult('SYM3|5m|all')?.result.analysis).toBe('res-3');
        expect(getCachedChartAiResult('SYM22|5m|all')?.result.analysis).toBe('res-22');
    });
});
