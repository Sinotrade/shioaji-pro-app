// src/ui/tab-group/drag-keyboard-guard.ts — 拖曳中的鍵盤隔離（拖分隔線、拖分頁共用；只給 src/ui/tab-group 內部用）。
// 拖曳期間：
// - 每個按鍵都不往下傳（window capture 就 stopPropagation）：B／S 到不了 use-hotkeys 改下單方向，
//   Delete／Backspace 到不了分頁列關分頁，焦點元件也收不到
// - Esc 疊到 use-esc-close 的最上層：一下 Esc 只取消拖曳，不會連帶關掉已開著的對話框或浮層；
//   那一下被 preventDefault（use-esc-close 做），不算成「雙擊 Esc 全部刪單」的第一下；
//   use-hotkeys 的 window capture 早於這裡註冊，照樣收到這一下並清掉等待中的第一下
// 不是 Orca 的機制（Orca 沒有交易快捷鍵）：見 PR 偏離表 D12。
// 已知限制：比拖曳更早在 window capture 註冊、自己 stopImmediatePropagation 收 Esc 的浮層（例：K 線下單浮層）開著時，
// 那一下 Esc 先關浮層，拖曳要再按一次 Esc 才取消；這類浮層只處理 Esc，B／S 等其他鍵照樣被擋

import { pushEscHandler } from '../../hooks/use-esc-close';

/**
 * 開始拖曳時呼叫，回傳結束隔離的函式（重複呼叫沒事）。onEscape 在使用者按 Esc 時呼叫，應取消拖曳並呼叫回傳的函式
 */
export function installDragKeyboardGuard(onEscape: () => void): () => void {
    let released = false;
    // 正在處理結束拖曳的那一下 Esc：拿掉隔離要等這次派送結束，這一下才不會在拿掉之後繼續往下傳
    let endingOnEscape = false;
    const isolate = (event: KeyboardEvent): void => {
        event.stopPropagation();
    };
    const popEscHandler = pushEscHandler(() => {
        if (released) return;
        endingOnEscape = true;
        try {
            onEscape();
        } finally {
            endingOnEscape = false;
        }
    });
    window.addEventListener('keydown', isolate, true);
    return () => {
        if (released) return;
        released = true;
        popEscHandler();
        if (endingOnEscape) window.setTimeout(() => window.removeEventListener('keydown', isolate, true), 0);
        else window.removeEventListener('keydown', isolate, true);
    };
}
