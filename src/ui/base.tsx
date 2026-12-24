// src/ui/base.tsx — 用 Base UI（@base-ui/react）實作 src/ui 的元件。
// Esc 一律交給 hooks/use-esc-close：一次只關最上層、把那一下 Esc 標記成已用掉
// （不算進「雙擊 Esc 全部刪單」），和手寫的視窗疊在一起時也一樣。所以套件
// 自己的 Esc 關閉一律取消（details.cancel()）— Base UI 的 Esc 監聽在 document、
// 不看 defaultPrevented，不取消的話，一下 Esc 會再多關一層。

import { Collapsible as BCollapsible } from '@base-ui/react/collapsible';
import { Dialog as BDialog } from '@base-ui/react/dialog';
import { ContextMenu as BContext } from '@base-ui/react/context-menu';
import { Tooltip as BTooltip } from '@base-ui/react/tooltip';
import { Menu as BMenu } from '@base-ui/react/menu';
import { Popover as BPopover } from '@base-ui/react/popover';
import { Radio as BRadio } from '@base-ui/react/radio';
import { RadioGroup as BRadioGroup } from '@base-ui/react/radio-group';
import { Select as BSelect } from '@base-ui/react/select';
import { Slider as BSlider } from '@base-ui/react/slider';
import { Switch as BSwitch } from '@base-ui/react/switch';
import { Tabs as BTabs } from '@base-ui/react/tabs';
import { Toggle as BToggle } from '@base-ui/react/toggle';
import { ToggleGroup as BToggleGroup } from '@base-ui/react/toggle-group';
import { SortableContext, useSortable } from '@dnd-kit/sortable';
import { Check, Plus, ChevronDown, X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactElement, type ReactNode, type Ref } from 'react';
import { button, icon, iconButton, input, segment, segmentGroup, segmentPill } from '../components/controls.css';
import { useEscClose } from '../hooks/use-esc-close';
import { isComposingKey } from '../lib/shortcuts/guards';
import { ROOT_PX, SPACE_PX, vars } from '../theme.css';
import type {
    CollapsibleProps, ContextMenuProps, TooltipProps, ConfirmDialogProps,
    DialogProps,
    DialogTitleProps,
    EditorTabsProps,
    HoverPopoverProps,
    MenuGroup,
    MenuProps,
    MenuRadioGroup,
    RadioGroupProps,
    SegmentedProps,
    SelectProps,
    SliderProps,
    SwitchProps,
    TabsProps,
} from './types';
import type { TabDragItemData } from './tab-group/drag/tab-drag-data';
import { resolveTabIndicatorEdges } from './tab-group/drag/tab-insertion';
import { keepFocusPressProps } from './tab-group/focus-keeping-press';
import { useTabGroupLayoutContext } from './tab-group/tab-group-context';
import { useTabRename, type TabRenaming } from './tab-group/use-tab-rename';
import * as css from './ui.css';

// Base UI 的定位參數只收 px 數字：依目前的根字級換算間距階梯，跟字級設定一起縮放
function spacePx(step: keyof typeof SPACE_PX): number {
    const root = typeof document === 'undefined' ? NaN : parseFloat(getComputedStyle(document.documentElement).fontSize);
    return (SPACE_PX[step] * (root || ROOT_PX)) / ROOT_PX;
}

export function Dialog({ open, onClose, title, actions, className = css.dialog, backdropClassName = css.dialogBackdrop, children }: DialogProps) {
    useEscClose(onClose, open);
    return (
        <BDialog.Root
            open={open}
            onOpenChange={(next, details) => {
                if (next) return;
                if (details.reason === 'escape-key') {
                    details.cancel();
                    return;
                }
                onClose();
            }}
        >
            <BDialog.Portal>
                <BDialog.Backdrop className={`${css.backdropMotion} ${backdropClassName}`} />
                {/* Base UI 不寫 aria-modal；這個對話框一律擋住後面的畫面，寫上讓直接讀網頁結構的工具也知道 */}
                <BDialog.Popup aria-modal className={`${css.dialogMotion} ${className}`}>
                    {title === undefined ? children : (
                        <>
                            <div className={css.dialogHeader}>
                                <BDialog.Title className={css.dialogTitle}>{title}</BDialog.Title>
                                <button type='button' className={iconButton()} aria-label='關閉' title='關閉（Esc）' onClick={onClose}>
                                    <X size={14} />
                                </button>
                            </div>
                            <div className={css.dialogBody}>{children}</div>
                            {actions != null && actions !== false && <div className={css.dialogActions}>{actions}</div>}
                        </>
                    )}
                </BDialog.Popup>
            </BDialog.Portal>
        </BDialog.Root>
    );
}

export function DialogTitle({ className = css.dialogTitle, children }: DialogTitleProps) {
    return <BDialog.Title className={className}>{children}</BDialog.Title>;
}

export function Tabs<T extends string>(p: TabsProps<T>) {
    const list = (
        <BTabs.List className={`${css.tabList} ${p.listClassName}`} aria-label={p.label} activateOnFocus={p.activateOnFocus ?? false}>
            {p.items.map((i) => (
                <BTabs.Tab key={i.value} value={i.value} className={p.tabClassName(i.value === p.value)}>
                    {i.label}
                </BTabs.Tab>
            ))}
            {p.indicatorClassName && <BTabs.Indicator className={`${css.tabIndicator} ${p.indicatorClassName}`} />}
        </BTabs.List>
    );
    return (
        <BTabs.Root value={p.value} onValueChange={(v) => p.onChange(v as T)} orientation={p.orientation ?? 'vertical'} className={p.className}>
            {p.actions == null ? list : (
                <div className={`${css.tabsHeader} ${p.headerClassName ?? ''}`}>
                    {list}
                    {p.actions}
                </div>
            )}
            {/* 換頁時重新掛上，內容的進場動畫才會再播 */}
            <BTabs.Panel key={p.value} value={p.value} className={`${p.slide === false ? css.tabPanelFade : css.tabPanel} ${p.panelClassName}`}>
                {p.children}
            </BTabs.Panel>
        </BTabs.Root>
    );
}

