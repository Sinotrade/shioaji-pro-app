// src/ui/tab-group/tab-group-layout-tree.ts — 分割版面樹的純函式（新分割、改比例、關掉一格、搬一格、拖放是否有效）。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/shared/workspace-layout/tab-groups/tab-group-layout-tree.ts、pane-column-split-drop-no-op.ts、
//   src/renderer/src/runtime/web-session-tabs-sync/placement/tab-group-layout-tree.ts（collectLayoutGroupIds）
// 和 Orca 的差異：groupId 改成泛型；Orca 以 worktree 為單位的 collapseGroupLayout（record 版）不搬，
// 單一版面的 collapseWorktreeGroupLayout 改名為 collapseGroupLayout（Pro 沒有 worktree）。

import type { TabGroupLayoutNode, TabGroupSplitDirection, TabSplitDirection } from '../types';

/** 新的一格放在既有那一格的前面（first）或後面（second），比例一律 0.5 */
export function buildSplitNode<G extends string>(
    existingGroupId: G,
    newGroupId: G,
    direction: TabGroupSplitDirection,
    position: 'first' | 'second',
): TabGroupLayoutNode<G> {
    const existingLeaf: TabGroupLayoutNode<G> = { type: 'leaf', groupId: existingGroupId };
    const newLeaf: TabGroupLayoutNode<G> = { type: 'leaf', groupId: newGroupId };
    return {
        type: 'split',
        direction,
        first: position === 'first' ? newLeaf : existingLeaf,
        second: position === 'second' ? newLeaf : existingLeaf,
        ratio: 0.5,
    };
}

export function replaceLeaf<G extends string>(
    root: TabGroupLayoutNode<G>,
    targetGroupId: G,
    replacement: TabGroupLayoutNode<G>,
): TabGroupLayoutNode<G> {
    if (root.type === 'leaf') return root.groupId === targetGroupId ? replacement : root;
    return {
        ...root,
        first: replaceLeaf(root.first, targetGroupId, replacement),
        second: replaceLeaf(root.second, targetGroupId, replacement),
    };
}

/** path 是 nodePath 拆開的陣列（`'first.second'.split('.')`；根是 `[]`） */
export function updateSplitRatio<G extends string>(root: TabGroupLayoutNode<G>, path: readonly string[], ratio: number): TabGroupLayoutNode<G> {
    if (path.length === 0) return root.type === 'split' ? { ...root, ratio } : root;
    if (root.type !== 'split') return root;
    const [segment, ...rest] = path;
    if (segment === 'first') return { ...root, first: updateSplitRatio(root.first, rest, ratio) };
    if (segment === 'second') return { ...root, second: updateSplitRatio(root.second, rest, ratio) };
    return root;
}

function findFirstLeaf<G extends string>(root: TabGroupLayoutNode<G>): G {
    return root.type === 'leaf' ? root.groupId : findFirstLeaf(root.first);
}

interface LeafPlacement<G extends string> {
    sibling: TabGroupLayoutNode<G>;
    direction: TabGroupSplitDirection;
    isFirst: boolean;
}

function findLeafPlacement<G extends string>(root: TabGroupLayoutNode<G>, groupId: G): LeafPlacement<G> | null {
    if (root.type === 'leaf') return null;
    if (root.first.type === 'leaf' && root.first.groupId === groupId) return { sibling: root.second, direction: root.direction, isFirst: true };
    if (root.second.type === 'leaf' && root.second.groupId === groupId) return { sibling: root.first, direction: root.direction, isFirst: false };
    return findLeafPlacement(root.first, groupId) ?? findLeafPlacement(root.second, groupId);
}

export function findSiblingGroupId<G extends string>(root: TabGroupLayoutNode<G>, targetGroupId: G): G | null {
    const placement = findLeafPlacement(root, targetGroupId);
    return placement ? findFirstLeaf(placement.sibling) : null;
}

/** 關掉 `closedGroupId` 後要聚焦哪一格：緊鄰被關那條邊的兄弟格 */
export function findClosedGroupSuccessorId<G extends string>(root: TabGroupLayoutNode<G>, closedGroupId: G): G | null {
    const placement = findLeafPlacement(root, closedGroupId);
    if (!placement) return null;
    let node = placement.sibling;
    while (node.type === 'split') {
        // 垂直方向的分割每一格都碰到被關的邊：照閱讀順序取第一格
        node = node.direction === placement.direction && !placement.isFirst ? node.second : node.first;
    }
    return node.groupId;
}

/** 拿掉一格，兄弟子樹頂上；只剩這一格時回傳 null */
export function removeGroupLayoutLeaf<G extends string>(root: TabGroupLayoutNode<G>, targetGroupId: G): TabGroupLayoutNode<G> | null {
    if (root.type === 'leaf') return root.groupId === targetGroupId ? null : root;
    if (root.first.type === 'leaf' && root.first.groupId === targetGroupId) return root.second;
    if (root.second.type === 'leaf' && root.second.groupId === targetGroupId) return root.first;
    const first = removeGroupLayoutLeaf(root.first, targetGroupId);
    const second = removeGroupLayoutLeaf(root.second, targetGroupId);
    if (first === null) return second;
    if (second === null) return first;
    return { ...root, first, second };
}

/**
 * 關掉一格（例：最後一個分頁關掉、「關閉分割」）：拿掉那一格，焦點在被關的那一格時改到緊鄰被關邊界的格子
 * （沒有就用 `fallbackGroupId`），焦點在別格時不變。`layout` 為 null 表示整個版面沒有格子了
 */
