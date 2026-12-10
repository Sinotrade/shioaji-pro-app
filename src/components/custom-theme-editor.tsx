// src/components/custom-theme-editor.tsx — 外觀設定「自訂」主題的編輯區：
// 起始底色、預設組合（含「藍」）、六個顏色（各附「會影響」說明）、對比提示與即時預覽。

import {
    CUSTOM_BASES,
    CUSTOM_COLOR_FIELDS,
    customPresets,
    customThemeHints,
    type CustomBase,
    type CustomTheme,
} from '../lib/custom-theme';
import { TriangleAlert } from 'lucide-react';
import { setThemeSettings, useThemeSettings } from '../lib/theme-store';
import * as hud from './hud-header.css';
import * as panel from './panel.css';
import * as styles from './custom-theme-editor.css';

const BASE_OPTIONS: { key: CustomBase; label: string }[] = [
    { key: 'dark', label: '從深色開始' },
    { key: 'light', label: '從淺色開始' },
];

const same = (a: CustomTheme, b: CustomTheme) =>
    CUSTOM_COLOR_FIELDS.every(({ key }) => a[key].toLowerCase() === b[key].toLowerCase()) && a.base === b.base;

export function CustomThemeEditor() {
    const settings = useThemeSettings();
    const custom = settings.custom ?? CUSTOM_BASES.dark;
    const apply = (next: CustomTheme) => setThemeSettings({ mode: 'custom', custom: next });
    const hints = customThemeHints(custom);
    return (
        <div className={styles.editor}>
            <span className={hud.settingLabel}>起始底色</span>
            <div className={hud.settingGroup}>
                {BASE_OPTIONS.map((b) => (
                    <button
                        key={b.key}
                        className={hud.opt[custom.base === b.key ? 'on' : 'off']}
                        aria-pressed={custom.base === b.key}
                        title='以此為起點，六個顏色會換成它的預設值'
                        onClick={() => custom.base !== b.key && apply(CUSTOM_BASES[b.key])}
                    >
                        {b.label}
                    </button>
                ))}
            </div>
            <span className={hud.settingLabel}>預設組合</span>
            <div className={styles.presets}>
                {customPresets(custom.base).map((p) => (
                    <button
                        key={p.name}
                        className={styles.preset[same(p.theme, custom) ? 'on' : 'off']}
                        aria-pressed={same(p.theme, custom)}
                        onClick={() => apply(p.theme)}
                    >
                        <span className={styles.presetChip} aria-hidden>
                            <span style={{ background: p.theme.background }} />
                            <span style={{ background: p.theme.panel }} />
                            <span style={{ background: p.theme.accent }} />
                        </span>
                        {p.name}
                    </button>
                ))}
            </div>
            <span className={hud.settingLabel}>顏色（點色塊開啟選色器）</span>
            <div className={styles.swatches}>
                {CUSTOM_COLOR_FIELDS.map(({ key, label, affects }) => (
                    <div key={key} className={styles.swatchCell}>
                        <label className={styles.swatch}>
                            <input
                                type='color'
                                className={styles.colorInput}
                                value={custom[key]}
                                aria-label={`${label}顏色`}
                                aria-describedby={`custom-affects-${key}`}
                                onChange={(e) => apply({ ...custom, [key]: e.target.value })}
                            />
                            <span>{label}</span>
                            <span className={styles.hex}>{custom[key].toUpperCase()}</span>
                        </label>
                        <span id={`custom-affects-${key}`} className={styles.affects}>會影響：{affects}</span>
                    </div>
                ))}
            </div>
            {hints.length > 0 && (
                <ul className={styles.hints} aria-live='polite'>
                    {hints.map((h) => (
                        <li key={h}><TriangleAlert size={12} aria-hidden />{h}</li>
                    ))}
                </ul>
            )}
            <div className={styles.preview} aria-label='預覽'>
                <span className={styles.previewLabel}>預覽</span>
                <div className={styles.previewRow}>
                    <span className={styles.previewPrimary}>主要按鈕</span>
                    <span className={styles.previewSegment}>
                        <span className={styles.previewSegOn}>選中</span>
                        <span className={styles.previewSegOff}>未選</span>
                    </span>
                    <span className={styles.previewInput}>焦點輸入框</span>
                    <span className={styles.previewSwitch} aria-hidden><span /></span>
                </div>
                <div className={styles.previewRow}>
                    <span className={panel.dirText.up}>▲ +1.25</span>
                    <span className={panel.dirText.down}>▼ -1.25</span>
                    <span className={styles.previewBuy}>買進</span>
                    <span className={styles.previewSell}>賣出</span>
                    <svg className={styles.previewChart} viewBox='0 0 72 24' aria-hidden>
                        <line x1='0' y1='12' x2='72' y2='12' className={styles.previewCross} />
                        <line x1='40' y1='0' x2='40' y2='24' className={styles.previewCross} />
                        <rect x='6' y='8' width='5' height='10' className={styles.previewCandleUp} />
                        <rect x='18' y='5' width='5' height='9' className={styles.previewCandleDown} />
                        <rect x='30' y='9' width='5' height='11' className={styles.previewCandleUp} />
                        <rect x='50' y='6' width='5' height='8' className={styles.previewCandleDown} />
                        <rect x='62' y='4' width='5' height='12' className={styles.previewCandleUp} />
                    </svg>
                </div>
                <div className={styles.previewRow}>
                    <span className={styles.previewTag.warning}>警示</span>
                    <span className={styles.previewTag.danger}>錯誤</span>
                    <span className={styles.previewTag.info}>資訊</span>
                    <span className={styles.previewNote}>狀態色固定，不跟著自訂顏色變</span>
                </div>
            </div>
            <button
                className={styles.reset}
                disabled={same(custom, CUSTOM_BASES[custom.base])}
                onClick={() => apply(CUSTOM_BASES[custom.base])}
            >
                重設為起始底色
            </button>
        </div>
    );
}