// 改名中分頁最寬多少（ui.css.ts 的 editorTabRoom）
const roomVar = css.editorTabRoom.slice('var('.length, -1);

// EditorTabs 一個分頁的外框（分頁按鈕＋關閉鈕）。在 TabGroupSplitLayout 裡（有 groupId）時是 dnd-kit 的 sortable：
// 分頁不位移，只有拖曳小卡跟著指標、插入位置畫一條線（照 Orca 的 SortableTab）。dnd-kit 的 attributes（role、tabIndex、
// aria-roledescription）不加在外框上：分頁本身是 Base UI 的 tab，外框加了會多一個 Tab 鍵停點、角色也不對
type TabFrameProps = HTMLAttributes<HTMLDivElement> & {
    frameRef: Ref<HTMLDivElement>;
    /** 右鍵選單的觸發元件（Base UI）給的 ref */
    ref?: Ref<HTMLDivElement>;
    drag: TabDragItemData;
    /** 改名中：從分頁上按下不開始拖曳（照 Orca） */
    dragDisabled: boolean;
};

function setRef<E>(ref: Ref<E> | undefined, el: E | null) {
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
}

function PlainTabFrame({ frameRef, ref: triggerRef, drag: _drag, dragDisabled: _dragDisabled, ...rest }: TabFrameProps) {
    const ref = useCallback(
        (el: HTMLDivElement | null) => {
            setRef(triggerRef, el);
            setRef(frameRef, el);
        },
        [frameRef, triggerRef],
    );
    return <div {...rest} ref={ref} />;
}

function SortableTabFrame({ frameRef, ref: triggerRef, drag, dragDisabled, ...rest }: TabFrameProps) {
    const { setNodeRef, listeners } = useSortable({ id: drag.tabId, data: drag });
    // ref 固定（不每次 render 先設 null 再設回），函式與物件 ref 都接
    const ref = useCallback(
        (el: HTMLDivElement | null) => {
            setNodeRef(el);
            setRef(triggerRef, el);
            setRef(frameRef, el);
        },
        [frameRef, setNodeRef, triggerRef],
    );
    return <div {...rest} {...(dragDisabled ? undefined : listeners)} ref={ref} />;
}

// 分頁標題的位置換成輸入框。它在分頁列裡、但不在分頁按鈕裡（按鈕裡的輸入框按空白鍵會變成點按鈕）。
// 裡面的指標與按鍵都不往外傳：不換頁、不拖曳、不開分頁的右鍵選單、方向鍵不移動分頁焦點
function TabRenameInput({ inputRef, renaming, label, onChange, onBlur, onSubmit, onCompositionStart, onCompositionEnd }: {
    inputRef: Ref<HTMLInputElement>;
    renaming: TabRenaming<string>;
    label: string;
    onChange: (draft: string) => void;
    onBlur: () => void;
    onSubmit: () => void;
    onCompositionStart: () => void;
    onCompositionEnd: () => void;
}) {
    const own = useRef<HTMLInputElement | null>(null);
    const ref = useCallback(
        (el: HTMLInputElement | null) => {
            own.current = el;
            setRef(inputRef, el);
        },
        [inputRef],
    );
    // 只在打開時做一次：分頁重新排序時 StrictMode 會再跑一次 effect，那時全選的話下一個字會蓋掉輸入到一半的標題
    const started = useRef(false);
    useLayoutEffect(() => {
        if (started.current) return;
        started.current = true;
        own.current?.focus({ preventScroll: true });
        own.current?.select();
    }, []);
    const stop = (e: React.SyntheticEvent) => e.stopPropagation();
    return (
        <input
            ref={ref}
            type='text'
            className={`${input({ size: 'sm' })} ${css.editorTabRename}`}
            aria-label={label}
            spellCheck={false}
            autoComplete='off'
            value={renaming.draft}
            onChange={(e) => onChange(e.target.value)}
            onBlur={onBlur}
            onCompositionStart={onCompositionStart}
            onCompositionEnd={onCompositionEnd}
            // Esc 由 useEscClose 處理
            onKeyDown={(e) => {
                e.stopPropagation();
                // 輸入法組字中的 Enter 是選字
                if (e.key !== 'Enter' || isComposingKey(e.nativeEvent)) return;
                e.preventDefault();
                onSubmit();
            }}
            onPointerDown={stop}
            onMouseDown={(e) => {
                e.stopPropagation();
                // 中鍵在 Linux 會貼上（照 Orca）
                if (e.button === 1) e.preventDefault();
            }}
            onTouchStart={stop}
            onClick={stop}
            onDoubleClick={stop}
            onAuxClick={stop}
            // 輸入框上按右鍵是瀏覽器自己的（複製、貼上），不是分頁的選單
            onContextMenu={stop}
        />
    );
}

// 畫面上有打開的選單（還在收起的不算）
const menuOpen = () => document.querySelector('[role="menu"][data-open]') !== null;

