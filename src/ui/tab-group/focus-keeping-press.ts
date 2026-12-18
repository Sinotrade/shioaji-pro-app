// src/ui/tab-group/focus-keeping-press.ts — 「按了不搶焦點」的控制項：用滑鼠按下時焦點留在原處（例：對話輸入框），
// 用鍵盤操作時照常聚焦；TabGroupPanel 在這類控制項上按下時不把那一格設成焦點 group（例：格子裡的「關閉分割」）。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/lib/overlay-interaction/focus-keeping-press.ts
// 和 Orca 的差異：只搬 keepFocusPressProps 與 isFocusKeepingPress；keepPaneFocusPressProps（Orca 側欄與標題列用，
// 看焦點是否在終端機等窗格裡）不搬

import type { MouseEvent } from 'react';

/** 標在「按了不搶焦點」的控制項上 */
export const KEEPS_FOCUS_ATTRIBUTE = 'data-keeps-focus';

/** 展開到控制項上：滑鼠按下時焦點留在原處，鍵盤操作照常聚焦 */
export const keepFocusPressProps = {
    [KEEPS_FOCUS_ATTRIBUTE]: '',
    onMouseDown: (event: MouseEvent) => event.preventDefault(),
};

/** 這一下按在「按了不搶焦點」的控制項（或它裡面）上 */
export function isFocusKeepingPress(target: EventTarget | null): boolean {
    return target instanceof Element && target.closest(`[${KEEPS_FOCUS_ATTRIBUTE}]`) !== null;
}
