import { createElement } from 'react';
import { vi } from 'vitest';
import type { SliderProps } from '../components/ui/slider';

// react-test-renderer 在 node 環境跑 effect、沒有 DOM：Radix Slider 的 effect 會碰
// HTMLFormElement／window.HTMLInputElement 而丟錯。面板層的測試不測滑桿本身，
// 用這個替身（同樣的 props、role='slider'）；滑桿行為由 ui/slider.test.tsx 與
// slider-migration.test.tsx 在 happy-dom 驗證。
vi.mock('../components/ui/slider', () => ({
    Slider: (p: SliderProps) =>
        createElement('span', {
            role: 'slider',
            className: p.className,
            'aria-label': p['aria-label'],
            'aria-valuemin': p.min ?? 0,
            'aria-valuemax': p.max ?? 100,
            'aria-valuenow': p.value,
            'data-disabled': p.disabled ? '' : undefined,
            // 測試可用 n.props.onValueChange(v) 模擬拖動
            onValueChange: p.onValueChange,
            step: p.step,
        }),
}));
