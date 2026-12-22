// @vitest-environment happy-dom
// 視窗開著時焦點不會走到後面的面板（後面可能有「確認買進」）
import { act, createElement, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LayoutLibrary } from '../components/layout-library';
import { useDialogFocus } from './use-dialog-focus';

let setOpen: (open: boolean) => void;
function Win({ open, empty, cancel }: { open: boolean; empty?: boolean; cancel?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    useDialogFocus(ref, open);
    return open ? (
        <div ref={ref} id='win' role='dialog' aria-modal='true' tabIndex={-1}>
            {!empty && <><button id='first'>關閉</button><select id='mid' /><button disabled>停用</button>{cancel && <button id='cancel' autoFocus>取消</button>}<button id='last'>儲存</button></>}
        </div>
    ) : null;
}
function App({ empty, cancel }: { empty?: boolean; cancel?: boolean }) {
    const [open, set] = useState(false);
    setOpen = set;
    return (
        <>
            <button id='header'>設定</button>
            <div data-block-id='t'><button id='submit'>確認買進</button></div>
            <Win open={open} empty={empty} cancel={cancel} />
        </>
    );
}

let root: Root;
const $ = (id: string) => document.getElementById(id)!;
const render = (empty = false, cancel = false) => act(async () => root.render(<App empty={empty} cancel={cancel} />));
const open = (value: boolean) => act(async () => setOpen(value));
const tab = (shiftKey = false) => {
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, shiftKey });
    document.activeElement!.dispatchEvent(e);
    return e.defaultPrevented;
};

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    // happy-dom 不排版：當作都看得到
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await render();
});
afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it('打開時焦點離開送單鈕，移到視窗本身', async () => {
    $('submit').focus();
    await open(true);
    expect(document.activeElement).toBe($('win'));
});

it('Tab 在視窗裡繞', async () => {
    await open(true);
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe($('last'));
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe($('first'));
    // 中間照瀏覽器的順序走
    expect(tab()).toBe(false);
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe($('last'));
});

it('視窗裡沒有可以按的東西時留在視窗', async () => {
    await render(true);
    await open(true);
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe($('win'));
});

it('焦點從別的路走到後面會拉回來；疊在上面的委託確認照常拿焦點', async () => {
    await open(true);
    $('submit').focus();
    expect(document.activeElement).toBe($('win'));
    const confirm = document.body.appendChild(document.createElement('div'));
    confirm.innerHTML = '<div role="dialog" aria-modal="true"><button id="cancel">取消</button></div>';
    $('cancel').focus();
    expect(document.activeElement).toBe($('cancel'));
});

it('關閉後回到打開它的按鈕，但不回到面板裡', async () => {
    $('header').focus();
    await open(true);
    await open(false);
    expect(document.activeElement).toBe($('header'));
    $('submit').focus();
    await open(true);
    await open(false);
    expect(document.activeElement).not.toBe($('submit'));
    // 關閉後不再管焦點
    $('submit').focus();
    expect(document.activeElement).toBe($('submit'));
});

it('視窗自己把焦點放在「取消」時不移走，關閉後也不回到面板', async () => {
    await render(false, true);
    $('submit').focus();
    await open(true);
    expect(document.activeElement).toBe($('cancel'));
    await open(false);
    expect(document.activeElement).not.toBe($('submit'));
});

const esc = (el: Element | Window = window) => {
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
};

it('版面庫的 Esc 算用掉了，不會湊成連按兩次 Esc 全部刪單；改名時只取消改名', async () => {
    const onClose = vi.fn();
    const workspace = { blocks: [], layout: [] };
    const none = () => undefined;
    await act(async () => root.render(createElement(LayoutLibrary, {
        open: true, onClose, profiles: [{ name: '我的版面', workspace }], currentWorkspace: workspace,
        onSaveProfile: none, onLoadProfile: none, onDeleteProfile: none, onRenameProfile: none, onLoadPreset: none,
    } as unknown as Parameters<typeof LayoutLibrary>[0])));
    await act(async () => document.querySelector<HTMLElement>('[title="改名"]')!.click());
    const field = document.activeElement as HTMLInputElement;
    expect(field.value).toBe('我的版面');
    await act(async () => { expect(esc(field)).toBe(true); });
    expect(onClose).not.toHaveBeenCalled();
    expect(field.isConnected).toBe(false);
    await act(async () => { expect(esc()).toBe(true); });
    expect(onClose).toHaveBeenCalledTimes(1);
});

it('設定與版面庫都用它；從系統匣打開伺服器管理先離開原本的焦點', () => {
    const read = (name: string) => readFileSync(`src/components/${name}.tsx`, 'utf8');
    expect(read('settings-dialog')).toContain('useDialogFocus(dialogRef, open)');
    expect(read('layout-library')).toContain('useDialogFocus(shellRef, open)');
    // 會送單、刪單或平倉的視窗：第一個焦點在「取消」或「關閉」
    expect(read('order-confirm-dialog')).toContain('useDialogFocus(dialogRef, true)');
    expect(read('conditional-ui')).toMatch(/useDialogFocus\(dialogRef, true\)[^]*aria-label='關閉' autoFocus/);
    expect(read('bottom-dock-us')).toMatch(/useDialogFocus\(dialogRef, true\)[^]*autoFocus disabled=\{running\} onClick=\{onClose\}/);
    expect(read('hud-header')).toContain('listenTrayEvents(openAwayFromFocus(');
});