// 編輯器式的分頁（例：Agent Station 的對話分頁）：可以關閉、可以新增，分頁多時分頁列橫向捲動，選中的分頁會捲到看得到的地方。
// 分頁本身（Base UI 的 Tab）是 <button>，按鈕裡不能再放按鈕：關閉鈕和分頁並排、tabIndex -1（Tab 鍵不會在一個分頁停兩次），
// 用鍵盤時焦點在分頁上按 Delete（或 Backspace）關閉，寫在 aria-keyshortcuts。中鍵點分頁也會關閉（和瀏覽器、編輯器一樣）。
// closeOnDelete={false} 時沒有這個按鍵，改成選中分頁的關閉鈕可以用 Tab 鍵走到，鍵盤才關得掉
export function EditorTabs<T extends string>(p: EditorTabsProps<T>) {
    const { value, items, onClose, onRename, onTabContextMenu, groupId } = p;
    // 在 TabGroupSplitLayout 的格子裡（有 groupId）時分頁可以拖
    const layout = useTabGroupLayoutContext();
    const draggable = groupId !== undefined && layout !== null;
    const indicator = draggable && layout.hoveredTabInsertion?.groupId === groupId
        ? resolveTabIndicatorEdges(items.map((i) => i.value), layout.hoveredTabInsertion)[0]
        : undefined;
    const stripRef = useRef<HTMLDivElement>(null);
    const addRef = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const tabRefs = useRef(new Map<string, HTMLElement>());
    const wrapRefs = useRef(new Map<string, HTMLElement>());
    // 每個分頁一個固定的 ref 回呼（每次 render 換新的話，React 會先設 null 再設回）
    const frameRefFns = useRef(new Map<string, (el: HTMLDivElement | null) => void>());
    const frameRefFor = (v: string) => {
        let fn = frameRefFns.current.get(v);
        if (!fn) {
            fn = (el) => {
                if (el) wrapRefs.current.set(v, el);
                else {
                    wrapRefs.current.delete(v);
                    frameRefFns.current.delete(v);
                }
            };
            frameRefFns.current.set(v, fn);
        }
        return fn;
    };
    // 剛按了關閉的分頁（與它原本的位置）：頁面把它拿掉之後移焦點。關的是選中的分頁時移到新的選中分頁；
    // 關的是別的分頁時移到原位置的分頁（連按 Delete 可以一路關下去）；沒有分頁時移到新增鈕
    const closing = useRef<{ value: T; index: number; selected: boolean } | null>(null);

    const renameInputRef = useRef<HTMLInputElement>(null);
    const rename = useTabRename<T>({
        values: items.map((i) => i.value),
        value: p.renaming,
        onChange: p.onRenamingChange,
        onRename,
        finalFocus: p.renameFinalFocus,
        begin: (v) => ({
            label: items.find((i) => i.value === v)?.label ?? '',
            width: wrapRefs.current.get(v)?.getBoundingClientRect().width ?? 0,
        }),
        focusTab: (v) => tabRefs.current.get(v)?.focus({ preventScroll: true }),
    });
    const { renaming } = rename;
    // 右鍵選單開著、或還在收起的分頁
    const menusShown = useRef(new Set<T>());
    // 從選單開始改名、選單還沒收完的分頁：收起時套件會移動焦點，收完之前輸入框的失焦不算。選單收完才呼叫的 rename 不用等
    const menuClosing = useRef<T | null>(null);
    const startRename = (v: T, fromMenu = false) => {
        if (!onRename || !items.some((i) => i.value === v)) return;
        menuClosing.current = fromMenu && menusShown.current.has(v) ? v : null;
        rename.start(v);
    };
    useEffect(() => {
        // 選單開著時分頁被拿掉：選單直接卸載，不會通知收完
        for (const v of menusShown.current) if (!items.some((i) => i.value === v)) menusShown.current.delete(v);
        if (menuClosing.current !== null && !menusShown.current.has(menuClosing.current)) menuClosing.current = null;
    });

    // 連點的第一下按在哪個分頁（× 與分頁列以外是 null）。連點 × 關分頁時，第二下會落到補位的隔壁分頁，瀏覽器照樣送 dblclick
    const firstPress = useRef<string | null>(null);
    const renamable = onRename !== undefined;
    useEffect(() => {
        if (!renamable) return;
        const down = (e: MouseEvent) => {
            if (e.detail > 1 || !(e.target instanceof Element)) return;
            const target = e.target;
            const pressed = target.closest('button');
            firstPress.current = null;
            for (const [v, el] of wrapRefs.current) {
                if (el.contains(target) && (!pressed || pressed === tabRefs.current.get(v))) firstPress.current = v;
            }
        };
        document.addEventListener('mousedown', down, true);
        return () => document.removeEventListener('mousedown', down, true);
    }, [renamable]);

    // 選中的分頁（含狀態與關閉鈕）捲進分頁列看得到的地方：換頁時、分頁列變窄時（例：拖動分割線）；改名中是改名的分頁，
    // 用鍵盤結束改名後是焦點所在的分頁（可能不是選中的）。
    // 只捲分頁列本身，不用 scrollIntoView（它會連外層的頁面一起捲）
    const revealed = renaming?.value ?? value;
    const editingTab = renaming !== null;
    const wasEditing = useRef(false);
    useEffect(() => {
        const list = listRef.current;
        const ended = wasEditing.current && !editingTab;
        wasEditing.current = editingTab;
        if (!list) return;
        const focused = ended ? [...tabRefs.current].find(([, el]) => el === document.activeElement) : undefined;
        const shown = () => (focused && focused[1] === document.activeElement ? focused[0] : revealed);
        const reveal = () => {
            const v = shown();
            const el = v == null ? undefined : wrapRefs.current.get(v);
            if (!el) return;
            if (editingTab && el.offsetWidth > list.clientWidth) el.style.setProperty(roomVar, `${list.clientWidth}px`);
            const a = list.getBoundingClientRect();
            const b = el.getBoundingClientRect();
            if (b.left < a.left) list.scrollLeft -= a.left - b.left;
            else if (b.right > a.right) list.scrollLeft += Math.min(b.right - a.right, b.left - a.left);
        };
        reveal();
        const frame = revealed == null ? undefined : wrapRefs.current.get(revealed);
        const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal);
        ro?.observe(list);
        return () => {
            ro?.disconnect();
            if (editingTab) frame?.style.removeProperty(roomVar);
        };
    }, [revealed, editingTab]);

    useEffect(() => {
        const gone = closing.current;
        if (gone == null) return;
        closing.current = null;
        // 頁面沒有馬上關（例：先問要不要關），或已經把焦點移到別處時，不搶焦點
        if (items.some((i) => i.value === gone.value)) return;
        const active = document.activeElement;
        if (active && active !== document.body && !stripRef.current?.contains(active)) return;
        const next = gone.selected ? value : (items[gone.index] ?? items[gone.index - 1])?.value;
        (next != null ? tabRefs.current.get(next) : addRef.current)?.focus();
    });

    const close = (v: T) => {
        closing.current = { value: v, index: items.findIndex((i) => i.value === v), selected: v === value };
        onClose?.(v);
    };
    const panelClass = `${css.editorTabPanel} ${p.panelClassName ?? ''}`;

    return (
        <BTabs.Root
            value={value}
            onValueChange={(v) => {
                if (v != null) p.onChange(v as T);
            }}
            orientation='horizontal'
            className={`${css.editorTabsRoot} ${p.className ?? ''}`}
        >
            <div ref={stripRef} className={css.editorTabStrip} data-tab-group-strip-id={groupId}>
                <BTabs.List
                    ref={listRef}
                    className={css.editorTabList}
                    aria-label={p.label}
                    activateOnFocus={false}
                    // 拖曳時只算分頁列看得到的部分（捲出去的分頁不算落點）
                    data-tab-strip-scroller={draggable ? '' : undefined}
                >
                    <SortableScope ids={draggable ? items.map((i) => i.value) : null}>
                    {items.map((i) => {
                        const closable = onClose !== undefined && i.closable !== false;
                        const deletable = closable && p.closeOnDelete !== false;
                        const editing = renaming?.value === i.value ? renaming : null;
                        const Frame = draggable ? SortableTabFrame : PlainTabFrame;
                        const drag: TabDragItemData = { kind: 'tab', groupId: groupId ?? '', tabId: i.value, label: i.label, icon: i.icon };
                        const frame = (
                            <Frame
                                key={i.value}
                                drag={drag}
                                dragDisabled={editing !== null}
                                frameRef={frameRefFor(i.value)}
                                className={css.editorTab}
                                data-selected={i.value === value ? '' : undefined}
                                data-status={i.status ? '' : undefined}
                                data-closable={closable ? '' : undefined}
                                data-renaming={editing ? '' : undefined}
                                style={editing ? { width: `${editing.width}px` } : undefined}
                                // 中鍵按下時不進入自動捲動，放開時關閉
                                onMouseDown={(e) => {
                                    if (e.button === 1 && closable) e.preventDefault();
                                }}
                                onAuxClick={(e) => {
                                    if (e.button === 1 && closable && !editing) close(i.value);
                                }}
                                onDoubleClick={onRename && ((e) => {
                                    e.stopPropagation();
                                    if (firstPress.current === i.value) startRename(i.value);
                                })}
                            >
                                {indicator?.tabId === i.value && (
                                    <span aria-hidden className={css.editorTabDropIndicator} data-side={indicator.side} />
                                )}
                                <BTabs.Tab
                                    value={i.value}
                                    ref={(el: HTMLElement | null) => {
                                        if (el) tabRefs.current.set(i.value, el);
                                        else tabRefs.current.delete(i.value);
                                    }}
                                    className={css.editorTabButton}
                                    aria-haspopup={onTabContextMenu ? 'menu' : undefined}
                                    aria-keyshortcuts={deletable ? 'Delete' : undefined}
                                    onKeyDown={(e) => {
                                        if (!deletable || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                                        if (e.key !== 'Delete' && e.key !== 'Backspace') return;
                                        // 拖曳中不關（取消拖曳要還原的分頁不能先不見；拖曳中的按鍵本來也不會傳到這裡）
                                        if (layout?.isTabDragActive) return;
                                        e.preventDefault();
                                        close(i.value);
                                    }}
                                >
                                    {i.icon != null && <span aria-hidden className={css.editorTabIcon}>{i.icon}</span>}
                                    {/* title：標題被截斷時滑過看全文 */}
                                    <span className={editing ? css.srOnly : css.editorTabLabel} title={i.label}>{i.label}</span>
                                    {i.status && <span className={css.srOnly}>（{i.status.label}）</span>}
                                </BTabs.Tab>
                                {editing && (
                                    <TabRenameInput
                                        inputRef={renameInputRef}
                                        renaming={editing}
                                        label={`改名「${editing.initial}」`}
                                        onChange={rename.change}
                                        onBlur={() => {
                                            if (menuClosing.current !== i.value) rename.commit();
                                        }}
                                        onSubmit={rename.submit}
                                        onCompositionStart={rename.onCompositionStart}
                                        onCompositionEnd={rename.onCompositionEnd}
                                    />
                                )}
                                {!editing && (closable || i.status) && (
                                    <span className={css.editorTabEnd}>
                                        {i.status && <span aria-hidden className={css.editorTabStatus}>{i.status.indicator}</span>}
                                        {closable && (
                                            <button
                                                type='button'
                                                tabIndex={!deletable && i.value === value ? 0 : -1}
                                                className={`${iconButton({ size: 'sm' })} ${css.editorTabClose}`}
                                                aria-label={`關閉「${i.label}」`}
                                                title={deletable ? '關閉（Delete）' : '關閉'}
                                                // 照 Orca 的 SortableTabCloseButton：按了不搶焦點（焦點留在原處，例：對話輸入框）；
                                                // 從關閉鈕按下不開始拖曳；中鍵照樣交給外框關閉
                                                {...keepFocusPressProps}
                                                onPointerDown={(e) => {
                                                    if (draggable && e.button === 0) e.stopPropagation();
                                                }}
                                                onMouseDown={(e) => {
                                                    keepFocusPressProps.onMouseDown(e);
                                                    if (draggable && e.button === 0) e.stopPropagation();
                                                }}
                                                onClick={() => close(i.value)}
                                                // 連點關閉鈕不是改名（頁面可能先問要不要關）
                                                onDoubleClick={(e) => e.stopPropagation()}
                                            >
                                                <X className={icon.sm} aria-hidden />
                                            </button>
                                        )}
                                    </span>
                                )}
                            </Frame>
                        );
                        if (!onTabContextMenu) return frame;
                        const getGroups = () => onTabContextMenu(i.value, { rename: () => startRename(i.value, true) });
                        return (
                            <ContextMenuBase
                                key={i.value}
                                label={i.label}
                                getGroups={getGroups}
                                onBeforeOpen={() => {
                                    // 正在拖曳分頁時不開；還沒開始拖的按下（例：觸控長按、macOS 的 Ctrl＋點擊）到此為止，選單開著時不會變成拖曳
                                    if (layout?.isTabDragActive || getGroups().length === 0) return false;
                                    layout?.cancelTabDrag();
                                    // 剛從別的選單選了改名就又開選單：改名到此為止
                                    if (menuClosing.current !== null) {
                                        menuClosing.current = null;
                                        rename.commit();
                                    }
                                    menusShown.current.add(i.value);
                                    return true;
                                }}
                                // 選了改名：焦點到輸入框，不回到分頁（回到分頁會讓輸入框失焦、馬上結束改名）
                                // 收起期間別的選單已經打開：不把焦點從那裡拿走
                                finalFocus={() => renameInputRef.current ?? !menuOpen()}
                                onClosed={() => {
                                    menusShown.current.delete(i.value);
                                    if (menuClosing.current !== i.value) return;
                                    menuClosing.current = null;
                                    const el = renameInputRef.current;
                                    const active = document.activeElement;
                                    if (!el || active === el) return;
                                    // 這段時間使用者已經點到別處、或別的選單開了：照失焦處理，不搶焦點
                                    const elsewhere = active && active !== document.body && !stripRef.current?.contains(active) && !active.closest('[role="menu"]');
                                    if (elsewhere || menuOpen()) rename.commit();
                                    else el.focus({ preventScroll: true });
                                }}
                            >
                                {frame}
                            </ContextMenuBase>
                        );
                    })}
                    </SortableScope>
                </BTabs.List>
                {p.add && (
                    <button
                        ref={addRef}
                        type='button'
                        className={`${iconButton({ size: 'sm' })} ${css.editorTabAdd}`}
                        aria-label={p.add.label}
                        title={p.add.label}
                        onClick={p.add.onAdd}
                    >
                        <Plus className={icon.sm} aria-hidden />
                    </button>
                )}
                <span className={css.editorTabSpacer} />
                {p.actions != null && p.actions !== false && <div className={css.editorTabActions}>{p.actions}</div>}
            </div>
            {p.children === undefined ? null : value != null ? (
                <BTabs.Panel value={value} className={panelClass}>{p.children}</BTabs.Panel>
            ) : (
                <div className={panelClass}>{p.children}</div>
            )}
        </BTabs.Root>
    );
}

