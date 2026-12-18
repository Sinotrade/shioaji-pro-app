// @vitest-environment happy-dom
// src/ui/tab-group/tab-group-helpers.test.ts — 分頁群組分割的純函式：分割版面樹、比例範圍、分割落點、插入位置、抓取段
// （元件的行為在 tab-group-split-layout.test.tsx 用 happy-dom 驗）

import { describe, expect, it } from 'vitest';
import type { TabGroupLayoutNode } from '../types';
import { canDropTabIntoPaneBody, type TabDragItemData } from './drag/tab-drag-data';
import { reorderWithinDisplayedOrder, storedIndexForDisplayedDrop } from './drag/tab-drop-displayed-order';
import { resolvePaneColumnEdgeZone } from './drag/tab-drop-zone';
import { shouldActivateTabDragFromDistanceSample } from './drag/tab-drag-pointer-sensor';
import { findTabGroupPanelUnderPointer, type TabGroupPanelGeometryEntry } from './drag/tab-group-panel-split-target';
import { resolveTabIndicatorEdges } from './drag/tab-insertion';
import { getDraggedSplitRatio, MAX_SPLIT_RATIO, MIN_SPLIT_RATIO } from './pane-split-drag-ratio';
import {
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
} from './tab-group-layout-tree';
import { getThinSeamGrabSegments } from './thin-seam-grab-segments';

type G = 'a' | 'b' | 'c' | 'd';
const leaf = (groupId: G): TabGroupLayoutNode<G> => ({ type: 'leaf', groupId });
const split = (
    direction: 'horizontal' | 'vertical',
    first: TabGroupLayoutNode<G>,
    second: TabGroupLayoutNode<G>,
    ratio?: number,
): TabGroupLayoutNode<G> => ({ type: 'split', direction, first, second, ...(ratio === undefined ? {} : { ratio }) });

// a | (b / c)
const nested = split('horizontal', leaf('a'), split('vertical', leaf('b'), leaf('c')), 0.6);

