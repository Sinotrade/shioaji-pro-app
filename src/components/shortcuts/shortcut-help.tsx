// src/components/shortcuts/shortcut-help.tsx — 快捷鍵一覽（⌘／、Ctrl＋/，#406）
//
// 只列現在有按鍵的動作；目前的面板用得到的排最前面。同一個按鍵再按一次關閉。

import { Search, X } from 'lucide-react';
import { useState } from 'react';
import { useShortcutKeys } from '../../hooks/use-shortcut-keys';
import { useRiskSettings } from '../../lib/risk';
import { requestShortcutSettings, useFocusedPanel } from '../../lib/shortcuts/guards';
import { GROUP_LABEL, GROUP_ORDER, PANEL_GROUPS, SHORTCUTS, effectiveKeys, matchesQuery } from '../../lib/shortcuts/registry';
import { useShortcutState } from '../../lib/shortcuts/store';
import { Dialog, DialogTitle } from '../../ui';
import { button, icon, iconButton, input, tag } from '../controls.css';
import { KeyCaps } from './key-caps';
import * as css from './shortcuts.css';

// 按鍵旁邊的說明：什麼時候才有用
const NOTE: Partial<Record<string, string>> = {
    'chart.lockOrders': '焦點在 K 線圖',
    'ticket.side': '不在輸入框時',
};

export function ShortcutHelp({ panelType, popout, onClose }: { panelType: string | undefined; popout: boolean; onClose: () => void }) {
    const { overrides, platform } = useShortcutState();
    const escOn = useRiskSettings().escCancelAll;
    const [query, setQuery] = useState('');
    const current = (panelType && PANEL_GROUPS[panelType]) || [];
    const groups = [...current, ...GROUP_ORDER.filter((g) => !current.includes(g))]
        .map((g) => ({
            g,
            defs: SHORTCUTS.filter((d) =>
                d.group === g && !(popout && d.mainOnly) && effectiveKeys(d, overrides).length > 0 && matchesQuery(d, overrides, query)),
        }))
        .filter((x) => x.defs.length);
    return (
        <Dialog open onClose={onClose} className={css.sheet}>
            <div className={css.sheetHead}>
                <DialogTitle>快捷鍵</DialogTitle>
                <button type='button' className={iconButton()} aria-label='關閉' title='關閉（Esc）' onClick={onClose}><X className={icon.sm} /></button>
            </div>
            <div className={css.sheetSearch}>
                <span className={css.search}>
                    <Search className={`${icon.sm} ${css.searchIcon}`} aria-hidden />
                    <input autoFocus className={input()} placeholder='搜尋動作或按鍵' aria-label='搜尋快捷鍵' value={query} onChange={(e) => setQuery(e.target.value)} />
                </span>
            </div>
            <div className={css.columns}>
                {groups.map(({ g, defs }) => (
                    <section key={g} className={css.section}>
                        <h3 className={css.sectionHead}>{GROUP_LABEL[g]}{current.includes(g) && <span className={tag()}>目前面板</span>}</h3>
                        {defs.map((d) => {
                            const note = d.id === 'orders.cancelAll' ? (escOn ? '已開啟' : '已關閉') : NOTE[d.id];
                            return (
                                <div key={d.id} className={css.helpRow}>
                                    <span>{d.label}{note && <span className={css.helpNote}>{note}</span>}</span>
                                    <KeyCaps keys={effectiveKeys(d, overrides)} platform={platform} />
                                </div>
                            );
                        })}
                    </section>
                ))}
                {!groups.length && <p className={css.hint}>找不到「{query.trim()}」</p>}
            </div>
            <div className={css.sheetFoot}>
                <span>還沒設定按鍵的動作不列在這裡</span>
                {popout ? <span>要修改請到主視窗的設定</span> : (
                    <button type='button' className={button({ tone: 'outline' })} onClick={() => { onClose(); requestShortcutSettings(); }}>修改快捷鍵</button>
                )}
            </div>
        </Dialog>
    );
}

/** 主視窗與每個彈出視窗各放一個 */
export function ShortcutHelpHost({ popoutType }: { popoutType?: string }) {
    const [open, setOpen] = useState(false);
    const focused = useFocusedPanel();
    // 開著時自己就是一層對話框，仍要收得到同一個按鍵
    useShortcutKeys({ 'help.open': () => setOpen((v) => !v) }, { inLayer: open });
    return open ? <ShortcutHelp panelType={popoutType ?? focused?.type} popout={popoutType !== undefined} onClose={() => setOpen(false)} /> : null;
}
