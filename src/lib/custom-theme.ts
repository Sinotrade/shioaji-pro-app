// src/lib/custom-theme.ts — 自訂配色（主題「自訂」）：使用者只挑六個顏色，
// 其餘 token（面板層次、邊框、次要文字、漲跌底色）由這六色推算，
// 以 inline CSS 變數蓋在起始底色（深色／淺色）的 theme class 上。

import type { Convention } from './theme-store';
import { BLUE_ACCENT, FIXED, STANDARD, contrast, hueSat, mix, themeColors, type PaletteRow } from './theme-palette';

export { alpha, mix } from './theme-palette';

export type CustomBase = 'dark' | 'light';

export interface CustomTheme {
    base: CustomBase;
    background: string;
    panel: string;
    foreground: string;
    accent: string;
    red: string;
    green: string;
}

export type CustomColorKey = Exclude<keyof CustomTheme, 'base'>;

/** 六個可挑的顏色：標籤與色票下方的「會影響：…」說明 */
export const CUSTOM_COLOR_FIELDS: { key: CustomColorKey; label: string; affects: string }[] = [
    { key: 'background', label: '背景', affects: '面板之間的縫隙、輸入框的凹陷底' },
    { key: 'panel', label: '面板', affects: '面板與卡片的底；浮出選單、滑過底色、邊框會依它自動調深淺' },
    { key: 'foreground', label: '文字', affects: '所有文字與數字；次要文字、邊框會依它自動調淡' },
    { key: 'accent', label: '強調色', affects: '選中的選項、主要按鈕、開關與勾選、鍵盤焦點、連結（主要按鈕的字會自動配黑或白）' },
    { key: 'red', label: '紅（台式漲／國際跌）', affects: '上漲價格、買進按鈕、K 線紅棒（國際配色時是下跌、賣出）' },
    { key: 'green', label: '綠（台式跌／國際漲）', affects: '下跌價格、賣出按鈕、K 線綠棒（國際配色時是上漲、買進）' },
];

const baseTheme = (b: CustomBase): CustomTheme => {
    const s = STANDARD[b];
    return { base: b, background: s.background, panel: s.panel, foreground: s.foreground, accent: s.accent, red: s.red, green: s.green };
};

// 標準深色／淺色（從單一來源表讀）：「重設為起始底色」與新建自訂主題的起點
export const CUSTOM_BASES: Record<CustomBase, CustomTheme> = { dark: baseTheme('dark'), light: baseTheme('light') };

// 依起始底色以外、固定的預設組（都是深色底）
export const CUSTOM_PRESETS: { name: string; theme: CustomTheme }[] = [
    { name: '深海藍', theme: { base: 'dark', background: '#0b1628', panel: '#132238', foreground: '#dfe7f5', accent: '#4da3ff', red: '#ff4d5e', green: '#22c997' } },
    { name: '墨綠', theme: { base: 'dark', background: '#0d1411', panel: '#15201b', foreground: '#dde8e1', accent: '#3ecf8e', red: '#f2545b', green: '#2fbf71' } },
    // 原本的強調色 #e0a43c 和警示同色，改成赤陶色
    { name: '暖灰', theme: { base: 'dark', background: '#161412', panel: '#201d1a', foreground: '#ece6df', accent: '#d9825b', red: '#f0564a', green: '#3fb58a' } },
    { name: '黑紫', theme: { base: 'dark', background: '#1b1b1f', panel: '#26262c', foreground: '#e6e3f0', accent: '#b58cff', red: '#ff5c7a', green: '#35c79a' } },
];

/** 編輯器顯示的預設組：第一個「藍」依目前的起始底色取標準值、強調色換回原本的藍 */
export function customPresets(base: CustomBase): { name: string; theme: CustomTheme }[] {
    return [{ name: '藍', theme: { ...CUSTOM_BASES[base], accent: BLUE_ACCENT[base] } }, ...CUSTOM_PRESETS];
}

const HEX = /^#[0-9a-f]{6}$/i;

export function isCustomTheme(v: unknown): v is CustomTheme {
    if (!v || typeof v !== 'object') return false;
    const t = v as Record<string, unknown>;
    return (
        (t.base === 'dark' || t.base === 'light') &&
        CUSTOM_COLOR_FIELDS.every(({ key }) => typeof t[key] === 'string' && HEX.test(t[key] as string))
    );
}

/** 六色推出完整的來源色（底色層級用公式推；標準主題則直接用 STANDARD 的手調值） */
export function customRow(t: CustomTheme): PaletteRow {
    const dark = t.base === 'dark';
    const fg = t.foreground;
    return {
        base: t.base,
        background: t.background,
        panel: t.panel,
        panelRaised: mix(t.panel, fg, dark ? 0.04 : 0.02),
        inset: mix(t.background, t.panel, 0.4),
        muted: mix(t.panel, fg, dark ? 0.07 : 0.06),
        foreground: fg,
        // 淺底時次要文字要更接近文字色，維持 4.5:1 以上的對比
        mutedForeground: mix(fg, t.panel, dark ? 0.42 : 0.3),
        border: mix(t.panel, fg, dark ? 0.1 : 0.12),
        borderBright: mix(t.panel, fg, dark ? 0.18 : 0.22),
        accent: t.accent,
        red: t.red,
        green: t.green,
        redFlash: dark ? 0.2 : 0.16,
        greenFlash: dark ? 0.2 : 0.16,
    };
}

/** 六色推算出完整的 color token（鍵名同 theme.css.ts 的 vars.color） */
export function customTokens(t: CustomTheme, convention: Convention): Record<string, string> {
    return themeColors(customRow(t), convention);
}

/** 編輯器的提示（只提示，不擋儲存） */
export function customThemeHints(t: CustomTheme): string[] {
    const row = customRow(t);
    const f = FIXED[t.base];
    const hints: string[] = [];
    if (contrast(t.foreground, t.panel) < 4.5) hints.push('文字和面板太接近，可能看不清楚');
    const ac = contrast(t.accent, t.panel);
    if (ac < 3) hints.push('選中與焦點可能看不出來');
    else if (ac < 4.5) hints.push('連結與選中的字可能不易讀');
    const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    const r = hueSat(t.red);
    const g = hueSat(t.green);
    if (hueGap(r.hue, g.hue) < 30) hints.push('漲跌顏色太接近');
    // 只比對有彩度的顏色：中性的強調色不會觸發
    const a = hueSat(t.accent);
    if (a.sat >= 0.25 && [f.warning, f.danger, row.red, row.green].some((c) => {
        const o = hueSat(c);
        return o.sat >= 0.25 && hueGap(a.hue, o.hue) < 20;
    })) hints.push('強調色和警示／漲跌色接近，選中狀態可能被誤認');
    return hints;
}
