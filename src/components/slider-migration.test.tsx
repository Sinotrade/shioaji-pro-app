// @vitest-environment happy-dom
// 原生 range 換成共用 Slider 後，呼叫端收到的數值與時機不變：
// 回放進度條（step 1、0–tickCount）與畫圖工具的不透明度滑桿（百分比 ÷ 100）
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../lib/shioaji', () => ({ fetchHistoryTicks: vi.fn() }));
vi.mock('../lib/theme-store', () => ({
    useThemeSettings: () => ({}),
    baseMode: () => 'dark',
    getChartColors: () => ({}),
}));
import { OpacitySlider } from './chart-drawing-tools';
import { ReplayPanelView, type ReplayPanelViewProps } from './replay-panel';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

const key = (el: HTMLElement, k: string) =>
    act(() => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    });

function replay(over: Partial<ReplayPanelViewProps>) {
    const props: ReplayPanelViewProps = {
        hostRef: createRef<HTMLDivElement>(),
        selectedDate: '',
        today: '2026-10-08',
        onDateChange: () => {},
        onReload: () => {},
        loaded: true,
        empty: false,
        playing: false,
        onTogglePlay: () => {},
        speedIdx: 1,
        onSpeed: () => {},
        cursor: 10,
        tickCount: 100,
        curPrice: 23010,
        curTime: 100,
        onSeek: () => {},
        code: 'TXFJ6',
        isStock: false,
        multiplier: 200,
        quantity: 2,
        onQuantity: () => {},
        position: null,
        summary: { count: 0, estimatedPnl: 0 },
        onOpen: () => {},
        onClose: () => {},
        ...over,
    };
    act(() => root.render(createElement(ReplayPanelView, props)));
    return host.querySelector<HTMLElement>('[role="slider"][aria-label="回放進度"]')!;
}

describe('range → Slider 替換', () => {
    it('回放進度：不再有原生 range，方向鍵前進一筆、End 跳到最後一筆', () => {
        const onSeek = vi.fn();
        const thumb = replay({ onSeek });
        expect(host.querySelector('input[type="range"]')).toBeNull();
        expect(thumb.getAttribute('aria-valuemax')).toBe('100');
        expect(thumb.getAttribute('aria-valuenow')).toBe('10');
        key(thumb, 'ArrowRight');
        expect(onSeek).toHaveBeenLastCalledWith(11);
        key(thumb, 'End');
        expect(onSeek).toHaveBeenLastCalledWith(100);
    });

    it('回放還沒載入時進度條停用', () => {
        const onSeek = vi.fn();
        const thumb = replay({ onSeek, loaded: false, cursor: 0, tickCount: 0 });
        expect(thumb.getAttribute('data-disabled')).not.toBeNull();
        key(thumb, 'ArrowRight');
        expect(onSeek).not.toHaveBeenCalled();
    });

    it('不透明度滑桿：顯示百分比、step 依範圍（>60 為 5），回傳 0–1', () => {
        const onChange = vi.fn();
        act(() => root.render(createElement(OpacitySlider, { label: '填色', value: 0.35, min: 10, max: 100, onChange })));
        const thumb = host.querySelector<HTMLElement>('[role="slider"]')!;
        expect(thumb.getAttribute('aria-label')).toBe('填色');
        expect(thumb.getAttribute('aria-valuenow')).toBe('35');
        expect(host.textContent).toContain('35%');
        key(thumb, 'ArrowRight');
        expect(onChange).toHaveBeenLastCalledWith(0.4);

        act(() => root.render(createElement(OpacitySlider, { label: '填色', value: 0.2, min: 0, max: 50, onChange })));
        key(thumb, 'ArrowLeft');
        expect(onChange).toHaveBeenLastCalledWith(0.18);
    });
});
