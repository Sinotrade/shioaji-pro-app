// @vitest-environment happy-dom
// 核可頁：Agent Station 的單（來源、佇列、顯示後才起算、防連點），以及舊 AI
// Agent 面板的核可照舊。掛載整頁，Rust 端用替身。
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    pending: null as unknown,
    shownFails: false,
    calls: [] as [string, unknown][],
    emit: () => {},
}));
vi.mock('@tauri-apps/api/core', () => ({
    invoke: vi.fn(async (command: string, args?: unknown) => {
        if (command === 'agent_approval_pending') return mocks.pending;
        mocks.calls.push([command, args]);
        if (command === 'agent_approval_shown' && mocks.shownFails) throw new Error('stale');
        return undefined;
    }),
}));
vi.mock('@tauri-apps/api/event', () => ({
    listen: vi.fn(async (_: string, handler: () => void) => {
        mocks.emit = handler;
        return () => {};
    }),
}));

type Request = import('./main').ApprovalRequest;

const unmount: (() => void)[] = [];
let fixtures: Record<string, Request>;

async function open(first: Request) {
    mocks.pending = first;
    vi.resetModules();
    document.body.innerHTML = '<div id="root"></div>';
    // 開機守門的替身：借它的 onFail 卸載頁面
    (window as { __sjApprovalBoot?: unknown }).__sjApprovalBoot = {
        mounted: () => {},
        fail: () => {},
        isFailed: () => false,
        onFail: (callback: () => void) => unmount.push(callback),
    };
    await act(async () => {
        fixtures = (await import('./main')).APPROVAL_FIXTURES;
    });
    await act(async () => vi.advanceTimersByTime(0));
}

const push = (next: Request | null) =>
    act(async () => {
        mocks.pending = next;
        mocks.emit();
    });
const tick = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
// 畫出後要等 700 ms（加上兩個 frame）才能核准
const ready = () => tick(800);
const button = (label: string) =>
    [...document.querySelectorAll('button')].find((node) => node.textContent?.startsWith(label))!;
const text = () => document.body.textContent ?? '';
const responses = () => mocks.calls.filter(([command]) => command === 'agent_approval_respond');

const order = (token: string, position = 1, length = 1): Request => ({
    ...fixtures.station!,
    id: `approval-${token}`,
    stageToken: token,
    queuePosition: position,
    queueLength: length,
    ttlMs: 30_000,
});

beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    mocks.calls = [];
    mocks.shownFails = false;
    document.body.innerHTML = '';
    fixtures = (await import('./main')).APPROVAL_FIXTURES;
});

afterEach(async () => {
    await act(async () => unmount.splice(0).forEach((callback) => callback()));
    vi.useRealTimers();
});

describe('核可頁：Agent Station', () => {
    it('顯示來源；只有一筆時不顯示佇列位置', async () => {
        await open(order('t1'));
        expect(text()).toContain('Agent Station · Claude');
        expect(text()).toContain('台指期盤中觀察');
        expect(text()).toContain('模擬環境');
        expect(text()).not.toContain('後面還有');
        await push(order('t1', 1, 3));
        expect(text()).toContain('後面還有 2 筆');
        expect(text()).not.toContain('第 1 筆');
        expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe('後面還有 2 筆');
        await push(order('t2', 3, 3));
        expect(text()).toContain('最後一筆');
        expect(text()).not.toContain('後面還有');
    });

    it('對話標題加引號，內文的引號不會提早結束', async () => {
        const source = { ...fixtures.station!.source!, sessionTitle: 'a」已核准「', provider: 'antigravity' };
        await open({ ...order('t1'), source });
        expect(text()).toContain('「a』已核准『」');
        expect(text()).toContain('Agent Station · Antigravity');
    });

    it('內容無法完整顯示：說明原因並停用核准，拒絕仍可按', async () => {
        await open({ ...order('t1'), operation: 'place_comboorder', payload: {} });
        await tick(5_000);
        expect(text()).toContain('不能核准：尚未支援此類委託');
        expect(button('核准').disabled).toBe(true);
        await act(async () => button('核准').click());
        await act(async () => button('拒絕').click());
        expect(responses()).toEqual([['agent_approval_respond', { stageToken: 't1', decision: 'denied' }]]);
        // 下一筆完整的單不受影響
        await push(order('t2'));
        await ready();
        expect(button('核准').disabled).toBe(false);
    });

    it('換筆後焦點在卡片標題，排隊數更新不搶焦點', async () => {
        await open(order('t1', 1, 2));
        await ready();
        button('核准').focus();
        await push(order('t2', 2, 2));
        expect(document.activeElement!.textContent).toBe('買進CCFI6');
        button('顯示技術細節').focus();
        await push(order('t2', 2, 3));
        expect(document.activeElement).toBe(button('顯示技術細節'));
    });

    it('畫出來後回報 shown；700 ms 內不能核准；以 stageToken 回覆', async () => {
        await open(order('t1'));
        expect(mocks.calls[0]).toEqual(['agent_approval_shown', { stageToken: 't1' }]);
        expect(button('核准').disabled).toBe(true);
        await tick(699);
        expect(button('核准').disabled).toBe(true);
        expect(button('拒絕').disabled).toBe(false);
        await tick(101);
        await act(async () => button('核准').click());
        expect(responses()).toEqual([
            ['agent_approval_respond', { stageToken: 't1', decision: 'approved' }],
        ]);
    });

    it('換到下一筆：按鈕重新掛載、失去焦點，要再等 700 ms', async () => {
        await open(order('t1', 1, 2));
        await ready();
        const first = button('核准');
        first.focus();
        expect(document.activeElement).toBe(first);
        await push(order('t2', 2, 2));
        expect(text()).toContain('最後一筆');
        const second = button('核准');
        expect(second).not.toBe(first);
        expect(document.activeElement).not.toBe(second);
        expect(second.disabled).toBe(true);
        await act(async () => second.click());
        expect(responses()).toEqual([]);
        await ready();
        expect(second.disabled).toBe(false);
        await act(async () => button('拒絕').click());
        expect(responses()[0]![1]).toEqual({ stageToken: 't2', decision: 'denied' });
    });

    it('按住 Enter 的重複按鍵不算核准', async () => {
        await open(order('t1'));
        await ready();
        const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
        button('核准').dispatchEvent(held);
        expect(held.defaultPrevented).toBe(true);
    });

    it('沒回報成功就不開放核准，也不開始倒數', async () => {
        mocks.shownFails = true;
        await open(order('t1'));
        await tick(5_000);
        expect(button('核准').disabled).toBe(true);
        expect(text()).toContain('未回應將於 30 秒後自動拒絕');
    });

    it('回報後才倒數；同一筆的排隊數更新不會收起細節', async () => {
        await open(order('t1'));
        await tick(2_000);
        expect(text()).toContain('未回應將於 28 秒後自動拒絕');
        await act(async () => button('顯示技術細節').click());
        await push({ ...order('t1', 1, 2), ttlMs: 28_000 });
        expect(text()).toContain('收合技術細節');
        expect(button('核准').disabled).toBe(false);
        await push(order('t2', 2, 2));
        expect(text()).toContain('顯示技術細節');
        expect(mocks.calls.filter(([command]) => command === 'agent_approval_shown')).toHaveLength(2);
    });

    it('正式環境下單不寫死 15 秒', async () => {
        await open({ ...order('t1'), environment: 'production' });
        expect(text()).toContain('正式環境');
        expect(text()).not.toContain('15 秒');
        expect(text()).toContain('報價若已跳動');
    });
});

