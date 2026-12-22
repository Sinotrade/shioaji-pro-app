// src/lib/grid-resize.ts — widening a panel moves its right-hand neighbours sideways.
import type { Compactor, Layout, LayoutItem } from 'react-grid-layout';
import { cloneLayout, cloneLayoutItem, verticalCompactor } from 'react-grid-layout/core';

const rowsOverlap = (a: LayoutItem, b: LayoutItem) => a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 面板 id 從 start 版面拉成 w×h 後的版面。右邊的面板先整串往右讓位；右邊沒有空位時，
 * 從最靠近的開始變窄，最窄到 minW；全部最窄仍放不下，就維持 react-grid-layout 原本的
 * 做法（往下推）。只有右下角一個拉把，所以只處理右側。
 *
 * 每次都從手勢開始時的 start 計算，不是接著上一步算：拉回去時鄰居一定回到原位。
 */
export function resizePushingRight(start: Layout, id: string, w: number, h: number, cols: number): LayoutItem[] {
    const active = start.find(item => item.i === id);
    if (!active) return verticalCompactor.compact(cloneLayout(start), cols);
    const edge = active.x + active.w;
    const resized: LayoutItem = { ...active, w, h };
    const pushed = w > active.w ? pushRight(start.filter(item => item.i !== id && item.x >= edge), resized, cols) : null;
    // compact 往下推時會直接改傳入的項目，start 還要給下一步用，所以先複製
    return verticalCompactor.compact(cloneLayout(start.map(item => item.i === id ? resized : pushed?.get(item.i) ?? item)), cols);
}

/** 右側面板的新位置與寬度；放不下時回傳 null。輸入不重疊，所以同列的兩個面板一定一左一右。 */
function pushRight(panels: LayoutItem[], active: LayoutItem, cols: number): Map<string, LayoutItem> | null {
    const ordered = panels.map(cloneLayoutItem).sort((a, b) => a.x - b.x);
    const nodes = ordered.map((item, index) => ({
        item,
        fullW: item.w,
        // 視窗窄時，面板可能本來就比 minW 窄；不因為讓位而變寬
        minW: Math.min(item.w, item.minW ?? 1),
        leftOf: ordered.slice(0, index).filter(other => rowsOverlap(other, item)),
        rightOf: ordered.slice(index + 1).filter(other => rowsOverlap(other, item)),
        /** 後面的面板都不變窄時，這個面板右緣最多能到哪裡 */
        limit: cols,
    }));
    const limitOf = new Map<LayoutItem, number>();
    for (const node of [...nodes].reverse()) {
        node.limit = Math.min(cols, ...node.rightOf.map(other => limitOf.get(other)! - other.w));
        limitOf.set(node.item, node.limit);
    }
    for (const { item, leftOf, minW, limit } of nodes) {
        if (rowsOverlap(active, item)) item.x = Math.max(item.x, active.x + active.w);
        for (const other of leftOf) item.x = Math.max(item.x, other.x + other.w);
        item.w = Math.max(minW, Math.min(item.w, limit - item.x));
        if (item.x + item.w > cols) return null;
    }
    // 同一欄的 minW 不同時，minW 較小的面板補滿到右邊鄰居，不留縫
    for (const { item, rightOf, fullW } of [...nodes].reverse()) {
        item.w = Math.min(fullW, Math.min(cols, ...rightOf.map(other => other.x)) - item.x);
    }
    return new Map(ordered.map(item => [item.i, item]));
}

/** 縮放期間給 react-grid-layout 用：每一步只取被拉的面板目前的寬高，其他面板都從 start 重算。 */
export function resizeCompactor(start: Layout, id: string): Compactor {
    const known = new Set(start.map(item => item.i));
    return {
        ...verticalCompactor,
        compact(layout, cols) {
            const active = layout.find(item => item.i === id);
            // 手勢中途換了版面（面板增減）：start 已經不適用
            if (!active || layout.length !== known.size || layout.some(item => !known.has(item.i))) {
                return verticalCompactor.compact(layout, cols);
            }
            const next = new Map(resizePushingRight(start, id, active.w, active.h, cols).map(item => [item.i, item]));
            return layout.map(item => next.get(item.i)!);
        },
    };
}
