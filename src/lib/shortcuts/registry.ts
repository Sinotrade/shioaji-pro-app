// src/lib/shortcuts/registry.ts — 快捷鍵登錄表（#406）
//
// 設定頁、一覽、按鍵比對都讀這一份。兩種項目：
// - editable：按鍵可以改，觸發時用 matchesShortcut(id, e) 判斷，改完立即生效。
// - 固定：按鍵寫在原本的元件裡（UX-KEY-1，行為不變），列出來讓使用者查得到，改鍵時也不會撞到。
//
// 這裡不放會送單的動作。要加，先讀 docs/design/README.md 的 UX-KEY-1、UX-TRADE-3、UX-TRADE-10。

import { DRAWING_TOOL_DEFS } from '../chart-drawings';
import { chordText, expandChord, isValidChord, parseChord, type Platform } from './keys';

// 作用範圍：global＝視窗內任何地方；其餘＝焦點在那一種面板時
export type Scope = 'global' | 'chart' | 'watchlist';
export type Group = 'general' | 'panels' | 'tabs' | 'chart' | 'drawing' | 'order' | 'list';

export interface ShortcutDef {
    id: string;
    label: string;
    group: Group;
    scope: Scope;
    keys: readonly string[]; // 預設鍵；空陣列＝預設未設定
    editable: boolean;
    // ⌘ 與 Ctrl 都接受（⌘K 改版前就是這樣，UX-KEY-1）
    eitherMod?: boolean;
    // 固定鍵的程式在 macOS 也接受 ⌃（⌘L、⌘Z、⌘Y）：⌃ 與 ⌃⌘ 的組合也算用掉了
    ctrlToo?: boolean;
    // 只有主視窗有（彈出視窗的一覽不列）
    mainOnly?: boolean;
}

export const GROUP_LABEL: Record<Group, string> = {
    general: '一般',
    panels: '切到面板',
    tabs: '面板裡的分頁',
    chart: 'K 線圖',
    drawing: '畫圖工具',
    order: '下單與委託',
    list: '清單與視窗',
};

// 寫在標題旁邊：什麼時候按得到
export const GROUP_WHEN: Record<Group, string> = {
    general: '打字時也可以',
    panels: '打字時也可以；有好幾個時，再按一次換下一個',
    tabs: '打字時也可以',
    chart: '焦點在 K 線圖時',
    drawing: '焦點在 K 線圖時',
    order: '',
    list: '',
};

export const GROUP_ORDER: readonly Group[] = ['general', 'panels', 'tabs', 'chart', 'drawing', 'order', 'list'];

const edit = (id: string, label: string, group: Group, scope: Scope, key: string | null, extra: Partial<ShortcutDef> = {}): ShortcutDef =>
    ({ id, label, group, scope, keys: key ? [key] : [], editable: true, ...extra });
const mainOnly = (d: ShortcutDef): ShortcutDef => ({ ...d, mainOnly: true });
const fixed = (id: string, label: string, group: Group, scope: Scope, ...keys: string[]): ShortcutDef =>
    ({ id, label, group, scope, keys, editable: false });
const ctrlToo = (d: ShortcutDef): ShortcutDef => ({ ...d, ctrlToo: true });

