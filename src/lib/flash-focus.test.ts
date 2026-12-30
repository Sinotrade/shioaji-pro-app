// 五檔點價 → 閃電下單彈出視窗：每檔一個視窗（來源 depth:代碼），新開的價格帶在網址，
// 已開的不重開、改廣播移價；廣播只到同一個視窗 id；原生版彈出視窗請主視窗代開
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flashAccountKey, loadPopoutFlashAccounts } from './flash-account';
import type { FlashFocus } from './flash-focus';
import type { Account } from './types/portfolio';

const m = vi.hoisted(() => ({
    tauri: false,
    child: false,
    stock: { account_type: 'S', broker_id: 'BR', account_id: 'S1', signed: true, person_id: '', username: '' } as Account,
    // 已開著的視窗 id：openPopout 只聚焦、不呼叫 onCreated（同 web／原生的重用）
    open: new Set<string>(),
    calls: [] as { type: string; code: string | null; extra: Record<string, string> }[],
    // 已開的視窗被拉到最前面的次數（raiseExisting）
    raised: [] as string[],
}));
vi.mock('./runtime', async (importOriginal) => ({ ...await importOriginal<object>(), get isTauri() { return m.tauri; } }));
vi.mock('./window-role', () => ({ isChildWindow: () => m.child }));
vi.mock('./order-account', () => ({ mainFlashSelection: () => ({ S: m.stock, F: null }) }));
vi.mock('./tauri', () => ({
    openPopout: async (type: string, code: string | null, extra: Record<string, string> = {}, onCreated?: () => void, raiseExisting = true) => {
        m.calls.push({ type, code, extra });
        if (m.open.has(extra.win!)) {
            if (raiseExisting) m.raised.push(extra.win!);
            return;
        }
        m.open.add(extra.win!);
        onCreated?.();
    },
}));

type Handler = (event: { data: unknown }) => void;
class FakeChannel {
    static all: FakeChannel[] = [];
    handlers: Handler[] = [];
    constructor(public name: string) { FakeChannel.all.push(this); }
    addEventListener(_: string, handler: Handler) { this.handlers.push(handler); }
    removeEventListener(_: string, handler: Handler) { this.handlers = this.handlers.filter(h => h !== handler); }
    postMessage(data: unknown) { for (const peer of FakeChannel.all) if (peer !== this && peer.name === this.name) peer.handlers.forEach(h => h({ data })); }
    close() {}
}

// 每次重新載入模組＝另一個視窗（各自的 BroadcastChannel）
const openWindow = async () => { vi.resetModules(); return import('./flash-focus'); };
const roots: ReactTestRenderer[] = [];
/** 視窗 win 的 useFlashFocus 每次 render 的值 */
const watch = (mod: typeof import('./flash-focus'), win: string) => {
    const seen: (FlashFocus | null)[] = [];
    function Probe() { seen.push(mod.useFlashFocus(win)); return null; }
    act(() => { roots.push(create(createElement(Probe))); });
    return seen;
};

