// src/hooks/use-panel-esc.ts — 面板裡常駐狀態的 Esc（下單面板亮起的確認鈕、當日走勢的顯示設定與時段選單）
//
// 這類狀態不是蓋在最上層的視窗（當日走勢的浮層點別的面板不會關），不登記 useEscClose：登記了整個 App 的 Esc 都先被它吃掉，
// 雙擊 Esc 全部刪單要多按一下、閃電下單的 Esc 解除與 K 線圖的 Esc 畫圖操作失效（UX-KEY-1，自選清單 #558 同一個理由）。
// 只在這下 Esc 是給這個面板時處理並 preventDefault，use-hotkeys 就不把它算進雙擊 Esc 全部刪單：
// 焦點在面板裡；或焦點掉到 <body>（macOS 的 WKWebView 點按鈕不給焦點）而且最後一次操作還在面板裡。
// 其他時候不碰，和沒有這個狀態時相同。

import { useEffect, useRef, type RefObject } from 'react';

const LAST_ACTION_EVENTS = ['pointerdown', 'focusin', 'wheel'];

export function usePanelEsc(panel: RefObject<HTMLElement | null>, active: boolean, onEsc: () => void) {
    const handler = useRef(onEsc);
    handler.current = onEsc;
    useEffect(() => {
        // 無 DOM 的環境（node 測試）沒有節點，不監聽
        const doc = panel.current?.ownerDocument;
        if (!active || !doc) return;
        // 最後一次操作（點選、取得焦點、滾輪）在面板外，但對方沒有搶走焦點（例：閃電價梯的格子）：
        // 這下 Esc 留給別人（解除閃電、雙擊 Esc 全部刪單）
        let outside = false;
        const track = (event: Event) => {
            outside = !panel.current?.contains(event.target as Node | null);
        };
        // 冒泡階段：最上層的視窗（useEscClose，capture）先收，一下 Esc 只收一層
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || outside) return;
            const target = event.target as Node | null;
            if (target !== doc.body && !panel.current?.contains(target)) return;
            event.preventDefault();
            // 按住 Esc 的連發不重複處理（同 useEscClose）
            if (!event.repeat) handler.current();
        };
        LAST_ACTION_EVENTS.forEach(type => doc.addEventListener(type, track, { capture: true, passive: true }));
        doc.addEventListener('keydown', onKey);
        return () => {
            LAST_ACTION_EVENTS.forEach(type => doc.removeEventListener(type, track, true));
            doc.removeEventListener('keydown', onKey);
        };
    }, [panel, active]);
}
