// @vitest-environment happy-dom
// EditorTabs 的就地改名、右鍵選單、closeOnDelete（單獨使用，以及放在 TabGroupSplitLayout 裡）：真的 Base UI 與 dnd-kit。
// 輸入法、實際的滑鼠拖曳與捲動在開發頁 /design.html 用真的瀏覽器看

import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { escStackDepth } from '../hooks/use-esc-close';
import { EditorTabs, TabGroupPanel, TabGroupSplitLayout } from './index';
import type { EditorTabsProps } from './types';

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.appendChild(host);
});

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

type Id = 'a' | 'b' | 'c';
const TITLES: Record<Id, string> = { a: '2330 法說會摘要', b: 'TXF 夜盤策略', c: '半導體族群掃描' };

const onRename = vi.fn();
const onClose = vi.fn();
const onChange = vi.fn();
const onDropTab = vi.fn();
const onPreviewDragActiveTab = vi.fn();
let setIds: (ids: Id[]) => void;
let setTitles: (t: Record<Id, string>) => void;

function Harness({ split, ...rest }: Partial<EditorTabsProps<Id>> & { split?: boolean }) {
    const [ids, setI] = useState<Id[]>(['a', 'b', 'c']);
    const [titles, setT] = useState(TITLES);
    const [active, setActive] = useState<Id>('a');
    setIds = setI;
    setTitles = setT;
    const strip = (
        <EditorTabs<Id>
            label='對話'
            groupId={split ? 'g' : undefined}
            value={active}
            onChange={(v) => {
                onChange(v);
                setActive(v);
            }}
            onClose={onClose}
            onRename={(v, label) => {
                onRename(v, label);
                setT((p) => ({ ...p, [v]: label ?? TITLES[v] }));
            }}
            onTabContextMenu={(v, { rename }) => [{ items: [
                { key: 'rename', label: '改名', onSelect: rename },
                { key: 'pin', label: `釘選 ${v}`, onSelect: () => undefined },
            ] }]}
            items={ids.map((v) => ({ value: v, label: titles[v] }))}
            {...rest}
        />
    );
    if (!split) return strip;
    return (
        <TabGroupSplitLayout<string, Id>
            layout={{ type: 'leaf', groupId: 'g' }}
            groups={[{ id: 'g', activeTabId: active, tabOrder: ids }]}
            focusedGroupId='g'
            onFocusGroup={() => undefined}
            onSplitRatioChange={() => undefined}
            onDropTab={onDropTab}
            onReorderTabs={onDropTab}
            onPreviewDragActiveTab={onPreviewDragActiveTab}
            renderGroup={(g) => <TabGroupPanel groupId={g} strip={strip} />}
        />
    );
}

async function render(node: React.ReactNode) {
    for (const fn of [onRename, onClose, onChange, onDropTab, onPreviewDragActiveTab]) fn.mockClear();
    root = createRoot(host);
    await act(async () => root!.render(node));
}
const flush = () => act(async () => {
    await new Promise((r) => setTimeout(r, 30));
});
async function key(el: Element, k: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true, ...init });
    await act(async () => {
        el.dispatchEvent(event);
    });
    return event;
}
const mouse = (el: Element, type: string, init: MouseEventInit = {}) => act(async () => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
});
const pointer = (el: EventTarget, type: string, x: number) => act(async () => {
    el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: x, button: 0, buttons: 1, pointerId: 1, isPrimary: true }));
});
const tab = (v: Id) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === TITLES[v]) as HTMLElement;
const field = () => document.querySelector<HTMLInputElement>('input[aria-label^="改名"]');
const menu = () => document.querySelector('[role="menu"]');
const item = (name: string) => [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === name)!;
const type = (text: string) => act(async () => {
    const el = field()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
});
const openRename = async (v: Id) => {
    await mouse(tab(v), 'dblclick');
    expect(field()).not.toBeNull();
};

