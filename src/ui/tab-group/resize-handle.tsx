// src/ui/tab-group/resize-handle.tsx — 兩格之間的分隔線（ResizeHandle，只給 TabGroupSplitLayout 內部用）：
// 1px 的線、往一側伸 7px 的透明抓取區（直線扣掉伸進來的分頁列）；拖拉時只改兩格的 DOM，放開才回報一次比例；
// 鍵盤方向鍵 2%、Shift 10%、Home／End 到最小／最大，每按一次回報一次。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/pane-resize/PaneSplitResizeHandle.tsx（tab group 用的 gutter 模式）
// 和 Orca 的差異：
// - Esc（使用者 2026-12-18 決定）：拖拉中按 Esc 取消，兩格還原到拖之前、不回報，並 preventDefault（不算成「雙擊 Esc 全部刪單」的第一下）
// - 拖拉中鍵盤隔離（D12）：按鍵都不往下傳，Esc 優先取消拖拉（drag-keyboard-guard.ts，和分頁拖曳共用）
// - 卸載時結束拖拉不回報比例；結束時先放掉監聽與鍵盤隔離，最後才回報（回報拋錯也不會留下監聽）
// - 拿掉 Electron <webview> 穿透（D8）、右上角視窗按鈕用的 secondPaneMinWidth、onResizeStart／End（D9）
// - 名稱「調整分割大小」（D10）

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { TabGroupSplitDirection } from '../types';
import { getDraggedSplitRatio, MAX_SPLIT_RATIO, measureSplitRatio, MIN_SPLIT_RATIO, readSplitRatio } from './pane-split-drag-ratio';
import { installDragKeyboardGuard } from './drag-keyboard-guard';
import * as css from './tab-group.css';
import { getThinSeamGrabSegments, rowReachesSeam, sameGrabSegments, type GrabSegment } from './thin-seam-grab-segments';

const TAB_ROW_SELECTOR = '[data-tab-group-strip-id]';
const PANEL_SELECTOR = '[data-tab-group-panel-id]';
// 讀不到 CSS 變數時的抓取區寬度（同 tab-group.css.ts 的 grabReach）
const DEFAULT_GRAB_REACH_PX = 7;
const WHOLE_SEAM: CSSProperties[] = [{}];
// 鍵盤每按一次：方向鍵 2%，Shift＋方向鍵 10%
const KEY_STEP = 0.02;
const KEY_BIG_STEP = 0.1;

const GRAB_REACH_NAME = /var\((--[^)]+)\)/.exec(css.grabReach)?.[1] ?? '';

/**
 * 直的分隔線，抓取區避開右邊伸進來的分頁列。量的是實際的位置，所以巢狀的分隔線、拖拉內層分割時都準
 */