describe('分割版面樹', () => {
    it('buildSplitNode：新的一格放前面或後面，比例 0.5', () => {
        expect(buildSplitNode<G>('a', 'b', 'horizontal', 'second')).toEqual(split('horizontal', leaf('a'), leaf('b'), 0.5));
        expect(buildSplitNode<G>('a', 'b', 'vertical', 'first')).toEqual(split('vertical', leaf('b'), leaf('a'), 0.5));
    });

    it('replaceLeaf：只換掉那一格，其他的保留', () => {
        const next = replaceLeaf(nested, 'c', buildSplitNode<G>('c', 'd', 'horizontal', 'second'));
        expect(next).toEqual(split('horizontal', leaf('a'), split('vertical', leaf('b'), split('horizontal', leaf('c'), leaf('d'), 0.5)), 0.6));
        expect(replaceLeaf(nested, 'd', leaf('a'))).toEqual(nested);
    });

    it('updateSplitRatio：依 nodePath 改比例，根是空陣列', () => {
        expect(updateSplitRatio(nested, [], 0.3)).toMatchObject({ ratio: 0.3 });
        const inner = updateSplitRatio(nested, ['second'], 0.7);
        expect(inner.type === 'split' && inner.second).toMatchObject({ ratio: 0.7 });
        expect(updateSplitRatio(nested, ['first'], 0.7)).toEqual(nested); // first 是單一格
        expect(updateSplitRatio(nested, ['bogus'], 0.7)).toEqual(nested);
    });

    it('findSiblingGroupId、collectLayoutGroupIds', () => {
        expect(findSiblingGroupId(nested, 'a')).toBe('b');
        expect(findSiblingGroupId(nested, 'c')).toBe('b');
        expect(findSiblingGroupId(leaf('a'), 'a')).toBeNull();
        expect([...collectLayoutGroupIds(nested)].sort()).toEqual(['a', 'b', 'c']);
        expect(collectLayoutGroupIds(undefined).size).toBe(0);
    });

    it('removeGroupLayoutLeaf：兄弟子樹頂上；只剩一格時是 null', () => {
        expect(removeGroupLayoutLeaf(nested, 'a')).toEqual(split('vertical', leaf('b'), leaf('c')));
        expect(removeGroupLayoutLeaf(nested, 'b')).toEqual(split('horizontal', leaf('a'), leaf('c'), 0.6));
        expect(removeGroupLayoutLeaf(leaf('a'), 'a')).toBeNull();
    });

    it('findClosedGroupSuccessorId：焦點改到緊鄰被關那條邊的格子', () => {
        // 關掉左邊的 a：右邊子樹（上下分割）每一格都碰到那條邊，取閱讀順序第一格
        expect(findClosedGroupSuccessorId(nested, 'a')).toBe('b');
        // (a | b) | c：關掉 c，緊鄰的是 b
        const row = split('horizontal', split('horizontal', leaf('a'), leaf('b')), leaf('c'));
        expect(findClosedGroupSuccessorId(row, 'c')).toBe('b');
        expect(findClosedGroupSuccessorId(row, 'a')).toBe('b');
    });

    it('collapseGroupLayout：關掉焦點那一格時改焦點，關別格時焦點不變', () => {
        expect(collapseGroupLayout(nested, 'a', 'a')).toEqual({ layout: split('vertical', leaf('b'), leaf('c')), activeGroupId: 'b' });
        expect(collapseGroupLayout(nested, 'a', 'c')).toEqual({ layout: split('horizontal', leaf('a'), leaf('b'), 0.6), activeGroupId: 'a' });
        expect(collapseGroupLayout<G, G>(leaf('a'), 'a', 'a', 'd')).toEqual({ layout: null, activeGroupId: 'd' });
    });

    it('moveGroupLeafBeside、moveGroupLeafBesideBranch', () => {
        expect(moveGroupLeafBeside(nested, 'a', 'c', 'down')).toEqual(split('vertical', leaf('b'), split('vertical', leaf('c'), leaf('a'), 0.5)));
        expect(moveGroupLeafBesideBranch(nested, 'c', 'a', 'b', 'left')).toEqual(
            split('horizontal', leaf('c'), split('horizontal', leaf('a'), leaf('b'), 0.6), 0.5),
        );
        expect(moveGroupLeafBesideBranch(leaf('a'), 'a', 'a', 'b', 'left')).toBeNull();
    });

    it('isPaneColumnSplitDropNoOp：同一格只剩一個分頁、或拖到緊鄰兄弟格的那一邊，算無效', () => {
        const ab = split('horizontal', leaf('a'), leaf('b'));
        expect(findLayoutSiblingOnSplitSide(ab, 'b', 'left')).toBe('a');
        expect(isPaneColumnSplitDropNoOp<G>({ sourceGroupId: 'a', targetGroupId: 'a', splitDirection: 'right', sourceTabCount: 1, layout: ab })).toBe(true);
        expect(isPaneColumnSplitDropNoOp<G>({ sourceGroupId: 'a', targetGroupId: 'a', splitDirection: 'right', sourceTabCount: 2, layout: ab })).toBe(false);
        expect(isPaneColumnSplitDropNoOp<G>({ sourceGroupId: 'a', targetGroupId: 'b', splitDirection: 'left', sourceTabCount: 1, layout: ab })).toBe(true);
        expect(isPaneColumnSplitDropNoOp<G>({ sourceGroupId: 'a', targetGroupId: 'b', splitDirection: 'right', sourceTabCount: 1, layout: ab })).toBe(false);
        expect(isPaneColumnSplitDropNoOp<G>({ sourceGroupId: 'a', targetGroupId: 'b', splitDirection: 'left', sourceTabCount: 2, layout: ab })).toBe(false);
    });
});

