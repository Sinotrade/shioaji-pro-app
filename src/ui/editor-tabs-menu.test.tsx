// @vitest-environment happy-dom
// src/ui 的 EditorTabs 與 Menu：用真的 Base UI 在 happy-dom 裡驗鍵盤、焦點、Esc 與無障礙屬性
// （外觀、觸控命中、捲動與 Enter／Space 換頁在開發頁 /design.html 用真的瀏覽器看：
//   分頁是原生 <button>，Enter 換頁靠瀏覽器把按鍵轉成點擊，happy-dom 不會這樣做）

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog, ContextMenu, EditorTabs, Menu, Tooltip } from './index';
import { escStackDepth } from '../hooks/use-esc-close';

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

async function render(node: React.ReactNode) {
    root = createRoot(host);
    await act(async () => root!.render(node));
}

// Base UI 有些事等下一次繪製才做（開啟後移焦點等）
const flush = () => act(async () => {
    await new Promise((r) => setTimeout(r, 30));
});

const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
    act(async () => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
    });

const click = (el: Element) => act(async () => (el as HTMLElement).click());

const tabs = () => [...document.querySelectorAll('[role="tab"]')] as HTMLElement[];
const tab = (name: string) => tabs().find((t) => t.textContent?.startsWith(name))!;

type Id = 'a' | 'b' | 'c';
const TITLES: Record<Id, string> = { a: '2330 法說會摘要', b: 'TXF 夜盤策略', c: '半導體族群掃描' };

// 頁面的寫法：關掉選中的分頁時換到右邊那一頁（沒有就左邊）
function Harness({ ask = false, onCloseSpy }: { ask?: boolean; onCloseSpy?: (v: Id) => void }) {
    const [open, setOpen] = useState<Id[]>(['a', 'b', 'c']);
    const [active, setActive] = useState<Id | null>('a');
    return (
        <EditorTabs<Id>
            label='對話'
            value={active}
            onChange={setActive}
            onClose={(v) => {
                onCloseSpy?.(v);
                if (ask) return;
                const i = open.indexOf(v);
                const next = open.filter((x) => x !== v);
                setOpen(next);
                if (active === v) setActive(next[i] ?? next[i - 1] ?? null);
            }}
            add={{ label: '新對話', onAdd: () => undefined }}
            items={open.map((v) => ({
                value: v,
                label: TITLES[v],
                status: v === 'b' ? { label: '執行中', indicator: <span>…</span> } : undefined,
            }))}
        >
            {active ? `內容 ${active}` : '沒有對話'}
        </EditorTabs>
    );
}