// 可以拖的分頁列：分頁都在同一個 SortableContext 裡（不位移，只用來判斷順序與落點）
function SortableScope({ ids, children }: { ids: string[] | null; children: ReactNode }) {
    return ids ? <SortableContext items={ids}>{children}</SortableContext> : <>{children}</>;
}

export function Switch({ checked, label, onChange, disabled, title }: SwitchProps) {
    return (
        // 套件預設輸出 <span>；和 main 一樣輸出 <button>（停用用 :disabled，表單裡不會被當成送出鈕：type='button'）
        <BSwitch.Root
            nativeButton
            render={<button type='button' />}
            checked={checked}
            onCheckedChange={(next) => onChange(next)}
            disabled={disabled}
            aria-label={label}
            title={title}
            className={css.switchRoot}
        >
            <BSwitch.Thumb className={css.switchThumb} />
        </BSwitch.Root>
    );
}

export function Slider({ value, label, onChange, min, max, step = 1, disabled, valueText }: SliderProps) {
    return (
        // thumbAlignment='edge'：最小、最大值時把手的邊緣貼齊軌道兩端，不會超出這一欄（同一欄的控制項左右緣對齊）
        <BSlider.Root
            value={value}
            onValueChange={(next) => onChange(next)}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            thumbAlignment='edge'
            className={css.sliderRoot}
        >
            <BSlider.Control className={css.sliderControl}>
                <BSlider.Track className={css.sliderTrack}>
                    <BSlider.Indicator className={css.sliderIndicator} />
                </BSlider.Track>
                <BSlider.Thumb
                    className={css.sliderThumb}
                    getAriaLabel={() => label}
                    getAriaValueText={valueText ? (_formatted, v) => valueText(v) : undefined}
                />
            </BSlider.Control>
        </BSlider.Root>
    );
}

