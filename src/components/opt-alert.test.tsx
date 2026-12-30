// @vitest-environment happy-dom
// 選擇權提醒：時間內才訂行情 → 跌破就跳右上角的通知（停留時間照設定，預設按 X 才關）→ 同一級不再跳 → 漲破另外跳；
// 只有主視窗的 OptAlertWatcher 會跳，面板（可能在彈出視窗）只顯示；重新整理不會重跳
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseIndexQuote } from '../lib/types/market';

const m = vi.hoisted(() => ({
    quotes: new Map<string, { index?: SseIndexQuote }>(),
    asked: [] as (string | null)[],
    notices: [] as { kind: string; title: string; body: string; ttlMs?: number }[],
}));

vi.mock('../hooks/use-stream', () => ({
    useQuote: (code: string | null) => {
        m.asked.push(code);
        return code ? m.quotes.get(code) : undefined;
    },
}));
vi.mock('../lib/trade', () => ({
    notify: (n: (typeof m.notices)[number]) => m.notices.push(n),
}));
vi.mock('../ui', () => import('../ui/test-double'));

import { __resetOptAlertStore } from '../hooks/use-opt-alert';
import { OptAlertPanel, OptAlertWatcher } from './opt-alert';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tw = (d: number, h: number, mi: number) => Date.UTC(2026, 11, d, h - 8, mi);
const idx = (pct: number, date = '2026/12/16'): { index: SseIndexQuote } => ({
    index: { code: '001', exchange: 'TSE', date, time: '09:30:00.000000', reference: '28000', open: '', high: '', low: '', close: String(28000 * (1 + pct / 100)) },
});

let root: Root;
let box: HTMLDivElement;

