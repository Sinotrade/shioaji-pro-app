import type { LayoutItem } from 'react-grid-layout';
import { cloneLayout, verticalCompactor } from 'react-grid-layout/core';
import { describe, expect, it } from 'vitest';
import { resizeCompactor, resizePushingRight } from './grid-resize';
import { desktopGridLayout, gridDensity, normalizeGridLayout, storeGridLayout } from './workspace-grid';
import { LAYOUT_PRESETS, standardWorkspace, toRenderGeom, type Workspace } from './workspace';

const cell = (i: string, x: number, y: number, w: number, h: number, minW = 1): LayoutItem => ({ i, x, y, w, h, minW });
const geometry = (layout: readonly LayoutItem[]) => Object.fromEntries(layout.map(({ i, x, y, w, h }) => [i, [x, y, w, h]]));
const byId = (layout: readonly LayoutItem[], id: string) => layout.find(item => item.i === id)!;
/** react-grid-layout 原本的結果；compact 會改傳入的項目，所以先複製 */
const vertical = (layout: readonly LayoutItem[], cols: number) => verticalCompactor.compact(cloneLayout(layout), cols);
const overlaps = (layout: readonly LayoutItem[]) => layout.some((a, index) => layout.slice(index + 1).some(b =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
/** 存檔直接換算成畫面座標，不經過壓實 */
const storeRender = (workspace: Workspace, density: number) => workspace.layout.map(item => ({ ...item, ...toRenderGeom(item, density) }));
const rendered = (workspace: Workspace, width = 1920, density = 2) =>
    normalizeGridLayout(desktopGridLayout(workspace, width, density), workspace.blocks.map(block => block.id), 24 * density);

describe('標準看盤：先縮窄右欄，再拉寬自選', () => {
    const base = rendered(standardWorkspace(26));
    /** 右欄（閃電）往左縮窄 4 欄，右邊留下空位 */
    const roomy = resizePushingRight(base, 'flash-0', byId(base, 'flash-0').w - 4, byId(base, 'flash-0').h, 48);
    const widen = (by: number) => {
        const watchlist = byId(roomy, 'watchlist-0');
        return resizePushingRight(roomy, 'watchlist-0', watchlist.w + by, watchlist.h, 48);
    };

    it('右邊的面板整串往右移，寬度不變，沒有面板往下掉', () => {
        for (const by of [1, 2, 3, 4]) {
            const next = widen(by);
            for (const item of roomy) {
                expect(byId(next, item.i)).toMatchObject(item.i === 'watchlist-0'
                    ? { x: item.x, y: item.y, w: item.w + by }
                    : { x: item.x + by, y: item.y, w: item.w });
            }
        }
    });

    it('原本的垂直排列會把當日走勢推到自選下面（問題重現）', () => {
        const watchlist = byId(roomy, 'watchlist-0');
        const old = vertical(roomy.map(item => item === watchlist ? { ...item, w: item.w + 4 } : item), 48);
        expect(byId(old, 'intraday-0').y).toBeGreaterThanOrEqual(watchlist.h);
    });

    it('空位用完後相鄰的中欄變窄，其他欄寬不變、不往下掉', () => {
        const next = widen(5);
        for (const id of ['intraday-0', 'depth-0', 'tape-0']) {
            expect(byId(next, id)).toMatchObject({ x: byId(roomy, id).x + 5, y: byId(roomy, id).y, w: byId(roomy, id).w - 1 });
        }
        for (const id of ['chart-0', 'dock-0', 'flash-0']) {
            expect(byId(next, id)).toMatchObject({ x: byId(roomy, id).x + 4, y: byId(roomy, id).y, w: byId(roomy, id).w });
        }
    });

    it('全部縮到最小前都不往下掉；再拉寬才照原本的方式往下推', () => {
        let dropped = false;
        for (let by = 1; by <= 48 - byId(roomy, 'watchlist-0').w; by++) {
            const next = widen(by);
            expect(overlaps(next)).toBe(false);
            const moved = roomy.some(item => byId(next, item.i).y > item.y);
            if (dropped) expect(moved).toBe(true);
            dropped = moved;
            if (!moved) for (const item of next) expect(item.w).toBeGreaterThanOrEqual(Math.min(item.minW ?? 1, byId(roomy, item.i).w));
        }
        expect(dropped).toBe(true);
    });

    it('按著滑鼠拉回去，鄰居回到一模一樣的位置與寬度', () => {
        const compactor = resizeCompactor(roomy, 'watchlist-0');
        const width = byId(roomy, 'watchlist-0').w;
        let current = roomy;
        for (const w of [width + 3, width + 12, width + 30, width + 8, width + 1, width]) {
            // RGL 的每一步：上一步的結果，加上被拉面板的新寬度
            current = compactor.compact(current.map(item => item.i === 'watchlist-0' ? { ...item, w } : item), 48);
        }
        expect(geometry(current)).toEqual(geometry(roomy));
    });
});

describe('resizePushingRight', () => {
    it('高度不同的欄一路往右推，只推到真的碰到的面板', () => {
        const start = [
            cell('a', 0, 0, 4, 6), cell('b', 4, 0, 4, 3), cell('c', 4, 3, 4, 3), // b、c 疊在同一欄
            cell('tall', 9, 0, 4, 4), cell('low', 9, 4, 4, 2), cell('far', 20, 0, 4, 6), cell('below', 0, 6, 24, 2),
        ];
        // 只碰到 b、c 與它們的鄰居；far 前面還有空位，不動
        expect(geometry(resizePushingRight(start, 'a', 7, 6, 24))).toEqual({
            a: [0, 0, 7, 6], b: [7, 0, 4, 3], c: [7, 3, 4, 3], tall: [11, 0, 4, 4], low: [11, 4, 4, 2],
            far: [20, 0, 4, 6], below: [0, 6, 24, 2],
        });
    });

    it('只推同一排的面板，沒有蓋到的那一排不動', () => {
        const start = [cell('a', 0, 0, 4, 3), cell('b', 4, 0, 4, 3), cell('c', 0, 3, 4, 3), cell('d', 4, 3, 4, 3)];
        expect(geometry(resizePushingRight(start, 'a', 6, 3, 12))).toEqual({
            a: [0, 0, 6, 3], b: [6, 0, 4, 3], c: [0, 3, 4, 3], d: [4, 3, 4, 3],
        });
    });

    it('沒有空位時最近的先變窄，到 minW 後才輪到下一個', () => {
        const start = [cell('a', 0, 0, 4, 4), cell('b', 4, 0, 4, 4, 3), cell('c', 8, 0, 4, 4, 2)];
        expect(geometry(resizePushingRight(start, 'a', 5, 4, 12))).toMatchObject({ b: [5, 0, 3, 4], c: [8, 0, 4, 4] });
        expect(geometry(resizePushingRight(start, 'a', 7, 4, 12))).toMatchObject({ b: [7, 0, 3, 4], c: [10, 0, 2, 4] });
        // 全部最窄仍放不下：和原本的做法相同
        expect(geometry(resizePushingRight(start, 'a', 8, 4, 12)))
            .toEqual(geometry(vertical([{ ...start[0]!, w: 8 }, start[1]!, start[2]!], 12)));
    });

    it('同一欄 minW 不同時不留縫；本來就比 minW 窄的面板不會變寬', () => {
        const start = [cell('a', 0, 0, 4, 6), cell('b', 4, 0, 5, 3, 4), cell('c', 4, 3, 5, 3, 2), cell('d', 9, 0, 3, 6, 1), cell('e', 12, 0, 2, 6, 5)];
        const next = resizePushingRight(start, 'a', 6, 6, 14);
        expect(geometry(next)).toEqual({ a: [0, 0, 6, 6], b: [6, 0, 4, 3], c: [6, 3, 4, 3], d: [10, 0, 2, 6], e: [12, 0, 2, 6] });
    });

    it('改高度與縮窄和原本的垂直排列相同，不拉回其他面板', () => {
        for (const { workspace } of LAYOUT_PRESETS) {
            const start = rendered(workspace);
            for (const target of start) for (const [w, h] of [[target.w, target.h + 3], [target.w, target.h - 1], [target.w - 1, target.h], [target.w - 1, target.h + 2]] as const) {
                expect(geometry(resizePushingRight(start, target.i, w, h, 48)))
                    .toEqual(geometry(vertical(start.map(item => item === target ? { ...item, w, h } : item), 48)));
            }
        }
    });

    it('所有內建版面、每個面板、每種寬度：不重疊、不超出、不改輸入；高度不變又放得下時沒有面板往下掉', () => {
        for (const { workspace } of LAYOUT_PRESETS) for (const [width, density] of [[1280, 1], [1920, 2], [2900, 3]] as const) {
            const cols = 24 * density;
            const start = rendered(workspace, width, density);
            const before = structuredClone(start);
            for (const target of start) for (let w = target.w + 1; w <= cols - target.x; w++) {
                const next = resizePushingRight(start, target.i, w, target.h, cols);
                expect(overlaps(next)).toBe(false);
                expect(next.every(item => item.x >= 0 && item.x + item.w <= cols)).toBe(true);
                expect(byId(next, target.i).w).toBe(w);
                const squeezed = start.some(item => item.i !== target.i && (byId(next, item.i).x !== item.x || byId(next, item.i).w !== item.w));
                if (squeezed) expect(next.every(item => item.y <= byId(start, item.i).y)).toBe(true);
            }
            expect(start).toEqual(before);
        }
    });

    it('手勢中途面板增減時退回垂直排列', () => {
        const start = [cell('a', 0, 0, 4, 4), cell('b', 4, 0, 4, 4)];
        const layout = [{ ...start[0]!, w: 6 }, cell('new', 4, 0, 4, 4)];
        expect(geometry(resizeCompactor(start, 'a').compact(layout, 12))).toEqual(geometry(vertical(layout, 12)));
    });
});

describe('不同寬度的視窗之間來回', () => {
    const drawn = (workspace: Workspace, width: number) => rendered(workspace, width, gridDensity(width));
    /** 在 width 寬的視窗把面板 id 拉寬 by 格後存檔 */
    const resizeAt = (workspace: Workspace, width: number, id: string, by: number): Workspace => {
        const density = gridDensity(width);
        const start = drawn(workspace, width);
        const { w, h } = byId(start, id);
        return { ...workspace, layout: storeGridLayout(workspace.layout, resizePushingRight(start, id, w + by, h, 24 * density), density) ?? workspace.layout };
    };
    const rowsOf = (layout: readonly LayoutItem[]) => Object.fromEntries(layout.map(({ i, y }) => [i, y]));

    it('1920 排好 → 1280 拉寬 → 回到 1920：沒動的鄰居不往下掉', () => {
        // x = 90 是 1920 的格線（6 單位），不在 1280 的格線（12 單位）上，所以 1280 畫在 96
        const workspace: Workspace = {
            blocks: ['a', 'b', 'c'].map(id => ({ id, type: 'watchlist', pin: null })),
            layout: [cell('a', 0, 0, 36, 8), cell('b', 36, 0, 48, 8), cell('c', 90, 0, 60, 8)],
        };
        expect(drawn(workspace, 1920).every(item => item.y === 0)).toBe(true);
        const saved = resizeAt(workspace, 1280, 'a', 1);
        // b 被推到右緣 96，碰到沒動的 c；c 存的是 90
        expect(byId(saved.layout, 'c')).toBe(byId(workspace.layout, 'c'));
        expect(byId(saved.layout, 'b')).toMatchObject({ x: 48, w: 42 });
        expect(overlaps(saved.layout)).toBe(false);
        expect(rowsOf(drawn(saved, 1920))).toEqual({ a: 0, b: 0, c: 0 });
    });

    it('隨機版面：任何寬度拉寬後存檔都不重疊，原寬度畫面不變，換到其他寬度沒有面板往下掉', () => {
        let seed = 20261222;
        const int = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
        const widths = [1280, 1920, 2900, 4000];
        let adjusted = 0;
        for (let round = 0; round < 400; round++) {
            // 在任意 1/288 欄切出不重疊的版面，再壓實
            const layout: LayoutItem[] = [];
            for (let row = 0, y = 0; row < 1 + int(3); row++, y += 8) {
                for (let x = int(20); x < 250;) {
                    const w = Math.min(288 - x, 24 + int(60));
                    layout.push(cell(`p${layout.length}`, x, y, w, 2 + int(7), 24));
                    x += w + (int(2) ? 0 : int(20));
                }
            }
            const blocks = layout.map(({ i }) => ({ id: i, type: 'watchlist' as const, pin: null }));
            let workspace: Workspace = { blocks, layout: vertical(layout, 288).map(({ i, x, y, w, h }) => cell(i, x, y, w, h, 24)) };
            for (let step = 0; step < 4; step++) {
                const width = widths[int(widths.length)]!;
                const density = gridDensity(width);
                // App 換寬度時也會先把目前畫面存回去
                workspace = { ...workspace, layout: storeGridLayout(workspace.layout, drawn(workspace, width), density) ?? workspace.layout };
                const target = drawn(workspace, width)[int(blocks.length)]!;
                const room = 24 * density - target.x - target.w;
                const before = workspace;
                workspace = resizeAt(workspace, width, target.i, 1 + int(Math.max(1, Math.min(room, 4 * density))) - (room ? 0 : 1));
                expect(overlaps(workspace.layout)).toBe(false);
                expect(geometry(drawn(workspace, width))).toEqual(geometry(storeRender(workspace, density)));
                for (const other of widths) for (const item of drawn(workspace, other)) expect(item.y).toBeLessThanOrEqual(byId(workspace.layout, item.i).y);
                if (workspace.layout.some(item => (item.x + item.w) % (12 / density) && item !== byId(before.layout, item.i))) adjusted++;
            }
        }
        expect(adjusted).toBeGreaterThan(20); // 真的有走到讓邊的情況
    });
});
