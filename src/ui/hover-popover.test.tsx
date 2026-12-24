// @vitest-environment happy-dom
// src/ui 的 HoverPopover：給 modal 時，點一下固定之後外面有一層擋點擊的透明底層；沒給時沒有（UX-TRADE-10）

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HoverPopover } from './index';

let root: Root;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

it.each([[true], [false]])('modal=%s：固定之後，外面有沒有擋點擊的底層', async (modal) => {
    await act(async () => root.render(<HoverPopover label='說明' modal={modal}>內容</HoverPopover>));
    await act(async () => document.querySelector('button')!.click());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.querySelector('[role="dialog"]')?.textContent).toBe('內容');
    const blocker = [...document.querySelectorAll<HTMLElement>('[role="presentation"]')].some((e) => e.style.position === 'fixed');
    expect(blocker).toBe(modal);
});
