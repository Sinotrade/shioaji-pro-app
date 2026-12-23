// src/ui/tab-group/use-tab-rename.ts — EditorTabs 就地改名的狀態（只給 src/ui 內部用）。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-bar/terminal-tabs/use-sortable-tab-rename.ts
//   src/renderer/src/components/tab-bar/terminal-tabs/use-tab-rename-return-focus.ts
// 照 Orca：開始時記下標題，改名中標題變了也不蓋掉輸入的字；Enter、失焦、輸入框卸載時送出，只送一次；前後空白去掉，
// 沒改就不送，清空送 null（由頁面回到自動標題）；Esc 取消。
// 和 Orca 的差異：狀態放在整條分頁列（一次只改一個，分頁被拿掉時也送得出去），頁面可以自己控制正在改哪一個；
// Enter、Esc 之後焦點沒有別人接時回到分頁（Orca 回到對話輸入框，Kit 不知道內容是什麼，由 renameFinalFocus 指定）；
// Esc 走 useEscClose，不算進雙擊 Esc 全部刪單

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEscClose } from '../../hooks/use-esc-close';

export interface TabRenaming<T extends string> {
    value: T;
    /** 開始改名時的標題 */
    initial: string;
    draft: string;
    /** 開始改名時分頁的寬度（px）：改名中寬度不跳 */
    width: number;
}

export function useTabRename<T extends string>({ values, value, onChange, onRename, finalFocus, begin, focusTab }: {
    values: readonly T[];
    /** 頁面控制時正在改名的分頁；undefined 是用內部狀態 */
    value: T | null | undefined;
    onChange: ((value: T | null) => void) | undefined;
    onRename: ((value: T, label: string | null) => void) | undefined;
    finalFocus: (() => HTMLElement | null) | undefined;
    /** 開始改名時分頁的標題與寬度 */
    begin: (value: T) => { label: string; width: number };
    focusTab: (value: T) => void;
}) {
    const [inner, setInner] = useState<T | null>(null);
    const target = value === undefined ? inner : value;
    // 已經結束、但頁面的值還沒改掉的分頁：不再打開
    const [ended, setEnded] = useState<T | null>(null);
    if (ended !== null && target !== ended) setEnded(null);
    const [renaming, setRenaming] = useState<TabRenaming<T> | null>(null);
    // 雙擊、選單、頁面給的值都只改 target，輸入框在同一次 render 跟上（選單收起時輸入框要已經在）
    const open = onRename && target !== null && target !== ended && values.includes(target) ? target : null;
    if ((renaming?.value ?? null) !== open) {
        if (open === null) setRenaming(null);
        else {
            const { label, width } = begin(open);
            setRenaming({ value: open, initial: label, draft: label, width });
        }
    }
    // 同步的狀態：送出或取消之後，輸入框卸載時再來的 blur 不會再送一次
    const live = useRef<TabRenaming<T> | null>(null);
    const composing = useRef(false);
    const returnFocusTo = useRef<T | null>(null);
    const props = useRef({ onChange, onRename });
    props.current = { onChange, onRename };

    const update = (next: TabRenaming<T> | null) => {
        live.current = next;
        setRenaming(next);
    };
    const send = (r: TabRenaming<T>) => {
        const label = r.draft.trim();
        if (label !== r.initial.trim()) props.current.onRename?.(r.value, label === '' ? null : label);
    };
    const close = (v: T) => {
        setEnded(v);
        setInner(null);
        props.current.onChange?.(null);
    };
    const end = (save: boolean) => {
        const r = live.current;
        if (!r) return;
        update(null);
        if (save) send(r);
        close(r.value);
    };
    const commit = () => end(true);
    const start = (v: T) => {
        if (!onRename || live.current?.value === v) return;
        setEnded(null);
        setInner(v);
        props.current.onChange?.(v);
    };
    // 用鍵盤結束：焦點沒有別人接時回到分頁（或 finalFocus）
    const finish = (save: boolean) => {
        returnFocusTo.current = live.current?.value ?? null;
        end(save);
    };

    // 輸入法組字中的 Esc 屬於輸入法，不取消改名
    useEscClose(() => {
        if (!composing.current) finish(false);
    }, renaming !== null);

    // 值換掉、分頁被拿掉都照失焦處理（React 卸載輸入框時不會呼叫 onBlur）
    useLayoutEffect(() => {
        const last = live.current;
        if (last?.value === renaming?.value) return;
        live.current = renaming;
        if (last) {
            send(last);
            // 不是頁面換掉的（分頁被拿掉）：告訴頁面結束了
            if (target === last.value) close(last.value);
        }
        if (!renaming) return;
        composing.current = false;
        returnFocusTo.current = null;
    });

    useEffect(() => {
        const back = returnFocusTo.current;
        if (back === null || renaming !== null) return;
        returnFocusTo.current = null;
        const free = () => !document.activeElement || document.activeElement === document.body;
        if (!free()) return;
        finalFocus?.()?.focus({ preventScroll: true });
        if (free()) focusTab(back);
    });

    // 整條卸載時送出。晚一個 microtask 看是不是真的卸載（StrictMode 會先假裝卸載一次）
    const mounted = useRef(false);
    const commitRef = useRef(commit);
    commitRef.current = commit;
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            queueMicrotask(() => {
                if (!mounted.current) commitRef.current();
            });
        };
    }, []);

    return {
        renaming,
        start,
        commit,
        /** Enter */
        submit: () => finish(true),
        change: (draft: string) => {
            if (live.current) update({ ...live.current, draft });
        },
        onCompositionStart: () => {
            composing.current = true;
        },
        // WebKit 先送 compositionend 再送那一下按鍵：晚一個 task 才算組字結束
        onCompositionEnd: () => {
            setTimeout(() => {
                composing.current = false;
            }, 0);
        },
    };
}
