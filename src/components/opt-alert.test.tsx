// @vitest-environment happy-dom
// 選擇權提醒：時間內才訂行情 → 跌破就跳跑馬燈（寫進通知中心）→ 按 X 才收 → 同一級不再跳 → 漲破另外跳；重新整理後沒關的照樣在
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseIndexQuote } from '../lib/types/market';

const m = vi.hoisted(() => ({
    quotes: new Map<string, { index?: SseIndexQuote }>(),
    asked: [] as (string | null)[],
    notices: [] as { title: string; body: string }[],
}));

vi.mock('../hooks/use-stream', () => ({
    useQuote: (code: string | null) => {
        m.asked.push(code);
        return code ? m.quotes.get(code) : undefined;
    },
}));
vi.mock('../lib/trade', () => ({
    notify: (n: { title: string; body: string }) => m.notices.push(n),
}));

import { __resetOptAlertStore } from '../hooks/use-opt-alert';
import { OptAlertChip, OptAlertPanel } from './opt-alert';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tw = (d: number, h: number, mi: number) => Date.UTC(2026, 11, d, h - 8, mi);
const idx = (pct: number, date = '2026/12/16'): { index: SseIndexQuote } => ({
    index: { code: '001', exchange: 'TSE', date, time: '09:30:00.000000', reference: '28000', open: '', high: '', low: '', close: String(28000 * (1 + pct / 100)) },
});

let root: Root;
let box: HTMLDivElement;
const opened: number[] = [];

function mount(el: 'chip' | 'panel' | 'both' = 'chip') {
    box = document.createElement('div');
    document.body.appendChild(box);
    root = createRoot(box);
    const chip = createElement(OptAlertChip, { onClick: () => opened.push(1) });
    const kids = el === 'chip' ? [chip] : el === 'panel' ? [createElement(OptAlertPanel)] : [chip, createElement(OptAlertPanel)];
    act(() => root.render(createElement('div', null, ...kids)));
}
const rerender = (el: 'chip' | 'panel' | 'both' = 'chip') => {
    act(() => root.unmount());
    box.remove();
    mount(el);
};
const marquee = () => document.querySelector('[aria-live="assertive"]');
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

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(tw(16, 9, 30)); // 週三 09:30
    localStorage.clear();
    // 預設關著：測試先打開
    localStorage.setItem('sj-optalert-settings', JSON.stringify({ enabled: true }));
    __resetOptAlertStore();
    m.quotes.clear();
    m.asked.length = 0;
    m.notices.length = 0;
    opened.length = 0;
});
afterEach(() => {
    act(() => root.unmount());
    box.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

describe('選擇權提醒', () => {
    it('跌破 3% 跳跑馬燈＋通知中心；沒按 X 一直在；按 X 收掉後同一級不再跳；漲破另外跳', () => {
        m.quotes.set('IX0001', idx(-1));
        mount();
        expect(m.asked.at(-1)).toBe('IX0001');
        expect(marquee()).toBeNull();
        expect(box.textContent).toContain('監看中');

        setQuote(-3.2);
        expect(marquee()?.textContent).toContain('跌破 3%');
        expect(marquee()?.textContent).toContain('請注意 buy call');
        expect(m.notices).toHaveLength(1);
        expect(m.notices[0]!.body).toContain('加權指數');

        setQuote(-3.3);
        setQuote(-3.25);
        expect(m.notices).toHaveLength(1);
        expect(marquee()).not.toBeNull();

        click(document.querySelector('[aria-label="關閉提醒"]'));
        expect(marquee()).toBeNull();
        expect(JSON.parse(localStorage.getItem('sj-optalert-active') ?? '[]')).toEqual([]);

        setQuote(-3.6);
        expect(marquee()).toBeNull();

        setQuote(3.4);
        expect(marquee()?.textContent).toContain('漲破 3%');
        expect(marquee()?.textContent).toContain('請注意 buy put');
        expect(m.notices).toHaveLength(2);

    });

    it('不是今天的行情不提醒（開盤前伺服器先給昨天收盤）', () => {
        m.quotes.set('IX0001', idx(-4, '2026/12/15'));
        mount();
        expect(marquee()).toBeNull();
        expect(m.notices).toHaveLength(0);
    });

    it('不是設定的星期、或不在時間內：不訂行情也不提醒', () => {
        vi.setSystemTime(tw(17, 9, 30)); // 週四
        m.quotes.set('IX0001', idx(-6, '2026/12/17'));
        mount();
        expect(m.asked.every((c) => c === null)).toBe(true);
        expect(marquee()).toBeNull();
        expect(box.textContent).toContain('待命');

        vi.setSystemTime(tw(16, 11, 5)); // 週三，過了 11:00
        rerender();
        expect(m.asked.at(-1)).toBeNull();
        expect(marquee()).toBeNull();
    });

    it('時間一到才開始訂：08:44 不訂，過 08:45 就訂並提醒', () => {
        vi.setSystemTime(tw(16, 8, 44));
        m.quotes.set('IX0001', idx(-5.5));
        mount();
        expect(m.asked.at(-1)).toBeNull();
        act(() => vi.advanceTimersByTime(75_000));
        expect(m.asked.at(-1)).toBe('IX0001');
        // 一開始就跨過 3、5：只跳 5
        expect(marquee()?.textContent).toContain('跌破 5%');
        expect(marquee()?.textContent).not.toContain('跌破 3%');
    });

    it('沒按 X 就重新整理：跑馬燈照樣在，也不會再嗶一次', () => {
        m.quotes.set('IX0001', idx(-3.1));
        mount();
        expect(m.notices).toHaveLength(1);
        act(() => root.unmount());
        box.remove();
        __resetOptAlertStore();
        mount();
        expect(marquee()?.textContent).toContain('跌破 3%');
        expect(m.notices).toHaveLength(1);
    });

    it('面板：改門檻、星期、文字都存起來；試播會跳跑馬燈但不算進今天的紀錄', () => {
        mount('both');
        const input = document.querySelector('[aria-label="跌幅門檻"]') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        act(() => {
            setter.call(input, '2、4');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        act(() => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        const saved = () => JSON.parse(localStorage.getItem('sj-optalert-settings') ?? '{}');
        expect(saved().downLevels).toEqual([2, 4]);

        const mon = [...document.querySelectorAll('label')].find((l) => l.textContent === '週一')!.querySelector('input')!;
        click(mon);
        expect(saved().days).toEqual([1, 3, 5]);

        const test = [...document.querySelectorAll('button')].find((b) => b.textContent === '試播跑馬燈')!;
        click(test);
        expect(marquee()?.textContent).toContain('（試播）');
        expect(marquee()?.textContent).toContain('跌破 2%');
        expect(localStorage.getItem('sj-optalert-day')).toBeNull();
        expect(m.notices).toHaveLength(0);
    });

    it('關掉提醒：頂欄標籤不見、不訂行情', () => {
        localStorage.setItem('sj-optalert-settings', JSON.stringify({ enabled: false }));
        m.quotes.set('IX0001', idx(-6));
        mount();
        expect(box.textContent).toBe('');
        expect(m.asked.every((c) => c === null)).toBe(true);
        expect(marquee()).toBeNull();
    });
});
