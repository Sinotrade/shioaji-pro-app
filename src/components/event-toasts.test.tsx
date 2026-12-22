// @vitest-environment happy-dom
// 右上角的通知：notify 給了 ttlMs 的照它的時間收（0＝不會自己消失）、有關閉鈕；沒給的照舊 6 秒、沒有關閉鈕；
// 超過 5 則時先收會自己消失的
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Notice = { kind: 'ok' | 'err' | 'warn' | 'info'; title: string; body: string; ttlMs?: number };
const m = vi.hoisted(() => ({ listeners: new Set<(n: Notice) => void>() }));

vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/trade', () => ({
    onNotice: (l: (n: Notice) => void) => {
        m.listeners.add(l);
        return () => m.listeners.delete(l);
    },
}));
vi.mock('../lib/stream', () => ({ onOrderEvent: () => () => undefined }));
vi.mock('../lib/sounds', () => ({ playAlert: () => undefined, playDeal: () => undefined, playError: () => undefined, playOrder: () => undefined }));
vi.mock('../lib/order-report', () => ({ describeOrderReport: () => ({ kind: 'info', title: '', lines: [] }) }));
vi.mock('../lib/trading-state', () => ({ reportedOrderRemaining: () => undefined }));
vi.mock('../lib/privacy-text', () => ({ useRevealText: () => (s: string) => s }));

import { EventToasts } from './event-toasts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLDivElement;
const send = (n: Notice) => act(() => m.listeners.forEach((l) => l(n)));
const titles = () => [...box.querySelectorAll('div')].filter((d) => d.children.length === 0 && /^通知/.test(d.textContent ?? '')).map((d) => d.textContent);
const closeButtons = () => [...box.querySelectorAll('button[aria-label="關閉通知"]')] as HTMLButtonElement[];
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
    vi.useFakeTimers();
    m.listeners.clear();
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    act(() => root.render(createElement(EventToasts)));
});
afterEach(() => {
    act(() => root.unmount());
    box.remove();
    vi.useRealTimers();
});

describe('右上角的通知', () => {
    it('沒給 ttlMs：照舊 6 秒（錯誤 9 秒）後收，沒有關閉鈕', () => {
        send({ kind: 'info', title: '通知一般', body: '' });
        send({ kind: 'err', title: '通知錯誤', body: '' });
        expect(closeButtons()).toHaveLength(0);
        wait(6000);
        expect(titles()).toEqual(['通知錯誤']);
        wait(3000);
        expect(titles()).toEqual([]);
    });

    it('ttlMs 0：不會自己消失，按關閉才收；ttlMs 5000：5 秒後收，也有關閉鈕', () => {
        send({ kind: 'info', title: '通知常駐', body: '跌破 3%', ttlMs: 0 });
        send({ kind: 'info', title: '通知五秒', body: '', ttlMs: 5000 });
        expect(closeButtons()).toHaveLength(2);
        wait(5000);
        expect(titles()).toEqual(['通知常駐']);
        wait(600_000);
        expect(titles()).toEqual(['通知常駐']);
        act(() => closeButtons()[0]!.click());
        expect(titles()).toEqual([]);
    });

    it('超過 5 則：先收會自己消失的，不會自己消失的留著', () => {
        send({ kind: 'info', title: '通知常駐', body: '', ttlMs: 0 });
        for (let i = 1; i <= 6; i++) send({ kind: 'info', title: `通知${i}`, body: '' });
        expect(titles()).toEqual(['通知常駐', '通知3', '通知4', '通知5', '通知6']);
    });
});
