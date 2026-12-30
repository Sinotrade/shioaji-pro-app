// 歷史查詢失敗時，已經畫好的圖要不要留著（K 線、走勢共用）
import { quotaMessage } from './quote-quota';
import { isUsHistoryUnavailable } from './us/us-history';

/** 暫時沒查到、保留原圖時，通知裡的說明 */
export const HISTORY_KEPT_TEXT = '這次查詢沒有成功（逾時、連線中斷或伺服器錯誤），請稍後再更新歷史';

/**
 * 這次沒查到，不代表沒有資料：逾時、連不上、伺服器 5xx（fetchKbars 會重試的那幾種）。
 * 4xx（權限、參數）、流量用完的空結果（另有說明，見 quotaMessage）、這個版本沒有美股歷史、
 * 連到別的程式的伺服器所以沒有送出（#285）都不算
 */
export function isTemporaryHistoryFailure(error: unknown): boolean {
    if (quotaMessage(error) || isUsHistoryUnavailable(error)) return false;
    const info = error as { status?: unknown; foreignServerBlocked?: unknown } | null;
    if (info?.foreignServerBlocked) return false;
    const text = error instanceof Error ? error.message : String(error);
    const code = typeof info?.status === 'number' ? info.status : Number(/^(\d{3})( |$)/.exec(text)?.[1]);
    return !(code >= 400 && code < 500);
}