function useTabRowGrabSegments(handleRef: React.RefObject<HTMLDivElement | null>, enabled: boolean, layoutKey: unknown): GrabSegment[] | null {
    const [segments, setSegments] = useState<GrabSegment[] | null>(null);
    useLayoutEffect(() => {
        const handle = handleRef.current;
        const secondPane = handle?.nextElementSibling;
        if (!enabled || !handle || !secondPane || typeof ResizeObserver === 'undefined') {
            setSegments(null);
            return;
        }
        const reachPx = Number.parseFloat(getComputedStyle(handle).getPropertyValue(GRAB_REACH_NAME)) || DEFAULT_GRAB_REACH_PX;
        // 分頁列在自己 group 的頂端：只有高度變了它才會沿著分隔線移動；第二格的寬度也看
        // （外層縮放可能讓窄欄的分頁列伸進抓取帶，任何 group 的高度都沒變）
        const sizes = new Map<Element, number>();
        const observedGroups = new Set<Element>();
        const observer = new ResizeObserver((entries) => {
            let moved = false;
            for (const entry of entries) {
                const size = entry.target === secondPane ? entry.contentRect.width : entry.contentRect.height;
                if (entry.target === handle || sizes.get(entry.target) !== size) moved = true;
                sizes.set(entry.target, size);
            }
            if (moved) measure();
        });
        const measure = (): void => {
            const seam = handle.getBoundingClientRect();
            const rows = Array.from(secondPane.querySelectorAll(TAB_ROW_SELECTOR));
            const boxes = rows.map((row) => row.getBoundingClientRect());
            const next = getThinSeamGrabSegments(seam, boxes, reachPx);
            setSegments((previous) => (previous && sameGrabSegments(previous, next) ? previous : next));
            // 只看分頁列伸進抓取帶的那些 group（每次量完重新挑）
            const attached = new Set<Element>();
            for (const [index, row] of rows.entries()) {
                const group = row.closest(PANEL_SELECTOR) ?? row.parentElement;
                if (group && rowReachesSeam(seam, boxes[index]!, reachPx)) attached.add(group);
            }
            for (const group of observedGroups) {
                if (attached.has(group)) continue;
                observer.unobserve(group);
                observedGroups.delete(group);
                sizes.delete(group);
            }
            for (const group of attached) {
                if (observedGroups.has(group)) continue;
                observer.observe(group);
                observedGroups.add(group);
            }
        };
        observer.observe(handle);
        observer.observe(secondPane);
        measure();
        return () => observer.disconnect();
    }, [enabled, handleRef, layoutKey]);
    return segments;
}

