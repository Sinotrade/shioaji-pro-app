// src/lib/server-mode-ready.ts — 手動送單前先確認伺服器是模擬還是正式。
//
// 重新連線後到 /info 回應前模式是未知的。這時按下送出：先問一次 /info（最多約 1 秒），
// 確認了而且和之前相同就照送，否則不送並說明原因。刪單與減量不經過這裡（未知時仍可操作）；
// 自動觸發的停損停利有自己的環境檢查（protection-env），也不經過這裡。

import { getRiskSettings } from './risk';
import { knownServerInfo, type ServerModeGuard } from './server-info-store';
import { fetchInfo } from './shioaji';

/** 問 /info 最多等這麼久 */
export const MODE_CONFIRM_MS = 1_000;

const known = () => typeof knownServerInfo()?.simulation === 'boolean';
const notStarted = (message: string) => Object.assign(new Error(message), { mutationNotStarted: true as const });

/**
 * 按下送出後的第一步。模式已知：不發請求；和 `same` 記下時不同就丟錯。
 * 未知：問一次 /info，確認不了、或和 `same` 記下時不同就丟錯（還沒送出任何東西）。
 * `same` 要在按下的當下先記好。
 * `dialog`：這個動作接著會照設定跳委託確認視窗。有開時視窗自己顯示模式、由使用者按確認，這裡不比對。
 * 平倉、反手不可以帶：數量來自按下時那個模式的持倉，模式不同就一律不送；
 * 通過後就以這裡確認的模式為準，之後確認視窗再得知別的模式也不送。
 */
export async function ensureServerMode(same: ServerModeGuard, { notDone = '這筆沒有送出', dialog = false } = {}): Promise<void> {
    const refuseOther = () => {
        if (!same() && !(dialog && getRiskSettings().confirmManualOrders)) throw notStarted(`伺服器目前是${knownServerInfo()?.simulation ? '模擬' : '正式'}環境，${notDone}；確認後請重新操作`);
        if (!dialog) same.rebaseIfUnknown();
    };
    if (known()) return refuseOther();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            (async () => { await fetchInfo(); })().catch(() => undefined),
            new Promise<void>(resolve => { timer = setTimeout(resolve, MODE_CONFIRM_MS); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
    if (!known()) throw notStarted(`還無法確認伺服器是模擬還是正式環境，${notDone}；請稍後再試`);
    refuseOther();
}
