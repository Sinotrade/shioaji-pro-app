// src/ui/tab-group/retained-pane-host.tsx — 疊在某個 group body 上的重內容（例：對話）：不放在分割樹裡，
// 分割、收起、分頁搬到別的 group 時不卸載重掛（state 與捲動位置都保留）。
// 支援 CSS anchor positioning 時用 anchor() 疊上去；不支援時（舊版 WKWebView）量 body 的位置，量到之前不掛內容。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/retained-pane/RetainedPaneHost.tsx
// 和 Orca 的差異：沒有終端機的 fit、看不見時也量（measureWhileHidden）、外框屬性（D9）；
// 看得見時是 role="tabpanel"，aria-labelledby 指到所屬 group 選中的分頁（Orca 沒有；Pro〈角色、名稱與狀態〉）；
// onShown 在每次變成看得見、這一次顯示量到位置（不用隱藏前的舊位置）且內容掛上之後通知一次；
// 按在 keepFocusPressProps 的控制項上不換焦點格子（和 TabGroupPanel 一樣）

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { vars } from '../../theme.css';
import type { RetainedPaneHostProps } from '../types';
import { isFocusKeepingPress } from './focus-keeping-press';
import { tabGroupBodyAnchorName } from './tab-group-body-anchor';
import { subscribeTabGroupBodyRect, type TabGroupBodyRect } from './tab-group-body-geometry';
import * as css from './tab-group.css';

const PROBE = '--sj-anchor-probe';

/** 瀏覽器支援 CSS anchor positioning（Chrome 125+、Safari 26+）；開發頁與測試可以設 globalThis.__SJ_FORCE_ANCHOR_FALLBACK__ 強制走量測 */
export function shouldUseCssAnchorPositioning(): boolean {
    if ((globalThis as { __SJ_FORCE_ANCHOR_FALLBACK__?: boolean }).__SJ_FORCE_ANCHOR_FALLBACK__ === true) return false;
    return (
        typeof CSS !== 'undefined' &&
        typeof CSS.supports === 'function' &&
        CSS.supports('position-anchor', PROBE) &&
        CSS.supports('top', `anchor(${PROBE} top)`) &&
        CSS.supports('width', `anchor-size(${PROBE} width)`)
    );
}

function selectedTabId(container: Element | null | undefined, groupId: string): string | undefined {
    if (!container) return undefined;
    const strip = container.querySelector(`[data-tab-group-strip-id="${typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(groupId) : groupId}"]`);
    return strip?.querySelector('[role="tab"][aria-selected="true"]')?.id || undefined;
}

