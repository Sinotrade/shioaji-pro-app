import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Module = typeof import('./paper-report-subscription');
let m: Module;

const notConfirmed = () => Object.assign(new Error('503 Paper report subscription was not confirmed'), { status: 503 });
const sessionInvalid = () => Object.assign(new Error('401 PAPER_SESSION_INVALID: Paper 登入已失效，請重新登入。'), { status: 401 });

beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    m = await import('./paper-report-subscription');
});
afterEach(() => { vi.useRealTimers(); });

describe('模擬回報訂閱錯誤分類 (#507)', () => {
    it('503 not confirmed 可重試；其他 503 不算', () => {
        expect(m.isPaperReportNotConfirmedError(notConfirmed())).toBe(true);
        expect(m.isPaperReportNotConfirmedError('503 Paper report subscription was not confirmed')).toBe(true);
        expect(m.isPaperReportNotConfirmedError(Object.assign(new Error('503 Service Unavailable'), { status: 503 }))).toBe(false);
        expect(m.isPaperReportNotConfirmedError(Object.assign(new Error('Paper report subscription was not confirmed'), { status: 500 }))).toBe(false);
    });
    it('401 PAPER_SESSION_INVALID 是登入失效；其他 401 不算', () => {
        expect(m.isPaperSessionInvalidError(sessionInvalid())).toBe(true);
        expect(m.isPaperSessionInvalidError('401 PAPER_SESSION_INVALID: Paper 登入已失效，請重新登入。')).toBe(true);
        expect(m.isPaperSessionInvalidError(Object.assign(new Error('401 Unauthorized'), { status: 401 }))).toBe(false);
        expect(m.isPaperReportNotConfirmedError(sessionInvalid())).toBe(false);
    });
    it('通知文案不叫使用者重啟伺服器', () => {
        const notice = m.paperReportDownNotice();
        expect(notice.title).toBe('模擬環境委託回報未接上');
        expect(`${notice.title}：${notice.body}`).toBe('模擬環境委託回報未接上：下單仍會送出，但收不到即時回報。每日 08:30 維護後會自動恢復；急用可重新登入取得新的登入憑證。');
        expect(notice.body).not.toContain('重新啟動');
    });
});