describe('EditorTabs', () => {
    it('分頁列、分頁、內容的角色與關聯；狀態寫進分頁的文字', async () => {
        await render(<Harness />);
        const list = document.querySelector('[role="tablist"]')!;
        expect(list.getAttribute('aria-label')).toBe('對話');
        expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
        const panel = document.querySelector('[role="tabpanel"]')!;
        expect(panel.textContent).toBe('內容 a');
        expect(tab(TITLES.a).getAttribute('aria-controls')).toBe(panel.id);
        expect(panel.getAttribute('aria-labelledby')).toBe(tab(TITLES.a).id);
        expect(tab(TITLES.b).textContent).toContain('執行中');
        expect(tab(TITLES.a).getAttribute('aria-keyshortcuts')).toBe('Delete');
        // 關閉鈕有名稱、不在 Tab 鍵的順序裡
        const close = document.querySelector('[aria-label="關閉「TXF 夜盤策略」"]')!;
        expect(close.getAttribute('tabindex')).toBe('-1');
    });

    it('點分頁換頁；方向鍵只移動焦點，不換頁', async () => {
        await render(<Harness />);
        await click(tab(TITLES.b));
        expect(document.querySelector('[role="tabpanel"]')!.textContent).toBe('內容 b');
        tab(TITLES.b).focus();
        await key(tab(TITLES.b), 'ArrowRight');
        expect(document.activeElement).toBe(tab(TITLES.c));
        expect(document.querySelector('[role="tabpanel"]')!.textContent).toBe('內容 b');
        await click(tab(TITLES.c));
        const panel = document.querySelector('[role="tabpanel"]')!;
        expect(panel.textContent).toBe('內容 c');
        // 換頁後內容和新的分頁互相指得到
        expect(tab(TITLES.c).getAttribute('aria-controls')).toBe(panel.id);
        expect(panel.getAttribute('aria-labelledby')).toBe(tab(TITLES.c).id);
    });

    it('中鍵點分頁關閉', async () => {
        const spy = vi.fn();
        await render(<Harness onCloseSpy={spy} />);
        await act(async () => {
            tab(TITLES.b).dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
        });
        expect(spy).toHaveBeenCalledWith('b');
        expect(tabs()).toHaveLength(2);
    });

    it('焦點在分頁上按 Delete 關閉，焦點移到新的選中分頁', async () => {
        await render(<Harness />);
        tab(TITLES.a).focus();
        await key(tab(TITLES.a), 'Delete');
        await flush();
        expect(tabs().map((t) => t.textContent)).toEqual([`${TITLES.b}（執行中）`, TITLES.c]);
        expect(document.activeElement).toBe(tab(TITLES.b));
        expect(tab(TITLES.b).getAttribute('aria-selected')).toBe('true');
    });

    it('關沒選中的分頁時，焦點移到原位置的分頁，選中的分頁不變', async () => {
        await render(<Harness />);
        tab(TITLES.b).focus();
        await key(tab(TITLES.b), 'Delete');
        await flush();
        expect(document.activeElement).toBe(tab(TITLES.c));
        expect(tab(TITLES.a).getAttribute('aria-selected')).toBe('true');
        await key(tab(TITLES.c), 'Backspace');
        await flush();
        expect(document.activeElement).toBe(tab(TITLES.a));
        expect(tabs()).toHaveLength(1);
    });

    it('按關閉鈕關閉；最後一頁關掉後焦點移到新增鈕，內容照樣畫', async () => {
        await render(<Harness />);
        for (const name of [TITLES.a, TITLES.b, TITLES.c]) {
            await click(document.querySelector(`[aria-label="關閉「${name}」"]`)!);
            await flush();
        }
        expect(tabs()).toEqual([]);
        expect(document.activeElement?.getAttribute('aria-label')).toBe('新對話');
        expect(host.textContent).toContain('沒有對話');
    });

    it('頁面沒有馬上關（例：先問要不要關）時，不搶焦點', async () => {
        const spy = vi.fn();
        await render(<Harness ask onCloseSpy={spy} />);
        tab(TITLES.b).focus();
        await key(tab(TITLES.b), 'Delete');
        await flush();
        expect(spy).toHaveBeenCalledWith('b');
        expect(tabs()).toHaveLength(3);
        expect(document.activeElement).toBe(tab(TITLES.b));
    });

    it('有修飾鍵的 Delete、Backspace 不關閉', async () => {
        const spy = vi.fn();
        await render(<Harness onCloseSpy={spy} />);
        await key(tab(TITLES.a), 'Delete', { metaKey: true });
        await key(tab(TITLES.a), 'Backspace', { shiftKey: true });
        expect(spy).not.toHaveBeenCalled();
    });
});

type Perm = 'manual' | 'auto' | 'yolo';

function PermMenu({ onChange, disabled }: { onChange: (v: string) => void; disabled?: boolean }) {
    const [mode, setMode] = useState<Perm>('manual');
    return (
        <Menu
            label='權限模式'
            trigger={mode}
            triggerLabel={`權限：${mode}`}
            triggerClassName=''
            side='top'
            disabled={disabled}
            groups={[
                {
                    label: '權限模式（下一個回合生效）',
                    value: mode,
                    onChange: (v) => {
                        onChange(v);
                        setMode(v as Perm);
                    },
                    radios: [
                        { value: 'manual', label: 'Manual', description: '編輯檔案、執行指令前先問你' },
                        { value: 'auto', label: 'Auto', description: 'Agent 自己核准例行動作，有風險的才問你' },
                        { value: 'yolo', label: 'Yolo', description: '尚未開放', disabled: true },
                    ],
                },
                { items: [{ key: 'help', label: '說明', onSelect: () => onChange('help') }] },
            ]}
            footer='改了下一個回合生效'
        />
    );
}

const menu = () => document.querySelector('[role="menu"]');
const trigger = () => document.querySelector('[aria-label^="權限："]') as HTMLElement;
const radio = (name: string) =>
    [...document.querySelectorAll('[role="menuitemradio"]')].find((r) => r.textContent?.startsWith(name)) as HTMLElement;

