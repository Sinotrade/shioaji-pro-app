// src/ui/tab-group/drag/tab-drag-preview.tsx — 拖曳中跟著指標的小卡：分頁的圖示＋名稱，填滿 DragOverlay 給的、和來源分頁一樣大的框。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/TabDragPreview.tsx

import * as css from '../tab-group.css';
import type { TabDragItemData } from './tab-drag-data';

export function TabDragPreview({ drag }: { drag: TabDragItemData }) {
    return (
        <div className={css.dragPreview} data-tab-drag-preview=''>
            {drag.icon != null && <span aria-hidden className={css.dragPreviewIcon}>{drag.icon}</span>}
            <span className={css.dragPreviewLabel}>{drag.label}</span>
        </div>
    );
}
