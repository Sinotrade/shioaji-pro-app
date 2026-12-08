// @vitest-environment happy-dom
// 共用滑桿：取代原生 range，數值、step、鍵盤、停用、夾值要與原生一致
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Slider, type SliderProps } from './slider';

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

function render(props: Partial<SliderProps> = {}) {
    const onValueChange = vi.fn();
    act(() => {
        root.render(createElement(Slider, { value: 50, onValueChange, 'aria-label': '測試', ...props }));
    });
    const thumb = host.querySelector<HTMLElement>('[role="slider"]')!;
    return { thumb, onValueChange };
}

function key(el: HTMLElement, k: string) {
    act(() => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
    });
}

describe('Slider', () => {
    it('沒有原生 range input，thumb 帶 role、aria 數值與標籤', () => {
        const { thumb } = render({ min: 10, max: 100, step: 5, value: 35 });
        expect(host.querySelector('input[type="range"]')).toBeNull();
        expect(thumb.getAttribute('aria-label')).toBe('測試');
        expect(thumb.getAttribute('aria-valuemin')).toBe('10');
        expect(thumb.getAttribute('aria-valuemax')).toBe('100');
        expect(thumb.getAttribute('aria-valuenow')).toBe('35');
        expect(thumb.tabIndex).toBe(0);
    });

    it('鍵盤方向鍵依 step 改值，Home／End 到兩端，回傳 number 不是陣列', () => {
        const { thumb, onValueChange } = render({ min: 0.5, max: 4, step: 0.5, value: 1.5 });
        key(thumb, 'ArrowRight');
        expect(onValueChange).toHaveBeenLastCalledWith(2);
        key(thumb, 'ArrowLeft');
        expect(onValueChange).toHaveBeenLastCalledWith(1);
        key(thumb, 'End');
        expect(onValueChange).toHaveBeenLastCalledWith(4);
        key(thumb, 'Home');
        expect(onValueChange).toHaveBeenLastCalledWith(0.5);
    });

    it('受控：父層更新 value 後 thumb 位置跟著變', () => {
        function Host() {
            const [v, setV] = useState(10);
            return createElement(Slider, { value: v, onValueChange: setV, min: 0, max: 50, step: 2, 'aria-label': '色帶' });
        }
        act(() => root.render(createElement(Host)));
        const thumb = host.querySelector<HTMLElement>('[role="slider"]')!;
        key(thumb, 'ArrowRight');
        key(thumb, 'ArrowRight');
        expect(thumb.getAttribute('aria-valuenow')).toBe('14');
    });

    it('停用時不能聚焦、按鍵不改值', () => {
        const { thumb, onValueChange } = render({ disabled: true });
        expect(thumb.getAttribute('data-disabled')).not.toBeNull();
        key(thumb, 'ArrowRight');
        expect(onValueChange).not.toHaveBeenCalled();
    });

    it('值超出範圍時像原生 range 一樣夾回 min–max', () => {
        expect(render({ min: 10, max: 100, value: 300 }).thumb.getAttribute('aria-valuenow')).toBe('100');
        expect(render({ min: 10, max: 100, value: -5 }).thumb.getAttribute('aria-valuenow')).toBe('10');
    });

    it('空範圍（min＝max，例如回放還沒有 tick）停用、thumb 在最左、不算出 NaN', () => {
        const { thumb, onValueChange } = render({ min: 0, max: 0, value: 0 });
        expect(thumb.getAttribute('data-disabled')).not.toBeNull();
        expect(thumb.getAttribute('aria-valuenow')).toBe('0');
        expect(host.innerHTML).not.toContain('NaN');
        key(thumb, 'ArrowRight');
        expect(onValueChange).not.toHaveBeenCalled();
    });

    it('呼叫端 className 只加在 root，不取代內建外觀', () => {
        render({ className: 'layout-only' });
        const el = host.firstElementChild as HTMLElement;
        expect(el.className.split(' ')).toContain('layout-only');
        expect(el.className.split(' ').length).toBeGreaterThan(1);
    });
});
