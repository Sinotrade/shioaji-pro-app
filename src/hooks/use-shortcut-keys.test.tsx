// @vitest-environment happy-dom
// 用真的 DOM 事件驗證下單安全：對話框開著、組字、錄製時不作用；連按兩下 Esc、B／S 的行為不變
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ escCancelAll: false, cancelAllOrders: vi.fn(async () => 1), notify: vi.fn() }));
vi.mock('../lib/risk', () => ({
    getRiskSettings: () => ({ escCancelAll: h.escCancelAll }),
    useRiskSettings: () => ({ escCancelAll: h.escCancelAll }),
}));
vi.mock('../lib/trade', () => ({ cancelAllOrders: h.cancelAllOrders, notify: h.notify }));

import { ShortcutHelpHost } from '../components/shortcuts/shortcut-help';
import { ShortcutSettings } from '../components/shortcuts/shortcut-settings';
import { resetEscCancelArm } from '../lib/esc-cancel-arm';
import { openAwayFromFocus } from '../lib/shortcuts/guards';
import { __setShortcutPlatformForTests, getShortcutState, resetAllBindings, setBinding } from '../lib/shortcuts/store';
import { pushEscHandler } from './use-esc-close';
import { TICKET_ACTION_EVENT, useHotkeys } from './use-hotkeys';
import { useShortcutKeys } from './use-shortcut-keys';

const settings = vi.fn();
const palette = vi.fn();
const side = vi.fn();

function Keys() {
    useHotkeys({ onOpenPalette: palette, onAfterCancelAll: () => {} });
    useShortcutKeys({ 'settings.open': openAwayFromFocus(settings) });
    return null;
}

let root: Root;
let host: HTMLElement;
const mount = (ui: React.ReactNode) => act(async () => root.render(ui));
const press = (init: KeyboardEventInit, target: EventTarget = document.activeElement ?? document.body) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => void target.dispatchEvent(e));
    return e;
};
const comma = { code: 'Comma', key: ',', metaKey: true };
const k = { code: 'KeyK', key: 'k', metaKey: true };
const esc = { code: 'Escape', key: 'Escape' };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    __setShortcutPlatformForTests('mac');
    h.escCancelAll = false;
    resetEscCancelArm();
    vi.clearAllMocks();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    window.addEventListener(TICKET_ACTION_EVENT, side);
});
afterEach(async () => {
    await act(async () => root.unmount());
    await new Promise((r) => setTimeout(r, 0));
    window.removeEventListener(TICKET_ACTION_EVENT, side);
    act(() => resetAllBindings());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});

describe('對話框開著時不作用', () => {
    it.each([
        ['委託確認', '<div role="dialog" aria-modal="true"></div>'],
        ['沒有 aria-modal 的視窗', '<div role="dialog"></div>'],
        ['確認對話框', '<div role="alertdialog"></div>'],
        ['設定、指令面板', '<div data-blocks-shortcuts></div>'],
    ])('%s', async (_, html) => {
        await mount(<Keys />);
        const box = document.body.appendChild(document.createElement('div'));
        box.innerHTML = html;
        // 攔下瀏覽器自己的功能，但不執行
        expect(press(comma).defaultPrevented).toBe(true);
        press(k);
        expect(settings).not.toHaveBeenCalled();
        expect(palette).not.toHaveBeenCalled();
        box.remove();
        press(comma);
        press(k);
        expect(settings).toHaveBeenCalledTimes(1);
        expect(palette).toHaveBeenCalledTimes(1);
    });

    it('選單、浮層（useEscClose）', async () => {
        await mount(<Keys />);
        const pop = pushEscHandler(() => {});
        press(comma);
        press(k);
        pop();
        expect(settings).not.toHaveBeenCalled();
        expect(palette).not.toHaveBeenCalled();
    });
});

it('焦點在送單鈕時用按鍵開設定：先離開按鈕，Enter、空白鍵按不到它', async () => {
    await mount(<><Keys /><button>確認買進</button></>);
    const submit = host.querySelector('button')!;
    submit.focus();
    let focusedWhenOpened: Element | null = submit;
    settings.mockImplementationOnce(() => { focusedWhenOpened = document.activeElement; });
    press(comma);
    expect(settings).toHaveBeenCalledTimes(1);
    expect(focusedWhenOpened).toBe(document.body);
    expect(document.activeElement).toBe(document.body);
    // 頂欄的兩個視窗都要這樣開
    const header = readFileSync('src/components/hud-header.tsx', 'utf8');
    for (const id of ['settings.open', 'layouts.open']) expect(header).toContain(`'${id}': openAwayFromFocus(`);
});

