// src/ui/tab-group/drag/tab-drop-displayed-order.ts — 放開時算新的分頁順序、放到別的 group 時插在第幾個。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drop-displayed-order.ts
// 和 Orca 的差異：Pro 沒有固定在最前面的分頁（Orca 的 bot Home），畫出來的順序就是 tabOrder

/** 在同一個 group 把 activeId 移到 overId 旁邊之後的順序；沒有移動或找不到分頁時回傳 null */
export function reorderWithinDisplayedOrder<T extends string>(displayedOrder: readonly T[], activeId: T, overId: T, side: 'left' | 'right'): T[] | null {
    const overIndex = displayedOrder.indexOf(overId);
    const oldIndex = displayedOrder.indexOf(activeId);
    if (overIndex === -1 || oldIndex === -1) return null;
    const rawInsertIndex = overIndex + (side === 'right' ? 1 : 0);
    // 往後移時，先拿掉來源分頁，目標位置會往前一格
    const nextIndex = oldIndex < rawInsertIndex ? rawInsertIndex - 1 : rawInsertIndex;
    if (oldIndex === nextIndex) return null;
    const nextOrder = displayedOrder.filter((id) => id !== activeId);
    nextOrder.splice(nextIndex, 0, activeId);
    return nextOrder;
}

/** 從別的 group 拖來的分頁放在這個 group 的第幾個：插在畫在它後面的那個分頁之前，沒有就放最後 */
export function storedIndexForDisplayedDrop<T extends string>(storedOrder: readonly T[], displayedOrder: readonly T[], overId: T, side: 'left' | 'right'): number {
    const overIndex = displayedOrder.indexOf(overId);
    if (overIndex === -1) return storedOrder.length;
    const beforeId = displayedOrder[overIndex + (side === 'right' ? 1 : 0)];
    const index = beforeId === undefined ? -1 : storedOrder.indexOf(beforeId);
    return index === -1 ? storedOrder.length : index;
}