describe('Menu', () => {
    it('打開後是有名稱的 menu；互斥選項是 menuitemradio，選中的寫 aria-checked', async () => {
        await render(<PermMenu onChange={() => undefined} />);
        expect(trigger().getAttribute('aria-haspopup')).toBe('menu');
        await click(trigger());
        await flush();
        expect(menu()!.getAttribute('aria-label')).toBe('權限模式');
        expect(radio('Manual').getAttribute('aria-checked')).toBe('true');
        expect(radio('Auto').getAttribute('aria-checked')).toBe('false');
        expect(radio('Yolo').getAttribute('aria-disabled')).toBe('true');
        const group = radio('Manual').closest('[role="group"]')!;
        const labelId = group.getAttribute('aria-labelledby')!;
        expect(document.getElementById(labelId)!.textContent).toBe('權限模式（下一個回合生效）');
        expect(menu()!.textContent).toContain('改了下一個回合生效');
        // 名稱只有 label，說明另外用 aria-describedby 接上
        const auto = radio('Auto');
        expect(document.getElementById(auto.getAttribute('aria-labelledby')!)!.textContent).toBe('Auto');
        expect(document.getElementById(auto.getAttribute('aria-describedby')!)!.textContent).toBe('Agent 自己核准例行動作，有風險的才問你');
    });

    it('開著時被停用就關閉，之後再啟用也不會自己打開', async () => {
        const { rerender } = await (async () => {
            await render(<PermMenu onChange={() => undefined} />);
            return { rerender: (n: React.ReactNode) => act(async () => root!.render(n)) };
        })();
        await click(trigger());
        await flush();
        expect(menu()).not.toBeNull();
        await rerender(<PermMenu onChange={() => undefined} disabled />);
        await flush();
        expect(menu()).toBeNull();
        await rerender(<PermMenu onChange={() => undefined} />);
        await flush();
        expect(menu()).toBeNull();
    });

    it('選了一項就關閉、焦點回到按鈕；停用的選項選不到', async () => {
        const spy = vi.fn();
        await render(<PermMenu onChange={spy} />);
        await click(trigger());
        await flush();
        await click(radio('Yolo'));
        expect(spy).not.toHaveBeenCalled();
        await click(radio('Auto'));
        await flush();
        expect(spy).toHaveBeenCalledWith('auto');
        expect(menu()).toBeNull();
        expect(trigger().getAttribute('aria-label')).toBe('權限：auto');
        expect(document.activeElement).toBe(trigger());
    });

    it('Esc 只關選單，那一下標成已用掉（不算進雙擊 Esc 全部刪單）', async () => {
        await render(<PermMenu onChange={() => undefined} />);
        await click(trigger());
        await flush();
        expect(menu()).not.toBeNull();
        // use-hotkeys 用 defaultPrevented 判斷這一下 Esc 有沒有被介面用掉；useEscClose 在 window 的 capture 階段標記，
        // 比這裡晚註冊的 capture listener 讀得到結果
        let prevented: boolean | null = null;
        const spy = (e: KeyboardEvent) => {
            if (e.key === 'Escape') prevented = e.defaultPrevented;
        };
        window.addEventListener('keydown', spy, true);
        await key(document.activeElement ?? document.body, 'Escape');
        await flush();
        window.removeEventListener('keydown', spy, true);
        expect(prevented).toBe(true);
        expect(menu()).toBeNull();
    });

    it('選單開著時的字元鍵不傳到全域快捷鍵（B／S 不會換下單方向）', async () => {
        await render(<PermMenu onChange={() => undefined} />);
        await click(trigger());
        await flush();
        const seen: string[] = [];
        const spy = (e: KeyboardEvent) => seen.push(e.key);
        window.addEventListener('keydown', spy);
        await key(radio('Manual'), 'b');
        await key(radio('Manual'), 's');
        // 對照：不在選單裡的按鍵照常傳到 window
        await key(document.body, 'b');
        window.removeEventListener('keydown', spy);
        expect(seen).toEqual(['b']);
        expect(menu()).not.toBeNull();
    });
});