describe('比例範圍 0.15–0.85', () => {
    const drag = (startRatio: number, delta: number) =>
        getDraggedSplitRatio({ startRatio, startPos: 500, pos: 500 + delta, startContainerPos: 0, containerPos: 0, startAvailablePx: 1000, availablePx: 1000 });

    it('常數', () => {
        expect(MIN_SPLIT_RATIO).toBe(0.15);
        expect(MAX_SPLIT_RATIO).toBe(0.85);
    });

    it('拖拉夾在 0.15–0.85；零位移時不動', () => {
        expect(drag(0.5, 100)).toBeCloseTo(0.6);
        expect(drag(0.5, -900)).toBe(0.15);
        expect(drag(0.5, 900)).toBe(0.85);
        expect(drag(0.5, 0)).toBe(0.5);
    });

    it('還原的比例在範圍外：零位移不動、只能往內移', () => {
        expect(drag(0.05, 0)).toBe(0.05);
        expect(drag(0.05, -100)).toBe(0.05);
        expect(drag(0.05, 100)).toBeCloseTo(0.15);
        expect(drag(0.95, 0)).toBe(0.95);
    });

    it('容器移動或縮放時，分隔線仍跟著指標', () => {
        // 容器往右移 100px、變寬到 1200：指標在 600 → 第一格寬 500 → 0.4167
        const r = getDraggedSplitRatio({ startRatio: 0.5, startPos: 500, pos: 600, startContainerPos: 0, containerPos: 100, startAvailablePx: 1000, availablePx: 1200 });
        expect(r).toBeCloseTo(500 / 1200);
        expect(getDraggedSplitRatio({ startRatio: 0.5, startPos: 0, pos: 0, startContainerPos: 0, containerPos: 0, startAvailablePx: 0, availablePx: 0 })).toBeNull();
    });
});

describe('分割落點（左右 20%、body 上下 20%、分頁列留給排序）', () => {
    const panel = { left: 0, top: 0, width: 1000, height: 600 };
    // 字級 150% 時分頁列較高：用量到的高度
    const at = (x: number, y: number, strip = 32) => resolvePaneColumnEdgeZone(panel, { x, y }, { tabStripHeightPx: strip });

    it('左右', () => {
        expect(at(100, 300)).toBe('left');
        expect(at(950, 300)).toBe('right');
        // 分頁列的左右兩端也留給排序（和元件的落點一致）
        expect(at(100, 10)).toBeNull();
        expect(at(950, 10)).toBeNull();
    });

    it('分頁列與 body 中央不分割', () => {
        expect(at(500, 10)).toBeNull();
        expect(at(500, 300)).toBeNull();
    });

    it('body 上下 20%（照量到的分頁列高度）', () => {
        expect(at(500, 40)).toBe('up');
        expect(at(500, 590)).toBe('down');
        // 分頁列 48px 時 40 還在分頁列裡
        expect(at(500, 40, 48)).toBeNull();
        expect(at(500, 50, 48)).toBe('up');
    });

    it('指標在縫上時 6px 內算最近的格子', () => {
        const entry = (groupId: string, left: number, width: number): TabGroupPanelGeometryEntry => ({
            groupId,
            panelRect: new DOMRect(left, 0, width, 600),
            bodyRect: new DOMRect(left, 32, width, 568),
            stripHeight: 32,
        });
        const entries = [entry('a', 0, 500), entry('b', 504, 496)];
        const geometry = { entries, byGroupId: new Map(entries.map((e) => [e.groupId, e])) };
        expect(findTabGroupPanelUnderPointer({ x: 300, y: 300 }, geometry)?.groupId).toBe('a');
        // 縫上（500–504）算最近的格子
        expect(findTabGroupPanelUnderPointer({ x: 501, y: 300 }, geometry)?.groupId).toBe('a');
        expect(findTabGroupPanelUnderPointer({ x: 503.5, y: 300 }, geometry)?.groupId).toBe('b');
        expect(findTabGroupPanelUnderPointer({ x: 1007, y: 300 }, geometry)).toBeNull();
    });
});

