// @vitest-environment happy-dom
// src/ui/tab-group 的 TabGroupSplitLayout、TabGroupPanel、RetainedPaneHost 與可拖的 EditorTabs：
// 用真的元件（dnd-kit、Base UI）在 happy-dom 裡驗分隔線的鍵盤與拖拉、Esc、分頁拖曳（排序、搬到別格、拖到邊緣分割）、
// 拖空一格後收起與焦點、重的內容不重掛、無障礙屬性。happy-dom 沒有版面，元件量到的位置由下面的 rectOf 給
// （外觀、觸控與真的指標在開發頁 /design.html 用真的瀏覽器看）

import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildSplitNode,
    collapseGroupLayout,
    EditorTabs,
    isFocusKeepingPress,
    keepFocusPressProps,
    moveGroupLeafBeside,
    replaceLeaf,
    RetainedPaneHost,
    TabGroupPanel,
    TabGroupSplitLayout,
    updateSplitRatio,
    type TabGroup,
    type TabGroupLayoutNode,
    type TabSplitDirection,
} from '../index';
import { escStackDepth, pushEscHandler } from '../../hooks/use-esc-close';
import { activeDragKeyboardGuardCount } from './drag-keyboard-guard';
import { TICKET_ACTION_EVENT, useHotkeys } from '../../hooks/use-hotkeys';
import { resetEscCancelArm } from '../../lib/esc-cancel-arm';
import { cancelAllOrders, notify } from '../../lib/trade';

// 雙擊 Esc 全部刪單的整合測試：接上真的 useHotkeys，設定開啟，刪單與通知換成假的
vi.mock('../../lib/trade', () => ({ cancelAllOrders: vi.fn(async () => {}), notify: vi.fn() }));
vi.mock('../../lib/risk', () => ({ getRiskSettings: () => ({ escCancelAll: true }) }));

let root: Root | null = null;
let host: HTMLElement;

// ---------- 假的版面：每一格的位置由測試指定，分頁列 32px、每個分頁 100px 寬 ----------

const STRIP = 32;
let panelRects: Record<string, { left: number; top: number; width: number; height: number }> = {};
const rect = (left: number, top: number, width: number, height: number) => new DOMRect(left, top, width, height);

function rectOf(el: Element): DOMRect {
    const panelId = el.getAttribute('data-tab-group-panel-id');
    if (panelId && panelRects[panelId]) {
        const p = panelRects[panelId];
        return rect(p.left, p.top, p.width, p.height);
    }
    const bodyId = el.getAttribute('data-tab-group-body-id');
    if (bodyId && panelRects[bodyId]) {
        const p = panelRects[bodyId];
        return rect(p.left, p.top + STRIP, p.width, p.height - STRIP);
    }
    const stripId = el.getAttribute('data-tab-group-strip-id');
    if (stripId && panelRects[stripId]) {
        const p = panelRects[stripId];
        return rect(p.left, p.top, p.width, STRIP);
    }
    const ownPanel = el.closest('[data-tab-group-panel-id]');
    const p = ownPanel ? panelRects[ownPanel.getAttribute('data-tab-group-panel-id')!] : undefined;
    if (p && el.hasAttribute('data-tab-strip-scroller')) return rect(p.left, p.top, p.width, STRIP);
    // 分頁的外框（dnd-kit 的 sortable）：分頁列裡的第幾個
    if (p && el.parentElement?.hasAttribute('data-tab-strip-scroller')) {
        const index = [...el.parentElement.children].indexOf(el);
        return rect(p.left + index * 100, p.top, 100, STRIP);
    }
    if (el.getAttribute('role') === 'separator') return rect(500, 0, 1, 600);
    return rect(0, 0, 1000, 600);
}

const SIDE_BY_SIDE = {
    a: { left: 0, top: 0, width: 500, height: 600 },
    b: { left: 501, top: 0, width: 499, height: 600 },
};

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return rectOf(this);
    });
    panelRects = { ...SIDE_BY_SIDE };
    host = document.createElement('div');
    document.body.appendChild(host);
});

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

async function render(node: React.ReactNode) {
    root = createRoot(host);
    await act(async () => root!.render(node));
}

const flush = (ms = 20) => act(async () => {
    await new Promise((r) => setTimeout(r, ms));
});

async function key(el: Element, k: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true, ...init });
    await act(async () => {
        el.dispatchEvent(event);
    });
    return event;
}

const pointer = (target: EventTarget, type: string, x: number, y: number, init: PointerEventInit = {}) =>
    act(async () => {
        target.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, isPrimary: true, ...init }),
        );
    });

// ---------- 頁面的寫法（受控）：拖到邊緣開新的一格、拖空的一格收起，焦點給放下的那一格 ----------

type Gid = string;
type Tid = 'x' | 'y' | 'z' | 'w';
const TITLES: Record<Tid, string> = { x: '2330 法說會摘要', y: 'TXF 夜盤策略', z: '半導體族群掃描', w: '美股盤前' };

interface State {
    layout: TabGroupLayoutNode<Gid>;
    groups: Record<Gid, { tabs: Tid[]; active: Tid | null }>;
    focused: Gid;
}

const mounts: Record<string, number> = {};
// 重的內容：掛上一次記一次（分割、收起、搬到別格時不應該再掛）
function Heavy({ id }: { id: Tid }) {
    useEffect(() => {
        mounts[id] = (mounts[id] ?? 0) + 1;
    }, [id]);
    return (
        <div data-heavy={id}>
            {TITLES[id]}
            {/* 內容裡「按了不搶焦點」的控制項 */}
            <button type='button' data-keep-in-host={id} {...keepFocusPressProps}>
                引用
            </button>
        </div>
    );
}

const spies = {
    onSplitRatioChange: vi.fn(),
    onDropTab: vi.fn(),
    onReorderTabs: vi.fn(),
    onPreviewDragActiveTab: vi.fn(),
    onClose: vi.fn(),
    onShown: vi.fn(),
};

let current: State;
// 測試直接改頁面狀態（例：拖曳中外部關掉分頁）
let setHarness: (update: (prev: State) => State) => void = () => {};
let newGroupSeq = 0;