export function ResizeHandle({
    direction,
    ratio,
    avoidTabRows,
    layoutKey,
    onRatioChange,
}: {
    direction: TabGroupSplitDirection;
    /** 第一格目前的比例（畫出來的），報給輔助技術 */
    ratio: number;
    /** 直的分隔線：抓取區避開右邊伸進來的分頁列 */
    avoidTabRows: boolean;
    /** 分隔線旁邊的版面變了就換，重新找分頁列 */
    layoutKey: unknown;
    onRatioChange: (ratio: number) => void;
}) {
    const isHorizontal = direction === 'horizontal';
    const [dragging, setDragging] = useState(false);
    const handleRef = useRef<HTMLDivElement>(null);
    const activeResizeCleanupRef = useRef<((updateDragging?: boolean, commit?: boolean) => void) | null>(null);

    // 卸載時結束拖拉、拿掉全部監聽，不回報比例（元件已不在）
    useEffect(() => () => activeResizeCleanupRef.current?.(false, false), []);

    const onPointerDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            if (event.button !== 0) return;
            event.preventDefault();
            // 第二根指標不能搶走或結束進行中的拖拉
            if (activeResizeCleanupRef.current) return;
            const handle = event.currentTarget;
            // 取消 pointerdown 也取消了 mousedown，鍵盤焦點要自己放掉
            if (document.activeElement === handle) handle.blur();
            const container = handle.parentElement;
            const firstPane = handle.previousElementSibling as HTMLElement | null;
            const secondPane = handle.nextElementSibling as HTMLElement | null;
            if (!container || !firstPane || !secondPane) return;
            setDragging(true);
            try {
                handle.setPointerCapture(event.pointerId);
            } catch {
                // 測試環境或指標已經放開時不支援，照樣用 window 的事件
            }
            const startRect = container.getBoundingClientRect();
            const handleRect = handle.getBoundingClientRect();
            const handleSize = isHorizontal ? handleRect.width : handleRect.height;
            const startPos = isHorizontal ? event.clientX : event.clientY;
            const startRatio = readSplitRatio(firstPane, secondPane) ?? measureSplitRatio(firstPane, secondPane, isHorizontal);
            // Esc 取消時還原這兩個值
            const startFlex = [firstPane.style.flex, secondPane.style.flex] as const;
            const startValueNow = handle.getAttribute('aria-valuenow');
            const startValueText = handle.getAttribute('aria-valuetext');
            let draggedRatio: number | null = null;

            const followPointer = (pointerEvent: PointerEvent): void => {
                // 每個事件重讀容器：拖拉中容器移動或縮放（側欄、視窗）時，分隔線仍在指標底下
                const rect = container.getBoundingClientRect();
                const availablePx = (isHorizontal ? rect.width : rect.height) - handleSize;
                const dragged = getDraggedSplitRatio({
                    startRatio,
                    startPos,
                    pos: isHorizontal ? pointerEvent.clientX : pointerEvent.clientY,
                    startContainerPos: isHorizontal ? startRect.left : startRect.top,
                    containerPos: isHorizontal ? rect.left : rect.top,
                    startAvailablePx: (isHorizontal ? startRect.width : startRect.height) - handleSize,
                    availablePx,
                });
                if (dragged === null) return;
                draggedRatio = dragged;
                // 讀數跟著拖；放開才回報一次
                handle.setAttribute('aria-valuenow', String(Math.round(dragged * 100)));
                handle.setAttribute('aria-valuetext', `${Math.round(dragged * 100)}%`);
                // 拖拉中直接改兩格的 style，不每秒回報 60–120 次
                firstPane.style.flex = `${dragged} 1 0%`;
                secondPane.style.flex = `${1 - dragged} 1 0%`;
            };

            const onPointerMove = (moveEvent: PointerEvent): void => {
                // 只認同一個指標（Linux Chromium 會在 hasPointerCapture() 為 false 時照送 pointermove）
                if (moveEvent.pointerId !== event.pointerId) return;
                // 在視窗外放開時，可能只收到一個沒有按鍵的移動、收不到 pointerup
                if (moveEvent.buttons === 0) {
                    cleanup();
                    return;
                }
                followPointer(moveEvent);
            };

            let cleaned = false;
            const cleanup = (updateDragging = true, commit = true): void => {
                if (cleaned) return;
                cleaned = true;
                // 先放掉全部監聽與鍵盤隔離，最後才呼叫頁面的回呼：回呼拋錯也不會留下攔住鍵盤的監聽
                try {
                    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
                } catch {
                    // 卸載時指標可能已經被放掉了
                }
                window.removeEventListener('pointermove', onPointerMove);
                window.removeEventListener('pointerup', onPointerUp);
                window.removeEventListener('pointercancel', onPointerCancel);
                handle.removeEventListener('lostpointercapture', onLostPointerCapture);
                window.removeEventListener('blur', onWindowBlur);
                document.removeEventListener('visibilitychange', onVisibilityChange);
                window.removeEventListener('pointerdown', onNextPointerDown, true);
                releaseKeyboard();
                if (activeResizeCleanupRef.current === cleanup) activeResizeCleanupRef.current = null;
                if (updateDragging) setDragging(false);
                if (commit && draggedRatio !== null) onRatioChange(draggedRatio);
            };

            const onPointerUp = (upEvent: PointerEvent): void => {
                if (upEvent.pointerId !== event.pointerId) return;
                // 最後一次移動之後版面可能又動了：照放開的位置回報
                if (draggedRatio !== null) followPointer(upEvent);
                cleanup();
            };
            const onPointerCancel = (cancelEvent: PointerEvent): void => {
                if (cancelEvent.pointerId === event.pointerId) cleanup();
            };
            const onLostPointerCapture = (lostEvent: PointerEvent): void => {
                if (lostEvent.pointerId === event.pointerId) cleanup();
            };
            // 視窗失焦或隱藏時可能收不到放開：結束這次拖拉
            const onWindowBlur = (): void => cleanup();
            // 同一個指標又按下去，表示上一次的放開漏接了：先結束
            const onNextPointerDown = (downEvent: PointerEvent): void => {
                if (downEvent.pointerId === event.pointerId) cleanup();
            };
            const onVisibilityChange = (): void => {
                if (document.visibilityState === 'hidden') cleanup();
            };
            // Esc：取消並還原到拖之前，不回報。這一下 Esc 只做這件事：不算進雙擊 Esc 全部刪單、不關已開著的對話框、
            // 不傳到焦點元件；拖拉中其他按鍵（B／S 下單方向等）也不往下傳（見 drag-keyboard-guard.ts）
            const cancelOnEscape = (): void => {
                firstPane.style.flex = startFlex[0];
                secondPane.style.flex = startFlex[1];
                if (startValueNow === null) handle.removeAttribute('aria-valuenow');
                else handle.setAttribute('aria-valuenow', startValueNow);
                if (startValueText === null) handle.removeAttribute('aria-valuetext');
                else handle.setAttribute('aria-valuetext', startValueText);
                cleanup(true, false);
            };
            // 漏接放開（被別的元素攔下、在視窗外放開）時照最後的位置結束，和 blur 一樣
            const releaseKeyboard = installDragKeyboardGuard({ pointerId: event.pointerId, onCancel: cancelOnEscape, onMissedEnd: () => cleanup() });

            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerCancel);
            handle.addEventListener('lostpointercapture', onLostPointerCapture);
            window.addEventListener('blur', onWindowBlur);
            document.addEventListener('visibilitychange', onVisibilityChange);
            window.addEventListener('pointerdown', onNextPointerDown, true);
            activeResizeCleanupRef.current = cleanup;
        },
        [isHorizontal, onRatioChange],
    );

    const onKeyDown = useCallback(
        (event: KeyboardEvent<HTMLDivElement>) => {
            const handle = event.currentTarget;
            const firstPane = handle.previousElementSibling as HTMLElement | null;
            const secondPane = handle.nextElementSibling as HTMLElement | null;
            // 有修飾鍵的方向鍵留給 App 與系統的快捷鍵
            if (!firstPane || !secondPane || activeResizeCleanupRef.current || event.metaKey || event.ctrlKey || event.altKey) return;
            const current = readSplitRatio(firstPane, secondPane) ?? measureSplitRatio(firstPane, secondPane, isHorizontal);
            const step = event.shiftKey ? KEY_BIG_STEP : KEY_STEP;
            const [decrease, increase] = isHorizontal ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
            // 和拖拉一樣：還原的比例在範圍外時只能往內移
            const min = Math.min(MIN_SPLIT_RATIO, current);
            const max = Math.max(MAX_SPLIT_RATIO, current);
            const target =
                event.key === decrease ? current - step
                    : event.key === increase ? current + step
                        : event.key === 'Home' ? min
                            : event.key === 'End' ? max
                                : null;
            if (target === null) return;
            event.preventDefault();
            event.stopPropagation();
            const next = Math.min(max, Math.max(min, target));
            if (next !== current) onRatioChange(next);
        },
        [isHorizontal, onRatioChange],
    );

    const tabRowSegments = useTabRowGrabSegments(handleRef, isHorizontal && avoidTabRows, layoutKey);
    const valueNow = Math.round(ratio * 100);
    // 橫的分隔線往上伸，避開下面那一格的分頁列，不必扣
    const grabSegments = tabRowSegments ?? WHOLE_SEAM;
    const orientation = isHorizontal ? 'vertical' : 'horizontal';

    return (
        <div
            ref={handleRef}
            className={`${css.handle} ${css.handleDirection[orientation]}`}
            data-dragging={dragging ? '' : undefined}
            role='separator'
            tabIndex={0}
            // 左右並排的兩格，中間是直的線
            aria-orientation={orientation}
            aria-label='調整分割大小'
            // 和鍵盤、拖拉用的範圍一樣：還原的比例在範圍外時照實際的值
            aria-valuemin={Math.round(Math.min(MIN_SPLIT_RATIO, ratio) * 100)}
            aria-valuemax={Math.round(Math.max(MAX_SPLIT_RATIO, ratio) * 100)}
            aria-valuenow={valueNow}
            aria-valuetext={`${valueNow}%`}
            onPointerDown={onPointerDown}
            onKeyDown={onKeyDown}
        >
            {grabSegments.map((style, index) => (
                <div key={index} className={`${css.grab} ${css.grabDirection[orientation]}`} style={style} />
            ))}
            <span aria-hidden className={`${css.band} ${css.bandDirection[orientation]}`}>
                <span className={`${css.line} ${css.lineDirection[orientation]}`} />
            </span>
        </div>
    );
}
