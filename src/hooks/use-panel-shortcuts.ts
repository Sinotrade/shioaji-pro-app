// src/hooks/use-panel-shortcuts.ts — 主視窗：切到面板、切面板裡的分頁（#406）

import { PANEL_SHORTCUTS, focusPanel, stepPanelTab } from '../lib/shortcuts/panels';
import { notify } from '../lib/trade';
import { BLOCK_META } from '../lib/workspace';
import { useShortcutKeys } from './use-shortcut-keys';

/** @param locate 立刻捲到那一格（不要平滑捲動：武裝中的閃電下單會在游標下移動）並閃一下 */
export function usePanelShortcuts(locate: (blockId: string) => void) {
    useShortcutKeys({
        ...Object.fromEntries(Object.entries(PANEL_SHORTCUTS).map(([id, target]) => [id, () => {
            const blockId = focusPanel(target);
            if (blockId) locate(blockId);
            else notify({ kind: 'info', title: `版面上沒有「${BLOCK_META[target.type].label}」面板`, body: '可以從「新增面板」加入。' });
        }])),
        'tab.prev': () => stepPanelTab(-1),
        'tab.next': () => stepPanelTab(1),
    });
}
