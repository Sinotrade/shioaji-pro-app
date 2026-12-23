// src/ui/test-double.tsx — 測試用的 src/ui 替身：react-test-renderer 沒有瀏覽器，
// UI 套件的元件在這裡跑不起來。替身只畫最基本的按鈕，讓測試檢查頁面自己的邏輯。
// 用法：vi.mock('../ui', () => import('../ui/test-double'))

import { createElement as h, type ReactNode } from 'react';
import type {
    CollapsibleProps, ContextMenuProps, TooltipProps, ConfirmDialogProps,
    DialogProps,
    DialogTitleProps,
    EditorTabsProps,
    HoverPopoverProps,
    MenuProps,
    RadioGroupProps,
    RetainedPaneHostProps,
    SegmentedProps,
    SelectProps,
    SliderProps,
    SwitchProps,
    TabGroupPanelProps,
    TabGroupSplitLayoutProps,
    TabsProps,
} from './types';

// 分割版面樹的純函式與常數不需要瀏覽器，用真的
export { MAX_SPLIT_RATIO, MIN_SPLIT_RATIO } from './tab-group/pane-split-drag-ratio';
export { TAB_DRAG_ACTIVATION_DISTANCE_PX } from './tab-group/drag/use-tab-drag-split';
export { resolvePaneColumnEdgeZone } from './tab-group/drag/tab-drop-zone';
export { isFocusKeepingPress, keepFocusPressProps } from './tab-group/focus-keeping-press';
export {
    buildSplitNode,
    collapseGroupLayout,
    collectLayoutGroupIds,
    findClosedGroupSuccessorId,
    findLayoutSiblingOnSplitSide,
    findSiblingGroupId,
    isPaneColumnSplitDropNoOp,
    moveGroupLeafBeside,
    moveGroupLeafBesideBranch,
    removeGroupLayoutLeaf,
    replaceLeaf,
    updateSplitRatio,
} from './tab-group/tab-group-layout-tree';

export const Dialog = ({ open, onClose, title, actions, children }: DialogProps) =>
    (open ? h('div', { role: 'dialog' },
        title === undefined ? null : h('h2', null, title),
        title === undefined ? null : h('button', { type: 'button', 'aria-label': '關閉', onClick: onClose }),
        children,
        title === undefined ? null : actions) : null);
export const DialogTitle = ({ children }: DialogTitleProps) => h('h2', null, children);

export const Tabs = <T extends string>({ items, value, onChange, actions, children }: TabsProps<T>) =>
    h('div', null,
        items.map((i) => h('button', { key: i.value, role: 'tab', 'aria-selected': i.value === value, onClick: () => onChange(i.value) }, i.label)),
        actions,
        children);

export const Switch = ({ checked, label, onChange, disabled, title }: SwitchProps) =>
    h('button', { role: 'switch', 'aria-checked': checked, 'aria-label': label, disabled, title, onClick: () => onChange(!checked) });

// 替身用原生 range（只在測試裡；頁面不得用 <input type="range">）
export const Slider = ({ value, label, onChange, min, max, step = 1, disabled, valueText }: SliderProps) =>
    h('input', {
        type: 'range', 'aria-label': label, value, min, max, step, disabled,
        'aria-valuetext': valueText?.(value),
        onChange: (e: { target: { value: string } }) => onChange(Number(e.target.value)),
    });

export const Segmented = <T extends string | number>({ value, onChange, options, label, disabled }: SegmentedProps<T>) =>
    h('div', { 'aria-label': label },
        options.map((o) => h('button', { key: String(o.value), disabled, 'aria-pressed': o.value === value, onClick: () => { if (o.value !== value) onChange(o.value); } }, o.label)));

export const RadioGroup = ({ value, onChange, label, items }: RadioGroupProps) =>
    h('div', { role: 'radiogroup', 'aria-label': label },
        items.map((i) => h('button', {
            key: i.value, role: 'radio', 'aria-checked': i.value === value,
            disabled: i.disabled, title: i.title, onClick: () => { if (i.value !== value) onChange(i.value); },
        }, i.content)));

