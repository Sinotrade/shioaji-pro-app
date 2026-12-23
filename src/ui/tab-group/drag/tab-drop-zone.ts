// src/ui/tab-group/drag/tab-drop-zone.ts — 分頁拖到 group 的哪一塊會開新的分割：左右各 20%、body 上下各 20%，分頁列留給排序。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drop-zone.ts（resolvePaneColumnEdgeZone）
// 和 Orca 的差異：分頁列高度不用常數 32px，由呼叫的地方量實際高度傳進來（D6：跟著字級縮放）；
// Orca 給 AI Vault 拖入用的 resolveDropZone 不搬；分頁列一律不分割（先排除分頁列再判左右，和元件的落點一致，D15）

import type { TabDropZone } from './tab-drag-data';

interface PaneRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

/** group 的外圈：拖到這裡開新的分割；中間與分頁列回傳 null */
export function resolvePaneColumnEdgeZone(
    panelRect: PaneRect,
    point: { x: number; y: number },
    options: { bodyRect?: PaneRect | null; tabStripHeightPx: number },
): Exclude<TabDropZone, 'center'> | null {
    const tabStripBottom = panelRect.top + options.tabStripHeightPx;
    // 分頁列留給插入與排序（左右兩端也是）；分割只在 body 上
    if (point.y < tabStripBottom) return null;

    const localX = point.x - panelRect.left;
    const horizontalEdge = panelRect.width * 0.2;
    if (localX < horizontalEdge) return 'left';
    if (localX > panelRect.width - horizontalEdge) return 'right';

    const bodyRect = options.bodyRect ?? {
        left: panelRect.left,
        top: tabStripBottom,
        width: panelRect.width,
        height: Math.max(0, panelRect.height - options.tabStripHeightPx),
    };
    if (bodyRect.height <= 0) return null;
    const bodyLocalY = point.y - bodyRect.top;
    const verticalEdge = bodyRect.height * 0.2;
    if (bodyLocalY < verticalEdge) return 'up';
    if (bodyLocalY > bodyRect.height - verticalEdge) return 'down';
    return null;
}

export interface PaneColumnSplitTarget {
    groupId: string;
    zone: Exclude<TabDropZone, 'center'>;
}