for (const split of [false, true]) {
    describe(`就地改名（${split ? '在 TabGroupSplitLayout 裡' : '單獨的分頁列'}）`, () => {
        it('雙擊開始、全選、焦點在輸入框；Enter 送出去掉空白的標題，焦點回到分頁', async () => {
            await render(<StrictMode><Harness split={split} /></StrictMode>);
            await openRename('b');
            expect(field()!.getAttribute('aria-label')).toBe('改名「TXF 夜盤策略」');
            expect(document.activeElement).toBe(field());
            expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, TITLES.b.length]);
            // 分頁還在，名稱不變；關閉鈕先收起
            expect(tab('b').getAttribute('role')).toBe('tab');
            expect(document.querySelector('[aria-label="關閉「TXF 夜盤策略」"]')).toBeNull();
            await type('  夜盤  ');
            await key(field()!, 'Enter');
            expect(onRename.mock.calls).toEqual([['b', '夜盤']]);
            expect(field()).toBeNull();
            expect(document.activeElement?.textContent).toBe('夜盤');
            expect(escStackDepth()).toBe(0);
        });

        it('Esc 取消、那一下標成已用掉；之後沒有登記的 Esc', async () => {
            await render(<Harness split={split} />);
            await openRename('a');
            await type('別的');
            const event = await key(field()!, 'Escape');
            await flush();
            expect(event.defaultPrevented).toBe(true);
            expect(field()).toBeNull();
            expect(onRename).not.toHaveBeenCalled();
            expect(document.activeElement).toBe(tab('a'));
            expect(escStackDepth()).toBe(0);
        });

        it('輸入框裡的按鍵不傳到分頁列與全域快捷鍵', async () => {
            await render(<Harness split={split} />);
            await openRename('a');
            const seen: string[] = [];
            const spy = (e: KeyboardEvent) => seen.push(e.key);
            window.addEventListener('keydown', spy);
            for (const k of [' ', 'b', 's', 'Delete', 'Backspace', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'ContextMenu']) await key(field()!, k);
            await key(field()!, 'F10', { shiftKey: true });
            await key(field()!, 'k', { metaKey: true });
            window.removeEventListener('keydown', spy);
            await flush();
            expect(seen).toEqual([]);
            expect(document.activeElement).toBe(field());
            expect(menu()).toBeNull();
            expect(onClose).not.toHaveBeenCalled();
            expect(onChange).not.toHaveBeenCalled();
        });

        it('輸入框裡的指標操作不換頁、不關閉、不拖曳、不開分頁選單', async () => {
            await render(<Harness split={split} />);
            await openRename('b');
            for (const t of ['click', 'dblclick', 'contextmenu']) await mouse(field()!, t);
            await mouse(field()!, 'auxclick', { button: 1 });
            await pointer(field()!, 'pointerdown', 10);
            for (const x of [40, 80, 120]) await pointer(document, 'pointermove', x);
            await flush();
            await pointer(document, 'pointerup', 120);
            await flush();
            expect(menu()).toBeNull();
            expect(onClose).not.toHaveBeenCalled();
            expect(onChange).not.toHaveBeenCalled();
            expect(onPreviewDragActiveTab).not.toHaveBeenCalled();
            expect(onDropTab).not.toHaveBeenCalled();
            expect(field()).not.toBeNull();
        });
    });
}

describe('就地改名的送出規則', () => {
    it('失焦送出，不搶焦點', async () => {
        await render(<><Harness /><textarea /></>);
        await openRename('a');
        await type('新標題');
        await act(async () => document.querySelector('textarea')!.focus());
        await flush();
        expect(onRename.mock.calls).toEqual([['a', '新標題']]);
        expect(document.activeElement).toBe(document.querySelector('textarea'));
    });

    it('沒改（或只多了空白）不送；清空送 null', async () => {
        await render(<Harness />);
        await openRename('a');
        await type(`  ${TITLES.a} `);
        await key(field()!, 'Enter');
        expect(onRename).not.toHaveBeenCalled();
        await openRename('a');
        await type('   ');
        await key(field()!, 'Enter');
        expect(onRename.mock.calls).toEqual([['a', null]]);
    });

    it('輸入法組字中的 Enter、Esc 不送出也不取消（含 WebKit 只有 keyCode 229、compositionend 先到）', async () => {
        await render(<Harness />);
        await openRename('a');
        await type('ㄊㄞˊ');
        await act(async () => field()!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
        await key(field()!, 'Enter', { isComposing: true });
        await key(field()!, 'Escape', { isComposing: true });
        expect(field()).not.toBeNull();
        await act(async () => {
            field()!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
            field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }));
            field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
        });
        expect(field()).not.toBeNull();
        expect(onRename).not.toHaveBeenCalled();
        await flush();
        await type('台積電');
        await key(field()!, 'Enter');
        expect(onRename.mock.calls).toEqual([['a', '台積電']]);
    });

    it('改名中標題變了不蓋掉輸入的字；分頁被拿掉或整條卸載時送出一次', async () => {
        await render(<Harness />);
        await openRename('b');
        await type('我的標題');
        await act(async () => setTitles({ ...TITLES, b: '自動標題' }));
        expect(field()!.value).toBe('我的標題');
        await act(async () => setIds(['a', 'c']));
        expect(onRename.mock.calls).toEqual([['b', '我的標題']]);
        await openRename('a');
        await type('另一個');
        await act(async () => root!.unmount());
        expect(onRename.mock.calls).toEqual([['b', '我的標題'], ['a', '另一個']]);
        expect(escStackDepth()).toBe(0);
    });

    it('沒給 onRename 時雙擊沒有反應；連點關閉鈕不是改名', async () => {
        await render(<Harness onRename={undefined} />);
        await mouse(tab('a'), 'dblclick');
        expect(field()).toBeNull();
        await act(async () => root!.render(<Harness />));
        await mouse(document.querySelector('[aria-label="關閉「TXF 夜盤策略」"]')!, 'dblclick');
        expect(field()).toBeNull();
    });
});

