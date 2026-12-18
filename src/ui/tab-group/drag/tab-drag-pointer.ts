// src/ui/tab-group/drag/tab-drag-pointer.ts — 拖曳中的指標位置：直接記 pointer 座標（dnd-kit 的 delta 會被分頁列的捲動影響）。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drag-pointer.ts

import type { DragEndEvent, DragMoveEvent, DragOverEvent } from '@dnd-kit/core';

type DragPointerEvent = Pick<DragMoveEvent | DragOverEvent | DragEndEvent, 'activatorEvent' | 'delta' | 'active'>;

export interface DragPointer {
    x: number;
    y: number;
}

let recordedPointer: DragPointer | null = null;

export function recordTabDragPointer(point: DragPointer | null): void {
    recordedPointer = point;
}

/** 指標位置：分頁在分頁列裡不跟著移動，用它的位置找不到分割落點 */
export function getDragPointer(event: DragPointerEvent): DragPointer | null {
    if (recordedPointer) return recordedPointer;
    const activator = event.activatorEvent as { clientX?: unknown; clientY?: unknown } | null;
    if (activator && typeof activator.clientX === 'number' && typeof activator.clientY === 'number') {
        return { x: activator.clientX + event.delta.x, y: activator.clientY + event.delta.y };
    }
    const initial = event.active.rect.current.initial;
    if (!initial) return null;
    return { x: initial.left + initial.width / 2 + event.delta.x, y: initial.top + initial.height / 2 + event.delta.y };
}