function Harness({ initial, noPreview = false }: { initial: State; noPreview?: boolean }) {
    const [s, setS] = useState(initial);
    current = s;
    setHarness = setS;
    const groups: TabGroup<Gid, Tid>[] = Object.entries(s.groups).map(([id, g]) => ({ id, activeTabId: g.active, tabOrder: g.tabs }));
    const ownerOf = (tab: Tid) => Object.keys(s.groups).find((g) => s.groups[g]!.tabs.includes(tab));

    const dropTab = (tab: Tid, target: { groupId: Gid; index?: number; splitDirection?: TabSplitDirection }) => {
        spies.onDropTab(tab, target);
        setS((prev) => {
            const from = Object.keys(prev.groups).find((g) => prev.groups[g]!.tabs.includes(tab))!;
            const groupsNext = { ...prev.groups, [from]: { tabs: prev.groups[from]!.tabs.filter((t) => t !== tab), active: prev.groups[from]!.active } };
            let layout = prev.layout;
            let to = target.groupId;
            if (target.splitDirection) {
                to = `n${++newGroupSeq}`;
                const dir = target.splitDirection === 'left' || target.splitDirection === 'right' ? 'horizontal' : 'vertical';
                const pos = target.splitDirection === 'left' || target.splitDirection === 'up' ? 'first' : 'second';
                layout = replaceLeaf(layout, target.groupId, buildSplitNode(target.groupId, to, dir, pos));
                groupsNext[to] = { tabs: [tab], active: tab };
            } else {
                const tabs = [...groupsNext[to]!.tabs];
                tabs.splice(target.index ?? tabs.length, 0, tab);
                groupsNext[to] = { tabs, active: tab };
            }
            const src = groupsNext[from]!;
            if (src.active === tab) src.active = src.tabs[0] ?? null;
            let focused = to;
            if (src.tabs.length === 0) {
                const collapsed = collapseGroupLayout(layout, focused, from);
                layout = collapsed.layout ?? layout;
                focused = collapsed.activeGroupId;
                delete groupsNext[from];
            }
            return { layout, groups: groupsNext, focused };
        });
    };

    return (
        <div style={{ position: 'relative' }}>
            <TabGroupSplitLayout<Gid, Tid>
                layout={s.layout}
                groups={groups}
                focusedGroupId={s.focused}
                onFocusGroup={(focused) => setS((p) => ({ ...p, focused }))}
                onSplitRatioChange={(path, ratio) => {
                    spies.onSplitRatioChange(path, ratio);
                    setS((p) => ({ ...p, layout: updateSplitRatio(p.layout, path ? path.split('.') : [], ratio) }));
                }}
                onDropTab={dropTab}
                onReorderTabs={(groupId, order) => {
                    spies.onReorderTabs(groupId, order);
                    setS((p) => ({ ...p, groups: { ...p.groups, [groupId]: { ...p.groups[groupId]!, tabs: order } } }));
                }}
                onPreviewDragActiveTab={noPreview ? undefined : (args) => {
                    spies.onPreviewDragActiveTab(args);
                    setS((p) => ({ ...p, focused: args.activeGroupId, groups: { ...p.groups, [args.groupId]: { ...p.groups[args.groupId]!, active: args.tabId } } }));
                }}
                renderGroup={(groupId) => (
                    <TabGroupPanel
                        groupId={groupId}
                        strip={
                            <EditorTabs<Tid>
                                groupId={groupId}
                                label='對話'
                                value={s.groups[groupId]?.active ?? null}
                                onChange={(v) => setS((p) => ({ ...p, groups: { ...p.groups, [groupId]: { ...p.groups[groupId]!, active: v } } }))}
                                onClose={(v) => {
                                    spies.onClose(v);
                                    setS((p) => {
                                        const g = p.groups[groupId]!;
                                        const tabs = g.tabs.filter((t) => t !== v);
                                        return { ...p, groups: { ...p.groups, [groupId]: { tabs, active: g.active === v ? (tabs[0] ?? null) : g.active } } };
                                    });
                                }}
                                items={(s.groups[groupId]?.tabs ?? []).map((t) => ({ value: t, label: TITLES[t] }))}
                            />
                        }
                    >
                        {/* 格子裡「按了不搶焦點」的控制項（例：關閉分割） */}
                        <button type='button' data-close-pane={groupId} {...keepFocusPressProps}>
                            關閉分割
                        </button>
                    </TabGroupPanel>
                )}
            />
            {(['x', 'y', 'z', 'w'] as Tid[]).map((t) => {
                const g = ownerOf(t);
                if (!g) return null;
                return (
                    <RetainedPaneHost<Gid>
                        key={t}
                        groupId={g}
                        isVisible={s.groups[g]!.active === t}
                        onFocusOwningGroup={(focused) => setS((p) => ({ ...p, focused }))}
                        // 每次 render 都是新的函式（頁面常這樣寫）
                        onShown={(el) => spies.onShown(t, el.querySelector('[data-heavy]') !== null, el.style.width)}
                    >
                        <Heavy id={t} />
                    </RetainedPaneHost>
                );
            })}
        </div>
    );
}

const twoGroups = (): State => ({
    layout: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'a' }, second: { type: 'leaf', groupId: 'b' } },
    groups: { a: { tabs: ['x', 'y'], active: 'x' }, b: { tabs: ['z'], active: 'z' } },
    focused: 'a',
});

beforeEach(() => {
    for (const k of Object.keys(mounts)) delete mounts[k];
    for (const fn of Object.values(spies)) fn.mockClear();
    newGroupSeq = 0;
});

const separator = () => document.querySelector('[role="separator"]') as HTMLElement;
const tabFrame = (tab: Tid) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === TITLES[tab])!.parentElement as HTMLElement;
const panelOf = (groupId: string) => document.querySelector(`[data-tab-group-panel-id="${groupId}"]`) as HTMLElement;

// 拿起分頁：按下、移超過 12px 兩次（啟動），再移到目標
async function dragTab(tab: Tid, to: { x: number; y: number }) {
    const frame = tabFrame(tab);
    const r = rectOf(frame);
    const start = { x: r.left + 50, y: r.top + 16 };
    await pointer(frame, 'pointerdown', start.x, start.y);
    await pointer(document, 'pointermove', start.x + 20, start.y + 20);
    await pointer(document, 'pointermove', start.x + 30, start.y + 30);
    await flush();
    await pointer(document, 'pointermove', to.x, to.y);
    await pointer(document, 'pointermove', to.x + 1, to.y);
    await flush();
}
const drop = async (at: { x: number; y: number }) => {
    await pointer(document, 'pointerup', at.x + 1, at.y);
    await flush(80);
};

describe('分隔線', () => {
    it('ARIA：separator、方向與分割相反、名稱、數值', async () => {
        await render(<Harness initial={twoGroups()} />);
        const sep = separator();
        expect(sep.getAttribute('aria-orientation')).toBe('vertical');
        expect(sep.getAttribute('aria-label')).toBe('調整分割大小');
        expect(sep.tabIndex).toBe(0);
        expect(sep.getAttribute('aria-valuemin')).toBe('15');
        expect(sep.getAttribute('aria-valuemax')).toBe('85');
        expect(sep.getAttribute('aria-valuenow')).toBe('50');
        expect(sep.getAttribute('aria-valuetext')).toBe('50%');
    });

    it('鍵盤：方向鍵 2%、Shift 10%、Home／End，每按一次回報一次，並擋下按鍵', async () => {
        await render(<Harness initial={twoGroups()} />);
        const right = await key(separator(), 'ArrowRight');
        expect(right.defaultPrevented).toBe(true);
        expect(spies.onSplitRatioChange).toHaveBeenLastCalledWith('', expect.closeTo(0.52, 5));
        await key(separator(), 'ArrowLeft', { shiftKey: true });
        expect(spies.onSplitRatioChange).toHaveBeenLastCalledWith('', expect.closeTo(0.42, 5));
        await key(separator(), 'Home');
        expect(spies.onSplitRatioChange).toHaveBeenLastCalledWith('', 0.15);
        await key(separator(), 'End');
        expect(spies.onSplitRatioChange).toHaveBeenLastCalledWith('', 0.85);
        expect(separator().getAttribute('aria-valuenow')).toBe('85');
        // 再按 End 不超出、不回報
        spies.onSplitRatioChange.mockClear();
        await key(separator(), 'End');
        await key(separator(), 'ArrowRight');
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
        // 修飾鍵留給快捷鍵
        const withMeta = await key(separator(), 'ArrowLeft', { metaKey: true });
        expect(withMeta.defaultPrevented).toBe(false);
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
    });

    it('上下分割用上下鍵', async () => {
        const initial = twoGroups();
        initial.layout = { ...initial.layout, direction: 'vertical' } as TabGroupLayoutNode<Gid>;
        await render(<Harness initial={initial} />);
        expect(separator().getAttribute('aria-orientation')).toBe('horizontal');
        await key(separator(), 'ArrowRight');
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
        await key(separator(), 'ArrowDown');
        expect(spies.onSplitRatioChange).toHaveBeenLastCalledWith('', expect.closeTo(0.52, 5));
    });

    it('拖拉中只改 DOM，放開才回報一次；超過範圍夾在 0.85', async () => {
        await render(<Harness initial={twoGroups()} />);
        const sep = separator();
        const first = sep.previousElementSibling as HTMLElement;
        await pointer(sep, 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 600, 300);
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
        expect(first.style.flex).toMatch(/^0\.6/);
        expect(sep.getAttribute('aria-valuenow')).toBe('60');
        expect(sep.hasAttribute('data-dragging')).toBe(true);
        await pointer(window, 'pointermove', 990, 300);
        await pointer(window, 'pointerup', 990, 300);
        expect(spies.onSplitRatioChange).toHaveBeenCalledTimes(1);
        expect(spies.onSplitRatioChange).toHaveBeenLastCalledWith('', 0.85);
        expect(sep.hasAttribute('data-dragging')).toBe(false);
    });

    it('拖拉中按 Esc：取消、兩格還原、不回報，並 preventDefault（不算雙擊 Esc 全部刪單的第一下）', async () => {
        await render(<Harness initial={twoGroups()} />);
        const sep = separator();
        const first = sep.previousElementSibling as HTMLElement;
        const before = first.style.flex;
        await pointer(sep, 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 700, 300);
        expect(first.style.flex).not.toBe(before);
        const esc = await key(document.body, 'Escape');
        expect(esc.defaultPrevented).toBe(true);
        expect(first.style.flex).toBe(before);
        expect(sep.getAttribute('aria-valuenow')).toBe('50');
        expect(sep.hasAttribute('data-dragging')).toBe(false);
        await pointer(window, 'pointerup', 700, 300);
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
        // 沒在拖拉時 Esc 不擋（交給其他功能）
        const idle = await key(document.body, 'Escape');
        expect(idle.defaultPrevented).toBe(false);
    });

    it('巢狀分割：nodePath 指到內層', async () => {
        const initial = twoGroups();
        initial.layout = {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'a' },
            second: { type: 'split', direction: 'vertical', first: { type: 'leaf', groupId: 'b' }, second: { type: 'leaf', groupId: 'c' } },
        };
        initial.groups.c = { tabs: ['w'], active: 'w' };
        await render(<Harness initial={initial} />);
        const seps = [...document.querySelectorAll('[role="separator"]')] as HTMLElement[];
        expect(seps.map((s) => s.getAttribute('aria-orientation'))).toEqual(['vertical', 'horizontal']);
        await key(seps[1]!, 'ArrowDown');
        expect(spies.onSplitRatioChange).toHaveBeenLastCalledWith('second', expect.closeTo(0.52, 5));
    });
});

