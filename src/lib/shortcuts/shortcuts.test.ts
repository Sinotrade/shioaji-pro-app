import { beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
    });
    return m;
});

import { chordFromEvent, chordText, parseChord } from './keys';
import { matchesShortcut } from './match';
import { SHORTCUTS, checkBinding, defById, effectiveKeys, findConflicts, sanitizeOverrides } from './registry';
import { SHORTCUTS_STORAGE_KEY, __setShortcutPlatformForTests, changedShortcuts, clearBinding, getShortcutState, resetAllBindings, resetBinding, setBinding } from './store';

const ev = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}, key = '') =>
    ({ code, key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
const stored = () => JSON.parse(mem.get(SHORTCUTS_STORAGE_KEY) ?? 'null') as unknown;

beforeEach(() => {
    mem.clear();
    __setShortcutPlatformForTests('mac');
});

describe('登錄表', () => {
    it('預設鍵都能解析，可以改的彼此不衝突，兩個平台都能設', () => {
        for (const platform of ['mac', 'win'] as const) for (const d of SHORTCUTS) {
            for (const k of d.keys) expect(parseChord(k), `${d.id} ${k}`).not.toBeNull();
            if (d.editable && d.keys[0]) expect(checkBinding(d, d.keys[0], {}, platform), d.id).toEqual({ level: 'ok' });
        }
        expect(new Set(SHORTCUTS.map((d) => d.id)).size).toBe(SHORTCUTS.length);
    });

    it('B／S、⌘L、連按兩下 Esc、Delete 不能改', () => {
        for (const id of ['ticket.side', 'chart.lockOrders', 'orders.cancelAll', 'draw.delete']) {
            expect(defById(id)!.editable).toBe(false);
            expect(setBinding(id, 'Mod+KeyU').level).toBe('block');
        }
        expect(stored()).toBeNull();
    });
});

describe('按鍵比對', () => {
    it('⌘K 與 Ctrl＋K 都算，按著 ⇧ 不算', () => {
        expect(matchesShortcut('palette.open', ev('KeyK', { metaKey: true }, 'k'))).toBe(true);
        expect(matchesShortcut('palette.open', ev('KeyK', { ctrlKey: true }, 'k'))).toBe(true);
        expect(matchesShortcut('palette.open', ev('KeyK', { metaKey: true, shiftKey: true }, 'K'))).toBe(false);
        expect(matchesShortcut('palette.open', ev('KeyK', {}, 'k'))).toBe(false);
    });

    it('注音輸入時 key 不是英文，看實體鍵；Dvorak 看字母', () => {
        expect(matchesShortcut('palette.open', ev('KeyK', { metaKey: true }, 'ㄜ'))).toBe(true);
        expect(chordFromEvent(ev('KeyV', { metaKey: true }, 'k'), 'mac')).toBe('Mod+KeyK');
    });

    it('改鍵後新鍵有效、舊鍵失效；清除後都無效', () => {
        expect(setBinding('palette.open', 'Mod+KeyP').level).toBe('ok');
        expect(matchesShortcut('palette.open', ev('KeyP', { metaKey: true }, 'p'))).toBe(true);
        expect(matchesShortcut('palette.open', ev('KeyK', { metaKey: true }, 'k'))).toBe(false);
        clearBinding('palette.open');
        expect(matchesShortcut('palette.open', ev('KeyP', { metaKey: true }, 'p'))).toBe(false);
        expect(stored()).toEqual({ v: 1, overrides: { 'palette.open': [] } });
    });

    it('⌃K 明確給了別的動作時，不再當成 ⌘K', () => {
        expect(setBinding('layouts.open', 'Ctrl+KeyK').level).toBe('ok');
        expect(matchesShortcut('palette.open', ev('KeyK', { ctrlKey: true }, 'k'))).toBe(false);
        expect(matchesShortcut('layouts.open', ev('KeyK', { ctrlKey: true }, 'k'))).toBe(true);
    });
});

describe('不能用的按鍵', () => {
    const check = (id: string, chord: string, p: 'mac' | 'win' = 'mac') => checkBinding(defById(id)!, chord, {}, p);
    it.each(['KeyB', 'KeyS', 'KeyQ', 'Digit1', 'Shift+KeyA', 'Enter', 'Space', 'Mod+Enter', 'Escape', 'Mod+Escape', 'Delete', 'Tab'])('%s', (chord) => {
        expect(check('layouts.open', chord).level).toBe('block');
        expect(check('layouts.open', chord, 'win').level).toBe('block');
    });
    it('系統用掉的鍵寫出原因', () => {
        expect(check('layouts.open', 'Mod+KeyW')).toEqual({ level: 'block', message: '⌘W 是 macOS 的「關閉視窗」，不能使用' });
        expect(check('layouts.open', 'Mod+KeyR', 'win')).toEqual({ level: 'block', message: 'Ctrl+R 是「重新整理」，不能使用' });
        expect(check('layouts.open', 'F5').level).toBe('block');
    });
    it('打字時也能用的動作不能只搭配 ⌥／Alt；F 鍵可以', () => {
        expect(check('layouts.open', 'Alt+KeyG').level).toBe('block');
        expect(check('layouts.open', 'F2').level).toBe('ok');
    });
    it('固定的按鍵不能拿來用', () => {
        expect(check('layouts.open', 'Mod+KeyL')).toMatchObject({ level: 'block', message: expect.stringContaining('鎖定／解鎖委託線') as string });
    });
});

describe('衝突與還原', () => {
    it('先回報衝突、不改；確認後另一個變成未設定', () => {
        expect(setBinding('layouts.open', 'Mod+KeyK')).toMatchObject({ level: 'conflict', message: '⌘K 已經是「搜尋商品、新增面板」' });
        expect(stored()).toBeNull();
        expect(setBinding('layouts.open', 'Mod+KeyK', true)).toEqual({ level: 'ok' });
        expect(getShortcutState().overrides).toEqual({ 'layouts.open': ['Mod+KeyK'], 'palette.open': [] });
    });

    it('還原一個時預設鍵已給別人，也要先確認', () => {
        setBinding('layouts.open', 'Mod+KeyK', true);
        expect(resetBinding('palette.open').level).toBe('conflict');
        expect(resetBinding('palette.open', true).level).toBe('ok');
        expect(getShortcutState().overrides).toEqual({});
    });

    it('改回預設就不存；全部還原清掉儲存', () => {
        setBinding('help.open', 'F2');
        expect(changedShortcuts(getShortcutState().overrides).map((d) => d.id)).toEqual(['help.open']);
        setBinding('help.open', 'Mod+Slash');
        expect(mem.has(SHORTCUTS_STORAGE_KEY)).toBe(false);
        setBinding('help.open', 'F2');
        resetAllBindings();
        expect(mem.has(SHORTCUTS_STORAGE_KEY)).toBe(false);
    });

    it('讀回的資料去掉未知、固定、格式錯、不能用的，剩下的沒有衝突', () => {
        const out = sanitizeOverrides({
            nope: ['F2'], 'ticket.side': ['F2'], 'help.open': ['KeyB'], 'settings.open': ['Mod+KeyK'], 'layouts.open': 'F2', 'palette.open': ['Mod+KeyJ'],
        }, 'mac');
        expect(out).toEqual({ 'settings.open': ['Mod+KeyK'], 'palette.open': ['Mod+KeyJ'] });
        // 沒有讓出 ⌘K：衝突的那一個回到預設
        const both = sanitizeOverrides({ 'settings.open': ['Mod+KeyK'] }, 'mac');
        for (const d of SHORTCUTS) if (d.editable) for (const k of effectiveKeys(d, both)) expect(findConflicts(d, k, both), d.id).toEqual([]);
        for (const bad of [null, [], 'x', 3]) expect(sanitizeOverrides(bad, 'mac')).toEqual({});
    });
});

it('顯示：macOS 用符號，Windows 用文字', () => {
    expect(chordText('Mod+Shift+KeyZ', 'mac').replace(/\s/g, '')).toBe('⌘⇧Z');
    expect(chordText('Mod+Slash', 'win')).toBe('Ctrl+/');
});
