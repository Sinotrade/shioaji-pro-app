// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    buildAnalysisExportFilename,
    deleteChartAnalysisRecord,
    fetchChartAnalysisRecord,
    fetchChartAnalysisRecords,
    formatAnalysisRecordMarkdown,
    formatRecordTimestamp,
    loadChartAiPrefs,
    saveChartAnalysisRecord,
    stripInlineMarkdown,
    updateChartAnalysisRecord,
} from './chart-ai';

afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('chart-ai helpers & record API client', () => {
    it('loads legacy prefs without autoSave defaulting to true, and preserves autoSave=false', () => {
        localStorage.setItem(
            'fubon.chartAi.prefs.v1',
            JSON.stringify({
                provider: 'agy',
                modelByProvider: { agy: 'gemini-4-neon' },
                effort: 'medium',
                focus: 'structure',
                includeScreenshot: true,
            }),
        );
        expect(loadChartAiPrefs().autoSave).toBe(true);

        localStorage.setItem(
            'fubon.chartAi.prefs.v1',
            JSON.stringify({
                provider: 'agy',
                modelByProvider: {},
                effort: 'low',
                focus: 'overview',
                includeScreenshot: false,
                autoSave: false,
            }),
        );
        const prefs = loadChartAiPrefs();
        expect(prefs.autoSave).toBe(false);
        expect(prefs.includeScreenshot).toBe(false);
    });

    it('formats Taipei timestamps and strips inline markdown safely', () => {
        expect(formatRecordTimestamp('2026-12-14T15:30:00+08:00', 'short')).toBe('12/14 15:30');
        expect(formatRecordTimestamp('2026-12-14T15:30:00+08:00', 'full')).toBe('2026/12/14 15:30');
        expect(formatRecordTimestamp('not-a-date')).toBe('not-a-date');
        expect(formatRecordTimestamp('')).toBe('—');

        expect(stripInlineMarkdown('跌回 **37,245** 下方，參考 `MA20` 與 [支撐](https://x)  ')).toBe(
            '跌回 37,245 下方，參考 MA20 與 支撐',
        );
    });

    it('builds structured Markdown report and sanitized export filename', () => {
        const md = formatAnalysisRecordMarkdown({
            symbol: 'TXFR1',
            name: '台指期',
            interval: '5m',
            session_mode: 'all',
            generated_at: '2026-12-14T15:30:00+08:00',
            focus: 'entry_exit',
            provider_label: 'AGY (Antigravity CLI)',
            model: 'gemini-4-neon-low',
            quote_close: 25120,
            quote_change_rate: 0.85,
            custom_prompt: '回測可進場嗎？',
            summary: {
                bias: 'bullish',
                direction: '守穩 **25,080** 偏多',
                short_plan: '跌破 **25,050** 轉弱',
                long_plan: '回測 **25,100** 偏多，停損 **25,060**',
            },
            fib_retracement: {
                trend: 'up',
                start: { time: 1765674000, price: 25000, label: '09:00' },
                end: { time: 1765677600, price: 25200, label: '10:00' },
                reason: '早盤起漲波段',
            },
            analysis: '補充：量能溫和放大。',
            note: '待回測 0.382 觀察承接。',
            bar_count: 60,
            duration_seconds: 2.3,
            used_screenshot: true,
        });

        expect(md).toContain('# TXFR1 台指期 · AI K 線分析記錄');
        expect(md).toContain('- 時間：2026/12/14 15:30');
        expect(md).toContain('- 當時報價：25,120 (+0.85%)');
        expect(md).toContain('- 提問：回測可進場嗎？');
        expect(md.indexOf('- 做多：')).toBeLessThan(md.indexOf('- 做空：'));
        expect(md).toContain('0.382 25,123.6 · 0.5 25,100 · 0.618 25,076.4');
        expect(md).toContain('## 詳細分析\n\n補充：量能溫和放大。');
        expect(md).toContain('## 交易備註\n\n待回測 0.382 觀察承接。');

        expect(buildAnalysisExportFilename('TXF/R1', '5 m', '2026-12-14T15:30:00+08:00')).toBe(
            'fubon-ai-TXF_R1-5_m-20261214-1530.md',
        );
    });

    it('sends query params and Content-Type: application/json on record CRUD requests', async () => {
        const fetchMock = vi.fn().mockImplementation(() => (
            Promise.resolve(new Response(JSON.stringify({ total: 0, items: [], deleted: true, id: 'rec1' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }))
        ));
        vi.stubGlobal('fetch', fetchMock);

        await fetchChartAnalysisRecords({
            symbol: '2330',
            pinned_only: true,
            q: '台積電',
            limit: 20,
            offset: 5,
        });
        const [listUrl, listInit] = fetchMock.mock.calls[0]!;
        expect(String(listUrl)).toContain('/api/v1/ai/chart-analyses?');
        expect(String(listUrl)).toContain('symbol=2330');
        expect(String(listUrl)).toContain('pinned_only=true');
        expect(String(listUrl)).toContain('limit=20');
        expect(String(listUrl)).toContain('offset=5');
        expect(listInit.method).toBe('GET');

        await fetchChartAnalysisRecord('rec-1');
        expect(String(fetchMock.mock.calls[1]![0])).toContain('/api/v1/ai/chart-analyses/rec-1');

        await saveChartAnalysisRecord({
            symbol: '2330',
            name: '台積電',
            security_type: 'STK',
            exchange: 'TSE',
            interval: '5m',
            session_mode: 'all',
            provider: 'agy',
            provider_label: 'AGY',
            model: 'gemini-4-neon',
            effort: 'low',
            focus: 'overview',
            custom_prompt: '',
            analysis: '測試',
            used_screenshot: false,
            bar_count: 10,
            duration_seconds: 1.0,
            generated_at: '2026-12-14T15:30:00+08:00',
        });
        expect(fetchMock.mock.calls[2]![1]).toMatchObject({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
        });

        await updateChartAnalysisRecord('rec-1', { note: '更新', pinned: true });
        expect(fetchMock.mock.calls[3]![1]).toMatchObject({
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
        });

        await deleteChartAnalysisRecord('rec-1');
        expect(fetchMock.mock.calls[4]![1]).toMatchObject({
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
        });
    });
});