describe('焦點 group 與外觀', () => {
    it('按下另一格換焦點；有分割時不是焦點的格子標 data-unfocused-split-group', async () => {
        await render(<Harness initial={twoGroups()} />);
        expect(panelOf('a').hasAttribute('data-unfocused-split-group')).toBe(false);
        expect(panelOf('b').hasAttribute('data-unfocused-split-group')).toBe(true);
        expect(panelOf('a').hasAttribute('data-split-group')).toBe(true);
        await pointer(panelOf('b'), 'pointerdown', 700, 300);
        expect(current.focused).toBe('b');
        expect(panelOf('a').hasAttribute('data-unfocused-split-group')).toBe(true);
    });

    it('只有一格時不標分割的外觀；EditorTabs 標 data-tab-group-strip-id、沒有內容區', async () => {
        await render(
            <Harness initial={{ layout: { type: 'leaf', groupId: 'a' }, groups: { a: { tabs: ['x'], active: 'x' } }, focused: 'a' }} />,
        );
        expect(panelOf('a').hasAttribute('data-split-group')).toBe(false);
        expect(panelOf('a').hasAttribute('data-unfocused-split-group')).toBe(false);
        expect(document.querySelector('[data-tab-group-strip-id="a"]')).not.toBeNull();
        expect(panelOf('a').querySelector('[role="tabpanel"]')).toBeNull();
    });

    it('疊上的內容：看得見時是 tabpanel，名稱是選中的分頁；看不見的 inert、aria-hidden；按下時換焦點', async () => {
        await render(<Harness initial={twoGroups()} />);
        const hosts = [...document.querySelectorAll('[data-retained-pane-host]')] as HTMLElement[];
        const [x, y, z] = hosts;
        expect(x!.getAttribute('role')).toBe('tabpanel');
        const selected = [...document.querySelectorAll('[data-tab-group-strip-id="a"] [role="tab"]')].find((t) => t.getAttribute('aria-selected') === 'true')!;
        expect(x!.getAttribute('aria-labelledby')).toBe(selected.id);
        expect(y!.hasAttribute('inert')).toBe(true);
        expect(y!.getAttribute('aria-hidden')).toBe('true');
        expect(y!.getAttribute('role')).toBeNull();
        await pointer(z!, 'pointerdown', 700, 300);
        expect(current.focused).toBe('b');
    });
});

describe('分頁拖曳', () => {
    it('同一格重排：插入線、放開後 onReorderTabs，不搬格子', async () => {
        await render(<Harness initial={twoGroups()} />);
        // y 在第二個（100–200），拖到 x 的左半邊
        await dragTab('y', { x: 20, y: 16 });
        const indicator = document.querySelector('[data-tab-group-strip-id="a"] [data-side]');
        expect(indicator?.getAttribute('data-side')).toBe('left');
        expect(document.querySelector('[data-tab-drag-preview]')?.textContent).toBe(TITLES.y);
        await drop({ x: 20, y: 16 });
        expect(spies.onReorderTabs).toHaveBeenCalledWith('a', ['y', 'x']);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(document.querySelector('[data-side]')).toBeNull();
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
    });

    it('拖到別格的分頁列：插在那個位置，焦點給放下的那一格', async () => {
        await render(<Harness initial={twoGroups()} />);
        // z（b 的第一個，501–601）的右半邊
        await dragTab('x', { x: 580, y: 16 });
        await drop({ x: 580, y: 16 });
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b', index: 1 });
        expect(current.groups.b!.tabs).toEqual(['z', 'x']);
        expect(current.focused).toBe('b');
    });

    it('拖到別格 body 中央：放到那一格最後；拖曳中先預覽那一格', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 750, y: 300 });
        expect(spies.onPreviewDragActiveTab).toHaveBeenCalledWith({ groupId: 'b', tabId: 'z', activeGroupId: 'b' });
        // body 中央不畫分割色塊
        expect(document.querySelector('[data-tab-drop-zone]')).toBeNull();
        await drop({ x: 750, y: 300 });
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b' });
    });

    it('拖到邊緣：畫半格的分割色塊「新分割」，放開開新的一格', async () => {
        await render(<Harness initial={twoGroups()} />);
        // b 的右邊 20%
        await dragTab('x', { x: 980, y: 300 });
        const overlay = document.querySelector('[data-tab-drop-zone]') as HTMLElement;
        expect(overlay.getAttribute('data-tab-drop-zone')).toBe('right');
        expect(overlay.textContent).toBe('新分割');
        expect(overlay.style.width).toBe(`${499 / 2}px`);
        await drop({ x: 980, y: 300 });
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b', splitDirection: 'right' });
        expect(document.querySelector('[data-tab-drop-zone]')).toBeNull();
        expect(current.layout).toEqual({
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'a' },
            second: { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'b' }, second: { type: 'leaf', groupId: 'n1' }, ratio: 0.5 },
        });
    });

    it('拖到 body 下緣分割；分頁列那一條留給排序，不分割', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 750, y: 16 });
        expect(document.querySelector('[data-tab-drop-zone]')).toBeNull();
        await pointer(document, 'pointermove', 750, 590);
        await flush();
        expect(document.querySelector('[data-tab-drop-zone]')?.getAttribute('data-tab-drop-zone')).toBe('down');
        await drop({ x: 750, y: 590 });
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b', splitDirection: 'down' });
    });

    it('無效的分割不畫色塊：同一格只剩一個分頁拖到自己的邊緣', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('z', { x: 980, y: 300 });
        expect(document.querySelector('[data-tab-drop-zone]')).toBeNull();
        await drop({ x: 980, y: 300 });
        expect(spies.onDropTab).not.toHaveBeenCalled();
    });

    it('拖空的那一格收起，焦點給放下的那一格；重的內容不重掛', async () => {
        await render(<Harness initial={twoGroups()} />);
        expect(mounts).toEqual({ x: 1, y: 1, z: 1 });
        await dragTab('z', { x: 20, y: 16 });
        await drop({ x: 20, y: 16 });
        expect(current.layout).toEqual({ type: 'leaf', groupId: 'a' });
        expect(current.focused).toBe('a');
        expect(panelOf('b')).toBeNull();
        expect(document.querySelectorAll('[role="separator"]')).toHaveLength(0);
        // z 搬到 a、b 收起：內容沒有重新掛上
        expect(mounts).toEqual({ x: 1, y: 1, z: 1 });
        const zHost = document.querySelector('[data-heavy="z"]')!.parentElement!;
        expect(zHost.getAttribute('role')).toBe('tabpanel');
    });

    it('拖到邊緣分割後重的內容也不重掛', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 20, y: 300 });
        await drop({ x: 20, y: 300 });
        expect(spies.onDropTab).toHaveBeenCalledWith('y', { groupId: 'a', splitDirection: 'left' });
        expect(mounts).toEqual({ x: 1, y: 1, z: 1 });
        expect(document.querySelectorAll('[role="separator"]')).toHaveLength(2);
    });

    it('拖曳中按 Esc：取消、還原拖曳前的選中與焦點、不放下，並 preventDefault', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 750, y: 300 });
        expect(current.focused).toBe('b');
        const esc = await key(document.body, 'Escape');
        await flush(80);
        expect(esc.defaultPrevented).toBe(true);
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        expect(current.focused).toBe('a');
        expect(current.groups.a!.active).toBe('x');
        expect(current.groups.b!.active).toBe('z');
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(spies.onReorderTabs).not.toHaveBeenCalled();
    });

    it('移動不到 12px 不算拖曳（點分頁照樣換頁）', async () => {
        await render(<Harness initial={twoGroups()} />);
        const frame = tabFrame('y');
        await pointer(frame, 'pointerdown', 150, 16);
        await pointer(document, 'pointermove', 155, 18);
        await pointer(document, 'pointermove', 158, 20);
        await flush();
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        await pointer(document, 'pointerup', 158, 20);
    });

    it('分頁不加 dnd-kit 的角色與多餘的 Tab 停點', async () => {
        await render(<Harness initial={twoGroups()} />);
        const frame = tabFrame('x');
        expect(frame.getAttribute('role')).toBeNull();
        expect(frame.hasAttribute('tabindex')).toBe(false);
        expect(frame.hasAttribute('aria-roledescription')).toBe(false);
    });
});

