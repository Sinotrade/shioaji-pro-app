// src/lib/trade-permission.ts — 金鑰沒有交易／帳務權限（HTTP 403）的判斷與文案。
//
// sw 對「Token 有效但沒有這項權限」回 HTTP 403（token 無效、過期仍是 401），
// sidecar 原樣轉給 App，連線不會斷，行情與商品檔照常。委託回報訂閱、下單／改單／刪單、
// 帳務查詢收到 403 時重試也不會好，要請使用者到永豐 API 管理頁勾選權限後重新登入。
//
// 只看狀態碼，不比對 detail 文字（sw 的 detail 措辭可能改）：
//   - api.ts throwApiError 丟出的錯誤帶數字 `status`
//   - 帳務查詢把錯誤存成字串（useQuery、trading-state），這時只剩 throwApiError 的
//     訊息格式 `${status} ${text}`，認開頭的 403（同 trading-limits-error 認 503 的做法）

export const NO_TRADE_PERMISSION = '此金鑰沒有交易權限';
export const NO_TRADE_PERMISSION_GUIDANCE =
    '請至永豐「API 管理頁」為這把金鑰勾選「交易」權限，再重啟伺服器重新登入。行情與商品資料不受影響。';

export const NO_ACCOUNT_PERMISSION = '此金鑰沒有帳務查詢權限';
export const NO_ACCOUNT_PERMISSION_GUIDANCE =
    '請至永豐「API 管理頁」確認這把金鑰已勾選「帳務」與「交易」權限，再重啟伺服器重新登入。';

const HTTP_403 = /^403(\s|$)/;

/** 這個錯誤是不是 sidecar 轉來的 HTTP 403（金鑰沒有這項權限）。 */
export function isNoTradePermissionError(e: unknown): boolean {
    if (typeof e === 'object' && e !== null) {
        const status = (e as { status?: unknown }).status;
        if (typeof status === 'number') return status === 403;
    }
    const message = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
    return HTTP_403.test(message.trim());
}

/** 帳務查詢被 403 擋下時的一行提示（不附重試）。 */
export function noAccountPermissionText(what: string): string {
    return `${NO_ACCOUNT_PERMISSION}，無法查詢${what}`;
}

/** 改單、刪單等交易操作被 403 擋下時的通知（下單走 order-outcome 的 orderErrorNotice）。 */
export function noTradePermissionNotice(action: string): { kind: 'err'; title: string; body: string } {
    return { kind: 'err', title: `${action}失敗：${NO_TRADE_PERMISSION}`, body: NO_TRADE_PERMISSION_GUIDANCE };
}
