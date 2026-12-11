// src/lib/broadcast/broadcast-trace-relay.test.ts
//
// 跨視窗 trace 匯流：子視窗（popout）把每筆 trace 送給主視窗，主視窗併入並標記
// `[popout]`。沒有這一層，popout 的發聲在匯出檔裡完全看不到（popout 不能開廣播面板）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeChannel {
    static instances: FakeChannel[] = [];
    onmessage: ((e: MessageEvent<unknown>) => void) | null = null;
    posted: unknown[] = [];
    constructor(public readonly name: string) {
        FakeChannel.instances.push(this);
    }
    postMessage(data: unknown) {
        this.posted.push(data);
    }
    close() {}
    // 其他模組（trade-mutations 等）也會開 BroadcastChannel 並掛 listener
    addEventListener() {}
    removeEventListener() {}
    static reset() {
        FakeChannel.instances.length = 0;
    }
    static latest(): FakeChannel {
        const ch = FakeChannel.instances[FakeChannel.instances.length - 1];
        if (!ch) throw new Error('沒有建立 BroadcastChannel');
        return ch;
    }
}

const win = vi.hoisted(() => ({ child: false }));

vi.mock('../window-role', () => ({ isChildWindow: () => win.child }));
vi.mock('../runtime', () => ({
    getApiBase: () => 'http://127.0.0.1:21324',
    isTauri: false,
}));

async function freshDebug() {
    vi.resetModules();
    FakeChannel.reset();
    return import('./broadcast-debug');
}

beforeEach(() => {
    vi.stubGlobal('BroadcastChannel', FakeChannel as unknown as typeof BroadcastChannel);
    win.child = false;
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('主視窗：接收子視窗轉送的 trace', () => {
    it('併入本地 trace 並標記 [popout]，匯出檔看得出來源', async () => {
        const dbg = await freshDebug();
        dbg.setBroadcastTraceEnabled(true);
        dbg.clearBroadcastTrace();

        const ch = FakeChannel.latest();
        // 主視窗自己的一筆（較早）
        dbg.debugSpoke('賣出 MXFL6 1 口 40854', '');
        // popout 轉送進來的一筆（時間稍晚）
        ch.onmessage?.({
            data: { at: Date.now() + 5, kind: 'speak', text: '賣出已送出，MXFR1 1 市價' },
        } as MessageEvent<unknown>);

        const entries = dbg.getBroadcastTrace();
        expect(entries).toHaveLength(2);
        expect(entries[1]?.from).toBe('popout');

        const text = dbg.formatBroadcastTrace();
        expect(text).toContain('來源：主視窗 ＋ 子視窗');
        expect(text).toContain('[popout] speak');
        expect(text).toContain('賣出已送出，MXFR1 1 市價');
        // 依發生時間排序：主視窗那筆在前（只看時間軸區段，標頭那句也含 [popout] 字樣）
        const timeline = text.slice(text.indexOf('---- 時間軸 ----'));
        expect(timeline.indexOf('40854')).toBeLessThan(timeline.indexOf('[popout]'));
    });

    it('格式壞掉的訊息直接丟棄（不讓壞資料污染 trace）', async () => {
        const dbg = await freshDebug();
        dbg.setBroadcastTraceEnabled(true);
        dbg.clearBroadcastTrace();
        const ch = FakeChannel.latest();
        ch.onmessage?.({ data: { text: 123 } } as MessageEvent<unknown>);
        ch.onmessage?.({ data: null } as MessageEvent<unknown>);
        ch.onmessage?.({ data: { at: 'x', kind: 'speak', text: 'x' } } as MessageEvent<unknown>);
        expect(dbg.getBroadcastTrace()).toHaveLength(0);
    });

    it('主視窗關閉記錄時，轉送進來的 trace 也不寫入（避免匯出檔自相矛盾）', async () => {
        const dbg = await freshDebug();
        dbg.setBroadcastTraceEnabled(false);
        dbg.clearBroadcastTrace();
        const ch = FakeChannel.latest();
        ch.onmessage?.({ data: { at: Date.now(), kind: 'speak', text: '«x»' } } as MessageEvent<unknown>);
        expect(dbg.getBroadcastTrace()).toHaveLength(0);
    });

    it('同內容的事件不會被跨視窗折疊掉（來源不同就是兩件事）', async () => {
        const dbg = await freshDebug();
        dbg.setBroadcastTraceEnabled(true);
        dbg.clearBroadcastTrace();
        const ch = FakeChannel.latest();
        dbg.debugSpoke('賣出已送出，MXFR1 1 市價', '');
        ch.onmessage?.({
            data: { at: Date.now(), kind: 'speak', text: '賣出已送出，MXFR1 1 市價' },
        } as MessageEvent<unknown>);
        expect(dbg.getBroadcastTrace()).toHaveLength(2);
    });
});

describe('子視窗：把 trace 送給主視窗', () => {
    it('每筆 trace 都會 post 出去（本地也留一份）', async () => {
        win.child = true;
        const dbg = await freshDebug();
        dbg.setBroadcastTraceEnabled(true);
        dbg.clearBroadcastTrace();

        dbg.debugSpoke('賣出已送出，MXFR1 1 市價', '');

        const ch = FakeChannel.latest();
        expect(ch.posted).toHaveLength(1);
        expect(ch.posted[0]).toMatchObject({ kind: 'speak', text: '«賣出已送出，MXFR1 1 市價»' });
        expect(dbg.getBroadcastTrace()).toHaveLength(1);
        // 子視窗只送不收
        expect(ch.onmessage).toBeNull();
    });

    it('trace 關閉時不送（也不記）', async () => {
        win.child = true;
        const dbg = await freshDebug();
        dbg.setBroadcastTraceEnabled(false);
        dbg.debugSpoke('x', '');
        expect(FakeChannel.latest().posted).toHaveLength(0);
        expect(dbg.getBroadcastTrace()).toHaveLength(0);
    });
});
