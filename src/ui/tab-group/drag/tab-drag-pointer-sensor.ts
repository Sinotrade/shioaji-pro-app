// src/ui/tab-group/drag/tab-drag-pointer-sensor.ts — 分頁拖曳的 pointer sensor：主鍵按下、移動超過 12px，
// 且第二個超過的樣本或 50ms 後才開始（焦點剛切換時第一個移動常是舊值）；拖曳中擋掉原生拖放、右鍵選單、文字選取，
// 放開後那一下點擊不傳下去；Esc、視窗縮放、隱藏、失焦都取消。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drag-pointer-sensor.ts
// 和 Orca 的差異：
// - D5：用掉的 Esc 呼叫 preventDefault，不算成「雙擊 Esc 全部刪單」的第一下
// - D12：開始拖曳後由 drag-keyboard-guard.ts 隔離鍵盤（按鍵都不往下傳，Esc 優先取消拖曳），還沒開始前照 Orca 在 document 收 Esc
// - 只認按下的那根指標（pointerId）：第二根指標的移動、放開、取消都不算
// - 指標事件在 window capture 收（別的元素攔下 pointerup 也收得到）；同一根指標沒有按鍵的移動、又按下時當成漏接放開，取消
// - 放開時記下放開的位置（落點照放開的位置重新判定）
// - 由 TabGroupSplitLayout 的 TabDragGestures 登記：版面卸載時立即結束、拿掉全部監聽，不再呼叫任何回呼

import type { PointerEvent as ReactPointerEvent } from 'react';
import type {
    Activators,
    DistanceMeasurement,
    PointerActivationConstraint,
    PointerSensorOptions,
    SensorInstance,
    SensorProps,
} from '@dnd-kit/core';
import { consumeDragEscape, installDragKeyboardGuard } from '../drag-keyboard-guard';
import { recordTabDragPointer } from './tab-drag-pointer';

interface PointerCoordinates {
    x: number;
    y: number;
}

const DEFAULT_COORDINATES: PointerCoordinates = { x: 0, y: 0 };
const TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS = 50;
const TAB_DRAG_CONFIRMED_DISTANCE_SAMPLE_COUNT = 2;

interface ListenerEntry {
    eventName: string;
    handler: EventListener;
    options?: AddEventListenerOptions | boolean;
    target: EventTarget;
}

class ListenerBag {
    private readonly listeners: ListenerEntry[] = [];

    add<T extends Event>(target: EventTarget | null, eventName: string, handler: (event: T) => void, options?: AddEventListenerOptions | boolean): void {
        if (!target) return;
        const listener = handler as EventListener;
        target.addEventListener(eventName, listener, options);
        this.listeners.push({ eventName, handler: listener, options, target });
    }

    removeAll = (): void => {
        for (const { eventName, handler, options, target } of this.listeners) target.removeEventListener(eventName, handler, options);
        this.listeners.length = 0;
    };
}

function isDistanceConstraint(constraint: PointerActivationConstraint): constraint is Extract<PointerActivationConstraint, { distance: DistanceMeasurement }> {
    return 'distance' in constraint;
}

function isDelayConstraint(constraint: PointerActivationConstraint): constraint is Extract<PointerActivationConstraint, { delay: number }> {
    return 'delay' in constraint;
}

function getOwnerDocument(target: EventTarget | null): Document {
    if (target instanceof Document) return target;
    if (target instanceof Node) return target.ownerDocument ?? document;
    return document;
}

function getPointerCoordinates(event: Event): PointerCoordinates | null {
    if ('clientX' in event && 'clientY' in event) {
        const pointerEvent = event as PointerEvent;
        return { x: pointerEvent.clientX, y: pointerEvent.clientY };
    }
    return null;
}

function subtractCoordinates(start: PointerCoordinates, current: PointerCoordinates): PointerCoordinates {
    return { x: start.x - current.x, y: start.y - current.y };
}

function hasExceededDistance(delta: PointerCoordinates, measurement: DistanceMeasurement): boolean {
    const dx = Math.abs(delta.x);
    const dy = Math.abs(delta.y);
    if (typeof measurement === 'number') return Math.hypot(dx, dy) > measurement;
    if ('x' in measurement && 'y' in measurement) return dx > measurement.x && dy > measurement.y;
    if ('x' in measurement) return dx > measurement.x;
    if ('y' in measurement) return dy > measurement.y;
    return false;
}

