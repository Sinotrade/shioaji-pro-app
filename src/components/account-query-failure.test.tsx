// 帳務查詢失敗的共用呈現：403 沒有權限說明原因、不給重試；呼叫端給的分類優先
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountQueryFailure } from './account-query-failure';

let view: ReactTestRenderer | undefined;
const text = () => JSON.stringify(view!.toJSON());
const retry = () => view!.root.findAll(node => node.type === 'button');
afterEach(async () => { await act(async () => view?.unmount()); view = undefined; vi.unstubAllGlobals(); });
const render = async (props: Parameters<typeof AccountQueryFailure>[0]) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await act(async () => { view = create(createElement(AccountQueryFailure, props)); });
};

it('403 沒有權限：說明原因與處理方式，不給重試', async () => {
    await render({ what: '交割', error: "403 Token doesn't have permission", onRetry: vi.fn() });
    expect(text()).toContain('此金鑰沒有帳務查詢權限，無法查詢交割');
    expect(text()).toContain('API 管理頁');
    expect(retry()).toHaveLength(0);
});

it('多帳戶合併訊息夾真錯誤（呼叫端給 null）：照舊紅字＋重試，不被開頭的 403 蓋掉', async () => {
    const onRetry = vi.fn();
    await render({ what: '期貨帳務', error: '403 Forbidden；400 invalid account', kind: null, onRetry });
    expect(text()).toContain('期貨帳務資訊查詢失敗');
    expect(text()).not.toContain('沒有帳務查詢權限');
    expect(retry()).toHaveLength(1);
});