describe('自選清單使用的共用控制項', () => {
    it('Menu 勾選狀態可讀，點選一次只切換一次', async () => {
        const change = vi.fn();
        await render(<Menu label="分區" trigger="更多" triggerClassName="" groups={[{
            items: [{ key: 'group', label: '依類別分區', checked: true, onSelect: change }],
        }]} />);
        await click(host.querySelector('button')!);
        await flush();
        const item = document.querySelector('[role=menuitemcheckbox]')!;
        expect(item.getAttribute('aria-checked')).toBe('true');
        await click(item);
        expect(change).toHaveBeenCalledTimes(1);
    });

    it('Shift+F10 和右鍵開啟同一份選單，Esc 關閉不執行動作', async () => {
        const select = vi.fn();
        await render(<ContextMenu label="商品操作" groups={[{
            items: [{ key: 'copy', label: '複製代碼', onSelect: select }],
        }]}><div tabIndex={0}>2330</div></ContextMenu>);
        const row = host.firstElementChild as HTMLElement;
        row.focus();
        await key(row, 'F10', { shiftKey: true });
        await flush();
        expect(document.querySelector('[role=menu]')?.getAttribute('aria-label')).toBe('商品操作');
        const keys: string[] = [];
        const listen = (e: KeyboardEvent) => keys.push(e.key);
        window.addEventListener('keydown', listen);
        try {
            await key(document.querySelector('[role=menuitem]')!, 'b');
            await key(document.querySelector('[role=menuitem]')!, 's');
            expect(keys).toEqual([]);
        } finally {
            window.removeEventListener('keydown', listen);
        }
        await key(document.activeElement!, 'Escape');
        await flush();
        expect(document.querySelector('[role=menu]')).toBeNull();
        expect(select).not.toHaveBeenCalled();
        await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })); });
        await flush();
        await click(document.querySelector('[role=menuitem]')!);
        expect(select).toHaveBeenCalledTimes(1);
    });

    it('提示框沿用原來的按鈕，聚焦時顯示，Esc 關閉', async () => {
        await render(<Tooltip label="加入商品"><button>＋</button></Tooltip>);
        const trigger = host.querySelector('button')!;
        // happy-dom 沒有鍵盤輸入模式，補上鍵盤 Tab 進入時的 :focus-visible。
        const matches = trigger.matches.bind(trigger);
        vi.spyOn(trigger, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector));
        await key(document.body, 'Tab');
        await act(async () => trigger.focus());
        await flush();
        expect(trigger.getAttribute('aria-describedby')).toBe(document.querySelector('[role=tooltip]')?.id);
        expect(document.querySelector('[role=tooltip]')?.textContent).toBe('加入商品');
        // 提示框不是使用者打開的一層：這一下 Esc 要照樣傳到 window、不被 preventDefault，
        // 雙擊 Esc 全部刪單與解除閃電才不會被滑鼠剛好停著的提示框吃掉（UX-KEY-1）
        const seen: boolean[] = [];
        const listen = (e: KeyboardEvent) => { if (e.key === 'Escape') seen.push(e.defaultPrevented); };
        window.addEventListener('keydown', listen);
        try {
            await key(trigger, 'Escape');
        } finally {
            window.removeEventListener('keydown', listen);
        }
        await flush();
        expect(seen).toEqual([false]);
        expect(escStackDepth()).toBe(0);
        expect(document.querySelector('[role=tooltip]')).toBeNull();
        expect(document.activeElement).toBe(trigger);
    });

    it('刪除確認收起的動畫期間再點一次，不會再確認一次', async () => {
        const confirm = vi.fn();
        const dialog = (open: boolean) => <ConfirmDialog title="刪除清單" open={open} confirm="確認刪除" onConfirm={confirm} onClose={() => undefined}>無法復原</ConfirmDialog>;
        const original = Element.prototype.getAnimations;
        Element.prototype.getAnimations = () => [{ finished: new Promise(() => undefined), playState: 'running', pending: true } as unknown as Animation];
        try {
            await render(dialog(true));
            await flush();
            const button = [...document.querySelectorAll('button')].find(b => b.textContent === '確認刪除')!;
            await act(async () => button.click());
            await act(async () => root!.render(dialog(false)));
            expect(button.isConnected).toBe(true);
            await act(async () => button.click());
            expect(confirm).toHaveBeenCalledOnce();
        } finally { Element.prototype.getAnimations = original; }
    });

    it('刪除確認預設聚焦取消，Esc 不會確認', async () => {
        const confirm = vi.fn(), cancel = vi.fn();
        await render(<ConfirmDialog title="刪除清單" open confirm="確認刪除" onConfirm={confirm} onClose={cancel}>無法復原</ConfirmDialog>);
        await flush();
        expect(document.activeElement?.textContent).toBe('取消');
        await key(document.activeElement!, 'Escape');
        expect(cancel).toHaveBeenCalledOnce();
        expect(confirm).not.toHaveBeenCalled();
    });
});