describe('EditorTabs 沒有 groupId 時照舊', () => {
    it('不在分割版面裡：不能拖、照樣畫內容區', async () => {
        await render(
            <EditorTabs<Tid> label='對話' value='x' onChange={() => {}} items={[{ value: 'x', label: TITLES.x }]}>
                <div data-content=''>內容</div>
            </EditorTabs>,
        );
        expect(document.querySelector('[data-tab-group-strip-id]')).toBeNull();
        expect(document.querySelector('[data-tab-strip-scroller]')).toBeNull();
        expect(document.querySelector('[role="tabpanel"] [data-content]')).not.toBeNull();
    });
});

describe('和雙擊 Esc 全部刪單一起（接上 useHotkeys）', () => {
    function WithHotkeys() {
        useHotkeys({ onOpenPalette: () => {}, onAfterCancelAll: () => {} });
        return <Harness initial={twoGroups()} />;
    }
    const escTwice = async () => {
        await key(document.body, 'Escape');
        await flush(0);
        await key(document.body, 'Escape');
        await flush(0);
    };

    beforeEach(() => {
        resetEscCancelArm();
        vi.mocked(cancelAllOrders).mockClear();
        vi.mocked(notify).mockClear();
    });

    it('對照：沒有拖曳時 0.6 秒內按兩下 Esc 會全部刪單', async () => {
        await render(<WithHotkeys />);
        await escTwice();
        expect(cancelAllOrders).toHaveBeenCalledTimes(1);
    });

    it('分隔線拖拉中按 Esc（取消），0.6 秒內再按一次：不會全部刪單，第二下只算新的第一下', async () => {
        await render(<WithHotkeys />);
        const sep = separator();
        await pointer(sep, 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 650, 300);
        await escTwice();
        expect(cancelAllOrders).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledTimes(1);
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
        await pointer(window, 'pointerup', 650, 300);
    });

    it('分隔線拖拉中的 Esc 不往下傳（焦點所在元件收不到這一下）', async () => {
        await render(<WithHotkeys />);
        const listener = vi.fn();
        document.body.addEventListener('keydown', listener);
        await pointer(separator(), 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 650, 300);
        const esc = await key(document.body, 'Escape');
        expect(esc.defaultPrevented).toBe(true);
        expect(listener).not.toHaveBeenCalled();
        document.body.removeEventListener('keydown', listener);
    });

    it('分頁拖曳中按 Esc（取消），0.6 秒內再按一次：不會全部刪單', async () => {
        await render(<WithHotkeys />);
        await dragTab('x', { x: 750, y: 300 });
        await escTwice();
        await flush(80);
        expect(cancelAllOrders).not.toHaveBeenCalled();
        expect(notify).toHaveBeenCalledTimes(1);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        await pointer(document, 'pointerup', 750, 300);
    });
});

describe('EditorTabs 只有分頁列時的無障礙參照', () => {
    it('沒有內容區時，分頁的 aria-controls 不指到不存在的元素', async () => {
        await render(<Harness initial={twoGroups()} />);
        for (const t of document.querySelectorAll('[role="tab"]')) {
            const id = t.getAttribute('aria-controls');
            if (id) expect(document.getElementById(id)).not.toBeNull();
        }
    });
});

// ---------- 第三輪審查（Codex）的回歸測試 ----------

describe('拖曳中的鍵盤隔離（接上 useHotkeys 的 B／S 下單方向）', () => {
    function WithHotkeys() {
        useHotkeys({ onOpenPalette: () => {}, onAfterCancelAll: () => {} });
        return <Harness initial={twoGroups()} />;
    }
    let actions: string[] = [];
    const onTicketAction = (e: Event) => actions.push((e as CustomEvent<{ action: string }>).detail.action);
    beforeEach(() => {
        actions = [];
        resetEscCancelArm();
        window.addEventListener(TICKET_ACTION_EVENT, onTicketAction);
    });
    afterEach(() => window.removeEventListener(TICKET_ACTION_EVENT, onTicketAction));

    it('對照：沒有拖曳時 B／S 會改下單方向', async () => {
        await render(<WithHotkeys />);
        await key(document.body, 'b');
        await key(document.body, 's');
        expect(actions).toEqual(['Buy', 'Sell']);
    });

    it('拖分隔線時按 B／S 不改下單方向，放開後照常', async () => {
        await render(<WithHotkeys />);
        await pointer(separator(), 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 600, 300);
        await key(document.body, 'b');
        await key(document.body, 's');
        expect(actions).toEqual([]);
        await pointer(window, 'pointerup', 600, 300);
        await flush(0);
        await key(document.body, 'b');
        expect(actions).toEqual(['Buy']);
    });

    it('拖分頁時按 B／S 不改下單方向，放開後照常', async () => {
        await render(<WithHotkeys />);
        await dragTab('x', { x: 750, y: 300 });
        await key(document.body, 'b');
        await key(document.body, 's');
        expect(actions).toEqual([]);
        await drop({ x: 750, y: 300 });
        await key(document.body, 's');
        expect(actions).toEqual(['Sell']);
    });

    it('拖分頁時 Esc 取消，之後的 B 照常', async () => {
        await render(<WithHotkeys />);
        await dragTab('x', { x: 750, y: 300 });
        await key(document.body, 'Escape');
        await flush(0);
        await key(document.body, 'b');
        expect(actions).toEqual(['Buy']);
        await pointer(document, 'pointerup', 750, 300);
    });
});

