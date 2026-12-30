import type { Layout, LayoutItem } from 'react-grid-layout';
import { bottom, cloneLayoutItem, correctBounds, verticalCompactor } from 'react-grid-layout/core';
import { BLOCK_META, GRID_LEGACY_COLS, GRID_LEGACY_SCALE, toRenderGeom, type Workspace } from './workspace';

export const NARROW_GRID_WIDTH = 640;
export const GRID_ROW_HEIGHT = 30;
export const GRID_GAP = 6;

/** 高度 height 的格線區放得下幾列（容器上下 padding 與列距都是 GRID_GAP）；量不到時回傳 null */
export function gridViewportRows(height: number | undefined): number | null {
    return height ? Math.max(1, Math.floor((height - GRID_GAP) / (GRID_ROW_HEIGHT + GRID_GAP))) : null;
}

/**
 * 自動滿版的列高：讓整個版面剛好等於 height。面板最多縮到最小高度的 85%
 * （minH × 36 × 0.85；五檔在這個高度仍完整），放不下時停在那個列高，照常捲動。
 * 只供顯示，layout 的列數不變。
 */
const FILL_MIN_RATIO = 0.85;
export function fillRowHeight(layout: Layout, height: number | undefined, blocks: Workspace['blocks'] = []): number {
    const rows = bottom(layout);
    if (!height || rows === 0) return GRID_ROW_HEIGHT;
    const base = GRID_ROW_HEIGHT + GRID_GAP;
    const typeOf = new Map(blocks.map(block => [block.id, block.type]));
    // 舊版面的項目可能沒有 minH：用面板種類的最小高度
    const minH = (item: LayoutItem) => item.minH ?? BLOCK_META[typeOf.get(item.i)!]?.defaultSize.minH ?? 1;
    const min = Math.max(...layout.map(item => Math.min(base, (base * FILL_MIN_RATIO * minH(item)) / item.h)));
    return Math.max(min, (height - GRID_GAP) / rows - 0.001) - GRID_GAP;
}

export function gridDensity(width: number): number {
    return width < 1800 ? 1 : width < 2800 ? 2 : width < 3900 ? 3 : 4;
}

export function desktopGridLayout(workspace: Workspace, width: number, density: number): Layout {
    const cols = GRID_LEGACY_COLS * density;
    const colW = width > 0 ? width / cols : 53;
    const typeOf = new Map(workspace.blocks.map(block => [block.id, block.type]));
    return workspace.layout.map(item => {
        const type = typeOf.get(item.i);
        const meta = type && BLOCK_META[type];
        const minPx = (meta?.defaultSize.minW ?? 3) * (1280 / GRID_LEGACY_COLS);
        return { ...item, ...toRenderGeom(item, density), minW: Math.min(Math.max(1, Math.ceil(minPx / colW)), cols) };
    });
}

/** Display only: never pass this projection to storeGridLayout. */
export function projectNarrowGridLayout(layout: Layout, childIds: readonly string[], cols: number): Layout {
    const ordered = [...normalizeGridLayout(layout, childIds, cols)]
        .sort((left, right) => left.y - right.y || left.x - right.x);
    let y = 0;
    return ordered.map(item => {
        const row = { ...item, x: 0, y, w: cols, minW: cols, maxW: cols, static: true, isDraggable: false, isResizable: false };
        y += item.h;
        return row;
    });
}

/** Match RGL's child-key order and its public bounds/compaction rules. */
export function normalizeGridLayout(layout: Layout, childIds: readonly string[], cols: number): Layout {
    const byId = new Map(layout.map(item => [item.i, item]));
    const ordered: LayoutItem[] = [];
    for (const id of childIds) {
        const item = byId.get(id);
        ordered.push(item ? cloneLayoutItem(item) : { i: id, x: 0, y: bottom(ordered), w: 1, h: 1 });
    }
    return verticalCompactor.compact(correctBounds(ordered, { cols }), cols);
}

/** Metadata and array order are not geometry; every child identity must match. */
export function sameGridGeometry(left: Layout, right: Layout): boolean {
    if (left.length !== right.length) return false;
    const remaining = new Map(right.map(item => [item.i, item]));
    if (remaining.size !== right.length) return false;
    return left.every(item => {
        const other = remaining.get(item.i);
        remaining.delete(item.i);
        return !!other && item.x === other.x && item.y === other.y && item.w === other.w && item.h === other.h;
    });
}

/**
 * Preserve stored precision when RGL only acknowledges a rounded render.
 *
 * 有變動的面板存成目前視窗的格線，沒變動的鄰居保留較細的原值。兩者在畫面上共用一條邊時，
 * 存檔的邊要讓到鄰居的原值，否則存檔會重疊，換到較寬的視窗時鄰居就被往下推。
 * 讓開的量不到半格，在目前視窗畫出來的位置不變。
 */
export function storeGridLayout(current: Layout, next: Layout, density: number): LayoutItem[] | undefined {
    const fromRender = GRID_LEGACY_SCALE / density;
    const previous = new Map(current.map(item => [item.i, item]));
    /** 沒變動的面板：畫面上的位置與存檔原值 */
    const kept = new Map<string, { rendered: LayoutItem; prior: LayoutItem }>();
    for (const item of next) {
        const prior = previous.get(item.i);
        if (!prior) continue;
        const rendered = toRenderGeom(prior, density);
        if (rendered.x === item.x && rendered.w === item.w && prior.y === item.y && prior.h === item.h) kept.set(item.i, { rendered: item, prior });
    }
    if (kept.size === next.length && next.length === current.length) return undefined;
    return next.map(item => {
        const same = kept.get(item.i);
        if (same) return same.prior;
        let left = Math.round(item.x * fromRender);
        let right = Math.round((item.x + item.w) * fromRender);
        for (const { rendered, prior } of kept.values()) {
            if (rendered.y >= item.y + item.h || item.y >= rendered.y + rendered.h) continue;
            if (rendered.x + rendered.w === item.x) left = Math.max(left, prior.x + prior.w);
            if (rendered.x === item.x + item.w) right = Math.min(right, prior.x);
        }
        return { ...(previous.get(item.i) ?? {}), i: item.i, x: left, y: item.y, w: Math.max(1, right - left), h: item.h };
    });
}