export function Segmented<T extends string | number>({ value, onChange, options, label, size, disabled }: SegmentedProps<T>) {
    // shortcut: 選取塊的位置假設每段等寬（segmentGroup 的 gridAutoColumns 每格同寬）；要讓每段依文字長度不同寬時，改成量每段的位置
    const selected = options.findIndex((o) => o.value === value);
    return (
        <BToggleGroup
            value={[String(value)]}
            onValueChange={(v) => {
                const hit = options.find((o) => String(o.value) === v[0]);
                if (hit) onChange(hit.value);
            }}
            aria-label={label}
            disabled={disabled}
            className={segmentGroup}
        >
            {selected >= 0 && (
                <span aria-hidden className={segmentPill} style={{ transform: `translateX(calc(${selected} * (100% + ${vars.space[1]})))` }} />
            )}
            {options.map((o) => (
                <BToggle key={String(o.value)} value={String(o.value)}
                    className={segment({ active: o.value === value, pill: true, size })}>
                    {o.label}
                </BToggle>
            ))}
        </BToggleGroup>
    );
}

// 方向鍵只移動焦點，按空白鍵或點擊才選（給下單帳號這類選項用：按錯方向鍵不會換帳號）。
// 套件在方向鍵移到下一個選項時會順便選取，這裡在那一下按鍵處理完之前取消選取。
// 選取發生在同一下按鍵的後段（中間會先跑完 microtask），所以用 setTimeout 才清掉標記
export function RadioGroup({ value, onChange, label, itemClassName, dotClassName, items }: RadioGroupProps) {
    const arrowKey = useRef(false);
    return (
        <BRadioGroup
            value={value}
            onValueChange={(v, details) => {
                if (arrowKey.current) {
                    details.cancel();
                    return;
                }
                onChange(v as string);
            }}
            onKeyDownCapture={(e) => {
                if (!e.key.startsWith('Arrow')) return;
                arrowKey.current = true;
                setTimeout(() => {
                    arrowKey.current = false;
                });
            }}
            aria-label={label}
        >
            {items.map((i) => (
                <label key={i.value} title={i.title} className={`${itemClassName} ${i.className ?? ''}`}>
                    <BRadio.Root value={i.value} disabled={i.disabled} className={dotClassName(i.value === value)} />
                    {i.content}
                </label>
            ))}
        </BRadioGroup>
    );
}