describe('拖曳中的 Esc 優先取消拖曳', () => {
    it('焦點元件先 stopPropagation：分頁拖曳照樣取消，之後放開不放下', async () => {
        await render(<Harness initial={twoGroups()} />);
        const field = document.createElement('div');
        field.tabIndex = 0;
        const fieldListener = vi.fn((e: KeyboardEvent) => e.stopPropagation());
        field.addEventListener('keydown', fieldListener);
        document.body.appendChild(field);
        await dragTab('x', { x: 750, y: 300 });
        const esc = await key(field, 'Escape');
        expect(esc.defaultPrevented).toBe(true);
        // 這一下 Esc 只取消拖曳，不傳到焦點元件
        expect(fieldListener).not.toHaveBeenCalled();
        await flush(80);
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(current.groups.a!.tabs).toEqual(['x', 'y']);
    });

    it('已開著的對話框（Esc stack）：拖分頁時第一下 Esc 只取消拖曳，第二下才關對話框', async () => {
        await render(<Harness initial={twoGroups()} />);
        const closeDialog = vi.fn();
        const pop = pushEscHandler(closeDialog);
        await dragTab('x', { x: 750, y: 300 });
        await key(document.body, 'Escape');
        await flush(80);
        expect(closeDialog).not.toHaveBeenCalled();
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        await key(document.body, 'Escape');
        expect(closeDialog).toHaveBeenCalledTimes(1);
        pop();
    });

    it('已開著的對話框（Esc stack）：拖分隔線時第一下 Esc 只取消拖拉，第二下才關對話框', async () => {
        await render(<Harness initial={twoGroups()} />);
        const closeDialog = vi.fn();
        const pop = pushEscHandler(closeDialog);
        const sep = separator();
        await pointer(sep, 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 650, 300);
        await key(document.body, 'Escape');
        expect(closeDialog).not.toHaveBeenCalled();
        expect(sep.hasAttribute('data-dragging')).toBe(false);
        await pointer(window, 'pointerup', 650, 300);
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
        await flush(0);
        await key(document.body, 'Escape');
        expect(closeDialog).toHaveBeenCalledTimes(1);
        pop();
    });
});

describe('拖曳中關分頁', () => {
    it('拖曳中 Delete 不關分頁', async () => {
        await render(<Harness initial={twoGroups()} />);
        const tab = tabFrame('x').querySelector('[role="tab"]') as HTMLElement;
        tab.focus();
        await dragTab('x', { x: 750, y: 300 });
        await key(tab, 'Delete');
        await key(tab, 'Backspace');
        expect(spies.onClose).not.toHaveBeenCalled();
        await key(document.body, 'Escape');
        await flush(80);
        expect(current.groups.a).toEqual({ tabs: ['x', 'y'], active: 'x' });
        await pointer(document, 'pointerup', 750, 300);
        // 對照：沒有拖曳時 Delete 關分頁
        await key(tab, 'Delete');
        expect(spies.onClose).toHaveBeenCalledWith('x');
    });

    it('拖曳中分頁被外部拿掉：Esc 不還原成已不存在的分頁', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 750, y: 300 });
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { tabs: ['y'], active: 'y' } } })));
        await key(document.body, 'Escape');
        await flush(80);
        expect(current.groups.a).toEqual({ tabs: ['y'], active: 'y' });
        await pointer(document, 'pointerup', 750, 300);
    });
});

describe('卸載時結束拖曳', () => {
    it('分頁拖到別格後卸載：之後放開、按 Esc 都不再呼叫回呼、不攔按鍵', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 750, y: 300 });
        spies.onPreviewDragActiveTab.mockClear();
        await act(async () => root!.unmount());
        root = null;
        await flush(120);
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(spies.onReorderTabs).not.toHaveBeenCalled();
        const esc = await key(document.body, 'Escape');
        expect(esc.defaultPrevented).toBe(false);
        const listener = vi.fn();
        document.body.addEventListener('keydown', listener);
        await key(document.body, 'b');
        expect(listener).toHaveBeenCalledTimes(1);
        document.body.removeEventListener('keydown', listener);
        expect(spies.onPreviewDragActiveTab).not.toHaveBeenCalled();
    });

    it('分隔線拖拉中卸載：不回報比例、不攔按鍵', async () => {
        await render(<Harness initial={twoGroups()} />);
        await pointer(separator(), 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 650, 300);
        await act(async () => root!.unmount());
        root = null;
        await pointer(window, 'pointerup', 650, 300);
        expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
        const esc = await key(document.body, 'Escape');
        expect(esc.defaultPrevented).toBe(false);
    });
});

describe('落點照放開的位置', () => {
    for (const [name, at] of [
        ['右邊', { x: 1350, y: 300 }],
        ['左邊', { x: -300, y: 300 }],
        ['上面', { x: 750, y: -300 }],
        ['下面', { x: 750, y: 900 }],
        ['剛超過 6px 容差', { x: 1008, y: 300 }],
    ] as const) {
        it(`拖出版面（${name}）放開：不搬、還原`, async () => {
            await render(<Harness initial={twoGroups()} />);
            await dragTab('x', at);
            await drop(at);
            expect(spies.onDropTab).not.toHaveBeenCalled();
            expect(spies.onReorderTabs).not.toHaveBeenCalled();
            expect(current.groups.a).toEqual({ tabs: ['x', 'y'], active: 'x' });
            expect(current.focused).toBe('a');
        });
    }

    it('6px 容差內放開照樣算那一格', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 1003, y: 300 });
        await drop({ x: 1003, y: 300 });
        expect(spies.onDropTab).toHaveBeenCalledWith('x', expect.objectContaining({ groupId: 'b' }));
    });

    it('從 body 移到分頁列只送一次移動：分割色塊跟著消失', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 520, y: 300 });
        expect(document.querySelector('[data-tab-drop-zone]')?.getAttribute('data-tab-drop-zone')).toBe('left');
        await pointer(document, 'pointermove', 580, 16);
        await flush(100);
        expect(document.querySelector('[data-tab-drop-zone]')).toBeNull();
        await pointer(document, 'pointerup', 580, 16);
        await flush(80);
        expect(spies.onDropTab).toHaveBeenCalledWith('x', expect.not.objectContaining({ splitDirection: expect.anything() }));
    });

    it('最後一次移動在右緣、放開在中央：照放開的位置放進那一格，不分割', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 980, y: 300 });
        expect(document.querySelector('[data-tab-drop-zone]')?.getAttribute('data-tab-drop-zone')).toBe('right');
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b' });
    });
});

describe('多根指標', () => {
    it('第二根指標放開、取消不結束第一根的拖曳', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 750, y: 300 });
        await pointer(document, 'pointerup', 100, 100, { pointerId: 2, isPrimary: false });
        await pointer(document, 'pointercancel', 100, 100, { pointerId: 2, isPrimary: false });
        await pointer(document, 'pointermove', 20, 300, { pointerId: 2, isPrimary: false });
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(document.querySelector('[data-tab-drag-preview]')).not.toBeNull();
        await drop({ x: 750, y: 300 });
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b' });
    });
});

describe('按下前的焦點與關閉鈕', () => {
    it('從別格拖過來再按 Esc：焦點回到按下之前的那一格', async () => {
        await render(<Harness initial={twoGroups()} />);
        expect(current.focused).toBe('a');
        await dragTab('z', { x: 250, y: 300 });
        await key(document.body, 'Escape');
        await flush(80);
        expect(current.focused).toBe('a');
        await pointer(document, 'pointerup', 250, 300);
    });

    it('從關閉鈕按下移動不會拖曳分頁；關閉鈕按了不搶焦點', async () => {
        await render(<Harness initial={twoGroups()} />);
        const close = tabFrame('x').querySelector('button[aria-label^="關閉"]') as HTMLElement;
        expect(isFocusKeepingPress(close)).toBe(true);
        await pointer(close, 'pointerdown', 80, 16);
        await pointer(document, 'pointermove', 300, 300);
        await pointer(document, 'pointermove', 750, 300);
        await flush(80);
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
        await act(async () => {
            close.dispatchEvent(down);
        });
        expect(down.defaultPrevented).toBe(true);
    });

    it('格子裡「按了不搶焦點」的控制項：按下不換焦點 group；別的地方照換', async () => {
        await render(<Harness initial={twoGroups()} />);
        const keep = document.querySelector('[data-close-pane="b"]') as HTMLElement;
        expect(keep.getAttribute('data-keeps-focus')).toBe('');
        await pointer(keep, 'pointerdown', 750, 300);
        expect(current.focused).toBe('a');
        await pointer(panelOf('b'), 'pointerdown', 750, 300);
        expect(current.focused).toBe('b');
    });
});

