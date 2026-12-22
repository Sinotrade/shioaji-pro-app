// @vitest-environment happy-dom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #515：核可頁沒掛載就不能留白等 15 秒逾時 — 要顯示原因並立即拒絕。
const source = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../public/approval-boot-guard.js'),
    'utf8',
);

interface Guard {
    mounted(): void;
    fail(reason: string): void;
    isFailed(): boolean;
    onFail(callback: () => void): void;
}

type Win = typeof window & {
    __TAURI_INTERNALS__?: { invoke: ReturnType<typeof vi.fn> };
    __sjApprovalBoot?: Guard;
};

let pendingId: string | null = 'approval-1';
let respondFails = 0;
const invoke = vi.fn(async (command: string, _args?: unknown) => {
    if (command === 'agent_approval_pending') {
        return pendingId && { id: pendingId, operation: 'place_order' };
    }
    if (respondFails > 0) {
        respondFails -= 1;
        throw new Error('ipc failed');
    }
    // Rust 收下後這筆就結束了
    pendingId = null;
    return undefined;
});
const reload = vi.fn();

function boot(): Guard {
    new Function(source)();
    return (window as Win).__sjApprovalBoot!;
}

const responses = () =>
    invoke.mock.calls.filter(([command]) => command === 'agent_approval_respond');

beforeEach(() => {
    vi.useFakeTimers();
    pendingId = 'approval-1';
    respondFails = 0;
    invoke.mockClear();
    reload.mockClear();
    sessionStorage.clear();
    Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...window.location, reload },
    });
    document.body.innerHTML = '<div id="root"></div>';
    (window as Win).__TAURI_INTERNALS__ = { invoke };
});

afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    delete (window as Win).__TAURI_INTERNALS__;
    delete (window as Win).__sjApprovalBoot;
});

describe('核可視窗開機守門', () => {
    it('模組初始化丟錯：顯示原因並立即拒絕待核可請求', async () => {
        const guard = boot();
        window.dispatchEvent(
            new ErrorEvent('error', { message: 'TypeError: ee is not a function' }),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(guard.isFailed()).toBe(true);
        const text = document.getElementById('root')!.textContent!;
        expect(text).toContain('核可視窗無法顯示，已自動拒絕');
        expect(text).toContain('ee is not a function');
        expect(responses()).toEqual([
            ['agent_approval_respond', { id: 'approval-1', approved: false }],
        ]);
    });

    it('逾時沒掛載也一樣，不等 Rust 端 15 秒', async () => {
        boot();
        await vi.advanceTimersByTimeAsync(7_999);
        expect(responses()).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(document.getElementById('root')!.textContent).toContain('秒內沒有載入完成');
        expect(responses()).toHaveLength(1);
    });

    it('失敗後同一筆只拒絕一次，之後送來的新請求也拒絕', async () => {
        const guard = boot();
        guard.fail('render crash');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(responses()).toHaveLength(1);
        pendingId = 'approval-2';
        await vi.advanceTimersByTimeAsync(1_000);
        expect(responses().map(([, args]) => args)).toEqual([
            { id: 'approval-1', approved: false },
            { id: 'approval-2', approved: false },
        ]);
    });

    it('正常掛載後：一般錯誤不拒絕，也不逾時', async () => {
        const guard = boot();
        guard.mounted();
        window.dispatchEvent(new ErrorEvent('error', { message: 'late' }));
        await vi.advanceTimersByTimeAsync(20_000);
        expect(guard.isFailed()).toBe(false);
        expect(invoke).not.toHaveBeenCalled();
    });

    it('掛載後渲染崩潰（整棵樹被卸載）仍顯示並拒絕', async () => {
        const guard = boot();
        guard.mounted();
        guard.fail('Cannot read properties of undefined');
        await vi.advanceTimersByTimeAsync(0);
        expect(document.getElementById('root')!.textContent).toContain('已自動拒絕');
        expect(responses()).toHaveLength(1);
    });

    it('拒絕沒送成功（IPC 失敗）下一輪重送，不當作已拒絕', async () => {
        respondFails = 1;
        boot().fail('x');
        await vi.advanceTimersByTimeAsync(0);
        expect(responses()).toHaveLength(1);
        expect(pendingId).toBe('approval-1');
        await vi.advanceTimersByTimeAsync(1_000);
        expect(responses()).toHaveLength(2);
        expect(pendingId).toBeNull();
    });

    it('失敗時先通知頁面停止渲染，再顯示說明', async () => {
        const guard = boot();
        const stop = vi.fn(() => {
            expect(document.getElementById('root')!.textContent).not.toContain('已自動拒絕');
        });
        guard.onFail(stop);
        guard.fail('x');
        expect(stop).toHaveBeenCalledTimes(1);
        expect(document.getElementById('root')!.textContent).toContain('已自動拒絕');
    });

    it('失敗後 3 秒重新載入以便下一筆恢復；連續失敗最多重載 3 次', async () => {
        boot().fail('x');
        await vi.advanceTimersByTimeAsync(2_999);
        expect(reload).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(reload).toHaveBeenCalledTimes(1);
        sessionStorage.setItem('sj-approval-boot-reloads', '3');
        vi.clearAllTimers();
        boot().fail('x');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('正常掛載會清掉重載次數', () => {
        sessionStorage.setItem('sj-approval-boot-reloads', '2');
        boot().mounted();
        expect(sessionStorage.getItem('sj-approval-boot-reloads')).toBeNull();
    });

    it('沒有 Tauri（瀏覽器預覽）只顯示，不呼叫任何指令', async () => {
        delete (window as Win).__TAURI_INTERNALS__;
        boot().fail('x');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(invoke).not.toHaveBeenCalled();
    });
});