describe('分頁列的插入位置', () => {
    it('插入線畫在插入位置後面那個分頁的左緣，最後一個畫右緣', () => {
        const order = ['x', 'y', 'z'];
        expect(resolveTabIndicatorEdges(order, { groupId: 'a', tabId: 'y', side: 'left' })).toEqual([{ tabId: 'y', side: 'left' }]);
        expect(resolveTabIndicatorEdges(order, { groupId: 'a', tabId: 'x', side: 'right' })).toEqual([{ tabId: 'y', side: 'left' }]);
        expect(resolveTabIndicatorEdges(order, { groupId: 'a', tabId: 'z', side: 'right' })).toEqual([{ tabId: 'z', side: 'right' }]);
        expect(resolveTabIndicatorEdges(order, null)).toEqual([]);
    });

    it('同一格重排、跨格插入的位置', () => {
        expect(reorderWithinDisplayedOrder(['x', 'y', 'z'], 'x', 'z', 'right')).toEqual(['y', 'z', 'x']);
        expect(reorderWithinDisplayedOrder(['x', 'y', 'z'], 'z', 'x', 'left')).toEqual(['z', 'x', 'y']);
        // 放回原位不算改動
        expect(reorderWithinDisplayedOrder(['x', 'y', 'z'], 'x', 'y', 'left')).toBeNull();
        expect(storedIndexForDisplayedDrop(['p', 'q'], ['p', 'q'], 'q', 'left')).toBe(1);
        expect(storedIndexForDisplayedDrop(['p', 'q'], ['p', 'q'], 'q', 'right')).toBe(2);
    });

    it('放進別格 body：同一格不算', () => {
        const drag: TabDragItemData = { kind: 'tab', groupId: 'a', tabId: 'x', label: 'X' };
        const groups = [
            { id: 'a', activeTabId: 'x', tabOrder: ['x'] },
            { id: 'b', activeTabId: 'y', tabOrder: ['y'] },
        ];
        expect(canDropTabIntoPaneBody({ activeDrag: drag, groups, overGroupId: 'b' })).toBe(true);
        expect(canDropTabIntoPaneBody({ activeDrag: drag, groups, overGroupId: 'a' })).toBe(false);
    });
});

describe('拖曳啟動與抓取段', () => {
    it('移動超過 12px 之後，第二個樣本或 50ms 才開始拖', () => {
        // 距離由 sensor 先判斷；超過距離之後，要第二個樣本或 50ms 才算（焦點切換後第一個移動可能是舊座標）
        expect(shouldActivateTabDragFromDistanceSample({ overThresholdSampleCount: 1, elapsedMs: 0 })).toBe(false);
        expect(shouldActivateTabDragFromDistanceSample({ overThresholdSampleCount: 2, elapsedMs: 0 })).toBe(true);
        expect(shouldActivateTabDragFromDistanceSample({ overThresholdSampleCount: 1, elapsedMs: 50 })).toBe(true);
    });

    it('直的分隔線扣掉伸進抓取帶的分頁列（上下各留 1px）', () => {
        const seam = { top: 0, bottom: 600, left: 500, right: 501 };
        const row = { top: 300, bottom: 332, left: 501, right: 1000 };
        expect(getThinSeamGrabSegments(seam, [row], 7)).toEqual([
            { top: 0, height: 299 },
            { top: 333, height: 267 },
        ]);
        // 離分隔線太遠的分頁列不扣
        expect(getThinSeamGrabSegments(seam, [{ ...row, left: 520 }], 7)).toEqual([{ top: 0, height: 600 }]);
    });
});

describe('moveGroupLeafBeside 不合法時保留原樹（第三輪審查）', () => {
    const ab: TabGroupLayoutNode<G> = { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: 'a' }, second: { type: 'leaf', groupId: 'b' } };
    it('搬到自己旁邊：原樹不變（Orca 會吞掉那一格）', () => {
        expect(moveGroupLeafBeside(ab, 'a', 'a', 'left')).toBe(ab);
    });
    it('來源或目標不在樹裡：原樹不變', () => {
        expect(moveGroupLeafBeside(ab, 'a', 'c', 'right')).toBe(ab);
        expect(moveGroupLeafBeside(ab, 'c', 'a', 'right')).toBe(ab);
    });
    it('合法時照搬', () => {
        expect(moveGroupLeafBeside(ab, 'a', 'b', 'right')).toEqual({
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', groupId: 'b' },
            second: { type: 'leaf', groupId: 'a' },
            ratio: 0.5,
        });
    });
});