describe('startPaperReportRetry (#507)', () => {
    it('依 1s、2s、4s 重試三次，仍失敗才放棄並標成未接上', async () => {
        const attempt = vi.fn(async () => ({ error: notConfirmed() }));
        const giveUp = vi.fn();
        expect(m.startPaperReportRetry('S:a', attempt, giveUp)).toBe(true);
        expect(m.paperReportStatusText()).toBe('回報訂閱暫時失敗，正在重試');
        await vi.advanceTimersByTimeAsync(999);
        expect(attempt).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(attempt).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1999);
        expect(attempt).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(attempt).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(3999);
        expect(giveUp).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(attempt).toHaveBeenCalledTimes(3);
        expect(giveUp).toHaveBeenCalledOnce();
        expect(m.paperReportStatus()).toBe('down');
        expect(m.isPaperReportRetrying('S:a')).toBe(false);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(attempt).toHaveBeenCalledTimes(3);
    });

    it('重試成功就清掉狀態並發出 recovered', async () => {
        const events: string[] = [];
        m.onPaperReportStatus(e => events.push(e));
        const attempt = vi.fn().mockResolvedValueOnce({ error: notConfirmed() }).mockResolvedValueOnce('ok');
        const giveUp = vi.fn();
        m.startPaperReportRetry('S:a', attempt, giveUp);
        await vi.advanceTimersByTimeAsync(3000);
        expect(attempt).toHaveBeenCalledTimes(2);
        expect(m.paperReportStatus()).toBeNull();
        expect(events.at(-1)).toBe('recovered');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(attempt).toHaveBeenCalledTimes(2);
        expect(giveUp).not.toHaveBeenCalled();
    });

    it('重試中遇到 401 立刻放棄，不再等下一次', async () => {
        const attempt = vi.fn(async () => ({ error: sessionInvalid() }));
        const giveUp = vi.fn();
        m.startPaperReportRetry('S:a', attempt, giveUp);
        await vi.advanceTimersByTimeAsync(1000);
        expect(giveUp).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
        expect(m.paperReportStatus()).toBe('down');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(attempt).toHaveBeenCalledOnce();
    });

    it('同一帳戶不重疊；不同帳戶各自重試', async () => {
        const a = vi.fn(async () => ({ error: notConfirmed() }));
        const b = vi.fn(async () => 'ok' as const);
        expect(m.startPaperReportRetry('S:a', a, vi.fn())).toBe(true);
        expect(m.startPaperReportRetry('S:a', a, vi.fn())).toBe(false);
        expect(m.startPaperReportRetry('F:b', b, vi.fn())).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(a).toHaveBeenCalledOnce();
        expect(b).toHaveBeenCalledOnce();
        expect(m.isPaperReportRetrying('S:a')).toBe(true);
        expect(m.isPaperReportRetrying('F:b')).toBe(false);
        expect(m.paperReportStatus()).toBe('retrying');
    });

    it('cancelPaperReportRetries 停掉排定的重試並清掉狀態', async () => {
        const attempt = vi.fn(async () => ({ error: notConfirmed() }));
        const giveUp = vi.fn();
        m.startPaperReportRetry('S:a', attempt, giveUp);
        await vi.advanceTimersByTimeAsync(1000);
        m.cancelPaperReportRetries();
        expect(m.paperReportStatus()).toBeNull();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(attempt).toHaveBeenCalledOnce();
        expect(giveUp).not.toHaveBeenCalled();
    });

    it('取消時正在送的那一次，結果回來也不再排下一次', async () => {
        let finish!: (v: { error: unknown }) => void;
        const attempt = vi.fn(() => new Promise<{ error: unknown }>(r => { finish = r; }));
        const giveUp = vi.fn();
        m.startPaperReportRetry('S:a', attempt, giveUp);
        await vi.advanceTimersByTimeAsync(1000);
        m.cancelPaperReportRetries();
        finish({ error: notConfirmed() });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(attempt).toHaveBeenCalledOnce();
        expect(giveUp).not.toHaveBeenCalled();
        expect(m.paperReportStatus()).toBeNull();
    });

    it('attempt 回 cancelled（伺服器停了、帳戶不可用）就停止並清掉這個帳戶的狀態', async () => {
        const attempt = vi.fn(async () => 'cancelled' as const);
        const giveUp = vi.fn();
        m.startPaperReportRetry('S:a', attempt, giveUp);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(attempt).toHaveBeenCalledOnce();
        expect(giveUp).not.toHaveBeenCalled();
        expect(m.paperReportStatus()).toBeNull();
        expect(m.isPaperReportRetrying('S:a')).toBe(false);
    });

    it('prunePaperReport 停掉已不在清單的帳戶，留下其他帳戶', async () => {
        const a = vi.fn(async () => ({ error: notConfirmed() }));
        const b = vi.fn(async () => ({ error: notConfirmed() }));
        m.startPaperReportRetry('S:a', a, vi.fn());
        m.startPaperReportRetry('F:b', b, vi.fn());
        m.prunePaperReport(['S:a']);
        await vi.advanceTimersByTimeAsync(1000);
        expect(a).toHaveBeenCalledOnce();
        expect(b).not.toHaveBeenCalled();
        expect(m.paperReportAccountStatus('F:b')).toBeNull();
        expect(m.paperReportAccountStatus('S:a')).toBe('retrying');
    });

    it('其他錯誤不重試，也不標成未接上', async () => {
        const attempt = vi.fn(async () => ({ error: Object.assign(new Error('500 Internal Server Error'), { status: 500 }) }));
        const giveUp = vi.fn();
        m.startPaperReportRetry('S:a', attempt, giveUp);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(attempt).toHaveBeenCalledOnce();
        expect(giveUp).toHaveBeenCalledOnce();
        expect(m.paperReportStatus()).toBeNull();
    });
});
