// src/ui/tab-group/drag/tab-drag-pointer-sensor.ts — 分頁拖曳的 pointer sensor：主鍵按下、移動超過 12px，
// 且第二個超過的樣本或 50ms 後才開始（焦點剛切換時第一個移動常是舊值）；拖曳中擋掉原生拖放、右鍵選單、文字選取，
// 放開後那一下點擊不傳下去；Esc、視窗縮放、隱藏、失焦都取消。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drag-pointer-sensor.ts
// 和 Orca 的差異（D5）：用掉的 Esc 呼叫 preventDefault（不 stopPropagation），不算成「雙擊 Esc 全部刪單」的第一下

import type { PointerEvent as ReactPointerEvent } from 'react';
import type {
    Activators,
    DistanceMeasurement,
    PointerActivationConstraint,
    PointerSensorOptions,
    SensorInstance,
    SensorProps,
} from '@dnd-kit/core';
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

export class TabDragPointerSensor implements SensorInstance {
    static activators: Activators<PointerSensorOptions> = [
        {
            eventName: 'onPointerDown',
            handler: ({ nativeEvent: event }: ReactPointerEvent, { onActivation }: PointerSensorOptions): boolean => {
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
    private readonly props: SensorProps<PointerSensorOptions>;
    private readonly documentListeners = new ListenerBag();
    private readonly pointerListeners = new ListenerBag();
    private readonly windowListeners = new ListenerBag();
    private overThresholdSampleCount = 0;
    private timeoutId: number | null = null;

    constructor(props: SensorProps<PointerSensorOptions>) {
        this.props = props;
        this.document = getOwnerDocument(props.event.target);
        const pointerDownCoordinates = getPointerCoordinates(props.event);
        this.initialCoordinates = pointerDownCoordinates ?? DEFAULT_COORDINATES;
        // 取代上一次拖曳的指標（上一次的要留到 onDragEnd 讀完）
        recordTabDragPointer(pointerDownCoordinates);
        this.handleStart = this.handleStart.bind(this);
        this.handleMove = this.handleMove.bind(this);
        this.handleEnd = this.handleEnd.bind(this);
        this.handleCancel = this.handleCancel.bind(this);
        this.handleKeydown = this.handleKeydown.bind(this);
        this.removeTextSelection = this.removeTextSelection.bind(this);
        this.attach();
    }

    private attach(): void {
        const win = this.document.defaultView;
        const { activationConstraint, bypassActivationConstraint } = this.props.options;
        this.pointerListeners.add(this.document, 'pointermove', this.handleMove, { passive: false });
        this.pointerListeners.add(this.document, 'pointerup', this.handleEnd);
        this.pointerListeners.add(this.document, 'pointercancel', this.handleCancel);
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
        // 放開後那一下點擊還要擋：文件層的監聽晚一點才拿掉
        window.setTimeout(this.documentListeners.removeAll, 50);
        if (this.timeoutId !== null) {
            window.clearTimeout(this.timeoutId);
            this.timeoutId = null;
        }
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
        this.props.onStart(this.initialCoordinates);
    }

    private handleMove(event: PointerEvent): void {
        if (this.ended) return;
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
        this.props.onMove(coordinates);
    }

    private handleEnd(): void {
        if (this.ended) return;
        this.detach();
        if (!this.activated) this.props.onAbort(this.props.active);
        this.props.onEnd();
    }

    private handleCancel(): void {
        if (this.ended) return;
        this.detach();
        if (!this.activated) this.props.onAbort(this.props.active);
        this.props.onCancel();
    }

    private handleKeydown(event: KeyboardEvent): void {
        if (event.code !== 'Escape' && event.key !== 'Escape') return;
        // 結束後還留 50ms 的監聽（擋放開後的點擊）：這段時間的 Esc 不是取消拖曳，不攔
        if (this.ended) return;
        // D5：這一下 Esc 用來取消拖曳，不算成「雙擊 Esc 全部刪單」的第一下
        event.preventDefault();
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