/** 超過啟動距離的樣本：再一個樣本或按下 50ms 後才算（焦點剛切換時的第一個移動可能是舊的或合併過的） */
export function shouldActivateTabDragFromDistanceSample({ elapsedMs, overThresholdSampleCount }: { elapsedMs: number; overThresholdSampleCount: number }): boolean {
    return elapsedMs >= TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS || overThresholdSampleCount >= TAB_DRAG_CONFIRMED_DISTANCE_SAMPLE_COUNT;
}

/** 進行中的分頁拖曳（含還沒開始的按下）；版面卸載時全部結束 */
export class TabDragGestures {
    private readonly live = new Set<{ terminate(): void; cancel(): void }>();
    private mounted = true;

    /** onSettled：每次拖曳結束或取消、dnd-kit 的回呼跑完之後呼叫（dnd-kit 剛開始就取消時可能不呼叫 onDragCancel，擁有者在這裡補收尾） */
    constructor(private readonly onSettled?: () => void) {}

    /** sensor 結束或取消後呼叫 */
    settle(): void {
        if (this.mounted) this.onSettled?.();
    }

    add(gesture: { terminate(): void; cancel(): void }): boolean {
        if (!this.mounted) return false;
        this.live.add(gesture);
        return true;
    }

    remove(gesture: { terminate(): void; cancel(): void }): void {
        this.live.delete(gesture);
    }

    mount(): void {
        this.mounted = true;
    }

    /** 漏接拖曳結束：取消進行中的拖曳（照一般取消呼叫回呼、還原） */
    cancelAll(): void {
        for (const gesture of [...this.live]) gesture.cancel();
    }

    /** 版面卸載：立即結束全部拖曳，不呼叫任何回呼 */
    terminateAll(): void {
        this.mounted = false;
        for (const gesture of [...this.live]) gesture.terminate();
        this.live.clear();
    }
}

export type TabDragPointerSensorOptions = PointerSensorOptions & { gestures?: TabDragGestures };

export class TabDragPointerSensor implements SensorInstance {
    static activators: Activators<TabDragPointerSensorOptions> = [
        {
            eventName: 'onPointerDown',
            handler: ({ nativeEvent: event }: ReactPointerEvent, { onActivation }: TabDragPointerSensorOptions): boolean => {
                if (!event.isPrimary || event.button !== 0) return false;
                onActivation?.({ event });
                return true;
            },
        },
    ];

    autoScrollEnabled = true;

    private activated = false;
    private ended = false;
    private readonly document: Document;
    private readonly initialCoordinates: PointerCoordinates;
    private readonly pointerDownTime = performance.now();
    private readonly props: SensorProps<TabDragPointerSensorOptions>;
    private readonly pointerId: number | null;
    private releaseKeyboard: (() => void) | null = null;
    private documentListenersTimer: number | null = null;
    private endTimer: number | null = null;
    /** 最後一次交給 dnd-kit 的指標位置 */
    private lastCoordinates: PointerCoordinates;
    private readonly documentListeners = new ListenerBag();
    private readonly pointerListeners = new ListenerBag();
    private readonly windowListeners = new ListenerBag();
    private overThresholdSampleCount = 0;
    private timeoutId: number | null = null;

    constructor(props: SensorProps<TabDragPointerSensorOptions>) {
        this.props = props;
        const downPointerId = (props.event as Partial<PointerEvent>).pointerId;
        this.pointerId = typeof downPointerId === 'number' ? downPointerId : null;
        this.document = getOwnerDocument(props.event.target);
        const pointerDownCoordinates = getPointerCoordinates(props.event);
        this.initialCoordinates = pointerDownCoordinates ?? DEFAULT_COORDINATES;
        this.lastCoordinates = this.initialCoordinates;
        // 取代上一次拖曳的指標（上一次的要留到 onDragEnd 讀完）
        recordTabDragPointer(pointerDownCoordinates);
        this.handleStart = this.handleStart.bind(this);
        this.handleMove = this.handleMove.bind(this);
        this.handleEnd = this.handleEnd.bind(this);
        this.handleCancel = this.handleCancel.bind(this);
        this.handleKeydown = this.handleKeydown.bind(this);
        this.handlePointerUp = this.handlePointerUp.bind(this);
        this.handlePointerCancel = this.handlePointerCancel.bind(this);
        this.handlePointerDown = this.handlePointerDown.bind(this);
        this.removeTextSelection = this.removeTextSelection.bind(this);
        // 版面已卸載（或正在卸載）：不開始
        if (props.options.gestures && !props.options.gestures.add(this)) {
            this.ended = true;
            return;
        }
        this.attach();
    }

