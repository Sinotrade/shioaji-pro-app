// src/ui/tab-group/pane-split-drag-ratio.ts — 分隔線的比例：範圍、目前畫出來的比例、拖拉時的比例。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/pane-resize/pane-split-drag-ratio.ts
// 和 Orca 的差異：右上角留給視窗按鈕的 getSecondPaneMinRatioCap 不搬（Pro 的分割在面板裡，不在視窗右上角）

/** 每一格最少佔 15%（使用者 2026-12-18 決定照 Orca） */
export const MIN_SPLIT_RATIO = 0.15;
/** 每一格最多佔 85% */
export const MAX_SPLIT_RATIO = 0.85;

/** 兩格目前畫出來的比例（從寫在 style 上的 flex-grow 讀） */
export function readSplitRatio(firstPane: HTMLElement, secondPane: HTMLElement): number | null {
    const first = Number.parseFloat(firstPane.style.flexGrow);
    const second = Number.parseFloat(secondPane.style.flexGrow);
    if (!Number.isFinite(first) || !Number.isFinite(second) || first + second <= 0) return null;
    return first / (first + second);
}

/** 沒有 flex-grow 時，改量兩格實際的大小 */
export function measureSplitRatio(firstPane: HTMLElement, secondPane: HTMLElement, isHorizontal: boolean): number {
    const first = firstPane.getBoundingClientRect();
    const second = secondPane.getBoundingClientRect();
    const firstSize = isHorizontal ? first.width : first.height;
    const total = firstSize + (isHorizontal ? second.width : second.height);
    return total > 0 ? firstSize / total : 0.5;
}

/**
 * 分隔線和指標保持抓起時的距離：抓偏了也不會跳；拖拉中容器移動或縮放時，分隔線仍跟著指標。
 * 還原的比例在範圍外時，零位移不動、只能往內移
 */
export function getDraggedSplitRatio({
    startRatio,
    startPos,
    pos,
    startContainerPos,
    containerPos,
    startAvailablePx,
    availablePx,
}: {
    startRatio: number;
    startPos: number;
    pos: number;
    startContainerPos: number;
    containerPos: number;
    startAvailablePx: number;
    availablePx: number;
}): number | null {
    if (availablePx <= 0) return null;
    const unchanged = containerPos === startContainerPos && availablePx === startAvailablePx;
    // 容器沒變時用這條：零位移時算出來剛好是原本的比例
    const ratio = unchanged
        ? startRatio + (pos - startPos) / availablePx
        : (pos - startPos + startContainerPos - containerPos + startRatio * startAvailablePx) / availablePx;
    const min = Math.min(MIN_SPLIT_RATIO, startRatio);
    const max = Math.max(MAX_SPLIT_RATIO, startRatio);
    return Math.min(max, Math.max(min, ratio));
}
