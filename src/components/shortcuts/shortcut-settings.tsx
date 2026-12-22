// src/components/shortcuts/shortcut-settings.tsx — 設定 → 快捷鍵（#406）
//
// 點按鍵錄製新的、清除、還原一個或全部；和別的動作重複時先寫出會怎樣，按了才換。

import { Ban, RotateCcw, Search, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { pushEscHandler } from '../../hooks/use-esc-close';
import { useRiskSettings } from '../../lib/risk';
import { holdKeyboard } from '../../lib/shortcuts/guards';
import { chordFromEvent, chordText, type Platform } from '../../lib/shortcuts/keys';
import {
    GROUP_LABEL,
    GROUP_ORDER,
    GROUP_WHEN,
    SHORTCUTS,
    effectiveKeys,
    matchesQuery,
    quoteLabels,
    toBinding,
    type BindingCheck,
    type ShortcutDef,
} from '../../lib/shortcuts/registry';
import { changedShortcuts, clearBinding, resetAllBindings, resetBinding, setBinding, useShortcutState } from '../../lib/shortcuts/store';
import { Collapsible } from '../../ui';
import { button, icon, iconButton, input, tag } from '../controls.css';
import { KeyCaps } from './key-caps';
import * as css from './shortcuts.css';

const MOD_CAPS: Record<Platform, [string, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'][]> = {
    mac: [['⌃', 'ctrlKey'], ['⌘', 'metaKey'], ['⌥', 'altKey'], ['⇧', 'shiftKey']],
    win: [['Ctrl', 'ctrlKey'], ['Alt', 'altKey'], ['Shift', 'shiftKey']],
};

// 錄製：在 window 的 capture 擋下所有按鍵，不會傳到下單面板、全部刪單或設定視窗的 Esc
function useRecorder(active: boolean, platform: Platform, onChord: (chord: string) => void, onCancel: () => void): string[] {
    const [mods, setMods] = useState<string[]>([]);
    const cb = useRef({ onChord, onCancel });
    cb.current = { onChord, onCancel };
    useEffect(() => {
        if (!active) return;
        const release = holdKeyboard();
        // 疊在最上層：圖表的 Esc 看到有東西開著就不處理
        const popEsc = pushEscHandler(() => cb.current.onCancel());
        const held = (e: KeyboardEvent) => setMods(MOD_CAPS[platform].filter(([, k]) => e[k]).map(([cap]) => cap));
        const onDown = (e: KeyboardEvent) => {
            e.stopImmediatePropagation();
            const bare = !e.metaKey && !e.ctrlKey && !e.altKey;
            // Tab 照常移動焦點，等於不改了
            if (bare && e.key === 'Tab') return cb.current.onCancel();
            e.preventDefault();
            if (e.repeat) return;
            if (bare && !e.shiftKey && e.key === 'Escape') return cb.current.onCancel();
            const chord = chordFromEvent(e, platform);
            if (chord) cb.current.onChord(chord);
            else held(e);
        };
        const cancel = () => cb.current.onCancel();
        window.addEventListener('keydown', onDown, true);
        window.addEventListener('keyup', held, true);
        window.addEventListener('blur', cancel);
        window.addEventListener('pointerdown', cancel, true);
        return () => {
            window.removeEventListener('keydown', onDown, true);
            window.removeEventListener('keyup', held, true);
            window.removeEventListener('blur', cancel);
            window.removeEventListener('pointerdown', cancel, true);
            popEsc();
            // 等這一下按鍵派送完才交還，設定視窗才不會跟著關
            setTimeout(release, 0);
            setMods([]);
        };
    }, [active, platform]);
    return mods;
}

interface Pending {
    chord: string;
    check: Extract<BindingCheck, { level: 'conflict' | 'block' }>;
    apply: (replace: boolean) => BindingCheck;
}

function Notice({ pending, platform, onApplied, onRetry }: { pending: Pending; platform: Platform; onApplied: () => void; onRetry: () => void }) {
    const { check, chord } = pending;
    const conflict = check.level === 'conflict';
    return (
        <div className={css.notice} role='status'>
            <div className={css.noticeText}>
                {conflict ? <TriangleAlert className={`${icon.sm} ${css.noticeIcon}`} /> : <Ban className={`${icon.sm} ${css.noticeIcon}`} />}
                <span>
                    {check.message}
                    {conflict && <span className={css.noticeSub}>改用後，{quoteLabels(check.others)}會變成未設定。</span>}
                </span>
            </div>
            <div className={css.noticeActions}>
                <button type='button' className={button({ size: 'sm', tone: conflict ? 'ghost' : 'outline' })} onClick={onRetry}>換一個鍵</button>
                {conflict && (
                    <button type='button' className={button({ size: 'sm', tone: 'primary' })} onClick={() => { pending.apply(true); onApplied(); }}>
                        改用 {chordText(chord, platform)}
                    </button>
                )}
            </div>
        </div>
    );
}

function Row({ d, recording, onRecord, onStop }: { d: ShortcutDef; recording: boolean; onRecord: () => void; onStop: () => void }) {
    const { overrides, platform } = useShortcutState();
    const [pending, setPending] = useState<Pending | null>(null);
    const keyButton = useRef<HTMLButtonElement>(null);
    const keys = effectiveKeys(d, overrides);
    const changed = d.id in overrides;
    const keyText = keys.length ? keys.map((k) => chordText(k, platform)).join('、') : '未設定';

    const attempt = (chord: string, apply: (replace: boolean) => BindingCheck) => {
        const check = apply(false);
        setPending(check.level === 'ok' ? null : { chord: toBinding(d, chord), check, apply });
    };
    const mods = useRecorder(recording, platform, (chord) => {
        onStop();
        attempt(chord, (replace) => setBinding(d.id, chord, replace));
    }, onStop);
    const record = () => {
        setPending(null);
        keyButton.current?.focus();
        onRecord();
    };
    // 按鈕按下後會消失（清除、還原、提示裡的鈕），焦點先移回按鍵
    const done = () => {
        setPending(null);
        keyButton.current?.focus();
    };
    return (
        <>
            <div className={css.row} data-active={recording || pending ? '' : undefined}>
                <span className={css.label}>
                    <span className={css.labelText}>{d.label}</span>
                    {changed && <span className={tag()}>已改</span>}
                </span>
                <span className={css.actions}>
                    {keys.length > 0 && !recording && (
                        <button type='button' className={`${iconButton()} ${css.reveal}`} aria-label={`清除「${d.label}」的按鍵`} title='清除'
                            onClick={() => { done(); clearBinding(d.id); }}>
                            <X className={icon.sm} />
                        </button>
                    )}
                    {changed && !recording && (
                        <button type='button' className={iconButton()} aria-label={`還原「${d.label}」的預設按鍵`}
                            title={`還原成${d.keys.length ? ` ${d.keys.map((k) => chordText(k, platform)).join('、')}` : '未設定'}`}
                            onClick={() => { done(); attempt(d.keys[0] ?? '', (replace) => resetBinding(d.id, replace)); }}>
                            <RotateCcw className={icon.sm} />
                        </button>
                    )}
                </span>
                {/* 錄製時沿用同一個按鈕，焦點不會掉到別處 */}
                <button ref={keyButton} type='button' className={css.keyButton} aria-pressed={recording}
                    aria-label={recording ? `「${d.label}」：按下新的按鍵，Esc 取消` : `「${d.label}」目前是 ${keyText}，按下修改`}
                    onClick={record}>
                    {recording ? (
                        <>
                            {mods.map((m) => <kbd key={m} className={css.cap}>{m}</kbd>)}
                            <span className={css.recordHint}>按下新的按鍵，Esc 取消</span>
                        </>
                    ) : <KeyCaps keys={keys} platform={platform} />}
                </button>
            </div>
            {pending && <Notice pending={pending} platform={platform} onApplied={done} onRetry={record} />}
        </>
    );
}

function FixedRows({ defs, platform, escOn }: { defs: readonly ShortcutDef[]; platform: Platform; escOn: boolean }) {
    return (
        <>
            {defs.map((d) => (
                <div key={d.id} className={css.row}>
                    <span className={css.labelText}>{d.label}{d.id === 'orders.cancelAll' && <span className={css.helpNote}>{escOn ? '已開啟' : '已關閉'}</span>}</span>
                    <span className={css.fixedKeys}><KeyCaps keys={d.keys} platform={platform} /></span>
                </div>
            ))}
            <p className={css.hint}>全部刪單（連按兩下 Esc）的開關在「風控」。</p>
        </>
    );
}

export function ShortcutSettings() {
    const { overrides, platform, newerData } = useShortcutState();
    const escOn = useRiskSettings().escCancelAll;
    const [query, setQuery] = useState('');
    const [recordingId, setRecordingId] = useState<string | null>(null);
    const [confirmReset, setConfirmReset] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null);
    const changed = changedShortcuts(overrides);
    const visible = SHORTCUTS.filter((d) => matchesQuery(d, overrides, query));
    const fixedDefs = visible.filter((d) => !d.editable);
    const groups = GROUP_ORDER.map((g) => ({ g, defs: visible.filter((d) => d.editable && d.group === g) })).filter((x) => x.defs.length);
    const one = changed.length === 1 ? changed[0]! : null;
    const text = (keys: readonly string[]) => (keys[0] ? chordText(keys[0], platform) : '未設定');

    return (
        <div className={css.settings}>
            <div className={css.toolbar}>
                <span className={css.search}>
                    <Search className={`${icon.sm} ${css.searchIcon}`} aria-hidden />
                    <input ref={searchRef} className={input()} placeholder='搜尋動作或按鍵' aria-label='搜尋快捷鍵' value={query} onChange={(e) => setQuery(e.target.value)} />
                </span>
                <button type='button' className={button({ tone: 'outline' })} disabled={!changed.length} onClick={() => setConfirmReset(true)}>
                    <RotateCcw className={icon.sm} />全部還原
                </button>
            </div>
            {confirmReset && changed.length > 0 && (
                <div className={css.notice} role='status'>
                    <div className={css.noticeText}>
                        <TriangleAlert className={`${icon.sm} ${css.noticeIcon}`} />
                        <span>
                            還原 {changed.length} 個改過的按鍵？
                            <span className={css.noticeSub}>
                                {one ? `「${one.label}」會從 ${text(effectiveKeys(one, overrides))} 改回 ${text(one.keys)}。` : `${quoteLabels(changed)}會改回預設按鍵。`}
                            </span>
                        </span>
                    </div>
                    <div className={css.noticeActions}>
                        <button type='button' className={button({ size: 'sm', tone: 'ghost' })} onClick={() => { setConfirmReset(false); searchRef.current?.focus(); }}>取消</button>
                        <button type='button' className={button({ size: 'sm', tone: 'primary' })}
                            onClick={() => { setConfirmReset(false); setRecordingId(null); resetAllBindings(); searchRef.current?.focus(); }}>
                            全部還原
                        </button>
                    </div>
                </div>
            )}
            {newerData && <p className={css.hint}>這台電腦存的快捷鍵來自較新的版本。在這裡改的，關掉 App 後不會保留。</p>}
            <div className={css.list}>
                {groups.map(({ g, defs }) => (
                    <section key={g}>
                        <h3 className={css.groupHead}>{GROUP_LABEL[g]}{GROUP_WHEN[g] && <span className={css.when}>{GROUP_WHEN[g]}</span>}</h3>
                        {defs.map((d) => (
                            <Row key={d.id} d={d} recording={recordingId === d.id} onRecord={() => setRecordingId(d.id)} onStop={() => setRecordingId(null)} />
                        ))}
                    </section>
                ))}
                {fixedDefs.length > 0 && (query.trim() ? (
                    <section>
                        <h3 className={css.groupHead}>不能改的按鍵</h3>
                        <FixedRows defs={fixedDefs} platform={platform} escOn={escOn} />
                    </section>
                ) : (
                    // 在清單最下面：展開後捲進來，不然看不到展開的內容。等展開動畫（0.3 秒）結束
                    <div className={css.fold} onClick={(e) => {
                        const el = e.currentTarget;
                        setTimeout(() => el.scrollIntoView?.({ block: 'nearest' }), 350);
                    }}>
                        <Collapsible label={`不能改的按鍵（${fixedDefs.length}）`} triggerClassName={button({ tone: 'ghost', size: 'sm' })}>
                            <FixedRows defs={fixedDefs} platform={platform} escOn={escOn} />
                        </Collapsible>
                    </div>
                ))}
                {!visible.length && <p className={css.hint}>找不到「{query.trim()}」</p>}
            </div>
        </div>
    );
}