export const SHORTCUTS: readonly ShortcutDef[] = [
    edit('help.open', '快捷鍵一覽', 'general', 'global', 'Mod+Slash'),
    mainOnly(edit('palette.open', '搜尋商品、新增面板', 'general', 'global', 'Mod+KeyK', { eitherMod: true })),
    mainOnly(edit('settings.open', '開啟設定', 'general', 'global', 'Mod+Comma')),
    mainOnly(edit('layouts.open', '開啟版面庫', 'general', 'global', null)),

    mainOnly(edit('panel.watchlist', '自選清單', 'panels', 'global', 'Mod+Digit1')),
    mainOnly(edit('panel.chart', 'K 線圖', 'panels', 'global', 'Mod+Digit2')),
    mainOnly(edit('panel.ticket', '下單面板', 'panels', 'global', 'Mod+Digit3')),
    mainOnly(edit('panel.flash', '閃電下單', 'panels', 'global', 'Mod+Digit4')),
    mainOnly(edit('panel.positions', '持倉', 'panels', 'global', 'Mod+Digit5')),
    mainOnly(edit('panel.orders', '委託', 'panels', 'global', 'Mod+Digit6')),
    mainOnly(edit('panel.account', '帳務', 'panels', 'global', null)),
    mainOnly(edit('panel.depth', '五檔', 'panels', 'global', null)),
    mainOnly(edit('panel.tape', '成交明細', 'panels', 'global', null)),
    mainOnly(edit('panel.conditional', '條件單管理', 'panels', 'global', null)),
    mainOnly(edit('panel.assistant', 'AI Agent', 'panels', 'global', null)),

    mainOnly(edit('tab.prev', '上一個分頁', 'tabs', 'global', 'Mod+Shift+BracketLeft')),
    mainOnly(edit('tab.next', '下一個分頁', 'tabs', 'global', 'Mod+Shift+BracketRight')),

    edit('chart.interval', '第 1–9 個常用週期', 'chart', 'chart', 'Alt+Digit1-9'),
    edit('chart.hideDrawings', '隱藏／顯示全部畫圖', 'chart', 'chart', 'Alt+Shift+KeyH'),

    ...DRAWING_TOOL_DEFS.map((t) => edit(`draw.${t.tool}`, t.label, 'drawing', 'chart', t.shortcut ? `Alt+Key${t.shortcut}` : null)),
    ctrlToo(fixed('draw.undo', '復原畫圖', 'drawing', 'chart', 'Mod+KeyZ')),
    ctrlToo(fixed('draw.redo', '重做畫圖', 'drawing', 'chart', 'Mod+Shift+KeyZ', 'Mod+KeyY')),
    fixed('draw.delete', '刪除選取的畫圖', 'drawing', 'chart', 'Delete', 'Backspace'),

    mainOnly(fixed('ticket.side', '下單面板切成買／賣', 'order', 'global', 'KeyB', 'KeyS')),
    ctrlToo(fixed('chart.lockOrders', '鎖定／解鎖委託線', 'order', 'chart', 'Mod+KeyL')),
    mainOnly(fixed('orders.cancelAll', '全部刪單', 'order', 'global', 'Escape*2')),

    fixed('watch.add', '自選清單：加入商品', 'list', 'watchlist', 'Slash'),
    fixed('watch.move', '自選清單：調整順序', 'list', 'watchlist', 'Alt+ArrowUp', 'Alt+ArrowDown'),
    fixed('layer.close', '關閉、取消', 'list', 'global', 'Escape'),
];

const BY_ID = new Map(SHORTCUTS.map((d) => [d.id, d]));
export const defById = (id: string) => BY_ID.get(id);

// 面板類型（BLOCK_META 的 key）→ 一覽裡排最前面的群組
export const PANEL_GROUPS: Partial<Record<string, readonly Group[]>> = {
    chart: ['chart', 'drawing'],
    ticket: ['order'],
    combo: ['order'],
    watchlist: ['list'],
    dock: ['tabs'],
    conditional: ['tabs'],
    company: ['tabs'],
    assistant: ['tabs'],
};

export type Overrides = Readonly<Record<string, readonly string[]>>;

export function effectiveKeys(d: ShortcutDef, overrides: Overrides): readonly string[] {
    return overrides[d.id] ?? d.keys;
}

/** 名稱、分組、按鍵（符號或文字，例：⌘K、ctrl+k）都找得到 */
export function matchesQuery(d: ShortcutDef, overrides: Overrides, query: string): boolean {
    const q = query.trim().toLowerCase().replace(/\s*\+\s*/g, '+');
    if (!q) return true;
    const keys = effectiveKeys(d, overrides).flatMap((k) => [chordText(k, 'mac'), chordText(k, 'win')]);
    return [d.label, GROUP_LABEL[d.group], ...keys].some((t) => t.toLowerCase().includes(q));
}

// ---- 改鍵檢查 ----

// 這些鍵帶什麼修飾鍵都不給設：操作按鈕、清單、游標，或刪除
const NAVIGATION = /^(Escape|Enter|Tab|Space|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Arrow\w+)$/;

