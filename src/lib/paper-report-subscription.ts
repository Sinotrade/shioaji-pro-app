// src/lib/paper-report-subscription.ts — 模擬環境委託回報訂閱未確認（#507）。
//
// 模擬環境的 Solace 斷線超過約一分鐘、sidecar 用快取 token 重連後，paper 回報服務
// 不再確認訂閱，subscribe_trade 回 `503 Paper report subscription was not confirmed`。
// 下單照樣送得出去，但收不到即時回報；重試訂閱不會好，要重新登入才會重建訂閱
// （paper 端的修正另案處理）。只認這段固定文字：其他 503 仍是一般的暫時性失敗。

export const PAPER_REPORT_RELOGIN = '模擬環境委託回報未接上，請重新登入';
export const PAPER_REPORT_RELOGIN_GUIDANCE =
    '模擬伺服器沒有確認委託回報訂閱（常見於斷線重連之後）。下單仍會送出，但收不到即時回報；請到「伺服器」面板重新啟動伺服器，重新登入後即恢復。';

const PAPER_NOT_CONFIRMED = /paper report subscription was not confirmed/i;
const HTTP_503 = /^503(\s|$)/;

/** subscribe_trade 的錯誤是不是 paper 回報服務沒有確認訂閱（HTTP 503）。 */
export function isPaperReportNotConfirmedError(e: unknown): boolean {
    const message = (e instanceof Error ? e.message : typeof e === 'string' ? e : '').trim();
    if (!PAPER_NOT_CONFIRMED.test(message)) return false;
    if (typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number') {
        return (e as { status: number }).status === 503;
    }
    return HTTP_503.test(message);
}