export function RetainedPaneHost<G extends string>({ groupId, isVisible, onFocusOwningGroup, onShown, children }: RetainedPaneHostProps<G>) {
    const anchorName = groupId !== undefined ? tabGroupBodyAnchorName(groupId) : undefined;
    const overlayRef = useRef<HTMLDivElement | null>(null);
    const useAnchor = shouldUseCssAnchorPositioning();
    const [measuredFallbackRect, setMeasuredFallbackRect] = useState<TabGroupBodyRect | null>(null);
    // 看不見時是 display:none，不需要量
    const measuresFallbackRect = groupId !== undefined && !useAnchor && isVisible;
    // 先量再掛內容：內容的 layout effect 先跑，會量到暫時的位置
    const [awaitsFirstFallbackRect, setAwaitsFirstFallbackRect] = useState(measuresFallbackRect);
    // 這一次顯示已經量到、套用了位置（隱藏期間格子可能變了大小，舊的位置不算）
    const [fallbackRectCurrent, setFallbackRectCurrent] = useState(false);
    useLayoutEffect(() => {
        const container = overlayRef.current?.parentElement;
        setFallbackRectCurrent(false);
        if (!measuresFallbackRect || groupId === undefined || !container) {
            setAwaitsFirstFallbackRect(false);
            return;
        }
        return subscribeTabGroupBodyRect(groupId, container, (rect) => {
            setMeasuredFallbackRect(rect);
            setAwaitsFirstFallbackRect(false);
            // 量不到（對應的 body 還沒掛上）不算量到：等 body 出現、量到之後才通知 onShown
            setFallbackRectCurrent(rect !== null);
        });
    }, [groupId, measuresFallbackRect]);

    const style: CSSProperties = useMemo(() => {
        const shown = { display: isVisible ? 'flex' : 'none', opacity: isVisible ? 1 : 0, pointerEvents: isVisible ? 'auto' : 'none' } as const;
        if (anchorName && useAnchor) {
            return {
                position: 'absolute',
                positionAnchor: anchorName,
                // anchor 找不到時縮成 0，不會畫成內容的大小蓋住畫面
                top: `anchor(${anchorName} top, 0px)`,
                left: `anchor(${anchorName} left, 0px)`,
                width: `anchor-size(${anchorName} width, 0px)`,
                height: `anchor-size(${anchorName} height, 0px)`,
                ...shown,
            } as CSSProperties;
        }
        if (anchorName) {
            // 沒有 CSS anchor：照量到的 body 位置；量到之前先避開分頁列的高度
            return {
                position: 'absolute',
                top: measuredFallbackRect?.top ?? vars.controlHeight.lg,
                left: measuredFallbackRect?.left ?? 0,
                width: measuredFallbackRect?.width ?? '100%',
                height: measuredFallbackRect?.height ?? `calc(100% - ${vars.controlHeight.lg})`,
                ...shown,
            };
        }
        return { position: 'absolute', top: 0, left: 0, width: 0, height: 0, display: 'none', pointerEvents: 'none' };
    }, [anchorName, isVisible, measuredFallbackRect, useAnchor]);

    // 每次從看不見變成看得見時通知一次：等量到位置、內容掛上之後（內容的 layout effect 先跑）；
    // 回呼走 ref，父層每次 render 傳新的函式不會重複通知
    const onShownRef = useRef(onShown);
    onShownRef.current = onShown;
    const shownRef = useRef(false);
    // 還沒指定 group 時畫不出來（display:none），不算顯示
    const ready = isVisible && groupId !== undefined && !awaitsFirstFallbackRect && (!measuresFallbackRect || fallbackRectCurrent);
    useLayoutEffect(() => {
        if (!isVisible) {
            shownRef.current = false;
            return;
        }
        if (!ready || shownRef.current || !overlayRef.current) return;
        shownRef.current = true;
        onShownRef.current?.(overlayRef.current);
    }, [isVisible, ready]);

    // tabpanel 的名稱：所屬 group 選中的分頁（分頁列在同一個容器裡、畫在前面）
    const [labelledBy, setLabelledBy] = useState<string | undefined>(undefined);
    useLayoutEffect(() => {
        if (!isVisible || groupId === undefined) {
            setLabelledBy(undefined);
            return;
        }
        setLabelledBy(selectedTabId(overlayRef.current?.parentElement, groupId));
    });

    const focusGroup = useCallback(() => {
        if (groupId !== undefined) onFocusOwningGroup?.(groupId);
    }, [groupId, onFocusOwningGroup]);
    // 和 TabGroupPanel 一樣：按在「按了不搶焦點」的控制項上不換焦點格子
    const focusGroupOnPress = useCallback(
        (event: PointerEvent) => {
            if (!isFocusKeepingPress(event.target)) focusGroup();
        },
        [focusGroup],
    );

    return (
        <div
            ref={overlayRef}
            style={style}
            className={css.retainedHost}
            data-retained-pane-host=''
            role={isVisible ? 'tabpanel' : undefined}
            aria-labelledby={isVisible ? labelledBy : undefined}
            tabIndex={isVisible ? 0 : undefined}
            inert={!isVisible}
            aria-hidden={!isVisible}
            onPointerDown={focusGroupOnPress}
            onFocusCapture={focusGroup}
        >
            {awaitsFirstFallbackRect ? null : children}
        </div>
    );
}