describe('核可頁：Agent Station 的內容', () => {
    const futures = (over: object): Request => {
        const base = order('t1');
        const payload = base.payload as { contract: object; futures_order: object };
        return { ...base, payload: { ...payload, futures_order: { ...payload.futures_order, ...over } } };
    };

    it('價格不四捨五入，改價的新舊價也一樣', async () => {
        await open(futures({ price: 7.1234 }));
        expect(text()).toContain('7.1234');
        const cancel = fixtures.update_price!.payload as { order: object; request: object };
        await push({
            ...order('t2'), operation: 'update_price', accountId: 'S:9A95:0021234567',
            payload: { ...cancel, order: { ...cancel.order, price: 7.1234 }, request: { trade_id: 'x', price: 7.1235 } },
        });
        expect(text()).toContain('7.1234 → 7.1235');
        expect(text()).toContain('限價 · ROD · 整股 · 現股');
    });

    it('省略倉別時寫明未指定，仍可核准', async () => {
        await open(futures({ octype: undefined }));
        await ready();
        expect(text()).toContain('未指定（自動）');
        expect(text()).not.toContain('新倉');
        expect(button('核准').disabled).toBe(false);
    });

    it('單裡的帳戶不同：停用核准', async () => {
        await open({ ...order('t1'), accountId: 'F:F002000:7654321' });
        await ready();
        expect(button('核准').disabled).toBe(true);
    });

    it('不認得的環境不可顯示成模擬環境，也不能核准', async () => {
        await open({ ...order('t1'), environment: 'staging' });
        await ready();
        expect(text()).toContain('staging');
        expect(text()).not.toContain('模擬環境');
        expect(button('核准').disabled).toBe(true);
    });
});

describe('核可頁：舊 AI Agent 面板照舊', () => {
    it('環境標籤與價格的寫法不變', async () => {
        for (const [environment, label] of [['production', '正式環境'], ['simulation', 'simulation'], ['staging', 'staging']] as const) {
            await open({ ...fixtures.place!, environment });
            expect(text()).toContain(label);
            expect(text()).not.toContain('模擬環境');
        }
        const place = fixtures.place!.payload as { futures_order: object };
        await push({ ...fixtures.place!, payload: { ...place, futures_order: { ...place.futures_order, price: 7.1234 } } });
        expect(text()).toContain('7.12');
        expect(text()).not.toContain('7.1234');
    });

    it('看不懂的內容照舊可以核准，不套用 Station 的檢查', async () => {
        await open({ ...fixtures.place!, payload: { futures_order: { stop: 1 } } });
        await ready();
        expect(text()).not.toContain('不能核准');
        expect(button('核准').disabled).toBe(false);
    });

    it('立刻倒數、不必等回報就可核准、用 id 回覆，不回報 shown', async () => {
        await open(fixtures.place!);
        expect(text()).toContain('codex-a1b2c3');
        expect(text()).not.toContain('Agent Station');
        expect(text()).toContain('且須在 15 秒內完成');
        expect(document.activeElement).toBe(document.body);
        expect(document.querySelector('[tabindex], [aria-live]')).toBeNull();
        await tick(1_000);
        expect(text()).toContain('未回應將於 14 秒後自動拒絕');
        expect(button('核准').disabled).toBe(false);
        await act(async () => button('核准').click());
        expect(mocks.calls).toEqual([
            ['agent_approval_respond', { id: 'approval-preview-place_order', approved: true }],
        ]);
    });
});
