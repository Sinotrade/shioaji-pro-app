// 指標設定「時框顯示」分頁：清單只列預設＋常用＋目前週期；清單外週期的隱藏設定不能被清單全勾清掉（#444 review）
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }));

vi.hoisted(() => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
        getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
    };
    (globalThis as { document?: unknown }).document = { body: {} };
});

import { indicatorShownOnTf, type IndicatorInstance } from '../lib/indicator-defs';
import { IndicatorSettingsModal } from './indicator-dialog';

const text = (n: ReactTestInstance | string): string => typeof n === 'string' ? n : n.children.map(text).join('');
let view: ReactTestRenderer;
let inst: IndicatorInstance;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    inst = { id: 'ma1', type: 'sma', params: {}, colors: {} };
});
afterEach(() => {
    act(() => view?.unmount());
    vi.unstubAllGlobals();
});

const tf = (label: string, minutes: number) => ({ label, minutes });
const BASE = [tf('1分', 1), tf('5分', 5), tf('15分', 15), tf('30分', 30), tf('60分', 60), tf('日K', 1440)];

// 打開設定、切到「時框顯示」；onPatch 跟圖表一樣把 patch 併回指標（改動即時生效）
function open(timeframes: { label: string; minutes: number }[]) {
    const render = () => createElement(IndicatorSettingsModal, {
        inst, timeframes,
        onPatch: (patch) => { inst = { ...inst, ...patch }; act(() => view.update(render())); },
        onRemove: vi.fn(), onCommit: vi.fn(), onCancel: vi.fn(),
    });
    act(() => { view = create(render()); });
    act(() => view.root.find((n) => n.type === 'button' && text(n) === '時框顯示').props.onClick());
}
const box = (label: string) => view.root.find((n) => n.type === 'label' && text(n) === label).findByType('input');
const toggle = (label: string) => act(() => box(label).props.onChange());

it('目前 7 分取消勾選；切到 5 分（清單沒有 7 分）把 15 分取消再勾回：7 分仍不顯示', () => {
    open([...BASE.slice(0, 1), tf('7分', 7), ...BASE.slice(1)]);
    toggle('7分');
    expect(indicatorShownOnTf(inst, 7)).toBe(false);
    act(() => view.unmount());

    open(BASE);
    expect(BASE.every((t) => box(t.label).props.checked)).toBe(true);
    toggle('15分');
    expect(box('15分').props.checked).toBe(false);
    toggle('15分');
    expect(BASE.every((t) => box(t.label).props.checked)).toBe(true);
    expect(inst.visibleTf).not.toBeUndefined();
    expect(indicatorShownOnTf(inst, 7)).toBe(false);
});

it('隱藏 1 分後，新加的 45 分在清單上預設勾選、圖上也顯示', () => {
    open(BASE);
    toggle('1分');
    act(() => view.unmount());

    open([...BASE.slice(0, 4), tf('45分', 45), ...BASE.slice(4)]);
    expect(box('1分').props.checked).toBe(false);
    expect(box('45分').props.checked).toBe(true);
    expect(indicatorShownOnTf(inst, 45)).toBe(true);
});

it('舊版存的白名單：清單上新週期（30 分）顯示為勾選', () => {
    inst = { ...inst, visibleTf: [5, 15, 60, 1440] }; // 舊版取消勾 1 分
    open(BASE);
    expect(box('1分').props.checked).toBe(false);
    expect(box('30分').props.checked).toBe(true);
    toggle('1分');
    expect(inst.visibleTf).toBeUndefined();
});