function mount(el: 'watcher' | 'panel' | 'both' = 'watcher') {
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    const kids = el === 'watcher' ? [createElement(OptAlertWatcher)] : el === 'panel' ? [createElement(OptAlertPanel)] : [createElement(OptAlertWatcher), createElement(OptAlertPanel)];
    act(() => root.render(createElement('div', null, ...kids)));
}
const remount = (el: 'watcher' | 'panel' | 'both' = 'watcher') => {
    act(() => root.unmount());
    box.remove();
    mount(el);
};
const setQuote = (pct: number, date?: string) => {
    m.quotes.set('IX0001', idx(pct, date));
    // 行情一來，畫面重畫（use-stream 的 useSyncExternalStore 會做的事）
    act(() => vi.advanceTimersByTime(15_000));
};
function click(el: Element | null) {
    act(() => {
        (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
}
const saved = () => JSON.parse(localStorage.getItem('sj-pro-optalert-settings') ?? '{}');

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(tw(16, 9, 30)); // 週三 09:30
    localStorage.clear();
    // 預設關著：測試先打開
    localStorage.setItem('sj-pro-optalert-settings', JSON.stringify({ enabled: true }));
    __resetOptAlertStore();
    m.quotes.clear();
    m.asked.length = 0;
    m.notices.length = 0;
});
afterEach(() => {
    act(() => root.unmount());
    box.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('選擇權提醒', () => {
    it('跌破 3% 跳通知（預設不會自己消失：ttlMs 0）；同一級不再跳；漲破另外跳', () => {
        m.quotes.set('IX0001', idx(-1));
        mount();
        expect(m.asked.at(-1)).toBe('IX0001');
        expect(m.notices).toHaveLength(0);

        setQuote(-3.2);
        expect(m.notices).toHaveLength(1);
        expect(m.notices[0]).toMatchObject({ kind: 'info', title: '選擇權提醒', ttlMs: 0 });
        expect(m.notices[0]!.body).toContain('加權指數');
        expect(m.notices[0]!.body).toContain('跌破 3%');
        expect(m.notices[0]!.body).toContain('請注意 buy call');

        setQuote(-3.3);
        setQuote(-3.6);
        expect(m.notices).toHaveLength(1);

        setQuote(3.4);
        expect(m.notices).toHaveLength(2);
        expect(m.notices[1]!.body).toContain('漲破 3%');
        expect(m.notices[1]!.body).toContain('請注意 buy put');
    });

    it('停留時間照設定：設 30 秒，通知帶 ttlMs 30000', () => {
        localStorage.setItem('sj-pro-optalert-settings', JSON.stringify({ enabled: true, noticeTtlSeconds: 30 }));
        __resetOptAlertStore();
        m.quotes.set('IX0001', idx(-3.1));
        mount();
        expect(m.notices).toHaveLength(1);
        expect(m.notices[0]!.ttlMs).toBe(30_000);
    });

    it('不是今天的行情不提醒（開盤前伺服器先給昨天收盤）', () => {
        m.quotes.set('IX0001', idx(-4, '2026/12/15'));
        mount();
        expect(m.notices).toHaveLength(0);
    });

    it('不是設定的星期、或不在時間內：不訂行情也不提醒', () => {
        vi.setSystemTime(tw(17, 9, 30)); // 週四
        m.quotes.set('IX0001', idx(-6, '2026/12/17'));
        mount();
        expect(m.asked.every((c) => c === null)).toBe(true);
        expect(m.notices).toHaveLength(0);
        remount('panel');
        expect(box.textContent).toContain('今天不是設定的日子');
        expect(m.notices).toHaveLength(0);

        vi.setSystemTime(tw(16, 11, 5)); // 週三，過了 11:00
        remount();
        expect(m.asked.at(-1)).toBeNull();
        expect(m.notices).toHaveLength(0);
    });

    it('時間一到才開始訂：08:44 不訂，過 08:45 就訂並提醒；一開始就跨過 3、5 只跳 5', () => {
        vi.setSystemTime(tw(16, 8, 44));
        m.quotes.set('IX0001', idx(-5.5));
        mount();
        expect(m.asked.at(-1)).toBeNull();
        act(() => vi.advanceTimersByTime(75_000));
        expect(m.asked.at(-1)).toBe('IX0001');
        expect(m.notices).toHaveLength(1);
        expect(m.notices[0]!.body).toContain('跌破 5%');
        expect(m.notices[0]!.body).not.toContain('跌破 3%');
    });

    it('重新整理：今天跳過的那一級不會再跳', () => {
        m.quotes.set('IX0001', idx(-3.1));
        mount();
        expect(m.notices).toHaveLength(1);
        act(() => root.unmount());
        box.remove();
        __resetOptAlertStore();
        mount();
        expect(m.notices).toHaveLength(1);
    });

    it('只有面板（例：在彈出視窗）時不跳通知，只顯示現在幾 %', () => {
        m.quotes.set('IX0001', idx(-3.4));
        mount('panel');
        expect(m.asked.at(-1)).toBe('IX0001');
        expect(m.notices).toHaveLength(0);
        expect(box.textContent).toContain('−3.40%');
    });

    it('面板：改門檻、星期、停留時間都存起來；試播會跳通知但不算進今天的紀錄', () => {
        mount('panel');
        const input = document.querySelector('[aria-label="跌幅門檻"]') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        act(() => {
            setter.call(input, '2、4');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        act(() => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        expect(saved().downLevelsPct).toEqual([2, 4]);

        const mon = [...document.querySelectorAll('label')].find((l) => l.textContent === '週一')!.querySelector('input')!;
        click(mon);
        expect(saved().days).toEqual([1, 3, 5]);

        const ttl = document.getElementById('optalert-ttl') as HTMLSelectElement;
        expect([...ttl.options].map((o) => o.textContent)).toEqual([
            '不會自己消失（按 X 才關）',
            '5 秒後自己消失',
            '10 秒後自己消失',
            '15 秒後自己消失',
            '30 秒後自己消失',
            '1 分鐘後自己消失',
            '2 分鐘後自己消失',
            '5 分鐘後自己消失',
            '10 分鐘後自己消失',
        ]);
        const selSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
        act(() => {
            selSetter.call(ttl, '15');
            ttl.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(saved().noticeTtlSeconds).toBe(15);

        const test = [...document.querySelectorAll('button')].find((b) => b.textContent === '試播通知')!;
        click(test);
        expect(m.notices).toHaveLength(1);
        expect(m.notices[0]!.body).toContain('（試播）');
        expect(m.notices[0]!.body).toContain('跌破 2%');
        expect(m.notices[0]!.ttlMs).toBe(15_000);
        expect(localStorage.getItem('sj-pro-optalert-day')).toBeNull();
    });

    it('關掉提醒：不訂行情、不提醒', () => {
        localStorage.setItem('sj-pro-optalert-settings', JSON.stringify({ enabled: false }));
        __resetOptAlertStore();
        m.quotes.set('IX0001', idx(-6));
        mount();
        expect(m.asked.every((c) => c === null)).toBe(true);
        expect(m.notices).toHaveLength(0);
    });
});
