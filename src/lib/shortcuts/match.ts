// src/lib/shortcuts/match.ts — 這個按鍵事件是不是某個動作「目前」的按鍵（含使用者改過的）
//
// 只比對按鍵；組字、輸入中、對話框開著等條件由 guards.ts 與呼叫端判斷。

import { chordFromEvent, chordText, expandChord, type KeyEventLike, type Platform } from './keys';
import { SHORTCUTS, defById, effectiveKeys, type Overrides } from './registry';
import { getShortcutState } from './store';

// 把 macOS 的 Ctrl、Windows 的 ⊞ 當成 Mod 再比一次
function otherMod(e: KeyEventLike, platform: Platform): string | null {
    // KeyboardEvent 的屬性在 prototype 上，不能用 {...e}
    const rest = { code: e.code, key: e.key, altKey: e.altKey, shiftKey: e.shiftKey };
    if (platform === 'mac' && e.ctrlKey && !e.metaKey) return chordFromEvent({ ...rest, ctrlKey: false, metaKey: true }, platform);
    if (platform === 'win' && e.metaKey && !e.ctrlKey) return chordFromEvent({ ...rest, ctrlKey: true, metaKey: false }, platform);
    return null;
}

const used = (chord: string, overrides: Overrides) =>
    SHORTCUTS.some((d) => effectiveKeys(d, overrides).some((k) => expandChord(k).includes(chord)));

export function matchesShortcut(id: string, e: KeyEventLike): boolean {
    const d = defById(id);
    if (!d) return false;
    const { overrides, platform } = getShortcutState();
    const keys = effectiveKeys(d, overrides).flatMap((k) => (k.endsWith('*2') ? [] : expandChord(k)));
    if (!keys.length) return false;
    const chord = chordFromEvent(e, platform);
    if (chord && keys.includes(chord)) return true;
    if (!d.eitherMod) return false;
    const other = otherMod(e, platform);
    // 使用者把這個組合明確給了別的動作時，不再當成 Mod
    return !!other && keys.includes(other) && !(chord && used(chord, overrides));
}

/** 目前的按鍵，寫在提示裡用；沒有設定是 null */
export function shortcutText(id: string): string | null {
    const { overrides, platform } = getShortcutState();
    const key = effectiveKeys(defById(id)!, overrides)[0];
    return key ? chordText(key, platform) : null;
}
