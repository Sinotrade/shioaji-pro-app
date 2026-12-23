// src/ui/tab-group/drag/tab-pane-column-split-drag-overlay.tsx — 拖到 group 邊緣時的分割落點色塊：蓋住目標 group 的一半
// （不是 20% 的判定區），左下角標「新分割」。放在 body 底下、fixed 定位，不被面板的 overflow 切掉。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/TabPaneColumnSplitDragOverlay.tsx、TabGroupDropOverlay.tsx
// 和 Orca 的差異：層級用 vars.z.panelOverlay（D4，Orca 是 10001）；標籤「新分割」（D10）；顏色用 tint('info')（D1）

import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import * as css from '../tab-group.css';
import type { TabDropZone } from './tab-drag-data';

function getOverlayBounds(rect: DOMRect, zone: Exclude<TabDropZone, 'center'>): Pick<CSSProperties, 'top' | 'left' | 'width' | 'height'> {
    switch (zone) {
        case 'up':
            return { top: rect.top, left: rect.left, width: rect.width, height: rect.height / 2 };
        case 'down':
            return { top: rect.top + rect.height / 2, left: rect.left, width: rect.width, height: rect.height / 2 };
        case 'left':
            return { top: rect.top, left: rect.left, width: rect.width / 2, height: rect.height };
        case 'right':
            return { top: rect.top, left: rect.left + rect.width / 2, width: rect.width / 2, height: rect.height };
    }
}

export function TabPaneColumnSplitDragOverlay({ panelRect, zone }: { panelRect: DOMRect; zone: Exclude<TabDropZone, 'center'> }) {
    return createPortal(
        <div aria-hidden className={css.dropOverlayLayer} style={getOverlayBounds(panelRect, zone)} data-tab-drop-zone={zone}>
            <div className={css.dropOverlay}>
                <span className={css.dropOverlayLabel}>新分割</span>
            </div>
        </div>,
        document.body,
    );
}
