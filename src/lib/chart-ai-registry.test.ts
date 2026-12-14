// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartAiFibProposal, ChartAnalysisRecordSummary, ChartAnalysisResponse } from './chart-ai';
import {
    getCachedChartAiResult,
    isChartAiAgentOpen,
    markChartAiAgentMounted,
    patchChartAiRecord,
    registerChartAiSource,
    removeChartAiRecord,
    resetChartAiRegistryForTest,
    setActiveChartAiSource,
    setCachedChartAiResult,
    setChartAiRecords,
    triggerChartAiAnalysis,
    upsertChartAiRecord,
    useChartAiRegistry,
} from './chart-ai-registry';

function fakeResponse(label: string, recordId: string | null = null): ChartAnalysisResponse {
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
        record_id: recordId,
        saved_at: recordId ? '2026-12-14T13:00:01+08:00' : null,
    };
}

function fakeRecord(id: string, symbol = '2330'): ChartAnalysisRecordSummary {
    return {
        id,
        created_at: '2026-12-14T13:00:00+08:00',
        updated_at: '2026-12-14T13:00:00+08:00',
        symbol,
        name: '台積電',
        security_type: 'STK',
        exchange: 'TSE',
        interval: '5m',
        session_mode: 'all',
        context_key: `${symbol}|5m|all`,
        provider: 'agy',
        provider_label: 'AGY',
        model: 'gemini-4-neon',
        effort: 'low',
        focus: 'overview',
        bias: 'bullish',
        custom_prompt: '',
        quote_close: 1050,
        quote_change_rate: 1.2,
        summary: {
            bias: 'bullish',
            direction: '多方守穩',
            short_plan: '觀望',
            long_plan: '回測偏多',
        },
        fib_retracement: null,
        has_analysis: true,
        used_screenshot: false,
        has_screenshot: false,
        bar_count: 20,
        duration_seconds: 1.0,
        generated_at: '2026-12-14T13:00:00+08:00',
        warnings: [],
        pinned: false,
        note: '',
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

    it('forwards hasAiFib, applyFib, clearAiFib and notifies subscribers when state/capabilities change', () => {
        const { result, unmount } = renderHook(() => useChartAiRegistry());
        const applyFib1 = vi.fn(() => true);
        const clearAiFib1 = vi.fn(() => 1);
        const fibProposal: ChartAiFibProposal = {
            trend: 'up',
            start: { time: 1000, price: 24900, label: '09:00' },
            end: { time: 1300, price: 25150, label: '09:30' },
        };

        let cleanup1!: () => void;
        act(() => {
            cleanup1 = registerChartAiSource({
                id: 'chart-fib',
                contextKey: 'TXF|5m|all',
                symbol: 'TXF',
                interval: '5m',
                sessionMode: 'all',
                hasBars: true,
                hasAiFib: false,
                captureSnapshot: () => null,
                applyFib: applyFib1,
                clearAiFib: clearAiFib1,
            });
        });

        expect(result.current.sources).toHaveLength(1);
        expect(result.current.sources[0]?.hasAiFib).toBe(false);
        expect(result.current.sources[0]?.applyFib?.(fibProposal)).toBe(true);
        expect(applyFib1).toHaveBeenCalledWith(fibProposal);
        expect(result.current.sources[0]?.clearAiFib?.()).toBe(1);
        expect(clearAiFib1).toHaveBeenCalledTimes(1);

        const applyFib2 = vi.fn(() => true);
        let cleanup2!: () => void;
        act(() => {
            cleanup2 = registerChartAiSource({
                id: 'chart-fib',
                contextKey: 'TXF|5m|all',
                symbol: 'TXF',
                interval: '5m',
                sessionMode: 'all',
                hasBars: true,
                hasAiFib: true,
                captureSnapshot: () => null,
                applyFib: applyFib2,
                clearAiFib: clearAiFib1,
            });
        });

        expect(result.current.sources[0]?.hasAiFib).toBe(true);
        expect(result.current.sources[0]?.applyFib?.(fibProposal)).toBe(true);
        expect(applyFib2).toHaveBeenCalledTimes(1);

        cleanup1(); // stale cleanup does not remove newer registration
        expect(result.current.sources).toHaveLength(1);
        act(() => cleanup2());
        expect(result.current.sources).toHaveLength(0);
        unmount();
    });

    it('manages shared analysis records and clears matching cached record_id on removal', () => {
        const { result, unmount } = renderHook(() => useChartAiRegistry());
        expect(result.current.recordsLoaded).toBe(false);
        expect(result.current.recordsTotal).toBe(0);

        const rec1 = fakeRecord('rec-1', '2330');
        const rec2 = fakeRecord('rec-2', 'TXFR1');

        act(() => {
            setCachedChartAiResult({
                key: '2330|5m|all',
                result: fakeResponse('cached', 'rec-1'),
                screenshot: null,
            });
            setChartAiRecords([rec1], 1);
        });
        expect(result.current.recordsLoaded).toBe(true);
        expect(result.current.recordsTotal).toBe(1);
        expect(result.current.records.map((r) => r.id)).toEqual(['rec-1']);

        act(() => {
            upsertChartAiRecord(rec2);
        });
        expect(result.current.recordsTotal).toBe(2);
        expect(result.current.records.map((r) => r.id)).toEqual(['rec-2', 'rec-1']);

        act(() => {
            upsertChartAiRecord({ ...rec2, note: '已更新備註' });
            patchChartAiRecord('rec-1', { pinned: true, note: '星標筆記' });
        });
        expect(result.current.recordsTotal).toBe(2);
        expect(result.current.records.find((r) => r.id === 'rec-2')?.note).toBe('已更新備註');
        expect(result.current.records.find((r) => r.id === 'rec-1')?.pinned).toBe(true);
        expect(result.current.records.find((r) => r.id === 'rec-1')?.note).toBe('星標筆記');

        act(() => {
            removeChartAiRecord('rec-1');
        });
        expect(result.current.recordsTotal).toBe(1);
        expect(result.current.records.map((r) => r.id)).toEqual(['rec-2']);
        expect(getCachedChartAiResult('2330|5m|all')?.result.record_id).toBeNull();
        expect(getCachedChartAiResult('2330|5m|all')?.result.saved_at).toBeNull();

        unmount();
    });

    it('preserves activeSourceId and source ordering across repeated metadata updates on non-first chart', () => {
        const { result, unmount } = renderHook(() => useChartAiRegistry());
        let offA!: () => void;
        let offB1!: () => void;
        let offB2!: () => void;

        act(() => {
            offA = registerChartAiSource({
                id: 'chart-a',
                contextKey: '2330|5m|all',
                symbol: '2330',
                interval: '5m',
                sessionMode: 'all',
                hasBars: true,
                captureSnapshot: () => null,
            });
            offB1 = registerChartAiSource({
                id: 'chart-b',
                contextKey: 'TXFR1|5m|all',
                symbol: 'TXFR1',
                interval: '5m',
                sessionMode: 'all',
                hasBars: true,
                hasAiFib: false,
                captureSnapshot: () => null,
            });
            setActiveChartAiSource('chart-b');
        });

        expect(result.current.activeSourceId).toBe('chart-b');
        expect(result.current.sources.map((s) => s.id)).toEqual(['chart-a', 'chart-b']);

        // Repeated registration without calling cleanup between updates updates in-place
        act(() => {
            offB2 = registerChartAiSource({
                id: 'chart-b',
                contextKey: 'TXFR1|5m|all',
                symbol: 'TXFR1',
                interval: '5m',
                sessionMode: 'all',
                hasBars: true,
                hasAiFib: true,
                captureSnapshot: () => null,
            });
        });

        expect(result.current.activeSourceId).toBe('chart-b');
        expect(result.current.sources.map((s) => s.id)).toEqual(['chart-a', 'chart-b']);
        expect(result.current.sources[1]?.hasAiFib).toBe(true);

        // Stale cleanup is a no-op; final unmount cleanup removes chart-b cleanly
        act(() => offB1());
        expect(result.current.activeSourceId).toBe('chart-b');

        act(() => {
            offB2();
            offA();
        });
        unmount();
    });
});
