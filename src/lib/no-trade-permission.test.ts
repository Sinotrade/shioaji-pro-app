// 金鑰沒有交易權限：sw 回 HTTP 403（token 無效、過期仍是 401），sidecar 原樣轉來。
// 下單、改單、刪單、帳務查詢要說「此金鑰沒有交易／帳務權限」與處理方式，不能叫使用者重試。
// 只認狀態碼：detail 文字換了一樣要認；其他狀態碼帶 permission 字樣也不能誤認。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiPost } from './api';
import { orderErrorNotice } from './order-outcome';
import { cancellationSummary } from './trade-mutations';
import type { Trade } from './types/order';
import { classifyAccountQueryError } from './trading-limits-error';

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
});