beforeEach(() => {
    m.tauri = false;
    m.child = false;
    m.open.clear();
    m.calls = [];
    m.raised = [];
    FakeChannel.all = [];
    const store = new Map<string, string>();
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => { for (const r of roots.splice(0)) act(() => r.unmount()); vi.unstubAllGlobals(); });

it('廣播只到同一個視窗 id；每次點價都是新的 seq（同價也是）；別的視窗不受影響', async () => {
    const main = await openWindow();
    const one = watch(await openWindow(), 'w1');
    const two = watch(await openWindow(), 'w2');
    expect(one).toEqual([null]);
    act(() => { void main.focusFlashPrice({ win: 'w1', code: '2330', price: 1085 }); });
    const first = one.at(-1)!;
    expect(first).toMatchObject({ code: '2330', price: 1085 });
    act(() => { void main.focusFlashPrice({ win: 'w1', code: '2330', price: 1085 }); });
    expect(one.at(-1)).toMatchObject({ code: '2330', price: 1085 });
    expect(one.at(-1)!.seq).toBeGreaterThan(first.seq);
    expect(two).toEqual([null]); // 沒有重畫
    act(() => { void main.focusFlashPrice({ win: 'w2', code: '2317', price: 150 }); });
    expect(two.at(-1)).toMatchObject({ code: '2317', price: 150 });
    expect(one.at(-1)!.price).toBe(1085);
    // 格式不對的訊息（市價列沒有價格等）不套用
    const before = one.at(-1);
    const sender = FakeChannel.all.find(c => c.name === 'sj-flash-focus')!;
    act(() => {
        for (const data of [null, 'w1', { win: 'w1', code: '2330', price: Number.NaN }, { win: 'w1', code: '2330', price: '1080' }, { win: '', code: '2330', price: 1080 }]) sender.postMessage(data);
    });
    expect(one.at(-1)).toBe(before);
});

it('每檔一個視窗：新開的價格帶在網址、帳戶固定為主畫面選擇；同檔再點不重開，改廣播移價；別檔開自己的視窗', async () => {
    const main = await openWindow();
    await main.openDepthFlash('2330', 1085);
    // 新視窗在點價之後才載入：先送的移價廣播沒有人聽，價格靠網址
    const flash = await openWindow();
    expect(m.calls).toHaveLength(1);
    const { type, code, extra } = m.calls[0]!;
    expect({ type, code, price: extra.price }).toEqual({ type: 'flash', code: '2330', price: '1085' });
    const win = extra.win!;
    expect(loadPopoutFlashAccounts(win)).toEqual({ S: flashAccountKey(m.stock) });
    const seen = watch(flash, win);
    expect(seen).toEqual([null]); // 新開的視窗讀網址的價，不靠廣播

    await act(async () => { await main.openDepthFlash('2330', 1080); });
    expect(m.calls).toHaveLength(2);
    expect(m.calls[1]!.extra.win).toBe(win);
    expect(seen.at(-1)).toMatchObject({ code: '2330', price: 1080 });
    await act(async () => { await main.openDepthFlash('2330', 1080); });
    expect(seen.at(-1)).toMatchObject({ code: '2330', price: 1080 });
    expect(seen.filter(Boolean)).toHaveLength(2); // 同價再點也重新對準

    await main.openDepthFlash('2317', 150);
    expect(m.calls[3]).toMatchObject({ type: 'flash', code: '2317', extra: { price: '150' } });
    expect(m.calls[3]!.extra.win).not.toBe(win);
    expect(seen.at(-1)!.code).toBe('2330'); // 2330 的視窗不換商品
});

it('市價列（沒有價格）不開視窗', async () => {
    const main = await openWindow();
    await main.openDepthFlash('2330', Number.NaN);
    await main.openDepthFlash('2330', 0);
    expect(m.calls).toEqual([]);
});

it('原生版彈出視窗不自己建立視窗，請主視窗代開', async () => {
    m.tauri = true;
    const main = await openWindow();
    const requests: [string, number][] = [];
    main.onDepthFlashRequest((code, price) => { requests.push([code, price]); });
    const depthPopout = await openWindow();
    m.child = true;
    await depthPopout.openDepthFlash('2330', 1085);
    expect(m.calls).toEqual([]);
    expect(requests).toEqual([['2330', 1085]]);
    // 主視窗收到後照一般流程開
    m.child = false;
    await main.openDepthFlash(...requests[0]!);
    expect(m.calls).toMatchObject([{ type: 'flash', code: '2330', extra: { price: '1085' } }]);
    // 格式不對的請求不處理
    const sender = FakeChannel.all.filter(c => c.name === 'sj-flash-open').at(-1)!;
    sender.postMessage({ code: '2330', price: Number.NaN });
    sender.postMessage({ code: '', price: 1085 });
    expect(requests).toHaveLength(1);
});

it('鎖定時序：接收端在 listener 裡同步鎖定並回 ack，開啟端收到 ack 才拉視窗；沒有面板時逾時照常開', async () => {
    const main = await openWindow();
    // 第一次點：新視窗，沒有人回 ack，逾時後開
    expect(await main.focusFlashPrice({ win: 'nobody', code: '2330', price: 1 })).toBe(false);
    await main.openDepthFlash('2330', 1085);
    const win = m.calls[0]!.extra.win!;

    const flash = await openWindow();
    const events: string[] = [];
    const lock = vi.fn(() => { events.push(`lock(open=${m.calls.length})`); });
    function Panel() { flash.useFlashFocusLock(win, lock); return null; }
    act(() => { roots.push(create(createElement(Panel))); });
    // 別的視窗 id 不鎖
    expect(await main.focusFlashPrice({ win: 'other', code: '2330', price: 1080 })).toBe(false);
    expect(lock).not.toHaveBeenCalled();

    const started = Date.now();
    await main.openDepthFlash('2330', 1080);
    // 鎖定時還沒呼叫 openPopout（第二次）；收到 ack 就開，不等逾時
    expect(events).toEqual(['lock(open=1)']);
    expect(m.calls).toHaveLength(2);
    expect(m.raised).toEqual([win]);
    expect(Date.now() - started).toBeLessThan(main.FLASH_FOCUS_ACK_MS);

    // 面板關掉（卸載）後不再鎖、也不回 ack
    act(() => roots.pop()!.unmount());
    expect(await main.focusFlashPrice({ win, code: '2330', price: 1075 })).toBe(false);
    expect(lock).toHaveBeenCalledTimes(1);
    // 視窗還開著但沒回 ack（面板忙、訊息延遲）：逾時後不拉到最前面
    await main.openDepthFlash('2330', 1070);
    expect(m.calls).toHaveLength(3);
    expect(m.raised).toEqual([win]);
});

it('重開只通知指定視窗，清掉舊價並在鎖定後回覆', async () => {
    const main = await openWindow();
    const child = await openWindow();
    const lock = vi.fn();
    function Panel() { child.useFlashFocusLock('target', lock); return null; }
    act(() => { roots.push(create(createElement(Panel))); });
    const seen = watch(child, 'target');
    const other = watch(child, 'other');
    await act(async () => { await main.focusFlashPrice({ win: 'target', code: '2317', price: 100 }); });
    await act(async () => { expect(await main.reopenFlash('target', '2330')).toBe(true); });
    expect(lock).toHaveBeenCalledTimes(2);
    expect(seen.at(-1)?.code).toBe('2330');
    expect(seen.at(-1)?.price).toBeUndefined();
    expect(other).toEqual([null]);
});

it('同一個視窗裡的面板：直接同步鎖定，不等 ack', async () => {
    const one = await openWindow();
    const lock = vi.fn();
    function Panel() { one.useFlashFocusLock('w-local', lock); return null; }
    act(() => { roots.push(create(createElement(Panel))); });
    const p = one.focusFlashPrice({ win: 'w-local', code: '2330', price: 1085 });
    expect(lock).toHaveBeenCalledTimes(1);
    expect(await p).toBe(true);
});

it('設定「點價開閃電下單」預設關閉：五檔點價只帶價、不開視窗；開啟後才開', async () => {
    const main = await openWindow();
    const prefs = await import('./depth-flash-prefs');
    expect(prefs.getDepthClickFlash()).toBe(false);
    main.pickDepthPrice('2330', 1085);
    await new Promise(r => setTimeout(r, main.FLASH_FOCUS_ACK_MS + 50));
    expect(m.calls).toEqual([]);
    prefs.setDepthClickFlash(true);
    expect(localStorage.getItem(prefs.DEPTH_CLICK_FLASH_KEY)).toBe('1');
    main.pickDepthPrice('2330', 1085);
    await new Promise(r => setTimeout(r, main.FLASH_FOCUS_ACK_MS + 50));
    expect(m.calls).toMatchObject([{ type: 'flash', code: '2330', extra: { price: '1085' } }]);
});