// 下拉選單：選項可以放色塊等內容（原生 <select> 只能放文字）。Esc 同樣走共用堆疊，
// 選單開著時第一下 Esc 只關選單
export function Select({ value, onChange, label, placeholder, groups }: SelectProps) {
    const [open, setOpen] = useState(false);
    useEscClose(() => setOpen(false), open);
    const selected = groups.flatMap((g) => g.items).find((i) => i.value === value);
    return (
        <BSelect.Root
            value={selected ? value : null}
            onValueChange={(v) => {
                if (typeof v === 'string') onChange(v);
            }}
            open={open}
            onOpenChange={(next, details) => {
                if (!next && details.reason === 'escape-key') {
                    details.cancel();
                    return;
                }
                setOpen(next);
            }}
        >
            <BSelect.Trigger
                className={css.selectTrigger}
                aria-label={label}
                // 選單收起時，套件用字元鍵找選項但不攔住按鍵，按 B／S 會同時切換下單面板的買賣。
                // 和原生 <select> 一樣（isTyping 把它當成輸入中），字元鍵不傳到全域快捷鍵；Esc 與組合鍵照常
                onKeyDown={(e) => {
                    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) e.stopPropagation();
                }}
            >
                <span className={css.selectValue}>{selected ? selected.content : placeholder}</span>
                <ChevronDown size={14} aria-hidden className={css.chevron} />
            </BSelect.Trigger>
            <BSelect.Portal>
                <BSelect.Positioner sideOffset={spacePx(2)} alignItemWithTrigger={false} className={css.positioner}>
                    <BSelect.Popup className={css.selectPopup}>
                        {groups.map((g) => (
                            <BSelect.Group key={g.label}>
                                <BSelect.GroupLabel className={css.selectGroupLabel}>{g.label}</BSelect.GroupLabel>
                                {g.items.map((i) => (
                                    <BSelect.Item key={i.value} value={i.value} className={css.selectItem}>
                                        <BSelect.ItemIndicator className={css.selectCheck}>
                                            <Check size={14} aria-hidden />
                                        </BSelect.ItemIndicator>
                                        <BSelect.ItemText className={css.selectItemText}>{i.content}</BSelect.ItemText>
                                    </BSelect.Item>
                                ))}
                            </BSelect.Group>
                        ))}
                    </BSelect.Popup>
                </BSelect.Positioner>
            </BSelect.Portal>
        </BSelect.Root>
    );
}

const isRadioGroup = (g: MenuGroup): g is MenuRadioGroup => 'radios' in g;

// 選單（＝shadcn DropdownMenu）。Esc 同樣走共用堆疊：開著時第一下 Esc 只關選單，焦點回到按鈕。
// 選了一項就關閉（互斥選項也是）；停用的項目照樣可以用方向鍵移到，讀得到為什麼不能選
export function Menu({ label, triggerRef, tooltip, trigger, triggerLabel, triggerClassName, groups, footer, side = 'bottom', align = 'start', disabled }: MenuProps) {
    const [open, setOpen] = useState(false);
    // 開著時被停用：馬上關掉（停用的選單不處理方向鍵與找項目，字元鍵會漏到 B／S 全域快捷鍵）
    const shown = open && !disabled;
    useEffect(() => {
        if (disabled) setOpen(false);
    }, [disabled]);
    useEscClose(() => setOpen(false), shown);
    const control = <BMenu.Trigger ref={triggerRef} className={triggerClassName} aria-label={triggerLabel}>{trigger}</BMenu.Trigger>;
    return (
        <BMenu.Root
            open={shown}
            disabled={disabled}
            onOpenChange={(next, details) => {
                if (!next && details.reason === 'escape-key') {
                    details.cancel();
                    return;
                }
                setOpen(next);
            }}
        >
            {tooltip && triggerLabel ? <Tooltip label={triggerLabel}>{control}</Tooltip> : control}
            {/* 選單和它擋點擊的透明底層都在這一層：開在對話框裡時，點選單外面也不會點到對話框 */}
            <BMenu.Portal className={css.menuLayer}>
                <BMenu.Positioner side={side} align={align} sideOffset={spacePx(2)} collisionPadding={spacePx(4)} className={css.positioner}>
                    {/* 選單開著時，字元鍵用來找項目，套件自己就不往外傳，不會觸發 B／S 全域快捷鍵（editor-tabs-menu.test.tsx 固定這個行為） */}
                    <BMenu.Popup className={css.menuPopup} aria-label={label}>
                        <MenuGroups groups={groups} />
                        {footer != null && footer !== false && <div className={css.menuFooter}>{footer}</div>}
                    </BMenu.Popup>
                </BMenu.Positioner>
            </BMenu.Portal>
        </BMenu.Root>
    );
}

