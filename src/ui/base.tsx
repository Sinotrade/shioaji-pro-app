// src/ui/base.tsx — 用 Base UI（@base-ui/react）實作 src/ui 的元件。
// Esc 一律交給 hooks/use-esc-close：一次只關最上層、把那一下 Esc 標記成已用掉
// （不算進「雙擊 Esc 全部刪單」），和手寫的視窗疊在一起時也一樣。所以套件
// 自己的 Esc 關閉一律取消（details.cancel()）— Base UI 的 Esc 監聽在 document、
// 不看 defaultPrevented，不取消的話，一下 Esc 會再多關一層。

import { Collapsible as BCollapsible } from '@base-ui/react/collapsible';
import { Dialog as BDialog } from '@base-ui/react/dialog';
import { Popover as BPopover } from '@base-ui/react/popover';
import { Radio as BRadio } from '@base-ui/react/radio';
import { RadioGroup as BRadioGroup } from '@base-ui/react/radio-group';
import { Select as BSelect } from '@base-ui/react/select';
import { Slider as BSlider } from '@base-ui/react/slider';
import { Switch as BSwitch } from '@base-ui/react/switch';
import { Tabs as BTabs } from '@base-ui/react/tabs';
import { Toggle as BToggle } from '@base-ui/react/toggle';
import { ToggleGroup as BToggleGroup } from '@base-ui/react/toggle-group';
import { Check, ChevronDown, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { iconButton, segment, segmentGroup, segmentPill } from '../components/controls.css';
import { useEscClose } from '../hooks/use-esc-close';
import { ROOT_PX, SPACE_PX, vars } from '../theme.css';
import type {
    CollapsibleProps,
    DialogProps,
    DialogTitleProps,
    HoverPopoverProps,
    PopoverProps,
    RadioGroupProps,
    SegmentedProps,
    SelectProps,
    SliderProps,
    SwitchProps,
    TabsProps,
} from './types';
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
    return (
        <BTabs.Root value={p.value} onValueChange={(v) => p.onChange(v as T)} orientation={p.orientation ?? 'vertical'} className={p.className}>
            <BTabs.List className={`${css.tabList} ${p.listClassName}`} aria-label={p.label} activateOnFocus={p.activateOnFocus ?? false}>
                {p.items.map((i) => (
                    <BTabs.Tab key={i.value} value={i.value} className={p.tabClassName(i.value === p.value)}>
                        {i.label}
                    </BTabs.Tab>
                ))}
                {p.indicatorClassName && <BTabs.Indicator className={`${css.tabIndicator} ${p.indicatorClassName}`} />}
            </BTabs.List>
            {/* 換頁時重新掛上，內容的進場動畫才會再播 */}
            <BTabs.Panel key={p.value} value={p.value} className={`${p.slide === false ? css.tabPanelFade : css.tabPanel} ${p.panelClassName}`}>
                {p.children}
            </BTabs.Panel>
        </BTabs.Root>
    );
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

export function Segmented<T extends string | number>({ value, onChange, options, label }: SegmentedProps<T>) {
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
            className={segmentGroup}
        >
            {selected >= 0 && (
                <span aria-hidden className={segmentPill} style={{ transform: `translateX(calc(${selected} * (100% + ${vars.space[1]})))` }} />
            )}
            {options.map((o) => (
                <BToggle key={String(o.value)} value={String(o.value)}
                    className={segment({ active: o.value === value, pill: true })}>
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

// 點一下展開／收起；預設收起
export function Collapsible({ label, triggerClassName, panelClassName, children, defaultOpen }: CollapsibleProps) {
    return (
        <BCollapsible.Root defaultOpen={defaultOpen}>
            <BCollapsible.Trigger className={triggerClassName}>
                {label}
                <ChevronDown size={14} aria-hidden className={css.chevron} />
            </BCollapsible.Trigger>
            <BCollapsible.Panel className={css.collapsiblePanel}>
                <div className={panelClassName}>{children}</div>
            </BCollapsible.Panel>
        </BCollapsible.Root>
    );
}

// 滑過去出現、點一下固定（套件內建：openOnHover）
export function HoverPopover({ label, children }: HoverPopoverProps) {
    const [open, setOpen] = useState(false);
    useEscClose(() => setOpen(false), open);
    return (
        <BPopover.Root
            open={open}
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
            <BPopover.Portal>
                <BPopover.Positioner sideOffset={spacePx(4)} collisionPadding={spacePx(6)} className={css.positioner}>
                    <BPopover.Popup className={css.popup} aria-label={label}>{children}</BPopover.Popup>
                </BPopover.Positioner>
            </BPopover.Portal>
        </BPopover.Root>
    );
}

// 點一下開關的浮層。點外面由自己的遮罩接住（套件的 outside-press 在按下那一刻就關，
// 放開時的 click 會落到底下的內容，例如武裝中的 K 線圖）
export function Popover({ label, trigger, triggerClassName, children }: PopoverProps) {
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    useEscClose(close, open);
    return (
        <BPopover.Root
            open={open}
            onOpenChange={(next, details) => {
                if (!next && (details.reason === 'escape-key' || details.reason === 'outside-press')) {
                    details.cancel();
                    return;
                }
                setOpen(next);
            }}
        >
            <BPopover.Trigger className={triggerClassName} aria-label={label} title={label}>
                {trigger}
            </BPopover.Trigger>
            <BPopover.Portal>
                <div className={css.popoverBackdrop} aria-hidden onClick={close} />
                {/* 換算要讀根字級：只在開著時做（頁面可能每筆報價重畫，UX-PERF-1） */}
                <BPopover.Positioner sideOffset={() => spacePx(2)} collisionPadding={open ? spacePx(6) : 0} align='start' className={css.positioner}>
                    <BPopover.Popup className={css.menuPopup} aria-label={label}>
                        {typeof children === 'function' ? children(close) : children}
                    </BPopover.Popup>
                </BPopover.Positioner>
            </BPopover.Portal>
        </BPopover.Root>
    );
}
