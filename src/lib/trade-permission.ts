// src/lib/trade-permission.ts — 金鑰沒有交易／帳務權限（HTTP 403）的判斷與文案。
//
// sw 對「Token 有效但沒有這項權限」回 HTTP 403（token 無效、過期仍是 401），
// sidecar 原樣轉給 App，連線不會斷，行情與商品檔照常。委託回報訂閱、下單／改單／刪單、
// 帳務查詢收到 403 時重試也不會好，要請使用者到永豐 API 管理頁勾選權限後重新登入。
//
// 以狀態碼判斷，不比對 sw 的 detail 文字（措辭可能改）：
//   - api.ts throwApiError 丟出的錯誤帶數字 `status`
//   - 帳務查詢把錯誤存成字串（useQuery、trading-state），這時只剩 throwApiError 的
//     訊息格式 `${status} ${text}`，認開頭的 403（同 trading-limits-error 認 503 的做法）
// 唯一例外是 App／sidecar 自己產生的 403，它們與金鑰權限無關，要保留原本的拒絕原因：
//   - sidecar（rshioaji server/http）Agent Harness 的 capability 驗證失敗：
//     "Missing agent capability"、"Agent capability ..."、"Agent harness verifier ..."、
//     "Unable to read mutation/control payload"
//   - sidecar 的跨站防護："Forbidden: Host is not a loopback address"、"Forbidden: cross-..."
//   - 桌面原生層："此視窗無權呼叫 Agent 原生命令"
// 這份排除清單是我們自己的程式產生的固定文字；sw 的 403 不會用這些字樣。

export const NO_TRADE_PERMISSION = '此金鑰沒有交易權限';
export const NO_TRADE_PERMISSION_GUIDANCE =
    '請至永豐「API 管理頁」為這把金鑰勾選「交易」權限，再重啟伺服器重新登入。行情與商品資料不受影響。';
/** 一行版（原因＋處理方式），給只有一段內文可放的地方：美股委託、鋪單跟隨、整零價差 */
export const NO_TRADE_PERMISSION_TEXT = `${NO_TRADE_PERMISSION}。${NO_TRADE_PERMISSION_GUIDANCE}`;

export const NO_ACCOUNT_PERMISSION = '此金鑰沒有帳務查詢權限';
export const NO_ACCOUNT_PERMISSION_GUIDANCE =
    '請至永豐「API 管理頁」確認這把金鑰已勾選「帳務」與「交易」權限，再重啟伺服器重新登入。';

const HTTP_403 = /^403(\s|$)/;
const LOCAL_DENIAL = /\bagent (capability|harness)\b|missing agent capability|unable to read (mutation|control) payload|^403\s+Forbidden:\s|此視窗無權呼叫/i;

/** 這個錯誤是不是 sidecar 轉來的 HTTP 403（金鑰沒有這項權限）；App／sidecar 自己的拒絕不算。 */
export function isNoTradePermissionError(e: unknown): boolean {
    const message = (e instanceof Error ? e.message : typeof e === 'string' ? e : '').trim();
    let forbidden: boolean;
    if (typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number') {
        forbidden = (e as { status: number }).status === 403;
    } else {
        forbidden = HTTP_403.test(message);
    }
    return forbidden && !LOCAL_DENIAL.test(message);
}

/**
 * 模擬環境不做券商後台的暫時性分類，但 403 沒有權限一樣要說明；
 * 給「sim ? null : classify」的呼叫端用。
 */
export function permissionKindOnly(message: string | null | undefined): 'permission' | null {
    return message && isNoTradePermissionError(message) ? 'permission' : null;
}

/** 帳務查詢被 403 擋下時的一行提示（不附重試）。 */
export function noAccountPermissionText(what: string): string {
    return `${NO_ACCOUNT_PERMISSION}，無法查詢${what}`;
}

/** 改單、刪單等交易操作被 403 擋下時的通知（下單走 order-outcome 的 orderErrorNotice）。 */
export function noTradePermissionNotice(action: string): { kind: 'err'; title: string; body: string } {
    return { kind: 'err', title: `${action}失敗：${NO_TRADE_PERMISSION}`, body: NO_TRADE_PERMISSION_GUIDANCE };
}
