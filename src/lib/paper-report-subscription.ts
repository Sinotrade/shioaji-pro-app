// src/lib/paper-report-subscription.ts — 模擬環境委託回報訂閱失敗的分類、自動重試與狀態（#507）。
//
// paper 回報服務對 subscribe_trade 有兩種失敗：
//   - 503 `Paper report subscription was not confirmed`：paper-report 沒及時確認、或 Redis
//     暫時失敗，設計上可以重試。用同一個 token 依 1s、2s、4s 自動重試，期間只顯示安靜的狀態。
//   - 401 `PAPER_SESSION_INVALID`：paper 登入已失效，重試不會好，要新的登入憑證。
// 401、或 503 重試三次仍失敗時，提示「委託回報未接上」（每個 sidecar instance 一次，由 boot 判斷）。
// SDK 1.8.1 重啟 sidecar 會沿用快取 token（token_reuse_until_next_maintenance），
// 單純重啟伺服器通常拿不到新 token，所以不叫使用者重啟。
// 只認這兩段固定文字：其他 503／401 照舊是一般的訂閱失敗。

export const PAPER_REPORT_RETRYING = '回報訂閱暫時失敗，正在重試';
export const PAPER_REPORT_DOWN = '模擬環境委託回報未接上';
export const PAPER_REPORT_DOWN_GUIDANCE =
    '下單仍會送出，但收不到即時回報。每日 08:30 維護後會自動恢復；急用可重新登入取得新的登入憑證。';
/** 一行版：委託／持倉分頁的狀態文字 */
export const PAPER_REPORT_DOWN_TEXT = `${PAPER_REPORT_DOWN}：${PAPER_REPORT_DOWN_GUIDANCE}`;

/** 第一次 503 之後的重試間隔（共三次） */
export const PAPER_REPORT_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000];

/** 回報未接上的通知。
 *  TODO(#507 重新登入)：之後的「重新登入」按鈕接在這裡（stop sidecar → 刪 token_pool → start），
 *  待 owner 決定；AppNotice 目前沒有 action 欄位，也還沒有對應的原生命令。 */
export function paperReportDownNotice(): { kind: 'err'; title: string; body: string } {
    return { kind: 'err', title: PAPER_REPORT_DOWN, body: PAPER_REPORT_DOWN_GUIDANCE };
}

const PAPER_NOT_CONFIRMED = /paper report subscription was not confirmed/i;
const PAPER_SESSION_INVALID = /\bPAPER_SESSION_INVALID\b/;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : '').trim();
/** api.ts throwApiError 的錯誤帶數字 status；只剩字串時認開頭的 `${status} ` */
function statusOf(e: unknown, message: string): number | null {
    if (typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number') {
        return (e as { status: number }).status;
    }
    const match = /^(\d{3})(\s|$)/.exec(message);
    return match ? Number(match[1]) : null;
}

/** 503：paper 回報服務沒有及時確認訂閱，可以用同一個 token 重試。 */
export function isPaperReportNotConfirmedError(e: unknown): boolean {
    const message = messageOf(e);
    return PAPER_NOT_CONFIRMED.test(message) && statusOf(e, message) === 503;
}

/** 401 PAPER_SESSION_INVALID：paper 登入已失效，要新的 token。 */
export function isPaperSessionInvalidError(e: unknown): boolean {
    const message = messageOf(e);
    return PAPER_SESSION_INVALID.test(message) && statusOf(e, message) === 401;
}

const PENDING = 'paperReportPending';
/** boot 丟給 trading-state 的錯誤：有帳戶的模擬回報還沒接上（重試中或已放棄） */
export function paperReportPendingError(): Error {
    return Object.assign(new Error(PAPER_REPORT_RETRYING), { [PENDING]: true });
}
/** 這個訂閱錯誤是不是模擬回報的 503／401（或 boot 的彙總錯誤） */
export function isPaperReportError(e: unknown): boolean {
    return (typeof e === 'object' && e !== null && PENDING in e)
        || isPaperReportNotConfirmedError(e) || isPaperSessionInvalidError(e);
}

// ---- 每個帳戶的狀態 ----

export type PaperReportStatus = 'retrying' | 'down';
/** changed：狀態變了；recovered：有帳戶訂閱成功，且已沒有帳戶在重試或未接上 */
export type PaperReportEvent = 'changed' | 'recovered';
const statuses = new Map<string, PaperReportStatus>();
/** changed 帶 error：重試遇到不可重試的其他錯誤（例如 403）而放棄 */
type Listener = (event: PaperReportEvent, error?: unknown) => void;
const listeners = new Set<Listener>();
function emit(event: PaperReportEvent, error?: unknown) { listeners.forEach(l => l(event, error)); }

