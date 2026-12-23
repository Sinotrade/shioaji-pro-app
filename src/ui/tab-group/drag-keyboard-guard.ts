// src/ui/tab-group/drag-keyboard-guard.ts — 拖曳中的鍵盤隔離（拖分隔線、拖分頁共用；只給 src/ui/tab-group 內部用）。
// 拖曳期間：
// - Esc 以外的按鍵：這個模組載入時就在 window capture 註冊的監聽（早於所有元件在 effect 裡註冊的 window capture 監聽，
//   例：K 線的委託線鎖定 Ctrl／⌘＋L、畫圖快捷鍵、閃電下單）stopImmediatePropagation，誰都收不到；
//   沒有按 ⌘ 時也 preventDefault（Enter、空白鍵不會按下焦點所在的按鈕，Tab 不移動焦點，輸入框不打字）。
//   src/App.tsx 靜態引用 src/ui（BroadcastPanel、FlashOrder），所以這個模組在任何面板掛上之前就載入
// - Esc（key 或 code 是 Escape）：疊到 use-esc-close 的最上層，一下 Esc 只取消拖曳，不會連帶關掉已開著的對話框或浮層；
//   那一下被 preventDefault，不算成「雙擊 Esc 全部刪單」的第一下；use-hotkeys 的 window capture 照樣收到這一下並清掉
//   等待中的第一下；這一下也不往下傳到焦點元件
// - 保底解除：同一根指標放開或取消後擁有者沒有收尾、同一根指標又按下、沒有按鍵的移動、視窗失焦或隱藏時，呼叫 onMissedEnd，
//   鍵盤不會一直被攔
// 不是 Orca 的機制（Orca 沒有交易快捷鍵）：見 PR 偏離表 D12。
// 已知限制：比拖曳更早在 window capture 註冊、自己 stopImmediatePropagation 收 Esc 的浮層（例：K 線下單浮層）開著時，
// 那一下 Esc 先關浮層，拖曳要再按一次 Esc 才取消；其他按鍵不受影響

import { pushEscHandler } from '../../hooks/use-esc-close';
import { resetEscCancelArm } from '../../lib/esc-cancel-arm';

let activeGuards = 0;
// 最近一個 keydown（isolateEarly 最先收到）：拿來認出「結束拖曳的那一下 Esc」
let lastKeyEvent: KeyboardEvent | null = null;

function isEscape(event: KeyboardEvent): boolean {
    return event.key === 'Escape' || event.code === 'Escape';
}

// 模組載入時註冊一次，平常什麼都不做
function isolateEarly(event: KeyboardEvent): void {
    lastKeyEvent = event;
    if (activeGuards === 0 || isEscape(event)) return;
    event.stopImmediatePropagation();
    if (!event.metaKey) event.preventDefault();
}
if (typeof window !== 'undefined') window.addEventListener('keydown', isolateEarly, true);
// 開發時模組熱替換：拿掉舊的，免得累積
(import.meta as ImportMeta & { hot?: { dispose(cb: () => void): void } }).hot?.dispose(() => window.removeEventListener('keydown', isolateEarly, true));

/**
 * 拖曳用掉了一下 Esc：清掉「雙擊 Esc 全部刪單」等待中的第一下。use-hotkeys 只認 key 是 Escape 的，
 * 只有 code 是 Escape（key 是 Unidentified、Process）的那一下它不會清，這裡一律清（拖曳開始前的取消也一樣）
 */
export function consumeDragEscape(): void {
    resetEscCancelArm();
}

export interface DragKeyboardGuardOptions {
    /** 拖曳用的指標；保底解除只看這根（null：只看主要指標） */
    pointerId: number | null;
    /** 使用者按 Esc：取消拖曳並呼叫回傳的函式 */
    onCancel: () => void;
    /** 擁有者漏接了拖曳結束（見檔頭）；預設同 onCancel。應結束拖曳並呼叫回傳的函式 */
    onMissedEnd?: () => void;
}

/** 開始拖曳時呼叫，回傳結束隔離的函式（重複呼叫沒事） */
export function installDragKeyboardGuard({ pointerId, onCancel, onMissedEnd = onCancel }: DragKeyboardGuardOptions): () => void {
    let released = false;
    // 正在處理結束拖曳的那一下 Esc：拿掉隔離要等這次派送結束，這一下才不會在拿掉之後繼續往下傳
    let endingOnEscape = false;
    let endingEvent: KeyboardEvent | null = null;
    let missedEndTimer: number | null = null;
    const cancelOnEscape = (): void => {
        if (released) return;
        endingOnEscape = true;
        endingEvent = lastKeyEvent;
        consumeDragEscape();
        try {
            onCancel();
        } finally {
            endingOnEscape = false;
        }
    };
    const isolate = (event: KeyboardEvent): void => {
        // 已解除：只擋結束拖曳的那一下 Esc，其他按鍵照常
        if (released) {
            if (event === endingEvent) event.stopPropagation();
            return;
        }
        event.stopPropagation();
        // use-esc-close 只認 key：只有 code 是 Escape 的（部分鍵盤）在這裡取消
        if (event.code === 'Escape' && event.key !== 'Escape' && !event.repeat) {
            event.preventDefault();
            cancelOnEscape();
        }
    };
    const missedEnd = (): void => {
        if (!released) onMissedEnd();
    };
    const isOwnPointer = (event: PointerEvent): boolean => (pointerId === null ? event.isPrimary : event.pointerId === pointerId);
    // 同一根指標放開或取消：擁有者正常會在同一次派送裡收尾；下一個 task 還沒收尾就是漏接了
    const onPointerEnd = (event: PointerEvent): void => {
        if (!isOwnPointer(event) || missedEndTimer !== null) return;
        missedEndTimer = window.setTimeout(() => {
            missedEndTimer = null;
            missedEnd();
        }, 0);
    };
    const onPointerDown = (event: PointerEvent): void => {
        if (isOwnPointer(event)) missedEnd();
    };
    const onPointerMove = (event: PointerEvent): void => {
        if (isOwnPointer(event) && event.buttons === 0) missedEnd();
    };
    const onVisibilityChange = (): void => {
        if (document.visibilityState === 'hidden') missedEnd();
    };
    const popEscHandler = pushEscHandler(cancelOnEscape);
    window.addEventListener('keydown', isolate, true);
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('blur', missedEnd);
    document.addEventListener('visibilitychange', onVisibilityChange);
    activeGuards += 1;
    return () => {
        if (released) return;
        released = true;
        activeGuards -= 1;
        popEscHandler();
        if (missedEndTimer !== null) window.clearTimeout(missedEndTimer);
        window.removeEventListener('pointerup', onPointerEnd, true);
        window.removeEventListener('pointercancel', onPointerEnd, true);
        window.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('pointermove', onPointerMove, true);
        window.removeEventListener('blur', missedEnd);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        if (endingOnEscape) window.setTimeout(() => window.removeEventListener('keydown', isolate, true), 0);
        else window.removeEventListener('keydown', isolate, true);
    };
}

/** 測試用：目前有幾個拖曳的鍵盤隔離 */
export function activeDragKeyboardGuardCount(): number {
    return activeGuards;
}