// 點一下展開／收起；預設收起
export function Collapsible({ label, triggerClassName, panelClassName, inRow = false, children }: CollapsibleProps) {
    return (
        <BCollapsible.Root className={inRow ? css.collapsibleInRow : undefined}>
            <BCollapsible.Trigger className={triggerClassName}>
                {label}
                <ChevronDown size={14} aria-hidden className={css.chevron} />
            </BCollapsible.Trigger>
            <BCollapsible.Panel className={inRow ? `${css.collapsiblePanel} ${css.collapsiblePanelInRow}` : css.collapsiblePanel}>
                <div className={panelClassName}>{children}</div>
            </BCollapsible.Panel>
        </BCollapsible.Root>
    );
}

// 滑過去出現、點一下固定（套件內建：openOnHover）。modal：固定之後外面多一層透明底層擋點擊（滑過出現時沒有）
export function HoverPopover({ label, modal = false, children }: HoverPopoverProps) {
    const [open, setOpen] = useState(false);
    useEscClose(() => setOpen(false), open);
    return (
        <BPopover.Root
            open={open}
            modal={modal}
            onOpenChange={(next, details) => {
                if (!next && details.reason === 'escape-key') {
                    details.cancel();
                    return;
                }
                setOpen(next);
            }}
        >
            <BPopover.Trigger openOnHover delay={200} closeDelay={150} className={css.linkTrigger}>
                {label}
            </BPopover.Trigger>
            <BPopover.Portal className={modal ? css.menuLayer : undefined}>
                <BPopover.Positioner sideOffset={spacePx(4)} collisionPadding={spacePx(6)} className={css.positioner}>
                    <BPopover.Popup className={css.popup} aria-label={label}>{children}</BPopover.Popup>
                </BPopover.Positioner>
            </BPopover.Portal>
        </BPopover.Root>
    );
}

function MenuGroups({ groups }: Pick<MenuProps, 'groups'>) {
    const uid = useId();
    // 名稱只有 label；說明用 aria-describedby 接上，快捷鍵文字只是提示，兩者都不算在名稱裡
    const ids = (id: string, description: string | undefined) => ({
        'aria-labelledby': `${id}-n`,
        'aria-describedby': description ? `${id}-d` : undefined,
    });
    const itemBody = (id: string, glyph: ReactNode | undefined, name: string, description: string | undefined) => (
        <>
            {glyph != null && <span aria-hidden className={css.menuItemIcon}>{glyph}</span>}
            <span className={css.menuItemText}>
                <span id={`${id}-n`}>{name}</span>
                {description && <span id={`${id}-d`} className={css.menuItemDesc}>{description}</span>}
            </span>
        </>
    );
    return <>
        {groups.map((g, gi) => (
            <Fragment key={gi}>
                {gi > 0 && <BMenu.Separator className={css.menuSeparator} />}
                {isRadioGroup(g) ? (
                    <BMenu.RadioGroup value={g.value} onValueChange={(v) => g.onChange(v as string)}>
                        {g.label && <BMenu.GroupLabel className={css.menuGroupLabel}>{g.label}</BMenu.GroupLabel>}
                        {g.radios.map((r, ri) => (
                            <BMenu.RadioItem key={r.value} value={r.value} disabled={r.disabled} label={r.label} closeOnClick
                                className={css.menuItem} {...ids(`${uid}${gi}-${ri}`, r.description)}>
                                {itemBody(`${uid}${gi}-${ri}`, r.icon, r.label, r.description)}
                                <BMenu.RadioItemIndicator className={css.menuItemEnd}>
                                    <Check className={icon.sm} aria-hidden />
                                </BMenu.RadioItemIndicator>
                            </BMenu.RadioItem>
                        ))}
                    </BMenu.RadioGroup>
                ) : (
                    <BMenu.Group>
                        {g.label && <BMenu.GroupLabel className={css.menuGroupLabel}>{g.label}</BMenu.GroupLabel>}
                        {g.items.map((i, ii) => i.checked !== undefined ? (
                            <BMenu.CheckboxItem key={i.key} checked={i.checked} disabled={i.disabled}
                                label={i.label} onCheckedChange={i.onSelect} closeOnClick
                                className={css.menuItem} {...ids(`${uid}${gi}-${ii}`, i.description)}>
                                {itemBody(`${uid}${gi}-${ii}`, i.icon, i.label, i.description)}
                                <BMenu.CheckboxItemIndicator className={css.menuItemEnd}>
                                    <Check className={icon.sm} aria-hidden />
                                </BMenu.CheckboxItemIndicator>
                            </BMenu.CheckboxItem>
                        ) : (
                            <BMenu.Item key={i.key} disabled={i.disabled} label={i.label} onClick={i.onSelect}
                                className={css.menuItem} data-tone={i.tone} {...ids(`${uid}${gi}-${ii}`, i.description)}>
                                {itemBody(`${uid}${gi}-${ii}`, i.icon, i.label, i.description)}
                                {i.shortcut && <span className={css.menuItemEnd}><kbd className={css.menuShortcut}>{i.shortcut}</kbd></span>}
                            </BMenu.Item>
                        ))}
                    </BMenu.Group>
                )}
            </Fragment>
        ))}
    </>;
}

