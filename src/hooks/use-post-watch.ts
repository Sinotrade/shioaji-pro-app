// src/hooks/use-post-watch.ts — 名人發文偵測：頂欄標籤與面板共用同一份輪詢（src/lib/post-watch.ts）

import { useEffect, useSyncExternalStore } from 'react';
import { getPostWatch, subscribePostWatch, watchDetail, type PwSnapshot } from '../lib/post-watch';

/** detail：面板開著（輪詢改快、馬上拿一次） */
export function usePostWatch(detail = false): PwSnapshot {
    const snap = useSyncExternalStore(subscribePostWatch, getPostWatch, getPostWatch);
    useEffect(() => (detail ? watchDetail() : undefined), [detail]);
    return snap;
}
