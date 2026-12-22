// src/hooks/use-shortcut-keys.ts — 可自訂的「隨時可用」快捷鍵：登錄表的 id → 要做的事
//
// 只給 scope 是 global 的動作用。一律不送單（UX-KEY-1）。

import { useEffect, useRef } from 'react';
import { isComposingKey, isTypingElement, keyboardHeld, layerOpen, worksWhileTyping } from '../lib/shortcuts/guards';
import { matchesShortcut } from '../lib/shortcuts/match';

/**
 * @param handlers 動作 id → 觸發時呼叫
 * @param inLayer 給開著的對話框自己用（例：一覽再按一次關閉）；預設有對話框開著就不作用
 */
export function useShortcutKeys(handlers: Readonly<Record<string, () => void>>, { inLayer = false } = {}) {
    const ref = useRef(handlers);
    ref.current = handlers;
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const onKey = (e: KeyboardEvent) => {
            if (e.defaultPrevented || isComposingKey(e) || keyboardHeld()) return;
            const id = Object.keys(ref.current).find((k) => matchesShortcut(k, e));
            if (!id) return;
            if (!worksWhileTyping(e) && isTypingElement(document.activeElement)) return;
            // 對話框開著時也攔下，免得變成瀏覽器的功能（例：網頁版 Ctrl＋K 會跳到網址列）
            e.preventDefault();
            if (e.repeat || (!inLayer && layerOpen())) return;
            ref.current[id]!();
        };
        // capture：焦點在會 stopPropagation 的工具列時也收得到
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [inLayer]);
}