function LazyMenuGroups({ getGroups }: { getGroups: () => MenuGroup[] }) {
    return <MenuGroups groups={getGroups()} />;
}

export function TooltipProvider({ children }: { children: ReactNode }) {
    return <BTooltip.Provider delay={400}>{children}</BTooltip.Provider>;
}

// 提示框是滑鼠停著就出現的，不是使用者打開的一層：Esc 照樣收起它，但不登記到 Esc 堆疊、
// 不 preventDefault、不擋傳遞，這一下 Esc 仍算進雙擊 Esc 全部刪單、也照常解除閃電（UX-KEY-1，
// 和改版前用原生 title 時相同）
export function Tooltip({ label, children }: TooltipProps) {
    const id = useId();
    const [open, setOpen] = useState(false);
    return (
        <BTooltip.Root open={open} onOpenChange={(next, details) => {
            if (details.reason === 'escape-key') {
                details.cancel();
                details.allowPropagation();
                setOpen(false);
                return;
            }
            setOpen(next);
        }}>
            <BTooltip.Trigger aria-describedby={open ? id : undefined} delay={400} render={children} />
            <BTooltip.Portal>
                <BTooltip.Positioner className={css.positioner} sideOffset={spacePx(2)} collisionPadding={spacePx(4)}>
                    <BTooltip.Popup id={id} role="tooltip" className={css.tooltip}>{label}</BTooltip.Popup>
                </BTooltip.Positioner>
            </BTooltip.Portal>
        </BTooltip.Root>
    );
}

export function ContextMenu({ groups, ...rest }: ContextMenuProps) {
    return <ContextMenuBase {...rest} getGroups={() => groups} />;
}

// getGroups 只在選單開著時呼叫（EditorTabs 每個分頁一個選單，沒開的不用算項目）
function ContextMenuBase({ label, children, getGroups, disabled, onBeforeOpen, finalFocus, onClosed }: {
    label: string;
    children: ReactElement;
    getGroups: () => MenuGroup[];
    disabled?: boolean;
    /** 回傳 false 就不開 */
    onBeforeOpen?: () => boolean;
    /** 關閉後焦點去哪裡；不給時照套件預設（回到打開前的位置） */
    finalFocus?: () => HTMLElement | boolean;
    /** 收起的動畫結束後 */
    onClosed?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const shown = open && !disabled;
    useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
    useEscClose(() => setOpen(false), shown);
    return (
        <BContext.Root open={shown} disabled={disabled} onOpenChange={(next, details) => {
            if (details.reason === 'escape-key') return details.cancel();
            if (next && onBeforeOpen?.() === false) return details.cancel();
            setOpen(next);
        }} onOpenChangeComplete={(next) => {
            if (!next) onClosed?.();
        }}>
            <BContext.Trigger render={children} onKeyDown={event => {
                if (disabled || event.defaultPrevented || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
                event.preventDefault();
                const target = event.currentTarget;
                const rect = target.getBoundingClientRect();
                target.dispatchEvent(new MouseEvent('contextmenu', {
                    bubbles: true, cancelable: true, clientX: rect.left + spacePx(4), clientY: rect.bottom,
                }));
            }} />
            <BContext.Portal className={css.menuLayer}>
                <BContext.Positioner collisionPadding={spacePx(4)} className={css.positioner}>
                    <BContext.Popup className={css.menuPopup} aria-label={label} finalFocus={finalFocus}>
                        <LazyMenuGroups getGroups={getGroups} />
                    </BContext.Popup>
                </BContext.Positioner>
            </BContext.Portal>
        </BContext.Root>
    );
}

export function ConfirmDialog({ open, title, confirm, children, onClose, onConfirm, disabled }: ConfirmDialogProps) {
    const cancel = useRef<HTMLButtonElement>(null);
    useEscClose(onClose, open);
    return (
        <BDialog.Root open={open} disablePointerDismissal onOpenChange={(next, details) => {
            if (details.reason === 'escape-key') return details.cancel();
            if (!next) onClose();
        }}>
            <BDialog.Portal>
                <BDialog.Backdrop className={`${css.backdropMotion} ${css.dialogBackdrop}`} />
                <BDialog.Popup aria-modal initialFocus={cancel} className={`${css.dialogMotion} ${css.dialog} ${css.confirm}`}>
                    <div className={css.dialogHeader}>
                        <BDialog.Title className={css.dialogTitle}>{title}</BDialog.Title>
                        <Tooltip label='關閉'><button className={iconButton()} aria-label='關閉' onClick={onClose}><X className={icon.sm} aria-hidden /></button></Tooltip>
                    </div>
                    <BDialog.Description className={css.dialogBody}>{children}</BDialog.Description>
                    <div className={css.dialogActions}>
                        <button className={button()} ref={cancel} onClick={onClose}>取消</button>
                        {/* 收起動畫期間按鈕還在畫面上：再點一次不能又確認一次（這時動作對象可能已經換了） */}
                        <button className={button({ tone: 'danger' })} disabled={disabled} onClick={() => { if (open) onConfirm(); }}>{confirm}</button>
                    </div>
                </BDialog.Popup>
            </BDialog.Portal>
        </BDialog.Root>
    );
}
