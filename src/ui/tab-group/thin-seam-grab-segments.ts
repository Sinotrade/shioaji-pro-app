// src/ui/tab-group/thin-seam-grab-segments.ts — 直的分隔線，抓取區扣掉伸進抓取帶的分頁列，分頁照樣點得到。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/pane-resize/thin-seam-grab-segments.ts

interface Box {
    top: number;
    bottom: number;
    left: number;
    right: number;
}
export interface GrabSegment {
    top: number;
    height: number;
}

// 按在分頁列邊緣那 1px 也算分頁列的
const ROW_SLACK_PX = 1;

/**
 * 直的分隔線的抓取段（從分隔線頂端算起的 px）：整條長度扣掉每個伸進抓取帶（分隔線加右邊 `reachPx`）的分頁列。
 * 巢狀的窄欄，分頁列可能從分隔線右邊幾 px 才開始
 */
export function getThinSeamGrabSegments(seam: Box, rows: readonly Box[], reachPx: number): GrabSegment[] {
    const gaps = rows
        .filter((row) => rowReachesSeam(seam, row, reachPx))
        .map((row) => ({ top: row.top - seam.top - ROW_SLACK_PX, bottom: row.bottom - seam.top + ROW_SLACK_PX }))
        .sort((a, b) => a.top - b.top);
    const length = seam.bottom - seam.top;
    const segments: GrabSegment[] = [];
    let from = 0;
    for (const gap of gaps) {
        // 從分隔線下方才開始的分頁列也算在橫向的抓取帶裡；抓取段不能長過分隔線
        const end = Math.min(gap.top, length);
        if (end > from) segments.push({ top: from, height: end - from });
        from = Math.max(from, gap.bottom);
    }
    if (length > from) segments.push({ top: from, height: length - from });
    return segments;
}

/** 分頁列有沒有伸進分隔線的抓取帶（分隔線加右邊 `reachPx`） */
export function rowReachesSeam(seam: Box, row: Box, reachPx: number): boolean {
    return row.left < seam.right + reachPx && row.right > seam.left && row.bottom > row.top;
}

export function sameGrabSegments(a: readonly GrabSegment[], b: readonly GrabSegment[]): boolean {
    return a.length === b.length && a.every((segment, index) => segment.top === b[index]!.top && segment.height === b[index]!.height);
}