// 兩個平台都保留。F 鍵：WebView2 與瀏覽器用掉的
const RESERVED_BOTH: Record<string, string> = {
    'Mod+KeyC': '複製',
    'Mod+KeyV': '貼上',
    'Mod+Shift+KeyV': '貼上',
    'Mod+KeyX': '剪下',
    'Mod+KeyA': '全選',
    'Mod+KeyZ': '復原',
    'Mod+Shift+KeyZ': '重做',
    'Mod+KeyY': '重做',
    F1: '說明',
    F3: '尋找',
    F5: '重新整理',
    F7: '瀏覽器的游標瀏覽',
    F10: '選單',
    'Shift+F10': '右鍵選單',
    F11: '全螢幕',
    F12: '開發者工具',
};

const RESERVED: Record<Platform, Record<string, string>> = {
    mac: {
        'Mod+KeyQ': ' macOS 的「結束 App」',
        'Ctrl+Mod+KeyQ': ' macOS 的「鎖定螢幕」',
        'Mod+KeyW': ' macOS 的「關閉視窗」',
        'Mod+KeyH': ' macOS 的「隱藏 App」',
        'Mod+Alt+KeyH': ' macOS 的「隱藏其他 App」',
        'Mod+KeyM': ' macOS 的「最小化」',
        'Ctrl+Mod+KeyF': ' macOS 的「全螢幕」',
        'Mod+Backquote': ' macOS 的「切換視窗」',
        'Mod+Shift+Slash': ' macOS 的「說明選單」',
        'Mod+Shift+Digit3': ' macOS 的截圖',
        'Mod+Shift+Digit4': ' macOS 的截圖',
        'Mod+Shift+Digit5': ' macOS 的截圖',
        'Mod+Digit0': '「回到主視窗」',
    },
    win: {
        'Mod+KeyF': '「尋找」',
        'Mod+KeyG': '「尋找下一個」',
        'Mod+KeyP': '「列印」',
        'Mod+KeyR': '「重新整理」',
        'Mod+Shift+KeyR': '「重新整理」',
        'Mod+F5': '「重新整理」',
        'Mod+Equal': '「放大畫面」',
        'Mod+Shift+Equal': '「放大畫面」',
        'Mod+Minus': '「縮小畫面」',
        'Mod+Digit0': '「還原畫面大小」',
        'Mod+Shift+KeyC': '「開發者工具」',
        'Mod+Shift+KeyI': '「開發者工具」',
        'Mod+Shift+KeyJ': '「開發者工具」',
        'Mod+KeyW': '「關閉視窗」',
        'Alt+F4': ' Windows 的「關閉視窗」',
    },
};

export function reservedReason(chord: string, platform: Platform): string | null {
    const both = RESERVED_BOTH[chord];
    return both ? `「${both}」` : RESERVED[platform][chord] ?? null;
}

// 兩個作用範圍會不會同時收到同一個按鍵
const scopesOverlap = (a: Scope, b: Scope) => a === b || a === 'global' || b === 'global';

export type BindingCheck =
    | { level: 'ok' }
    | { level: 'conflict'; message: string; others: ShortcutDef[] } // 已經給了別的可改動作，可以改用
    | { level: 'block'; message: string }; // 不能用

// 這個動作佔用的鍵：顯示的鍵，加上程式另外接受、沒有列出來的 ⌃ 寫法
function takenKeys(d: ShortcutDef, overrides: Overrides, platform: Platform): readonly string[] {
    const keys = effectiveKeys(d, overrides);
    if (!d.ctrlToo || platform !== 'mac') return keys;
    return keys.flatMap((k) => [k, k.replace('Mod', 'Ctrl'), k.replace('Mod', 'Ctrl+Mod')]);
}

// 這個鍵在 d 的作用範圍內還給了哪些動作（以目前生效的鍵為準）
export function findConflicts(d: ShortcutDef, chord: string, overrides: Overrides, platform: Platform): ShortcutDef[] {
    const mine = new Set(expandChord(chord));
    return SHORTCUTS.filter((o) =>
        o.id !== d.id && scopesOverlap(d.scope, o.scope) && takenKeys(o, overrides, platform).some((k) => expandChord(k).some((c) => mine.has(c))));
}

export const quoteLabels = (defs: readonly ShortcutDef[]) => defs.map((d) => `「${d.label}」`).join('、');

