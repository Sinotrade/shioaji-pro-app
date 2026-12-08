// 金鑰沒有交易權限：sw 回 HTTP 403（token 無效、過期仍是 401），sidecar 原樣轉來。
// 下單、改單、刪單、帳務查詢要說「此金鑰沒有交易／帳務權限」與處理方式，不能叫使用者重試。
// 以狀態碼判斷：detail 文字換了一樣要認；其他狀態碼帶 permission 字樣也不能誤認。
// App／sidecar 自己產生的 403（Agent Harness、跨站防護）保留原本的拒絕原因。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiPost } from './api';
import { orderErrorNotice } from './order-outcome';
import { cancellationSummary } from './trade-mutations';
import type { Trade } from './types/order';
import { classifyAccountQueryError, pickAccountQueryError } from './trading-limits-error';

afterEach(() => { vi.unstubAllGlobals(); });

const reply = (status: number, message: string) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
        JSON.stringify({ code: status, message }),
        { status, headers: { 'Content-Type': 'application/json' } },
    )));
};
const failure = async (path: string, status: number, message: string) => {
    reply(status, message);
    return apiPost(path, {}).then(() => { throw new Error('expected rejection'); }, (e: unknown) => e);
};

describe('HTTP 403 from the sidecar (key without trade permission)', () => {
    it('keeps the status on the thrown error', async () => {
        const e = await failure('/api/v1/order/place_order', 403, "Token doesn't have permission");
        expect(e).toMatchObject({ status: 403 });
        expect(e).not.toMatchObject({ mutationOutcomeUnknown: true });
    });

    it.each(["Token doesn't have permission", 'Forbidden', ''])('order failure says the key has no trade permission (detail %j)', async detail => {
        const e = await failure('/api/v1/order/place_order', 403, detail);
        const notice = orderErrorNotice('下單', e);
        expect(notice.outcome).toBe('rejected');
        expect(notice.title).toBe('下單失敗：此金鑰沒有交易權限');
        expect(notice.body).toContain('API 管理頁');
        expect(notice.body).toContain('「交易」權限');
        expect(notice.body).not.toContain('重試');
    });

    it.each([401, 400])('HTTP %i with a permission-like detail stays an ordinary failure', async status => {
        const e = await failure('/api/v1/order/place_order', status, "Token doesn't have permission");
        const notice = orderErrorNotice('下單', e);
        expect(notice.title).toBe('下單失敗');
        expect(notice.body).not.toContain('沒有交易權限');
    });

    it('cancel summary reports refused cancels as no permission, not unknown outcome', async () => {
        const e = await failure('/api/v1/order/cancel_order', 403, "Token doesn't have permission");
        const summary = cancellationSummary([{ status: 'rejected', reason: e }]);
        expect(summary.kind).toBe('err');
        expect(summary.body).toContain('此金鑰沒有交易權限，未刪單 1 筆');
        expect(summary.body).not.toContain('失敗或結果未知');
        expect(summary.body).not.toContain('重試');
    });

    it('cancel summary still counts a confirmed cancel next to a refused one', async () => {
        const e = await failure('/api/v1/order/cancel_order', 403, 'Forbidden');
        const cancelled = { status: { status: 'Cancelled' } } as unknown as Trade;
        const summary = cancellationSummary([{ status: 'fulfilled', value: cancelled }, { status: 'rejected', reason: e }]);
        expect(summary.body).toContain('已確認取消 1 筆');
        expect(summary.body).toContain('未刪單 1 筆');
    });

    it('account queries classify the stored 403 message as a permission problem', async () => {
        const e = await failure('/api/v1/portfolio/account_balance', 403, "Token doesn't have permission");
        expect(classifyAccountQueryError((e as Error).message)).toBe('permission');
        const unauthorized = await failure('/api/v1/portfolio/account_balance', 401, "Token doesn't have permission");
        expect(classifyAccountQueryError((unauthorized as Error).message)).toBeNull();
    });

    // App／sidecar 自己的 403（Agent Harness capability、跨站防護、原生視窗權限）與金鑰權限無關
    it.each([
        'Missing agent capability',
        'Agent capability has already been used',
        'Agent harness verifier is not available',
        'Unable to read mutation payload',
        'Forbidden: cross-site request to the local server',
        '此視窗無權呼叫 Agent 原生命令',
    ])('keeps the local denial reason for 403 %j', async detail => {
        const e = await failure('/api/v1/order/place_order', 403, detail);
        const notice = orderErrorNotice('下單', e);
        expect(notice.title).toBe('下單失敗');
        expect(notice.body).toContain(detail);
        expect(classifyAccountQueryError((e as Error).message)).toBeNull();
    });

    it('a mixed batch surfaces a real error first, then no permission, before transient failures', () => {
        const transient = new Error('503 Service Unavailable');
        const denied = new Error("403 Token doesn't have permission");
        const broken = new Error('500 Query error: session disconnected');
        expect(pickAccountQueryError([transient, denied])).toBe(denied);
        expect(pickAccountQueryError([transient, denied, broken])).toBe(broken);
    });
});

describe('美股委託（usErrorText）', () => {
    it('403 說明沒有交易權限與處理方式；其他拒單照原文去掉狀態碼', async () => {
        const { usErrorText } = await import('./us/us-api');
        const text = usErrorText(await failure('/api/v1/order/place_order', 403, 'Forbidden'));
        expect(text).toContain('此金鑰沒有交易權限');
        expect(text).toContain('API 管理頁');
        expect(text).not.toContain('Forbidden');
        expect(usErrorText(await failure('/api/v1/order/place_order', 400, '價格錯誤'))).toBe('價格錯誤');
    });
});

describe('送出前檢查被 403 擋下（mutationNotStarted）', () => {
    it('標題維持「未送出」，內文說明沒有交易權限與處理方式', () => {
        const e = Object.assign(new Error('403 Forbidden'), { mutationNotStarted: true });
        const notice = orderErrorNotice('下單', e);
        expect(notice.outcome).toBe('not-sent');
        expect(notice.title).toBe('下單未送出');
        expect(notice.body).toContain('此金鑰沒有交易權限');
        expect(notice.body).toContain('API 管理頁');
        expect(notice.body).not.toContain('Forbidden');
    });
    it('其他未送出原因照原文', () => {
        const notice = orderErrorNotice('下單', Object.assign(new Error('確認期間帳戶已變更'), { mutationNotStarted: true }));
        expect(notice).toMatchObject({ title: '下單未送出', body: '確認期間帳戶已變更' });
    });
});