describe('RetainedPaneHost 的 onShown', () => {
    it('每次從看不見變成看得見只通知一次，通知時內容已掛上；父層重畫不重複', async () => {
        vi.stubGlobal('__SJ_FORCE_ANCHOR_FALLBACK__', true);
        await render(<Harness initial={twoGroups()} />);
        await flush(0);
        const shownX = () => spies.onShown.mock.calls.filter(([t]) => t === 'x');
        expect(shownX()).toEqual([['x', true, '500px']]);
        // 父層重畫（換焦點），傳新的函式：不再通知
        await pointer(panelOf('b'), 'pointerdown', 750, 300);
        await pointer(panelOf('a'), 'pointerdown', 250, 300);
        expect(shownX()).toHaveLength(1);
        // 換到 y 再換回 x：x 再通知一次
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { ...p.groups.a!, active: 'y' } } })));
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { ...p.groups.a!, active: 'x' } } })));
        expect(shownX()).toEqual([['x', true, '500px'], ['x', true, '500px']]);
    });
});

// ---------- 第四輪審查（Codex 複審）的回歸測試 ----------

const keyboardFree = async () => {
    const listener = vi.fn();
    document.body.addEventListener('keydown', listener);
    await key(document.body, 'b');
    document.body.removeEventListener('keydown', listener);
    return listener.mock.calls.length === 1 && activeDragKeyboardGuardCount() === 0 && escStackDepth() === 0;
};

describe('漏接拖曳結束時鍵盤不會卡住', () => {
    it('放開被目標元素攔下：照樣放下、解除鍵盤隔離', async () => {
        await render(<Harness initial={twoGroups()} />);
        const blocker = document.createElement('div');
        blocker.addEventListener('pointerup', (e) => e.stopPropagation());
        document.body.appendChild(blocker);
        await dragTab('x', { x: 750, y: 300 });
        expect(activeDragKeyboardGuardCount()).toBe(1);
        await pointer(blocker, 'pointerup', 751, 300);
        await flush(80);
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b' });
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        expect(await keyboardFree()).toBe(true);
    });

    it('只有 window 收到放開：照樣結束、解除鍵盤隔離', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 750, y: 300 });
        await pointer(window, 'pointerup', 751, 300);
        await flush(80);
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        expect(await keyboardFree()).toBe(true);
    });

    it('放開完全漏接、之後收到沒有按鍵的移動：取消、還原，之後點一下也不會搬頁', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 750, y: 300 });
        await pointer(document, 'pointermove', 760, 300, { buttons: 0 });
        await flush(80);
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        expect(current.focused).toBe('a');
        expect(current.groups.a).toEqual({ tabs: ['x', 'y'], active: 'x' });
        expect(await keyboardFree()).toBe(true);
        // 普通的一下點擊
        await pointer(panelOf('b'), 'pointerdown', 760, 300);
        await pointer(panelOf('b'), 'pointerup', 760, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
    });

    it('放開完全漏接、同一根指標又按下：取消，不會搬頁', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 750, y: 300 });
        await pointer(panelOf('b'), 'pointerdown', 760, 300);
        await pointer(panelOf('b'), 'pointerup', 760, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        expect(await keyboardFree()).toBe(true);
    });

    it('還沒開始拖就漏接放開：之後沒有按鍵的移動不會開始拖曳', async () => {
        await render(<Harness initial={twoGroups()} />);
        const frame = tabFrame('y');
        await pointer(frame, 'pointerdown', 150, 16);
        await pointer(document, 'pointermove', 400, 300, { buttons: 0 });
        await pointer(document, 'pointermove', 750, 300, { buttons: 0 });
        await flush(80);
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        expect(activeDragKeyboardGuardCount()).toBe(0);
    });

    it('分隔線：頁面的回呼拋錯也解除全部監聽與鍵盤隔離（之後卸載也正常）', async () => {
        await render(<Harness initial={twoGroups()} />);
        spies.onSplitRatioChange.mockImplementationOnce(() => {
            throw new Error('page bug');
        });
        const onError = (e: ErrorEvent) => e.preventDefault();
        window.addEventListener('error', onError);
        await pointer(separator(), 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 600, 300);
        try {
            await pointer(window, 'pointerup', 600, 300);
        } catch {
            // happy-dom 可能把監聽裡的例外丟出來
        }
        window.removeEventListener('error', onError);
        await flush(0);
        expect(spies.onSplitRatioChange).toHaveBeenCalledTimes(1);
        expect(separator().hasAttribute('data-dragging')).toBe(false);
        expect(await keyboardFree()).toBe(true);
        await act(async () => root!.unmount());
        root = null;
        expect(await keyboardFree()).toBe(true);
    });
});

describe('拖曳中擋下其他面板在 window capture 的快捷鍵', () => {
    // 照 K 線的委託線鎖定（candle-chart.tsx）：面板掛上後在 effect 裡註冊 window capture，Ctrl／⌘＋L 切換
    let locked = true;
    function ChartLockShortcut() {
        useEffect(() => {
            const onKey = (e: KeyboardEvent) => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
                    e.preventDefault();
                    locked = !locked;
                }
            };
            window.addEventListener('keydown', onKey, true);
            return () => window.removeEventListener('keydown', onKey, true);
        }, []);
        return null;
    }
    beforeEach(() => {
        locked = true;
    });

    it('拖分隔線、拖分頁時 Ctrl＋L、⌘＋L 不切換委託線鎖定；Enter、Tab 的預設動作也擋下；結束後照常', async () => {
        await render(
            <>
                <ChartLockShortcut />
                <Harness initial={twoGroups()} />
            </>,
        );
        await pointer(separator(), 'pointerdown', 500, 300);
        await pointer(window, 'pointermove', 600, 300);
        await key(document.body, 'l', { ctrlKey: true });
        await key(document.body, 'l', { metaKey: true });
        expect(locked).toBe(true);
        expect((await key(document.body, 'Enter')).defaultPrevented).toBe(true);
        expect((await key(document.body, 'Tab')).defaultPrevented).toBe(true);
        await pointer(window, 'pointerup', 600, 300);
        await flush(0);

        await dragTab('x', { x: 750, y: 300 });
        await key(document.body, 'l', { ctrlKey: true });
        expect(locked).toBe(true);
        expect((await key(document.body, ' ')).defaultPrevented).toBe(true);
        await drop({ x: 750, y: 300 });

        await key(document.body, 'l', { ctrlKey: true });
        expect(locked).toBe(false);
        expect((await key(document.body, 'Enter')).defaultPrevented).toBe(false);
    });
});

describe('拖曳中外部改了版面', () => {
    it('外部關掉拍下的選中分頁後再移動：預覽與 Esc 都不會選到已不存在的分頁', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 750, y: 300 });
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { tabs: ['y'], active: 'y' } } })));
        await pointer(document, 'pointermove', 250, 300);
        await pointer(document, 'pointermove', 251, 300);
        await flush();
        expect(current.groups.a).toEqual({ tabs: ['y'], active: 'y' });
        await key(document.body, 'Escape');
        await flush(80);
        expect(current.groups.a).toEqual({ tabs: ['y'], active: 'y' });
        await pointer(document, 'pointerup', 251, 300);
    });

    it('目標格在拖曳中被收起：放開不提交，分頁留在原處', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 980, y: 300 });
        await act(async () =>
            setHarness((p) => ({ ...p, layout: { type: 'leaf', groupId: 'a' }, groups: { a: p.groups.a! }, focused: 'a' })),
        );
        await drop({ x: 980, y: 300 });
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(current.groups.a!.tabs).toEqual(['x', 'y']);
    });

    it('來源分頁在拖曳中被外部關掉：放開不提交', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 750, y: 300 });
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { tabs: ['x'], active: 'x' } } })));
        await drop({ x: 750, y: 300 });
        expect(spies.onDropTab).not.toHaveBeenCalled();
    });
});

