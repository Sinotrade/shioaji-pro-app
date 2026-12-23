// @vitest-environment happy-dom
// src/ui 的 Tooltip：用真的 Base UI 在 happy-dom 裡驗鍵盤聚焦、Esc 與對話框內的層級（#563）

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { escStackDepth } from '../hooks/use-esc-close';
import { Dialog, Tooltip } from './index';

let root: Root;
let host: HTMLElement;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
const shown = () => document.body.textContent?.includes('說明文字') ?? false;
const trigger = () => document.querySelector<HTMLElement>('[aria-label="鎖頭"]')!;
const focus = async () => { await act(async () => trigger().focus()); await flush(); };
/** 按一次 Esc，回傳 use-hotkeys 在 window 看到的結果：null＝沒有傳到 */
async function escape() {
    let prevented: boolean | null = null;
    const listen = (e: KeyboardEvent) => { prevented = e.defaultPrevented; };
    window.addEventListener('keydown', listen);
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    window.removeEventListener('keydown', listen);
    await flush();
    return prevented;
}
const tip = <Tooltip label='說明文字'><button aria-label='鎖頭' aria-disabled /></Tooltip>;

it('聚焦顯示；Esc 收起提示，但那一下仍算進雙擊 Esc 全部刪單（沒有 TooltipProvider 也一樣）', async () => {
    await act(async () => root.render(tip));
    await focus();
    expect(shown()).toBe(true);
    expect(escStackDepth()).toBe(0);
    expect(await escape()).toBe(false);
    expect(shown()).toBe(false);
    expect(document.activeElement).toBe(trigger());
    expect(await escape()).toBe(false);
});

it('對話框裡的提示不多佔一層：一次 Esc 就關掉對話框，那一下由對話框用掉', async () => {
    function Harness() {
        const [open, setOpen] = useState(true);
        return <Dialog open={open} onClose={() => setOpen(false)} title='視窗'>{tip}</Dialog>;
    }
    await act(async () => root.render(<Harness />));
    await flush();
    await focus();
    expect(shown()).toBe(true);
    expect(await escape()).not.toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