// 替身一律展開：每組一個 group，選項是按鈕；值不在選項裡時另外畫出 placeholder
export const Select = ({ value, onChange, label, placeholder, groups }: SelectProps) =>
    h('div', { role: 'listbox', 'aria-label': label },
        groups.some((g) => g.items.some((i) => i.value === value)) ? null : h('span', null, placeholder),
        groups.map((g) => h('div', { key: g.label, role: 'group', 'aria-label': g.label },
            g.items.map((i) => h('button', {
                key: i.value, role: 'option', 'aria-selected': i.value === value, onClick: () => onChange(i.value),
            }, i.content)))));

export const HoverPopover =({ label, children }: HoverPopoverProps) => h('span', null, label, children);

// 替身一律展開，測試看得到裡面的內容
export const Collapsible = ({ label, children }: CollapsibleProps) => h('div', null, h('button', null, label), children);

// 替身：分頁是 role="tab" 的按鈕，關閉鈕與新增鈕是一般按鈕；內容照樣畫。改名的輸入框一直在（按 Enter 送出，不分沒改）、
// 右鍵選單一律展開，所以選單的 rename 不做事
export const EditorTabs = <T extends string>({ items, value, onChange, onClose, onRename, renaming, onRenamingChange, onTabContextMenu, add, actions, label, children }: EditorTabsProps<T>) =>
    h('div', null,
        h('div', { role: 'tablist', 'aria-label': label },
            items.map((i) => h('span', { key: i.value },
                // 和 Base UI 一樣：點已選中的分頁不呼叫 onChange
                h('button', { role: 'tab', 'aria-selected': i.value === value, onClick: () => { if (i.value !== value) onChange(i.value); } },
                    i.label, i.status ? `（${i.status.label}）` : null),
                onClose && i.closable !== false
                    ? h('button', { type: 'button', 'aria-label': `關閉「${i.label}」`, onClick: () => onClose(i.value) })
                    : null,
                // 頁面控制 renaming 時只有那個分頁有輸入框
                onRename && (renaming === undefined || renaming === i.value) ? h('input', {
                    'aria-label': `改名「${i.label}」`, defaultValue: i.label,
                    onKeyDown: (e: { key: string; currentTarget: { value: string } }) => {
                        if (e.key === 'Enter') onRename(i.value, e.currentTarget.value.trim() || null);
                        if (e.key === 'Enter' || e.key === 'Escape') onRenamingChange?.(null);
                    },
                }) : null,
                onTabContextMenu
                    ? h(Menu, { label: i.label, trigger: i.label, triggerClassName: '', groups: onTabContextMenu(i.value, { rename: () => onRenamingChange?.(i.value) }) })
                    : null))),
        add ? h('button', { type: 'button', 'aria-label': add.label, onClick: add.onAdd }) : null,
        actions,
        children);

