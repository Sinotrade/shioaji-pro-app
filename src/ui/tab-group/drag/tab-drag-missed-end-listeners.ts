// src/ui/tab-group/drag/tab-drag-missed-end-listeners.ts — 漏接拖曳結束時（放開在視窗外、視窗失焦）也收尾，
// 免得殘留的拖曳狀態吃掉之後的點擊；回傳移除監聽的函式。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見 src/ui/tab-group/LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/drag/tab-drag-missed-end-listeners.ts

export function installTabDragMissedEndListeners(onMissedEnd: () => void): () => void {
    let cleanupTimer: number | null = null;
    const clearIfDndMissedEnd = (): void => {
        if (cleanupTimer !== null) window.clearTimeout(cleanupTimer);
        cleanupTimer = window.setTimeout(() => {
            cleanupTimer = null;
            onMissedEnd();
        }, 0);
    };
    window.addEventListener('pointerup', clearIfDndMissedEnd);
    window.addEventListener('pointercancel', clearIfDndMissedEnd);
    window.addEventListener('blur', clearIfDndMissedEnd);
    window.addEventListener('focus', clearIfDndMissedEnd);
    return () => {
        if (cleanupTimer !== null) window.clearTimeout(cleanupTimer);
        window.removeEventListener('pointerup', clearIfDndMissedEnd);
        window.removeEventListener('pointercancel', clearIfDndMissedEnd);
        window.removeEventListener('blur', clearIfDndMissedEnd);
        window.removeEventListener('focus', clearIfDndMissedEnd);
    };
}
