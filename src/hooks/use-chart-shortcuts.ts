// src/hooks/use-chart-shortcuts.ts — 焦點在 K 線圖時的快捷鍵：第 1–9 個常用週期、隱藏／顯示全部畫圖（#406）

import { useEffect, useRef, type RefObject } from 'react';
import { isComposingKey, keyboardHeld, layerOpen } from '../lib/shortcuts/guards';
import { matchesShortcut } from '../lib/shortcuts/match';
import { chartHasFocus, isTypingTarget } from './use-chart-drawings';

interface ChartShortcutHandlers {
    interval: (n: number) => void; // 1–9
    hideDrawings: () => void;
}

/** @param scope 圖表外框的選擇器：焦點在外框裡（含工具列）才作用 */
export function useChartShortcuts(hostRef: RefObject<HTMLElement | null>, scope: string, handlers: ChartShortcutHandlers) {
    const ref = useRef(handlers);
    ref.current = handlers;
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || isComposingKey(e) || keyboardHeld() || isTypingTarget(e.target)) return;
            const interval = matchesShortcut('chart.interval', e);
            if (!interval && !matchesShortcut('chart.hideDrawings', e)) return;
            const host = hostRef.current;
            if (!chartHasFocus(host?.closest?.(scope) ?? host) || layerOpen()) return;
            e.preventDefault();
            if (e.repeat) return;
            if (interval) ref.current.interval(Number((e.code || e.key).slice(-1)));
            else ref.current.hideDrawings();
        };
        // capture：和其他圖表快捷鍵一樣，先於工具列的 stopPropagation
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [hostRef, scope]);
}