export function onPaperReportStatus(listener: Listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
/** 整體狀態：有任何帳戶未接上就是 down，否則有帳戶在重試就是 retrying */
export function paperReportStatus(): PaperReportStatus | null {
    const all = [...statuses.values()];
    return all.includes('down') ? 'down' : all.length ? 'retrying' : null;
}
export function paperReportStatusText(): string | null {
    const status = paperReportStatus();
    return status === 'down' ? PAPER_REPORT_DOWN_TEXT : status === 'retrying' ? PAPER_REPORT_RETRYING : null;
}
/** 單一帳戶的狀態（boot 判斷這一輪訂閱是否還有帳戶沒接上） */
export function paperReportAccountStatus(key: string): PaperReportStatus | null {
    return statuses.get(key) ?? null;
}
/** 帳戶已不在可交易清單：停掉它的重試、清掉它的狀態 */
export function prunePaperReport(keep: readonly string[]) {
    for (const key of [...new Set([...statuses.keys(), ...retries.keys()])]) if (!keep.includes(key)) cancelRun(key);
}
export function markPaperReportDown(key: string) {
    statuses.set(key, 'down');
    emit('changed');
}
/** 這個帳戶的訂閱被伺服器接受了 */
export function markPaperReportUp(key: string) {
    if (!statuses.delete(key)) return;
    emit(statuses.size ? 'changed' : 'recovered');
}

// ---- 自動重試 ----

/** 一次重試的結果：cancelled 表示伺服器停了、換了 instance／模式或帳戶已不可用，不再重試 */
export type PaperRetryOutcome = 'ok' | 'cancelled' | { error: unknown };
type RetryRun = { cancelled: boolean; timer?: ReturnType<typeof setTimeout> };
const retries = new Map<string, RetryRun>();

export function isPaperReportRetrying(key: string) { return retries.has(key); }
let disposed = false;
/** HMR：停掉所有重試，之後不再排新的 */
export function disposePaperReportRetries() { disposed = true; cancelPaperReportRetries(); }
/** 健康檢查確認這個帳戶已訂閱：停掉它的重試，狀態視同成功 */
export function settlePaperReport(key: string) {
    const run = retries.get(key);
    if (run) { run.cancelled = true; if (run.timer) clearTimeout(run.timer); retries.delete(key); }
    markPaperReportUp(key);
}

/** 這個帳戶第一次 503 之後開始重試。同一個帳戶已在重試就不再開（不重疊），回傳 false。
 *  重試用完或遇到不可重試的錯誤時，呼叫 onGiveUp(最後的錯誤)。 */
export function startPaperReportRetry(
    key: string,
    /** isCancelled：送出前再確認這次重試沒被取消（等待健康檢查期間可能已被別的路徑結束） */
    attempt: (isCancelled: () => boolean) => Promise<PaperRetryOutcome>,
    onGiveUp: (error: unknown) => void,
    delays: readonly number[] = PAPER_REPORT_RETRY_DELAYS_MS,
): boolean {
    if (retries.has(key) || disposed) return false;
    const run: RetryRun = { cancelled: false };
    retries.set(key, run);
    statuses.set(key, 'retrying');
    emit('changed');
    const giveUp = (error: unknown) => {
        retries.delete(key);
        if (isPaperReportNotConfirmedError(error) || isPaperSessionInvalidError(error)) statuses.set(key, 'down');
        else statuses.delete(key); // 其他錯誤照一般訂閱失敗處理
        emit('changed', statuses.has(key) ? undefined : error);
        onGiveUp(error);
    };
    const step = (index: number) => {
        run.timer = setTimeout(() => { void (async () => {
            run.timer = undefined;
            if (run.cancelled) return;
            let outcome: PaperRetryOutcome;
            try { outcome = await attempt(() => run.cancelled); } catch (error) { outcome = { error }; }
            if (run.cancelled) return;
            if (outcome === 'ok') { retries.delete(key); markPaperReportUp(key); return; }
            if (outcome === 'cancelled') { cancelRun(key); return; }
            if (isPaperReportNotConfirmedError(outcome.error) && index + 1 < delays.length) step(index + 1);
            else giveUp(outcome.error);
        })(); }, delays[index]);
    };
    step(0);
    return true;
}

function cancelRun(key: string) {
    const run = retries.get(key);
    if (run) { run.cancelled = true; if (run.timer) clearTimeout(run.timer); retries.delete(key); }
    if (statuses.delete(key)) emit('changed');
}

/** 伺服器停止、重啟（換 instance）或模式變更：停掉所有重試，清掉狀態 */
export function cancelPaperReportRetries() {
    for (const run of retries.values()) { run.cancelled = true; if (run.timer) clearTimeout(run.timer); }
    retries.clear();
    if (statuses.size) { statuses.clear(); emit('changed'); }
}