    private attach(): void {
        const win = this.document.defaultView;
        const { activationConstraint, bypassActivationConstraint } = this.props.options;
        // capture：別的元素攔下指標事件時也收得到
        this.pointerListeners.add(win, 'pointermove', this.handleMove, { capture: true, passive: false });
        this.pointerListeners.add(win, 'pointerup', this.handlePointerUp, { capture: true });
        this.pointerListeners.add(win, 'pointercancel', this.handlePointerCancel, { capture: true });
        this.pointerListeners.add(win, 'pointerdown', this.handlePointerDown, { capture: true });
        this.windowListeners.add(win, 'resize', this.handleCancel);
        this.windowListeners.add(win, 'dragstart', preventDefault);
        this.windowListeners.add(win, 'visibilitychange', this.handleCancel);
        this.windowListeners.add(win, 'contextmenu', preventDefault);
        this.windowListeners.add(win, 'blur', this.handleCancel);
        this.windowListeners.add(win, 'focus', this.handleCancel);
        this.documentListeners.add(this.document, 'keydown', this.handleKeydown);

        if (!activationConstraint) {
            this.handleStart();
            return;
        }
        if (bypassActivationConstraint?.({ activeNode: this.props.activeNode, event: this.props.event, options: this.props.options })) {
            this.handleStart();
            return;
        }
        if (isDelayConstraint(activationConstraint)) {
            this.timeoutId = window.setTimeout(this.handleStart, activationConstraint.delay);
            this.handlePending(activationConstraint);
            return;
        }
        this.handlePending(activationConstraint);
    }

    private detach(): void {
        this.ended = true;
        this.pointerListeners.removeAll();
        this.windowListeners.removeAll();
        this.releaseKeyboard?.();
        this.releaseKeyboard = null;
        // 放開後那一下點擊還要擋：文件層的監聽晚一點才拿掉
        this.documentListenersTimer = window.setTimeout(() => {
            this.documentListenersTimer = null;
            this.documentListeners.removeAll();
            this.props.options.gestures?.remove(this);
        }, 50);
        if (this.timeoutId !== null) {
            window.clearTimeout(this.timeoutId);
            this.timeoutId = null;
        }
    }

    /** 漏接結束時由 TabDragGestures 取消 */
    cancel(): void {
        this.handleCancel();
    }

    /** 版面卸載：立即拿掉全部監聽，不呼叫任何回呼 */
    terminate(): void {
        this.ended = true;
        this.pointerListeners.removeAll();
        this.windowListeners.removeAll();
        this.documentListeners.removeAll();
        this.releaseKeyboard?.();
        this.releaseKeyboard = null;
        if (this.documentListenersTimer !== null) {
            window.clearTimeout(this.documentListenersTimer);
            this.documentListenersTimer = null;
        }
        if (this.endTimer !== null) {
            window.clearTimeout(this.endTimer);
            this.endTimer = null;
        }
        if (this.timeoutId !== null) {
            window.clearTimeout(this.timeoutId);
            this.timeoutId = null;
        }
        this.props.options.gestures?.remove(this);
    }

    private isOwnPointer(event: Event): boolean {
        if (this.pointerId === null) return true;
        const { pointerId } = event as Partial<PointerEvent>;
        return typeof pointerId !== 'number' || pointerId === this.pointerId;
    }

    private handlePending(constraint: PointerActivationConstraint, offset?: PointerCoordinates): void {
        this.props.onPending(this.props.active, constraint, this.initialCoordinates, offset);
    }

    private handleStart(): void {
        if (this.activated || this.ended) return;
        this.activated = true;
        this.documentListeners.add(this.document, 'click', stopPropagation, { capture: true });
        this.removeTextSelection();
        this.documentListeners.add(this.document, 'selectionchange', this.removeTextSelection);
        // D12：開始拖曳後按鍵都不往下傳，Esc 優先取消拖曳；漏接放開時也取消
        this.releaseKeyboard = installDragKeyboardGuard({ pointerId: this.pointerId, onCancel: this.handleCancel });
        this.props.onStart(this.initialCoordinates);
    }

