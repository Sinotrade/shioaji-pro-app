// @vitest-environment happy-dom
// 面板裡常駐狀態的 Esc（下單面板亮起的確認鈕、當日走勢的顯示設定與時段選單）：只在這下 Esc 是給這個面板時處理並 preventDefault。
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

// 兩個面板各有一個常駐狀態（例：下單面板的確認鈕、當日走勢的顯示設定）
function TwoPanels({ onTicket, onChart }: { onTicket: () => void; onChart: () => void }) {
    const ticket = useRef<HTMLDivElement>(null);
    const chart = useRef<HTMLDivElement>(null);
    usePanelEsc(ticket, true, onTicket);
    usePanelEsc(chart, true, onChart);
    return (
        <>
            <div ref={ticket}><button>確認買進</button></div>
            <div ref={chart}><button>顯示設定</button></div>
        </>
    );
}

// 同一個面板同時有兩個常駐狀態（例：當日走勢的時段選單與顯示設定都開著）
function TwoInOnePanel({ onFirst, onSecond }: { onFirst: () => void; onSecond: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    usePanelEsc(ref, true, onFirst);
    usePanelEsc(ref, true, onSecond);
    return <div ref={ref}><button>顯示設定</button></div>;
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

it('兩個面板各有常駐狀態：一下 Esc 只給最後一次操作的那個面板', async () => {
    const onTicket = vi.fn<() => void>();
    const onChart = vi.fn<() => void>();
    await act(async () => root.render(<TwoPanels onTicket={onTicket} onChart={onChart} />));
    await click(button('確認買進'));
    await click(button('顯示設定'));
    await esc();
    expect(onTicket).not.toHaveBeenCalled();
    expect(onChart).toHaveBeenCalledOnce();
    await click(button('確認買進'));
    await esc();
    expect(onTicket).toHaveBeenCalledOnce();
    expect(onChart).toHaveBeenCalledOnce();
    expect(leaked).toBe(0);
});

it('同一個面板同時有兩個常駐狀態：一下 Esc 只處理一個', async () => {
    const onFirst = vi.fn<() => void>();
    const onSecond = vi.fn<() => void>();
    await act(async () => root.render(<TwoInOnePanel onFirst={onFirst} onSecond={onSecond} />));
    await click(button('顯示設定'));
    await esc();
    expect(onFirst.mock.calls.length + onSecond.mock.calls.length).toBe(1);
    expect(leaked).toBe(0);
});
