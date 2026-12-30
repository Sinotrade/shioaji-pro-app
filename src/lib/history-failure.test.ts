import { describe, expect, it } from 'vitest';
import { isTemporaryHistoryFailure } from './history-failure';
import { EmptyAnswerError } from './quote-quota';
import { foreignServerBlockedError } from './server-read-gate';
import { UsHistoryUnavailable } from './us/us-history';

const http = (status: number, text: string) => Object.assign(new Error(`${status} ${text}`), { status });

describe('isTemporaryHistoryFailure', () => {
    it.each([
        ['伺服器 500', http(500, 'Internal Server Error')],
        ['伺服器 503', http(503, 'Service Unavailable')],
        ['只有訊息帶狀態碼的 502', new Error('502 Bad Gateway')],
        ['逾時', new DOMException('aborted', 'AbortError')],
        ['連不上', new TypeError('Failed to fetch')],
        ['不是 Error 的失敗', 'connection reset'],
    ])('%s：這次沒查到，原本的圖留著', (_name, error) => {
        expect(isTemporaryHistoryFailure(error)).toBe(true);
    });

    it.each([
        ['403', http(403, 'Forbidden')],
        ['400', http(400, 'Bad Request')],
        ['429', http(429, 'Too Many Requests')],
        ['只有訊息帶狀態碼的 403', new Error('403')],
        ['流量用完的空結果', new EmptyAnswerError('used')],
        ['流量查不到的空結果', new EmptyAnswerError('unknown')],
        ['這個版本沒有美股歷史', new UsHistoryUnavailable()],
        ['連到別的程式的伺服器', foreignServerBlockedError(18321)],
    ])('%s：照原本的方式處理', (_name, error) => {
        expect(isTemporaryHistoryFailure(error)).toBe(false);
    });
});