    private handleMove(event: PointerEvent): void {
        if (this.ended || !this.isOwnPointer(event)) return;
        // 沒有按鍵的移動：放開被漏接了（還沒開始的也一樣），取消
        if (event.buttons === 0) {
            this.handleCancel();
            return;
        }
        const coordinates = getPointerCoordinates(event);
        const { activationConstraint } = this.props.options;
        if (!coordinates) return;
        recordTabDragPointer(coordinates);
        const delta = subtractCoordinates(this.initialCoordinates, coordinates);

        if (!this.activated && activationConstraint) {
            if (isDistanceConstraint(activationConstraint)) {
                if (activationConstraint.tolerance != null && hasExceededDistance(delta, activationConstraint.tolerance)) {
                    this.handleCancel();
                    return;
                }
                if (hasExceededDistance(delta, activationConstraint.distance)) {
                    this.overThresholdSampleCount += 1;
                    if (
                        shouldActivateTabDragFromDistanceSample({
                            elapsedMs: performance.now() - this.pointerDownTime,
                            overThresholdSampleCount: this.overThresholdSampleCount,
                        })
                    ) {
                        this.handleStart();
                        return;
                    }
                } else {
                    this.overThresholdSampleCount = 0;
                }
            }
            if (isDelayConstraint(activationConstraint) && hasExceededDistance(delta, activationConstraint.tolerance)) {
                this.handleCancel();
                return;
            }
            this.handlePending(activationConstraint, delta);
            return;
        }

        if (event.cancelable) event.preventDefault();
        this.lastCoordinates = coordinates;
        this.props.onMove(coordinates);
    }

    private handlePointerUp(event: PointerEvent): void {
        if (this.ended || !this.isOwnPointer(event)) return;
        // 最後一次移動之後可能沒有再移動就放開：落點照放開的位置判定
        const coordinates = getPointerCoordinates(event);
        if (coordinates) recordTabDragPointer(coordinates);
        const last = this.lastCoordinates;
        if (this.activated && coordinates && (coordinates.x !== last.x || coordinates.y !== last.y)) {
            // 放開的位置和最後一次移動不同：先移到放開的位置，等 dnd-kit 照這個位置重算落點（同一個 task 內的 render 與 effect），
            // 下一個 task 再結束，預覽、插入線與實際放下都照放開的位置
            this.detach();
            this.props.onMove(coordinates);
            this.endTimer = window.setTimeout(() => {
                this.endTimer = null;
                try {
                    this.props.onEnd();
                } finally {
                    this.props.options.gestures?.settle();
                }
            }, 0);
            return;
        }
        this.handleEnd();
    }

    // 同一根指標又按下：上一次的放開漏接了
    private handlePointerDown(event: PointerEvent): void {
        if (this.ended || !this.isOwnPointer(event)) return;
        this.handleCancel();
    }

    private handlePointerCancel(event: PointerEvent): void {
        if (this.ended || !this.isOwnPointer(event)) return;
        this.handleCancel();
    }

    private handleEnd(): void {
        if (this.ended) return;
        this.detach();
        if (!this.activated) this.props.onAbort(this.props.active);
        try {
            this.props.onEnd();
        } finally {
            this.props.options.gestures?.settle();
        }
    }

    private handleCancel(): void {
        if (this.ended) return;
        this.detach();
        if (!this.activated) this.props.onAbort(this.props.active);
        try {
            this.props.onCancel();
        } finally {
            this.props.options.gestures?.settle();
        }
    }

    private handleKeydown(event: KeyboardEvent): void {
        if (event.code !== 'Escape' && event.key !== 'Escape') return;
        // 結束後還留 50ms 的監聽（擋放開後的點擊）：這段時間的 Esc 不是取消拖曳，不攔；
        // 開始拖曳後的 Esc 由 drag-keyboard-guard 處理，到不了這裡
        if (this.ended || this.activated) return;
        // D5：這一下 Esc 用來取消拖曳，不算成「雙擊 Esc 全部刪單」的第一下；只有 code 是 Escape 的也清掉等待中的第一下
        event.preventDefault();
        consumeDragEscape();
        this.handleCancel();
    }

    private removeTextSelection(): void {
        this.document.getSelection()?.removeAllRanges();
    }
}

function preventDefault(event: Event): void {
    event.preventDefault();
}

function stopPropagation(event: Event): void {
    event.stopPropagation();
}
