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
}

type Win = typeof window & {
    __TAURI_INTERNALS__?: { invoke: ReturnType<typeof vi.fn> };
    __sjApprovalBoot?: Guard;
};

let pendingId: string | null = 'approval-1';
const invoke = vi.fn(async (command: string, _args?: unknown) =>
    command === 'agent_approval_pending'
        ? pendingId && { id: pendingId, operation: 'place_order' }
        : undefined,
);

function boot(): Guard {
    new Function(source)();
    return (window as Win).__sjApprovalBoot!;
}

const responses = () =>
    invoke.mock.calls.filter(([command]) => command === 'agent_approval_respond');

beforeEach(() => {
    vi.useFakeTimers();
    pendingId = 'approval-1';
    invoke.mockClear();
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
        await vi.advanceTimersByTimeAsync(3_000);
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

    it('沒有 Tauri（瀏覽器預覽）只顯示，不呼叫任何指令', async () => {
        delete (window as Win).__TAURI_INTERNALS__;
        boot().fail('x');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(invoke).not.toHaveBeenCalled();
    });
});
