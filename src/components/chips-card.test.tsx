// @vitest-environment happy-dom
// 籌碼卡：沒有查到的處置、融資券與券源不可寫成「正常」或「不能融券」
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), quota: vi.fn(), base: '' }));
vi.mock('../lib/api', () => ({ apiGet: m.apiGet, apiPost: m.apiPost }));
vi.mock('../lib/runtime', async (original) => ({ ...await original<object>(), getApiBase: () => m.base }));
vi.mock('../lib/quote-quota', async (original) => ({ ...await original<object>(), checkQuoteQuota: m.quota }));

import { ChipsCard, fetchChips } from './chips-card';
import { isQuotaUsedText } from '../lib/quote-quota';
import type { ContractInfo } from '../lib/types/contract';

const C = { security_type: 'STK', exchange: 'TSE', code: '2330', day_trade: 'Yes' } as ContractInfo;
let CREDIT = { stock_id: '2330', system: 'ALL', margin_unit: 10, short_unit: 5, margin_loan_ratio: 60, short_margin_ratio: 90 };
let room: unknown = 100;
let n = 0;

beforeEach(() => {
    m.base = `http://server-${++n}`; // 每個測試一台新的伺服器：不共用查詢快取與稍早的名單
    room = 100;
    CREDIT = { ...CREDIT, short_unit: 5, short_margin_ratio: 90 };
    m.quota.mockReset().mockResolvedValue('left');
    m.apiGet.mockReset().mockResolvedValue({ code: ['9999'] });
    m.apiPost.mockReset().mockImplementation(async (path: string) =>
        path.endsWith('credit_enquire') ? [CREDIT] : [{ code: '2330', short_stock_source: room }]);
});

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.useRealTimers(); });
async function show() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(<ChipsCard contract={C} />));
    await vi.waitFor(() => act(async () => { expect(host.textContent).toContain('當沖資格'); }));
}
/** 標籤 → 內容 */
const tiles = () => Object.fromEntries([...host.querySelectorAll('span')].filter(e => e.nextElementSibling?.tagName === 'SPAN' && !e.previousElementSibling)
    .map(e => [e.textContent, e.nextElementSibling!.textContent]));

describe('處置名單', () => {
    it.each([[{}], [null], [{ code: null }], [{ code: '2330' }], [{ code: [] }]])('%j：無法確認', async (body) => {
        m.apiGet.mockResolvedValue(body);
        const data = await fetchChips(C);
        expect(data.punished).toBeNull();
        expect(data.errors).toHaveLength(1);
    });

    it('有名單：在名單上是處置股，不在是正常', async () => {
        expect(await fetchChips(C)).toMatchObject({ punished: false, errors: [] });
        m.apiGet.mockResolvedValue({ code: ['2330'] });
        expect(await fetchChips(C)).toMatchObject({ punished: true, errors: [] });
        expect(m.quota).not.toHaveBeenCalled();
    });

    it('之後讀到空的：沿用今天稍早的名單並說明；隔天、08:00 後、換伺服器都不沿用', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-23T07:00:00+08:00'));
        m.apiGet.mockResolvedValue({ code: ['2330'] });
        await fetchChips(C);
        m.apiGet.mockResolvedValue({ code: [] });
        const kept = await fetchChips(C);
        expect(kept.punished).toBe(true);
        expect(kept.errors).toEqual(['沒有查到處置名單', '處置狀態是今天稍早查到的']);
        m.quota.mockResolvedValue('used');
        const used = await fetchChips(C);
        expect(used.punished).toBe(true);
        expect(isQuotaUsedText(used.errors[0])).toBe(true);
        expect(used.errors[1]).toBe('處置狀態是今天稍早查到的');
        const base = m.base;
        m.base = 'http://other';
        expect((await fetchChips(C)).punished).toBeNull();
        m.base = base;
        vi.setSystemTime(new Date('2026-12-23T08:01:00+08:00'));
        expect((await fetchChips(C)).punished).toBeNull();
        vi.setSystemTime(new Date('2026-12-24T00:01:00+08:00'));
        expect((await fetchChips(C)).punished).toBeNull();
    });
});

it('全部查到空的、流量用完：都寫無法確認，只說流量用完', async () => {
    m.apiGet.mockResolvedValue({ code: [] });
    m.apiPost.mockResolvedValue([]);
    m.quota.mockResolvedValue('used');
    await show();
    expect(tiles()).toMatchObject({
        '處置': '無法確認', '融資成數 / 餘額單位': '無法確認', '融券成數 / 餘額單位': '無法確認', '融券券源（公司剩餘）': '無法確認',
    });
    expect(isQuotaUsedText(host.querySelector('[role=status]')?.textContent)).toBe(true);
});

it.each([[0, '0（或沒有查到）'], [1200, '1,200'], [null, '無法確認']])('券源 %j 寫「%s」', async (value, text) => {
    room = value;
    await show();
    expect(tiles()).toMatchObject({ '處置': '正常', '融券券源（公司剩餘）': text });
    expect(host.textContent).not.toContain('借券');
});

it('融券成數或單位是 0：說明也可能是沒有查到', async () => {
    CREDIT = { ...CREDIT, short_unit: 0, short_margin_ratio: 0 };
    await show();
    expect(tiles()).toMatchObject({ '融資成數 / 餘額單位': '60% / 10', '融券成數 / 餘額單位': '0% / 0（或沒有查到）' });
});

it('融資券有好幾列：只用總計（ALL），不用第一列也不加總；沒有總計就無法確認', async () => {
    const regions = [{ ...CREDIT, system: '北區', margin_unit: 3 }, { ...CREDIT, system: '南區', margin_unit: 4 }];
    let rows = [...regions, CREDIT];
    m.apiPost.mockImplementation(async (path: string) =>
        path.endsWith('credit_enquire') ? rows : [{ code: '2330', short_stock_source: 100 }]);
    expect((await fetchChips(C)).credit?.margin_unit).toBe(10);
    rows = regions;
    const data = await fetchChips(C);
    expect(data.credit).toBeUndefined();
    expect(data.errors).toEqual(['沒有查到融資券資料']);
});

it('面板一直開著：電腦睡過一晚、過了 08:00 自動重查，不留昨天的「正常」', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-12-22T22:30:00+08:00'));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root!.render(<ChipsCard contract={C} />); await vi.advanceTimersByTimeAsync(10); });
    expect(tiles()['處置']).toBe('正常');
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    expect(m.apiGet).toHaveBeenCalledTimes(1);
    m.apiGet.mockResolvedValue({ code: [] });
    vi.setSystemTime(new Date('2026-12-23T08:30:00+08:00')); // 睡著時計時器不走
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(m.apiGet).toHaveBeenCalledTimes(2);
    expect(tiles()['處置']).toBe('無法確認');
});