describe('落點與 Esc 的細節', () => {
    it('從 body 左緣移到分頁列後馬上放開（dnd-kit 的目標還沒跟上）：插入分頁，不分割', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 520, y: 300 });
        await act(async () => {
            document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, clientX: 520, clientY: 16, buttons: 1, pointerId: 1, isPrimary: true }));
            document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, clientX: 520, clientY: 16, buttons: 0, pointerId: 1, isPrimary: true }));
        });
        await flush(80);
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b', index: 0 });
    });

    it('只有 code 是 Escape 的按鍵也取消拖曳，之後放開不放下', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 750, y: 300 });
        const esc = await key(document.body, 'Unidentified', { code: 'Escape' });
        expect(esc.defaultPrevented).toBe(true);
        await flush(80);
        expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
    });

    it('頁面沒給 onPreviewDragActiveTab：Esc 也把焦點還原到按下之前的格子', async () => {
        await render(<Harness initial={twoGroups()} noPreview />);
        await dragTab('z', { x: 250, y: 300 });
        expect(current.focused).toBe('b');
        await key(document.body, 'Escape');
        await flush(80);
        expect(current.focused).toBe('a');
        await pointer(document, 'pointerup', 250, 300);
    });

    it('第一指按下、開始拖之前第二指按下：快照不被蓋掉，Esc 焦點回到最早的格子', async () => {
        await render(<Harness initial={twoGroups()} />);
        const frame = tabFrame('z');
        await pointer(frame, 'pointerdown', 550, 16);
        await pointer(panelOf('b'), 'pointerdown', 750, 300, { pointerId: 2, isPrimary: false });
        await pointer(document, 'pointermove', 570, 36);
        await pointer(document, 'pointermove', 580, 46);
        await flush();
        await pointer(document, 'pointermove', 250, 300);
        await flush();
        await key(document.body, 'Escape');
        await flush(80);
        expect(current.focused).toBe('a');
        await pointer(document, 'pointerup', 250, 300);
    });
});

describe('RetainedPaneHost 的細節', () => {
    it('onShown（強制量測）：之前隱藏的內容第一次顯示、隱藏期間格子變大小後再顯示，都讀到這次量到的位置', async () => {
        vi.stubGlobal('__SJ_FORCE_ANCHOR_FALLBACK__', true);
        await render(<Harness initial={twoGroups()} />);
        await flush(0);
        const shownY = () => spies.onShown.mock.calls.filter(([t]) => t === 'y');
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { ...p.groups.a!, active: 'y' } } })));
        await flush(0);
        expect(shownY()).toEqual([['y', true, '500px']]);
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { ...p.groups.a!, active: 'x' } } })));
        panelRects = { ...panelRects, a: { left: 0, top: 0, width: 380, height: 600 } };
        await act(async () => setHarness((p) => ({ ...p, groups: { ...p.groups, a: { ...p.groups.a!, active: 'y' } } })));
        await flush(0);
        expect(shownY()).toEqual([['y', true, '500px'], ['y', true, '380px']]);
    });

    it('內容裡「按了不搶焦點」的控制項：按下不換焦點格子；內容別的地方照換', async () => {
        await render(<Harness initial={twoGroups()} />);
        const keep = document.querySelector('[data-keep-in-host="z"]') as HTMLElement;
        await pointer(keep, 'pointerdown', 750, 300);
        expect(current.focused).toBe('a');
        await pointer(document.querySelector('[data-heavy="z"]')!, 'pointerdown', 750, 300);
        expect(current.focused).toBe('b');
    });
});

// ---------- 第五輪審查（Codex 第三輪）的回歸測試 ----------

// 同一個 task 裡連續派送（不讓計時器、React 在中間跑）
const dispatchNow = (...events: [EventTarget, Event][]) =>
    act(async () => {
        for (const [target, event] of events) target.dispatchEvent(event);
    });
const pe = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, isPrimary: true, ...init });
const ke = (k: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true, ...init });

describe('只有 code 是 Escape 的按鍵取消拖曳後，不會接成雙擊 Esc 全部刪單', () => {
    function WithHotkeys() {
        useHotkeys({ onOpenPalette: () => {}, onAfterCancelAll: () => {} });
        return <Harness initial={twoGroups()} />;
    }
    beforeEach(() => {
        resetEscCancelArm();
        vi.mocked(cancelAllOrders).mockClear();
        vi.mocked(notify).mockClear();
    });

    for (const k of ['Unidentified', 'Process']) {
        it(`分隔線：Esc（第一下）→ 拖拉中 key=${k}、code=Escape 取消 → 再按 Esc：不刪單`, async () => {
            await render(<WithHotkeys />);
            await key(document.body, 'Escape');
            await pointer(separator(), 'pointerdown', 500, 300);
            await pointer(window, 'pointermove', 650, 300);
            const cancel = await key(document.body, k, { code: 'Escape' });
            expect(cancel.defaultPrevented).toBe(true);
            // 實際上每一下按鍵是各自的 task
            await flush(0);
            await key(document.body, 'Escape');
            await flush(0);
            expect(cancelAllOrders).not.toHaveBeenCalled();
            expect(spies.onSplitRatioChange).not.toHaveBeenCalled();
            await pointer(window, 'pointerup', 650, 300);
        });

        it(`分頁：Esc（第一下）→ 拖曳中 key=${k}、code=Escape 取消 → 再按 Esc：不刪單`, async () => {
            await render(<WithHotkeys />);
            await key(document.body, 'Escape');
            await dragTab('x', { x: 750, y: 300 });
            await key(document.body, k, { code: 'Escape' });
            await flush(0);
            await key(document.body, 'Escape');
            await flush(80);
            expect(cancelAllOrders).not.toHaveBeenCalled();
            expect(spies.onDropTab).not.toHaveBeenCalled();
            await pointer(document, 'pointerup', 750, 300);
        });

        it(`分頁還沒拖過門檻：Esc（第一下）→ key=${k}、code=Escape 取消 → 再按 Esc：不刪單`, async () => {
            await render(<WithHotkeys />);
            await key(document.body, 'Escape');
            const frame = tabFrame('x');
            await pointer(frame, 'pointerdown', 50, 16);
            await pointer(document, 'pointermove', 54, 18);
            const cancel = await key(document.body, k, { code: 'Escape' });
            expect(cancel.defaultPrevented).toBe(true);
            // 實際上每一下按鍵是各自的 task
            await flush(0);
            await key(document.body, 'Escape');
            await flush(0);
            expect(cancelAllOrders).not.toHaveBeenCalled();
            // 已經取消：之後移超過門檻也不開始拖
            await pointer(document, 'pointermove', 300, 300);
            await pointer(document, 'pointermove', 750, 300);
            await flush(80);
            expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
            await pointer(document, 'pointerup', 750, 300);
        });
    }

    it('對照：沒有拖曳時 code-only 的 Esc 不影響雙擊 Esc 全部刪單', async () => {
        await render(<WithHotkeys />);
        await key(document.body, 'Escape');
        await key(document.body, 'Escape');
        await flush(0);
        expect(cancelAllOrders).toHaveBeenCalledTimes(1);
    });
});