describe('分頁的右鍵選單', () => {
    it('右鍵開那個分頁的選單，不換頁；Esc 只關選單', async () => {
        await render(<Harness />);
        expect(tab('b').getAttribute('aria-haspopup')).toBe('menu');
        await mouse(tab('b'), 'contextmenu', { button: 2 });
        await flush();
        expect(menu()!.getAttribute('aria-label')).toBe(TITLES.b);
        expect(item('釘選 b')).toBeDefined();
        expect(onChange).not.toHaveBeenCalled();
        const event = await key(document.activeElement!, 'Escape');
        await flush();
        expect(event.defaultPrevented).toBe(true);
        expect(menu()).toBeNull();
        expect(escStackDepth()).toBe(0);
    });

    it.each([['F10', { shiftKey: true }], ['ContextMenu', {}]])('焦點在分頁上按 %s 開選單，Esc 後焦點回到分頁', async (k, init) => {
        await render(<Harness split />);
        await act(async () => tab('b').focus());
        await key(tab('b'), k, init);
        await flush();
        expect(menu()!.getAttribute('aria-label')).toBe(TITLES.b);
        // 選單裡的方向鍵不移動分頁列的焦點
        await key(document.activeElement!, 'ArrowDown');
        expect(menu()!.contains(document.activeElement)).toBe(true);
        await key(document.activeElement!, 'Escape');
        await flush();
        expect(document.activeElement).toBe(tab('b'));
    });

    it('選「改名」：選單關閉後焦點在輸入框，不會馬上結束改名', async () => {
        await render(<Harness split />);
        await act(async () => tab('c').focus());
        await key(tab('c'), 'F10', { shiftKey: true });
        await flush();
        await act(async () => (item('改名') as HTMLElement).click());
        await flush();
        expect(menu()).toBeNull();
        expect(document.activeElement).toBe(field());
        await type('掃描');
        await key(field()!, 'Enter');
        expect(onRename.mock.calls).toEqual([['c', '掃描']]);
    });

    it('回傳空的就不開；沒給時分頁列的結構和原本一樣', async () => {
        await render(<Harness onTabContextMenu={() => []} />);
        await mouse(tab('a'), 'contextmenu', { button: 2 });
        await flush();
        expect(menu()).toBeNull();
        expect(escStackDepth()).toBe(0);
        await act(async () => root!.render(<Harness onTabContextMenu={undefined} />));
        expect(tab('a').hasAttribute('aria-haspopup')).toBe(false);
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
        await act(async () => tab('a').dispatchEvent(event));
        expect(event.defaultPrevented).toBe(false);
    });

    it('按下還沒開始拖就開了選單（觸控長按）：之後的移動不變成拖曳', async () => {
        await render(<Harness split />);
        await pointer(tab('b'), 'pointerdown', 10);
        await mouse(tab('b'), 'contextmenu', { button: 0 });
        await flush();
        expect(menu()).not.toBeNull();
        for (const x of [40, 80, 120]) await pointer(document, 'pointermove', x);
        await flush();
        expect(onPreviewDragActiveTab).not.toHaveBeenCalled();
        expect(menu()).not.toBeNull();
    });
});

describe('closeOnDelete', () => {
    const close = (v: Id) => document.querySelector(`[aria-label="關閉「${TITLES[v]}」"]`) as HTMLElement;

    it('預設 Delete、Backspace 會關閉', async () => {
        await render(<Harness />);
        await key(tab('a'), 'Delete');
        await key(tab('b'), 'Backspace');
        expect(onClose.mock.calls).toEqual([['a'], ['b']]);
        expect(tab('a').getAttribute('aria-keyshortcuts')).toBe('Delete');
        expect(close('a').title).toBe('關閉（Delete）');
        expect(close('a').tabIndex).toBe(-1);
    });

    it('false：按鍵不關、不標快捷鍵；關閉鈕與中鍵照樣關，選中分頁的關閉鈕可以用 Tab 鍵走到', async () => {
        await render(<Harness closeOnDelete={false} />);
        await key(tab('a'), 'Delete');
        await key(tab('a'), 'Backspace');
        expect(onClose).not.toHaveBeenCalled();
        expect(tab('a').hasAttribute('aria-keyshortcuts')).toBe(false);
        expect(close('a').title).toBe('關閉');
        expect([close('a').tabIndex, close('b').tabIndex]).toEqual([0, -1]);
        await act(async () => close('b').click());
        await mouse(tab('c'), 'auxclick', { button: 1 });
        expect(onClose.mock.calls).toEqual([['b'], ['c']]);
    });
});
