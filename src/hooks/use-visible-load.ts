import { useEffect, useState, type RefObject } from 'react';

// 只有畫面上看得到的列或卡片才查走勢：分 K 每天的查詢次數有上限。
// 一份觀察器批次處理捲動、分區與縮放；視窗隱藏時一律算看不到。
const targets = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;
function observeVisible() {
    for (const [node, set] of targets) {
        if (document.hidden) {
            observer?.unobserve(node);
            set(false);
        } else observer?.observe(node);
    }
}

export function useOnScreen(ref: RefObject<Element | null>) {
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        const node = ref.current;
        if (!node || typeof IntersectionObserver === 'undefined') return;
        if (!observer) {
            observer = new IntersectionObserver(entries => {
                for (const entry of entries) targets.get(entry.target)?.(!document.hidden && entry.isIntersecting && entry.intersectionRatio > 0);
            }, { threshold: [0, 0.001] });
            document.addEventListener('visibilitychange', observeVisible);
        }
        targets.set(node, setVisible);
        if (!document.hidden) observer.observe(node);
        return () => {
            observer?.unobserve(node);
            targets.delete(node);
            if (!targets.size) {
                observer?.disconnect();
                observer = undefined;
                document.removeEventListener('visibilitychange', observeVisible);
            }
        };
    }, [ref]);
    return visible;
}

// 台股與美股各排各的：美股歷史慢或逾時，不佔台股的名額
const lanes = {
    TW: { max: 4, pending: 0, waiting: new Set<() => Promise<void>>() },
    US: { max: 2, pending: 0, waiting: new Set<() => Promise<void>>() },
};
function drain(lane: (typeof lanes)['TW']) {
    while (lane.pending < lane.max && lane.waiting.size) {
        const start = lane.waiting.values().next().value!;
        lane.waiting.delete(start);
        lane.pending++;
        void start().finally(() => { lane.pending--; drain(lane); });
    }
}

/** 停留一下才排進去（快速捲過的不查），同時最多台股 4 筆、美股 2 筆；傳回取消，還在排隊的就不發出請求 */
export function queueVisibleLoad(load: () => Promise<void>, region?: string) {
    const lane = lanes[region === 'US' ? 'US' : 'TW'];
    const timer = setTimeout(() => { lane.waiting.add(load); drain(lane); }, 150);
    return () => { clearTimeout(timer); lane.waiting.delete(load); };
}
