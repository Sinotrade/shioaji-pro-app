// src/lib/order-outcome.ts — 下單錯誤的三種結果（#249）。
//
// 下單閘道主備切換後，「單已寫出但沒收到確認」會回 HTTP 409
// `OrderOutcomeUnknown`：委託可能已經成立，不能當失敗、也不能重送。
// 「還沒送出」回 503 `NotConnected`：確定沒送出。
//
// Shioaji 1.7.7 sidecar 會把 409 轉成 400（訊息帶 `OrderOutcomeUnknown: ...`），
// 503／504 轉成 500；1.7.8 起原樣回 409／503／504，並在 `details.error_code`
// 帶閘道錯誤碼。兩種都要認：
//   - 結果不確定：409、408、`OrderOutcomeUnknown`（error_code 或訊息）、502／504／其他 5xx、
//     送單逾時（api.ts runWithTimeout 標的 mutationOutcomeUnknown）
//     沒有原因、或原因是閘道錯誤的 400（見 refused400）、
//     不是 `NotConnected` 的 503（後端逾時或出錯被轉成 503，例如美股的「GTRADE unavailable」）、
//     406「Please sign … first.」（模擬環境帳戶未簽署，委託仍可能成立）
//   - 未送出：送出前就擋下（mutationNotStarted）、401 `Token is expired`、`NotConnected`、
//     503 的「STS Service Unavailable」「CA verify service unavailable」（驗章在送單之前）
//   - 其他（券商拒單、4xx 參數錯誤）：下單失敗
//
// 任何結果都不會自動重送；結果不確定時只自動「更新委託」一次做對帳。

import type { AppNotice } from './trade';
import type { Account } from './types/portfolio';
import { isNoTradePermissionError, NO_TRADE_PERMISSION, NO_TRADE_PERMISSION_GUIDANCE, NO_TRADE_PERMISSION_TEXT } from './trade-permission';

export type OrderErrorKind = 'unknown' | 'not-sent' | 'rejected';

export const OUTCOME_UNKNOWN_CODE = 'OrderOutcomeUnknown';
export const NOT_CONNECTED_CODE = 'NotConnected';

/** The sidecar wraps the order gateway's errors in a 400 as `code: message`, also
 * the ones from after the send. A refusal is a reason to read, or one of these
 * codes; without a reason, or with any other code, the order may stand. Same
 * rule as the background engine. */
const REFUSAL_CODES: ReadonlySet<string> = new Set(['EntryReject', 'BadRequest', 'InvalidField', 'MissingAccount', 'AccountNotAllowed', '400', '403', '422']);
function refused400(message: string): boolean {
    if (!message || /^(408|5\d\d)\b|decode 2xx body|response body/.test(message)) return false;
    const code = /^(\w+):/.exec(message)?.[1];
    return code === undefined || REFUSAL_CODES.has(code);
}

/** 下單類 HTTP 回應錯誤要標記哪一種；非下單錯誤回 null（照原樣處理）。 */
export function classifyHttpOrderError(
    status: number,
    errorCode: string | undefined,
    message: string,
): 'unknown' | 'not-sent' | null {
    if (errorCode === OUTCOME_UNKNOWN_CODE || message.includes(OUTCOME_UNKNOWN_CODE)) return 'unknown';
    if (errorCode === NOT_CONNECTED_CODE || message.includes(NOT_CONNECTED_CODE)) return 'not-sent';
    // the simulation's answer for an account not signed yet; the order can stand
    if (status === 406 && /Please sign\b.*\bfirst/.test(message)) return 'unknown';
    if (status === 409 || status === 408 || (status === 400 && !refused400(message.trim()))) return 'unknown';
    // checked before anything is sent
    if (status === 401 && message.includes('Token is expired')) return 'not-sent';
    if (status === 503 && /STS Service Unavailable|CA verify service unavailable/.test(message)) return 'not-sent';
    // the sidecar gave up while the order still waited for a running 更新委託
    if (status === 500 && /(^|: )Waiting for explicit trade reconciliation$/.test(message.trim())) return 'not-sent';
    if (status >= 500) return 'unknown';
    return null;
}

const flag = (e: unknown, key: string) =>
    typeof e === 'object' && e !== null && (e as Record<string, unknown>)[key] === true;

