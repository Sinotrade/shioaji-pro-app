// src/ui/tab-group/use-tab-rename.ts — EditorTabs 就地改名的狀態（只給 src/ui 內部用）。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-bar/terminal-tabs/use-sortable-tab-rename.ts
//   src/renderer/src/components/tab-bar/terminal-tabs/use-tab-rename-return-focus.ts
// 照 Orca：開始時記下標題，改名中標題變了也不蓋掉輸入的字；Enter、失焦、輸入框卸載時送出，只送一次；前後空白去掉，
// 沒改就不送，清空送 null（由頁面回到自動標題）；Esc 取消。
// 和 Orca 的差異：狀態放在整條分頁列（一次只改一個，分頁被拿掉時也送得出去）；Enter、Esc 之後焦點沒有別人接時回到分頁
// （Orca 回到對話輸入框，Kit 不知道內容是什麼，頁面要別的地方就在 onRename 裡自己聚焦）；Esc 走 useEscClose，不算進雙擊 Esc 全部刪單

import { useEffect, useRef, useState } from 'react';
import { useEscClose } from '../../hooks/use-esc-close';

export interface TabRenaming<T extends string> {
    value: T;
    /** 開始改名時的標題 */
    initial: string;
    draft: string;
    /** 開始改名時分頁的寬度（px）：改名中寬度不跳 */
    width: number;
}

export function useTabRename<T extends string>({ values, onRename, focusTab }: {
    values: readonly T[];
    onRename: ((value: T, label: string | null) => void) | undefined;
    focusTab: (value: T) => void;
}) {
    const [renaming, setRenaming] = useState<TabRenaming<T> | null>(null);
    // 同步的狀態：送出或取消之後，輸入框卸載時再來的 blur 不會再送一次
    const live = useRef<TabRenaming<T> | null>(null);
    const composing = useRef(false);
    const returnFocusTo = useRef<T | null>(null);
    const onRenameRef = useRef(onRename);
    onRenameRef.current = onRename;

    const update = (next: TabRenaming<T> | null) => {
        live.current = next;
        setRenaming(next);
    };
    const commit = () => {
        const r = live.current;
        if (!r) return;
        update(null);
        const label = r.draft.trim();
        if (label !== r.initial.trim()) onRenameRef.current?.(r.value, label === '' ? null : label);
    };
    const start = (value: T, label: string, width: number) => {
        if (!onRenameRef.current || live.current?.value === value) return;
        commit();
        composing.current = false;
        returnFocusTo.current = null;
        update({ value, initial: label, draft: label, width });
    };
    // 用鍵盤結束：焦點沒有別人接時回到分頁
    const finish = (save: boolean) => {
        returnFocusTo.current = live.current?.value ?? null;
        if (save) commit();
        else update(null);
    };

    // 輸入法組字中的 Esc 屬於輸入法，不取消改名
    useEscClose(() => {
        if (!composing.current) finish(false);
    }, renaming !== null);

    useEffect(() => {
        // 改名中的分頁被拿掉：照失焦處理（React 卸載輸入框時不會呼叫 onBlur）
        if (live.current && !values.includes(live.current.value)) commit();
        const target = returnFocusTo.current;
        if (target === null || renaming !== null) return;
        returnFocusTo.current = null;
        const active = document.activeElement;
        if (!active || active === document.body) focusTab(target);
    });
    const commitRef = useRef(commit);
    commitRef.current = commit;
    useEffect(() => () => commitRef.current(), []);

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
