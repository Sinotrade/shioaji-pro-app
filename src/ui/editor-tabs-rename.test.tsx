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
/** 和瀏覽器一樣：連點兩下，第二下的 detail 是 2。`second` 是第二下按到的東西（預設同一個） */
const doubleClick = async (first: Element, second = () => first) => {
    await mouse(first, 'mousedown', { detail: 1 });
    await mouse(first, 'click', { detail: 1 });
    await mouse(second(), 'mousedown', { detail: 2 });
    await mouse(second(), 'click', { detail: 2 });
    await mouse(second(), 'dblclick', { detail: 2 });
};
const openRename = async (v: Id) => {
    await doubleClick(tab(v));
    expect(field()).not.toBeNull();
};
const closeButton = (v: Id) => document.querySelector(`[aria-label="關閉「${TITLES[v]}」"]`) as HTMLElement;
const textarea = () => document.querySelector('textarea')!;
const openRenameFromMenu = async (v: Id) => {
    await openMenu(v);
    await act(async () => (item('改名') as HTMLElement).click());
    await flush();
    expect(field()).not.toBeNull();
};
/** 選單的收起動畫停在半路，回傳「播完」 */
function holdAnimations() {
    let done = () => undefined as void;
    const finished = new Promise<void>((resolve) => { done = resolve; });
    Element.prototype.getAnimations = () => [{ finished, pending: false, playState: 'running' } as unknown as Animation];
    return async () => {
        Element.prototype.getAnimations = () => [];
        done();
        await flush();
    };
}
const openMenu = async (v: Id) => {
    await mouse(tab(v), 'contextmenu', { button: 2 });
    await flush();
    expect(menu()!.getAttribute('aria-label')).toBe(TITLES[v]);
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
            onChange.mockClear();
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
            onChange.mockClear();
            onPreviewDragActiveTab.mockClear();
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
        await doubleClick(tab('a'));
        expect(field()).toBeNull();
        await act(async () => root!.render(<Harness />));
        await doubleClick(closeButton('b'));
        expect(field()).toBeNull();
    });

    it('連點 × 關分頁，第二下落到補位的隔壁分頁：不改名；之後正常連點可以改名', async () => {
        await render(<Harness onClose={(v) => setIds((['a', 'b', 'c'] as Id[]).filter((x) => x !== v))} />);
        await doubleClick(closeButton('b'), () => document.querySelector('[aria-label="關閉「半導體族群掃描」"]') ? tab('c') : closeButton('b'));
        expect(tab('b')).toBeUndefined();
        expect(field()).toBeNull();
        await openRename('c');
    });

    it('第一下按在別的分頁、或分頁列以外的地方（分頁這時才移到游標下）：不改名', async () => {
        await render(<><Harness /><button id='outside' /></>);
        await doubleClick(tab('a'), () => tab('b'));
        expect(field()).toBeNull();
        await doubleClick(document.querySelector('#outside')!, () => tab('b'));
        expect(field()).toBeNull();
    });

    it('改名中分頁順序變了：游標留在原位，不變成全選', async () => {
        await render(<StrictMode><Harness /></StrictMode>);
        await openRename('b');
        await type('改到一半');
        field()!.setSelectionRange(2, 2);
        await act(async () => setIds(['c', 'b', 'a']));
        expect(document.activeElement).toBe(field());
        expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([2, 2]);
        expect(onRename).not.toHaveBeenCalled();
    });

    it('改名捲在遠處的分頁，用鍵盤結束後焦點分頁看得到；失焦結束後回到選中的分頁', async () => {
        // 分頁列寬 100，每個分頁寬 100：同一時間只看得到一個
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const list = document.querySelector('[role="tablist"]')!;
            const frames = [...document.querySelectorAll('[role="tab"]')].map((t) => t.parentElement);
            const i = frames.indexOf(this);
            return i < 0 ? new DOMRect(0, 0, 100, 30) : new DOMRect(i * 100 - list.scrollLeft, 0, 100, 30);
        });
        try {
            await render(<><Harness /><textarea /></>);
            const list = document.querySelector('[role="tablist"]')!;
            await openRenameFromMenu('c');
            expect(list.scrollLeft).toBe(200);
            await key(field()!, 'Escape');
            expect(document.activeElement).toBe(tab('c'));
            expect(list.scrollLeft).toBe(200);
            await openRenameFromMenu('c');
            await act(async () => textarea().focus());
            expect(field()).toBeNull();
            expect(list.scrollLeft).toBe(0);
        } finally {
            rect.mockRestore();
        }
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

    it('選單收起之後才呼叫 rename（例：先問過伺服器）：失焦照樣送出，Esc 照樣取消', async () => {
        let later = () => undefined as void;
        await render(<><Harness onTabContextMenu={(_, { rename }) => [{ items: [{ key: 'later', label: '等一下', onSelect: () => { later = rename; } }] }]} /><textarea /></>);
        await openMenu('b');
        await act(async () => (item('等一下') as HTMLElement).click());
        await flush();
        expect(menu()).toBeNull();
        await act(async () => later());
        expect(document.activeElement).toBe(field());
        await type('延後');
        await act(async () => textarea().focus());
        expect(field()).toBeNull();
        expect(onRename.mock.calls).toEqual([['b', '延後']]);
        expect(escStackDepth()).toBe(0);
    });

    it('選「改名」後選單還在收起就右鍵別的分頁：改名結束，焦點不被搶回', async () => {
        await render(<Harness />);
        await openMenu('b');
        const finish = holdAnimations();
        await act(async () => (item('改名') as HTMLElement).click());
        await flush();
        expect(field()).not.toBeNull();
        await mouse(tab('c'), 'contextmenu', { button: 2 });
        await flush();
        await finish();
        const open = document.querySelector('[role="menu"][data-open]')!;
        expect(open.getAttribute('aria-label')).toBe(TITLES.c);
        expect(field()).toBeNull();
        expect(open.contains(document.activeElement)).toBe(true);
        expect(escStackDepth()).toBe(1);
    });

    it('選「改名」後選單還在收起，別處的選單就開了：不把焦點搶回輸入框', async () => {
        await render(<><Harness /><Harness label='另一條' /></>);
        const second = [...document.querySelectorAll('[role="tab"]')].filter((t) => t.textContent === TITLES.a)[1]!;
        await openMenu('b');
        const finish = holdAnimations();
        await act(async () => (item('改名') as HTMLElement).click());
        await flush();
        expect(field()).not.toBeNull();
        await mouse(second, 'contextmenu', { button: 2 });
        await flush();
        await finish();
        const open = document.querySelector('[role="menu"][data-open]')!;
        expect(open.getAttribute('aria-label')).toBe(TITLES.a);
        expect(open.contains(document.activeElement)).toBe(true);
        expect(field()).toBeNull();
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

describe('renaming、onRenamingChange（由頁面控制）', () => {
    const onRenamingChange = vi.fn();
    let setRenaming: (v: Id | null) => void;
    function Controlled(props: Partial<EditorTabsProps<Id>> & { split?: boolean }) {
        const [renaming, set] = useState<Id | null>(null);
        setRenaming = set;
        return <Harness renaming={renaming} onRenamingChange={(v) => { onRenamingChange(v); set(v); }} {...props} />;
    }
    beforeEach(() => onRenamingChange.mockClear());

    it.each([false, true])('頁面給分頁就開始：全選、焦點在輸入框；Enter 送出後通知 null（split=%s）', async (split) => {
        await render(<StrictMode><Controlled split={split} /></StrictMode>);
        await act(async () => setRenaming('b'));
        expect(field()!.getAttribute('aria-label')).toBe(`改名「${TITLES.b}」`);
        expect(document.activeElement).toBe(field());
        expect([field()!.selectionStart, field()!.selectionEnd]).toEqual([0, TITLES.b.length]);
        expect(onRenamingChange).not.toHaveBeenCalled();
        await type('夜盤');
        await key(field()!, 'Enter');
        expect(onRename.mock.calls).toEqual([['b', '夜盤']]);
        expect(onRenamingChange.mock.calls).toEqual([[null]]);
        expect(field()).toBeNull();
    });

    it('雙擊與選單走同一條路；頁面沒把值改過去就不開始', async () => {
        await render(<Controlled />);
        await openRename('b');
        expect(onRenamingChange.mock.calls).toEqual([['b']]);
        await key(field()!, 'Escape');
        expect(onRenamingChange.mock.calls).toEqual([['b'], [null]]);
        await openMenu('c');
        await act(async () => (item('改名') as HTMLElement).click());
        await flush();
        expect(onRenamingChange.mock.calls).toEqual([['b'], [null], ['c']]);
        expect(document.activeElement).toBe(field());
        await key(field()!, 'Escape');

        await act(async () => root!.render(<Harness renaming={null} onRenamingChange={onRenamingChange} />));
        onRenamingChange.mockClear();
        await doubleClick(tab('a'));
        expect(onRenamingChange.mock.calls).toEqual([['a']]);
        expect(field()).toBeNull();
        expect(escStackDepth()).toBe(0);
    });

    it('頁面換成別的分頁或改回 null：輸入到一半的照失焦送出，只送一次', async () => {
        await render(<Controlled />);
        await act(async () => setRenaming('a'));
        await type('甲');
        await act(async () => setRenaming('b'));
        expect(onRename.mock.calls).toEqual([['a', '甲']]);
        expect(field()!.value).toBe(TITLES.b);
        await type('乙');
        await act(async () => setRenaming(null));
        expect(onRename.mock.calls).toEqual([['a', '甲'], ['b', '乙']]);
        expect(field()).toBeNull();
        expect(onRenamingChange).not.toHaveBeenCalled();
    });

    it('改名中的分頁被拿掉、整條卸載：送出並通知 null', async () => {
        await render(<Controlled />);
        await act(async () => setRenaming('b'));
        await type('乙');
        await act(async () => setIds(['a', 'c']));
        expect(onRename.mock.calls).toEqual([['b', '乙']]);
        expect(onRenamingChange.mock.calls).toEqual([[null]]);
        await act(async () => setRenaming('a'));
        await act(async () => root!.unmount());
        expect(onRename).toHaveBeenCalledTimes(1);
        expect(onRenamingChange.mock.calls).toEqual([[null], [null]]);
    });

    it('頁面晚一點才改回 null：輸入框已經收起，不會再打開或搶焦點', async () => {
        await render(<><Harness renaming='b' onRenamingChange={onRenamingChange} /><textarea /></>);
        expect(document.activeElement).toBe(field());
        await type('乙');
        await act(async () => textarea().focus());
        await flush();
        expect(field()).toBeNull();
        expect(document.activeElement).toBe(textarea());
        expect(onRename.mock.calls).toEqual([['b', '乙']]);
        expect(onRenamingChange.mock.calls).toEqual([[null]]);
    });

    it('不給 renaming 時維持內部狀態，onRenamingChange 只是通知', async () => {
        await render(<Harness onRenamingChange={onRenamingChange} />);
        await openRename('b');
        await key(field()!, 'Enter');
        expect(field()).toBeNull();
        expect(onRenamingChange.mock.calls).toEqual([['b'], [null]]);
    });
});

describe('renameFinalFocus', () => {
    const finalFocus = vi.fn<() => HTMLElement | null>();
    beforeEach(() => finalFocus.mockReset().mockImplementation(() => textarea()));

    it.each(['Enter', 'Escape'])('%s 結束後焦點到指定的地方，只問一次', async (k) => {
        await render(<><Harness renameFinalFocus={finalFocus} /><textarea /></>);
        await openRename('b');
        expect(finalFocus).not.toHaveBeenCalled();
        await key(field()!, k);
        expect(document.activeElement).toBe(textarea());
        expect(finalFocus).toHaveBeenCalledTimes(1);
    });

    it('回傳 null 時回到分頁', async () => {
        finalFocus.mockImplementation(() => null);
        await render(<Harness renameFinalFocus={finalFocus} />);
        await openRename('b');
        await key(field()!, 'Enter');
        expect(finalFocus).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(tab('b'));
    });

    it('失焦結束、或 onRename 裡已經把焦點移走：不呼叫', async () => {
        await render(<><Harness renameFinalFocus={finalFocus} onRename={() => document.querySelector<HTMLElement>('#other')!.focus()} /><textarea /><button id='other' /></>);
        await openRename('b');
        await act(async () => textarea().focus());
        await flush();
        expect(field()).toBeNull();
        await openRename('b');
        await type('乙');
        await key(field()!, 'Enter');
        await flush();
        expect(document.activeElement?.id).toBe('other');
        expect(finalFocus).not.toHaveBeenCalled();
    });
});

describe('closeOnDelete', () => {
    const close = closeButton;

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