describe('Esc 取消後馬上恢復按鍵', () => {
    it('同一個 task 裡 Esc 取消拖曳後接著按 B、Enter：B、Enter 照常往下傳，只擋結束拖曳的那一下 Esc', async () => {
        await render(<Harness initial={twoGroups()} />);
        const got: string[] = [];
        const listener = (e: KeyboardEvent) => got.push(e.key);
        document.body.addEventListener('keydown', listener);
        await dragTab('x', { x: 750, y: 300 });
        await dispatchNow([document.body, ke('Escape')], [document.body, ke('b')], [document.body, ke('Enter')]);
        document.body.removeEventListener('keydown', listener);
        expect(got).toEqual(['b', 'Enter']);
        await pointer(document, 'pointerup', 750, 300);
        await flush(80);
        expect(spies.onDropTab).not.toHaveBeenCalled();
    });
});

describe('開始拖曳與取消緊接發生', () => {
    for (const [name, cancel] of [
        ['沒有按鍵的移動', () => [document, pe('pointermove', 260, 300, { buttons: 0 })] as [EventTarget, Event]],
        ['Esc', () => [document.body, ke('Escape')] as [EventTarget, Event]],
        ['視窗隱藏', () => {
            vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
            return [document, new Event('visibilitychange')] as [EventTarget, Event];
        }],
        ['同一根指標又按下', () => [document, pe('pointerdown', 260, 300)] as [EventTarget, Event]],
    ] as const) {
        it(`開始拖曳的同一個 task 裡${name}：拖曳狀態收掉、焦點還原、鍵盤與 Delete 恢復`, async () => {
            await render(<Harness initial={twoGroups()} />);
            const frame = tabFrame('z');
            await pointer(frame, 'pointerdown', 550, 16);
            expect(current.focused).toBe('b');
            await dispatchNow([document, pe('pointermove', 570, 36)], [document, pe('pointermove', 580, 46)], cancel());
            await flush(80);
            vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
            expect(document.querySelector('[data-tab-drag-preview]')).toBeNull();
            expect(current.focused).toBe('a');
            expect(await keyboardFree()).toBe(true);
            const tab = tabFrame('x').querySelector('[role="tab"]') as HTMLElement;
            await key(tab, 'Delete');
            expect(spies.onClose).toHaveBeenCalledWith('x');
            expect(spies.onDropTab).not.toHaveBeenCalled();
        });
    }
});

describe('拖曳中來源分頁被外部搬到別格', () => {
    it('拖到右緣時來源分頁被搬到目標格：放開不提交', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 980, y: 300 });
        await act(async () => setHarness((p) => ({ ...p, groups: { a: { tabs: ['x'], active: 'x' }, b: { tabs: ['z', 'y'], active: 'z' } } })));
        await pointer(document, 'pointermove', 981, 300);
        await drop({ x: 981, y: 300 });
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(current.groups.b!.tabs).toEqual(['z', 'y']);
    });

    it('來源分頁被搬走後拖回原來那一格中央：不把它搬回去', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('y', { x: 750, y: 300 });
        await act(async () => setHarness((p) => ({ ...p, groups: { a: { tabs: ['x'], active: 'x' }, b: { tabs: ['z', 'y'], active: 'z' } } })));
        await pointer(document, 'pointermove', 250, 300);
        await pointer(document, 'pointermove', 251, 300);
        await flush();
        await drop({ x: 251, y: 300 });
        expect(spies.onDropTab).not.toHaveBeenCalled();
        expect(current.groups.a!.tabs).toEqual(['x']);
    });
});

describe('分頁列上快速放開照放開位置', () => {
    it('別格的分頁先停在 x 左半、同一個 task 裡移到 y 右半放開：插在 y 後面', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('z', { x: 30, y: 16 });
        await dispatchNow([document, pe('pointermove', 180, 16)], [document, pe('pointerup', 180, 16)]);
        await flush(80);
        expect(spies.onDropTab).toHaveBeenCalledWith('z', { groupId: 'a', index: 2 });
    });

    it('同一格：x 先停在自己上面、同一個 task 裡移到 y 右半放開：排到 y 後面', async () => {
        await render(<Harness initial={twoGroups()} />);
        await dragTab('x', { x: 70, y: 16 });
        await dispatchNow([document, pe('pointermove', 190, 16)], [document, pe('pointerup', 190, 16)]);
        await flush(80);
        expect(spies.onReorderTabs).toHaveBeenCalledWith('a', ['y', 'x']);
    });

    it('捲出分頁列的分頁不算：指標落在捲出去的 w 上，照看得到的 z 算', async () => {
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.hasAttribute('data-tab-strip-scroller') && this.closest('[data-tab-group-panel-id="b"]')) return rect(501, 0, 100, STRIP);
            return rectOf(this);
        });
        const initial = twoGroups();
        initial.groups.b = { tabs: ['z', 'w'], active: 'z' };
        await render(<Harness initial={initial} />);
        await dragTab('x', { x: 750, y: 300 });
        await dispatchNow([document, pe('pointermove', 690, 16)], [document, pe('pointerup', 690, 16)]);
        await flush(80);
        expect(spies.onDropTab).toHaveBeenCalledWith('x', { groupId: 'b', index: 1 });
    });
});

describe('不同指標裝置都是主要指標', () => {
    it('觸控按下後、開始拖之前滑鼠在別處按下：Esc 焦點回到觸控按下之前的格子', async () => {
        await render(<Harness initial={twoGroups()} />);
        await pointer(tabFrame('z'), 'pointerdown', 550, 16, { pointerType: 'touch' });
        await pointer(panelOf('b'), 'pointerdown', 750, 300, { pointerId: 2, pointerType: 'mouse' });
        await pointer(document, 'pointermove', 570, 36, { pointerType: 'touch' });
        await pointer(document, 'pointermove', 580, 46, { pointerType: 'touch' });
        await flush();
        await pointer(document, 'pointermove', 250, 300, { pointerType: 'touch' });
        await flush();
        await key(document.body, 'Escape');
        await flush(80);
        expect(current.focused).toBe('a');
        await pointer(document, 'pointerup', 250, 300, { pointerType: 'touch' });
        await pointer(document, 'pointerup', 750, 300, { pointerId: 2, pointerType: 'mouse' });
    });
});

describe('RetainedPaneHost：沒有有效量測時不提早通知 onShown', () => {
    function Host({ groupId, withLayout }: { groupId: Gid | undefined; withLayout: boolean }) {
        return (
            <div style={{ position: 'relative' }}>
                {withLayout && (
                    <TabGroupSplitLayout<Gid, Tid>
                        layout={{ type: 'leaf', groupId: 'a' }}
                        groups={[{ id: 'a', activeTabId: 'x', tabOrder: ['x'] }]}
                        focusedGroupId='a'
                        onFocusGroup={() => {}}
                        onSplitRatioChange={() => {}}
                        onDropTab={() => {}}
                        onReorderTabs={() => {}}
                        renderGroup={(g) => <TabGroupPanel groupId={g} strip={null} />}
                    />
                )}
                <RetainedPaneHost<Gid> groupId={groupId} isVisible onShown={(el) => spies.onShown('x', true, el.style.width)}>
                    <Heavy id='x' />
                </RetainedPaneHost>
            </div>
        );
    }

    it('還沒指定 group：不通知', async () => {
        await render(<Host groupId={undefined} withLayout />);
        await flush(0);
        expect(spies.onShown).not.toHaveBeenCalled();
    });

    it('強制量測、對應的 body 還沒掛上：不通知；body 出現、量到之後才通知一次', async () => {
        vi.stubGlobal('__SJ_FORCE_ANCHOR_FALLBACK__', true);
        panelRects = { a: { left: 0, top: 0, width: 500, height: 600 } };
        await render(<Host groupId='a' withLayout={false} />);
        await flush(0);
        expect(spies.onShown).not.toHaveBeenCalled();
        await act(async () => root!.render(<Host groupId='a' withLayout />));
        await flush(0);
        expect(spies.onShown.mock.calls).toEqual([['x', true, '500px']]);
    });
});