/** 一個下單錯誤屬於哪一種。送出前確定沒送出的（mutationNotStarted）優先。 */
export function classifyOrderError(e: unknown): OrderErrorKind {
    if (flag(e, 'orderRefused')) return 'rejected';
    if (flag(e, 'mutationNotStarted')) return 'not-sent';
    if (flag(e, 'mutationOutcomeUnknown') || flag(e, 'orderOutcomeUnknown')) return 'unknown';
    const message = e instanceof Error ? e.message : String(e ?? '');
    if (message.includes(OUTCOME_UNKNOWN_CODE)) return 'unknown';
    if (message.includes(NOT_CONNECTED_CODE)) return 'not-sent';
    return 'rejected';
}

export const OUTCOME_UNKNOWN_GUIDANCE =
    '委託可能已經成立。請等待委託回報，或到「委託」分頁確認；確認前請勿重新下單。系統會自動更新委託一次。';

/** A stop / take whose result is unknown: it may stand or never have left, and
 * the other side is on hold, so the position may have no protection. */
export const unknownExitText = (word: string) =>
    `這筆${word}可能沒有送出，部位可能沒有保護，請立刻核對委託與持倉（委託也可能已成立，核對前請勿重送）`;
export const EXIT_UNKNOWN_STATUS = '出場結果不明：部位可能沒有保護，請立刻核對委託與持倉（不會自動重送）';

/** 改價／改量用：原委託還在，重點是核對改了沒有 */
export const UPDATE_UNKNOWN_GUIDANCE =
    '修改可能已經生效。請等待委託回報，或到「委託」分頁確認；確認前請勿再改一次，要刪單可以直接刪。系統會自動更新委託一次。';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 下單錯誤的通知內容。`label` 是入口名稱（例：「⚡ 閃電下單」「圖表下單」），
 * 結果不確定的標題一律是「{label}結果不確定」，不會出現「失敗」。
 */
export function orderErrorNotice(label: string, e: unknown, guidance = OUTCOME_UNKNOWN_GUIDANCE): AppNotice & { outcome: OrderErrorKind } {
    const outcome = classifyOrderError(e);
    const detail = errorText(e);
    if (outcome === 'unknown') {
        return { kind: 'err', outcome, title: `${label}結果不確定`, body: `${guidance}（${detail}）` };
    }
    if (outcome === 'not-sent') {
        // 送出前檢查（例如確認後重查融資券）被 403 擋下：同樣說明沒有交易權限與處理方式
        return { kind: 'err', outcome, title: `${label}未送出`, body: isNoTradePermissionError(e) ? NO_TRADE_PERMISSION_TEXT : detail };
    }
    // 金鑰沒有交易權限（HTTP 403）：重試不會好，直接說原因與處理方式
    if (isNoTradePermissionError(e)) {
        return { kind: 'err', outcome, title: `${label}失敗：${NO_TRADE_PERMISSION}`, body: NO_TRADE_PERMISSION_GUIDANCE };
    }
    return { kind: 'err', outcome, title: `${label}失敗`, body: detail };
}

type SentFrom = Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;
const reconcileQueued = new Set<string>();
/** The account an order request went out for (shioaji.ts puts it on its errors). */
const sentFrom = (e: unknown): SentFrom | undefined => (e as { sentFrom?: SentFrom } | null)?.sentFrom;

/**
 * 結果不確定後自動更新委託一次（update_status 對帳）。同一時間多個入口
 * 一起回報時只排一次；不重送任何委託。只讀送單的那個帳戶：伺服器更新委託時
 * 不能送單，期貨、證券接著讀會讓下一張停損等兩次。
 */
export function reconcileAfterUnknownOutcome(account?: SentFrom | null): void {
    const key = account ? `${account.account_type}|${account.broker_id}|${account.account_id}` : '';
    if (reconcileQueued.has(key) || reconcileQueued.has('')) return;
    reconcileQueued.add(key);
    void import('./trading-state')
        .then(({ reconcileOrdersOnce }) => {
            // one that turns unknown while this reads needs its own read
            if (account) reconcileQueued.delete(key);
            return reconcileOrdersOnce(account ?? undefined);
        })
        .catch(() => { /* 對帳失敗由委託分頁的待對帳狀態呈現 */ })
        .finally(() => { reconcileQueued.delete(key); });
}

/** 通知＋（結果不確定時）自動對帳一次。回傳分類，讓呼叫端決定是否停止後續批次。 */
export function reportOrderError(
    label: string,
    e: unknown,
    notify: (n: AppNotice) => void,
    guidance?: string,
): OrderErrorKind {
    const { outcome, ...notice } = orderErrorNotice(label, e, guidance);
    notify(notice);
    if (outcome === 'unknown') reconcileAfterUnknownOutcome(sentFrom(e));
    return outcome;
}