export function collapseGroupLayout<G extends string, A extends G | undefined>(
    currentLayout: TabGroupLayoutNode<G>,
    currentActiveGroupId: A,
    groupId: G,
    fallbackGroupId?: G | null,
): { layout: TabGroupLayoutNode<G> | null; activeGroupId: G | A } {
    return {
        layout: removeGroupLayoutLeaf(currentLayout, groupId),
        activeGroupId:
            currentActiveGroupId === undefined || currentActiveGroupId === groupId
                ? (findClosedGroupSuccessorId(currentLayout, groupId) ?? fallbackGroupId ?? currentActiveGroupId)
                : currentActiveGroupId,
    };
}

/** 把一格搬到另一格的某一邊；搬的那一格保留原本的 id。兩格相同、或有一格不在樹裡時回傳原本的樹（Orca 這時會吞掉一格） */
export function moveGroupLeafBeside<G extends string>(
    root: TabGroupLayoutNode<G>,
    groupId: G,
    besideGroupId: G,
    side: TabSplitDirection,
): TabGroupLayoutNode<G> {
    if (groupId === besideGroupId || !holdsGroup(root, groupId) || !holdsGroup(root, besideGroupId)) return root;
    const rest = removeGroupLayoutLeaf(root, groupId) ?? { type: 'leaf', groupId: besideGroupId };
    const direction = side === 'left' || side === 'right' ? 'horizontal' : 'vertical';
    const position = side === 'left' || side === 'up' ? 'first' : 'second';
    return replaceLeaf(rest, besideGroupId, buildSplitNode(besideGroupId, groupId, direction, position));
}

function holdsGroup<G extends string>(node: TabGroupLayoutNode<G>, groupId: G): boolean {
    return node.type === 'leaf' ? node.groupId === groupId : holdsGroup(node.first, groupId) || holdsGroup(node.second, groupId);
}

/** 搬到同時含有兩格的最小子樹旁邊（只有一格符合時就是那一格）；沒有子樹同時含有兩格時回傳 null */
export function moveGroupLeafBesideBranch<G extends string>(
    root: TabGroupLayoutNode<G>,
    groupId: G,
    fromGroupId: G,
    toGroupId: G,
    side: TabSplitDirection,
    ratio = 0.5,
): TabGroupLayoutNode<G> | null {
    const leaf: TabGroupLayoutNode<G> = { type: 'leaf', groupId };
    const direction = side === 'left' || side === 'right' ? 'horizontal' : 'vertical';
    const leafFirst = side === 'left' || side === 'up';
    const besideBranch = (node: TabGroupLayoutNode<G>): TabGroupLayoutNode<G> | null => {
        if (!holdsGroup(node, fromGroupId) || !holdsGroup(node, toGroupId)) return null;
        if (node.type === 'split') {
            const first = besideBranch(node.first);
            if (first) return { ...node, first };
            const second = besideBranch(node.second);
            if (second) return { ...node, second };
        }
        return { type: 'split', direction, first: leafFirst ? leaf : node, second: leafFirst ? node : leaf, ratio };
    };
    const rest = removeGroupLayoutLeaf(root, groupId);
    return rest && besideBranch(rest);
}

/** 版面裡所有格子的 id */
export function collectLayoutGroupIds<G extends string>(layout: TabGroupLayoutNode<G> | undefined): Set<G> {
    const result = new Set<G>();
    const visit = (node: TabGroupLayoutNode<G> | undefined): void => {
        if (!node) return;
        if (node.type === 'leaf') {
            result.add(node.groupId);
            return;
        }
        visit(node.first);
        visit(node.second);
    };
    visit(layout);
    return result;
}

function getDirectLayoutSiblingOnSplitSide<G extends string>(
    split: Extract<TabGroupLayoutNode<G>, { type: 'split' }>,
    targetGroupId: G,
    splitDirection: TabSplitDirection,
): G | null {
    const { first, second, direction } = split;
    if (first.type === 'leaf' && first.groupId === targetGroupId) {
        if (direction === 'horizontal' && splitDirection === 'right' && second.type === 'leaf') return second.groupId;
        if (direction === 'vertical' && splitDirection === 'down' && second.type === 'leaf') return second.groupId;
    }
    if (second.type === 'leaf' && second.groupId === targetGroupId) {
        if (direction === 'horizontal' && splitDirection === 'left' && first.type === 'leaf') return first.groupId;
        if (direction === 'vertical' && splitDirection === 'up' && first.type === 'leaf') return first.groupId;
    }
    return null;
}

/** `targetGroupId` 在 `splitDirection` 那一邊緊鄰的兄弟格（兄弟也是單一格時） */
export function findLayoutSiblingOnSplitSide<G extends string>(
    root: TabGroupLayoutNode<G>,
    targetGroupId: G,
    splitDirection: TabSplitDirection,
): G | null {
    if (root.type === 'leaf') return null;
    return (
        getDirectLayoutSiblingOnSplitSide(root, targetGroupId, splitDirection) ??
        findLayoutSiblingOnSplitSide(root.first, targetGroupId, splitDirection) ??
        findLayoutSiblingOnSplitSide(root.second, targetGroupId, splitDirection)
    );
}

/** 拖到邊緣分割之後會立刻收回原樣的（同一格只剩一個分頁；只剩一個分頁、拖到緊鄰兄弟格的那一邊），算無效 */
export function isPaneColumnSplitDropNoOp<G extends string>(args: {
    sourceGroupId: G;
    targetGroupId: G;
    splitDirection: TabSplitDirection;
    sourceTabCount: number;
    layout: TabGroupLayoutNode<G> | undefined;
}): boolean {
    if (args.sourceGroupId === args.targetGroupId && args.sourceTabCount <= 1) return true;
    if (args.sourceTabCount !== 1 || !args.layout) return false;
    return findLayoutSiblingOnSplitSide(args.layout, args.targetGroupId, args.splitDirection) === args.sourceGroupId;
}