// 替身一律展開：按鈕之後直接列出所有項目，選了不會關。和 Base UI 一樣：點已選中的選項也呼叫 onChange；整個選單停用時項目也停用
export const Menu = ({ label, triggerRef, trigger, triggerLabel, groups, footer, disabled }: MenuProps) =>
    h('div', null,
        h('button', { type: 'button', 'aria-label': triggerLabel, ref: triggerRef, disabled }, trigger),
        h('div', { role: 'menu', 'aria-label': label },
            groups.map((g, gi) => h('div', { key: gi, role: 'group', 'aria-label': g.label },
                'radios' in g
                    ? g.radios.map((r) => h('button', {
                        key: r.value, role: 'menuitemradio', 'aria-checked': r.value === g.value, disabled: disabled || r.disabled,
                        onClick: () => g.onChange(r.value),
                    }, r.label))
                    : g.items.map((i) => h('button', { key: i.key, role: i.checked === undefined ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': i.checked, disabled: disabled || i.disabled, onClick: i.onSelect }, i.label)))),
            footer));

// 替身：分割版面照樹的順序把格子平鋪；每個分割一個「調整分割大小」按鈕（data-node-path 是 nodePath，按一下比例加 0.1，
// 送 onSplitRatioChange）；每一格有「聚焦」按鈕（onFocusGroup）與每個分頁的拖曳替身按鈕，直接送 onDropTab／onReorderTabs
// （拖到別格、拖到這一格的四邊開新的一格、移到最前面）。沒有真的拖曳、落點判定與無效分割的判斷
const SPLIT_SIDES = [['left', '左'], ['right', '右'], ['up', '上'], ['down', '下']] as const;
export const TabGroupSplitLayout = <G extends string, T extends string>(p: TabGroupSplitLayoutProps<G, T>) => {
    const leaves: G[] = [];
    const splits: { path: string; ratio: number }[] = [];
    const walk = (node: TabGroupSplitLayoutProps<G, T>['layout'], path: string): void => {
        if (node.type === 'leaf') {
            leaves.push(node.groupId);
            return;
        }
        splits.push({ path, ratio: node.ratio ?? 0.5 });
        walk(node.first, path ? `${path}.first` : 'first');
        walk(node.second, path ? `${path}.second` : 'second');
    };
    walk(p.layout, '');
    return h('div', null,
        splits.map(({ path, ratio }) => h('button', {
            key: `split:${path}`, type: 'button', 'aria-label': '調整分割大小', 'data-node-path': path,
            onClick: () => p.onSplitRatioChange(path, Math.min(0.85, ratio + 0.1)),
        })),
        leaves.map((g) => {
            const tabs = p.groups.find((x) => x.id === g)?.tabOrder ?? [];
            return h('div', { key: g, 'data-tab-group-panel-id': g },
                p.renderGroup(g),
                h('button', { type: 'button', 'aria-label': `聚焦 ${g}`, onClick: () => p.onFocusGroup(g) }),
                tabs.map((t) => h('span', { key: t },
                    leaves.filter((o) => o !== g).map((o) => h('button', {
                        key: `to:${o}`, type: 'button', 'aria-label': `把 ${t} 拖到 ${o}`, onClick: () => p.onDropTab(t, { groupId: o }),
                    })),
                    SPLIT_SIDES.map(([side, name]) => h('button', {
                        key: `split:${side}`, type: 'button', 'aria-label': `把 ${t} 拖到 ${g} 的${name}邊`,
                        onClick: () => p.onDropTab(t, { groupId: g, splitDirection: side }),
                    })),
                    h('button', {
                        type: 'button', 'aria-label': `把 ${t} 移到 ${g} 最前面`,
                        onClick: () => p.onReorderTabs(g, [t, ...tabs.filter((x) => x !== t)]),
                    }))));
        }));
};
export const TabGroupPanel = <G extends string>({ strip, children }: TabGroupPanelProps<G>) => h('div', null, strip, children);
// 替身：一直掛著（和真的一樣不卸載），看不見時 hidden；沒有瀏覽器，不呼叫 onShown
export const RetainedPaneHost = <G extends string>({ isVisible, children }: RetainedPaneHostProps<G>) =>
    h('div', { role: isVisible ? 'tabpanel' : undefined, hidden: !isVisible }, children);

export const TooltipProvider = ({ children }: { children: ReactNode }) => children;
export const Tooltip = ({ children }: TooltipProps) => children;
export const ContextMenu = ({ children, ...props }: ContextMenuProps) =>
    h('div', null, children, h(Menu, { ...props, triggerClassName: '', trigger: props.label }));
export const ConfirmDialog = ({ confirm, onConfirm, disabled, ...props }: ConfirmDialogProps) =>
    h(Dialog, { ...props, actions: [
        h('button', { key: 'cancel', onClick: props.onClose }, '取消'),
        h('button', { key: 'confirm', disabled, onClick: onConfirm }, confirm),
    ] });