// 錄到的按鍵 → 要存的：數字一組的動作按 ⌥3 也是改成 ⌥1–9
export const toBinding = (d: ShortcutDef, chord: string) =>
    (isDigitGroup(d) ? chord.replace(/Digit[1-9]$/, 'Digit1-9') : chord);
const isDigitGroup = (d: ShortcutDef) => !!d.keys[0]?.endsWith('Digit1-9');

// 不看衝突的規則：回傳不能用的原因
function invalidReason(d: ShortcutDef, chord: string, platform: Platform): string | null {
    const p = parseChord(chord);
    if (!d.editable || !p || p.twice) return '這個按鍵不能使用';
    const text = chordText(chord, platform);
    if (NAVIGATION.test(p.code)) return `${text} 用來操作按鈕、清單與輸入框，不能使用`;
    if (isDigitGroup(d) !== (p.code === 'Digit1-9')) return '這個動作用上排的數字鍵 1–9，請按修飾鍵加一個數字';
    for (const c of expandChord(chord)) {
        const reserved = reservedReason(c, platform);
        if (reserved) return `${chordText(c, platform)} 是${reserved}，不能使用`;
    }
    const functionKey = /^F\d+$/.test(p.code);
    if (functionKey) return null;
    const mod = p.mods.includes('Mod') || p.mods.includes('Ctrl');
    const modText = platform === 'mac' ? '⌘ 或 ⌃' : 'Ctrl';
    // 打字時也可以用的動作：macOS 的 ⌥ 會打出符號、Windows 的 Alt 會開選單，只有 ⌥／Alt 不夠
    if (d.scope === 'global' && !mod) return `這個動作打字時也可以用，要搭配 ${modText}`;
    if (!mod && !p.mods.includes('Alt')) return `要搭配 ${modText}${platform === 'mac' ? '、⌥' : ' 或 Alt'}，避免碰到鍵盤就觸發`;
    return null;
}

export function checkBinding(d: ShortcutDef, chord: string, overrides: Overrides, platform: Platform): BindingCheck {
    const invalid = invalidReason(d, chord, platform);
    if (invalid) return { level: 'block', message: invalid };
    const others = findConflicts(d, chord, overrides, platform);
    if (!others.length) return { level: 'ok' };
    const text = chordText(chord, platform);
    const locked = others.filter((o) => !o.editable);
    if (locked.length) return { level: 'block', message: `${text} 是固定的${quoteLabels(locked)}，不能使用` };
    return { level: 'conflict', message: `${text} 已經是${quoteLabels(others)}`, others };
}

// 這一版看得懂、也能用的改鍵。看不懂的（未知動作、固定鍵、格式不同）不使用，存檔時原樣留著
export function isUsableOverride(id: string, keys: unknown, platform: Platform): keys is readonly string[] {
    const d = defById(id);
    return !!d?.editable && Array.isArray(keys) && keys.length <= 1 &&
        keys.every((k) => typeof k === 'string' && isValidChord(k) && !invalidReason(d, k, platform));
}

// 從 localStorage 讀回的改鍵：只留能用的；撞到固定鍵的去掉，互相衝突時留登錄表順序在前的
export function sanitizeOverrides(raw: unknown, platform: Platform): Record<string, readonly string[]> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, readonly string[]> = {};
    for (const d of SHORTCUTS) {
        const keys = Object.hasOwn(raw, d.id) ? (raw as Record<string, unknown>)[d.id] : undefined;
        if (!isUsableOverride(d.id, keys, platform)) continue;
        const clash = keys.some((k) => findConflicts(d, k, out, platform).some((o) => !o.editable || o.id in out));
        if (!clash) out[d.id] = keys;
    }
    return out;
}

// 使用者自己設的鍵優先：預設鍵（例如新版才加的動作）撞到時，那個動作變成未設定
export function yieldDefaults(own: Overrides, platform: Platform): Overrides {
    const out = { ...own };
    for (const id of Object.keys(own)) for (const k of own[id]!) {
        for (const o of findConflicts(defById(id)!, k, own, platform)) if (o.editable && !(o.id in own)) out[o.id] = [];
    }
    return out;
}