it('組字中、按住重複不作用；輸入框裡 ⌘ 的組合照樣可用', async () => {
    await mount(<><Keys /><input /></>);
    host.querySelector('input')!.focus();
    for (const key of [comma, k]) {
        press({ ...key, isComposing: true });
        press({ ...key, repeat: true });
    }
    expect(settings).not.toHaveBeenCalled();
    expect(palette).not.toHaveBeenCalled();
    press(comma);
    press(k);
    expect(settings).toHaveBeenCalledTimes(1);
    expect(palette).toHaveBeenCalledTimes(1);
});

describe('連按兩下 Esc、B／S 不變', () => {
    it.each([[true, 1], [false, 0]])('全部刪單的設定是 %s', async (on, times) => {
        h.escCancelAll = on;
        await mount(<><Keys /><ShortcutHelpHost /></>);
        press(esc);
        press(esc);
        expect(h.cancelAllOrders).toHaveBeenCalledTimes(times);
    });

    it('一覽開著時的 Esc 只關一覽，不湊成連按兩下', async () => {
        h.escCancelAll = true;
        await mount(<><Keys /><ShortcutHelpHost /></>);
        press({ code: 'Slash', key: '/', metaKey: true });
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();
        press(esc);
        press(esc);
        expect(h.cancelAllOrders).not.toHaveBeenCalled();
    });

    it('b、s 照樣切換；改了別的鍵也不影響', async () => {
        await mount(<Keys />);
        setBinding('settings.open', 'F2');
        press({ code: 'KeyB', key: 'b' });
        press({ code: 'KeyS', key: 's' });
        expect(side).toHaveBeenCalledTimes(2);
    });
});

describe('設定頁錄製', () => {
    const keyButton = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label^="「${label}」"]`)!;
    const click = (el: Element) => act(async () => (el as HTMLElement).click());
    const byText = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent!.trim() === text)!;

    it('錄製時按鍵不傳出去：B、連按兩下 Esc、⌘K 都不會動作', async () => {
        h.escCancelAll = true;
        await mount(<><Keys /><ShortcutSettings /></>);
        await click(keyButton('開啟版面庫'));
        press({ code: 'KeyB', key: 'b' });
        expect(side).not.toHaveBeenCalled();
        expect(host.textContent).toContain('要搭配 ⌘ 或 ⌃');
        await click(byText('換一個鍵'));
        press(k);
        expect(palette).not.toHaveBeenCalled();
        await click(byText('換一個鍵'));
        press(esc);
        // 按鍵派送完才交還鍵盤
        expect(getShortcutState().overrides).toEqual({});
        expect(h.cancelAllOrders).not.toHaveBeenCalled();
    });

    it('衝突時按了才換，換完焦點在按鍵上；還原全部要再按一次', async () => {
        await mount(<ShortcutSettings />);
        await click(keyButton('開啟版面庫'));
        press(k);
        expect(host.querySelector('[role="status"]')!.textContent).toContain('「搜尋商品、新增面板」會變成未設定');
        expect(getShortcutState().overrides).toEqual({});
        await click(byText('改用 ⌘K'));
        expect(getShortcutState().overrides).toEqual({ 'layouts.open': ['Mod+KeyK'], 'palette.open': [] });
        expect(document.activeElement).toBe(keyButton('開啟版面庫'));
        await click(byText('全部還原'));
        expect(Object.keys(getShortcutState().overrides)).toHaveLength(2);
        await click([...host.querySelectorAll('[role="status"] button')].find((b) => b.textContent === '全部還原')!);
        expect(getShortcutState().overrides).toEqual({});
    });

    it('Tab 離開錄製，不攔下焦點移動', async () => {
        await mount(<ShortcutSettings />);
        await click(keyButton('快捷鍵一覽'));
        expect(press({ code: 'Tab', key: 'Tab' }).defaultPrevented).toBe(false);
        expect(host.textContent).not.toContain('按下新的按鍵');
    });
});

it('一覽只列有按鍵的，同一個鍵再按一次關閉', async () => {
    await mount(<ShortcutHelpHost />);
    press({ code: 'Slash', key: '/', metaKey: true });
    const text = document.querySelector('[role="dialog"]')!.textContent!;
    expect(text).toContain('搜尋商品、新增面板');
    expect(text).not.toContain('開啟版面庫');
    press({ code: 'Slash', key: '/', metaKey: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
});
