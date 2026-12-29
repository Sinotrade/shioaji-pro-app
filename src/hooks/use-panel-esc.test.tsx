// @vitest-environment happy-dom
// 面板裡常駐狀態的 Esc（例：下單面板亮起的確認鈕）：只在這下 Esc 是給這個面板時處理並 preventDefault。
// 其他時候不碰，雙擊 Esc 全部刪單與閃電下單的 Esc 解除照常（UX-KEY-1）。
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePanelEsc } from './use-panel-esc';

function Panel({ active, onEsc }: { active: boolean; onEsc: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    usePanelEsc(ref, active, onEsc);
    return (
        <>
            <div ref={ref}>
                <button>確認買進</button>
            </div>
            <button>別的面板</button>
        </>
    );
}

let root: Root;
let host: HTMLElement;
let onEsc: ReturnType<typeof vi.fn<() => void>>;
// 沒被用掉的 Esc 會傳到 window：use-hotkeys 把它算進雙擊 Esc 全部刪單
let leaked: number;
const onWindowKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) leaked += 1; };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    leaked = 0;
    onEsc = vi.fn<() => void>();
    window.addEventListener('keydown', onWindowKey);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    window.removeEventListener('keydown', onWindowKey);
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

const render = (active = true) => act(async () => root.render(<Panel active={active} onEsc={onEsc} />));
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent === label)!;
// 真的點選會先送 pointerdown；可取得焦點的按鈕再拿到焦點
const click = (node: HTMLElement, { focus = true } = {}) => act(async () => {
    node.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    if (focus) node.focus();
});
const esc = (init: KeyboardEventInit = {}) => act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }));
});

it('焦點在面板裡：處理這下 Esc，不傳到 window', async () => {
    await render();
    await click(button('確認買進'));
    await esc();
    expect(onEsc).toHaveBeenCalledOnce();
    expect(leaked).toBe(0);
});

it('焦點在 <body>（macOS 的 WKWebView 點按鈕不給焦點）、最後一次點選在面板裡：照樣處理', async () => {
    await render();
    await click(button('確認買進'), { focus: false });
    expect(document.activeElement).toBe(document.body);
    await esc();
    expect(onEsc).toHaveBeenCalledOnce();
    expect(leaked).toBe(0);
});

it('最後一次點選在面板外：不處理，這下 Esc 留給別人', async () => {
    await render();
    await click(button('確認買進'));
    // 對方沒有搶走焦點（例：閃電價梯的格子），焦點還留在面板裡
    await click(button('別的面板'), { focus: false });
    await esc();
    expect(onEsc).not.toHaveBeenCalled();
    expect(leaked).toBe(1);
});

it('在別的面板上滾過滾輪（焦點還留在面板裡）：不處理', async () => {
    await render();
    await click(button('確認買進'));
    await act(async () => { button('別的面板').dispatchEvent(new Event('wheel', { bubbles: true })); });
    await esc();
    expect(onEsc).not.toHaveBeenCalled();
    expect(leaked).toBe(1);
});

it('焦點在別的面板：不處理', async () => {
    await render();
    await click(button('確認買進'));
    await click(button('別的面板'));
    await esc();
    expect(onEsc).not.toHaveBeenCalled();
    expect(leaked).toBe(1);
});

it('點過外面之後用 Tab 把焦點移回面板：處理', async () => {
    await render();
    await click(button('別的面板'));
    await act(async () => button('確認買進').focus());
    await esc();
    expect(onEsc).toHaveBeenCalledOnce();
    expect(leaked).toBe(0);
});

it('沒有啟用時不處理：Esc 和平常一樣', async () => {
    await render(false);
    await click(button('確認買進'));
    await esc();
    expect(onEsc).not.toHaveBeenCalled();
    expect(leaked).toBe(1);
});

it('這下 Esc 已被最上層的視窗用掉（defaultPrevented）：不再處理，一下只收一層', async () => {
    await render();
    await click(button('確認買進'));
    const top = (e: KeyboardEvent) => e.preventDefault();
    window.addEventListener('keydown', top, true);
    await esc();
    window.removeEventListener('keydown', top, true);
    expect(onEsc).not.toHaveBeenCalled();
});

it('按住 Esc 的連發不重複處理，也不傳到 window', async () => {
    await render();
    await click(button('確認買進'));
    await esc({ repeat: true });
    expect(onEsc).not.toHaveBeenCalled();
    expect(leaked).toBe(0);
});
