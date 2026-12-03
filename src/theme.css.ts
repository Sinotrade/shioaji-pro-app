// src/theme.css.ts — themeable design tokens.
// 2 modes (dark / light) × 2 price-color conventions
// (tw: red-up green-down, intl: green-up red-down) = 4 theme classes.

import {
    createTheme,
    globalKeyframes,
    globalStyle,
} from '@vanilla-extract/css';

interface Palette {
    background: string;
    panel: string;
    panelRaised: string;
    inset: string;
    foreground: string;
    muted: string;
    mutedForeground: string;
    border: string;
    borderBright: string;
    accent: string;
    accentDim: string;
    amber: string;
    red: string;
    redDim: string;
    redFlash: string;
    green: string;
    greenDim: string;
    greenFlash: string;
    // 狀態錯誤色（斷線、錯誤、破壞性動作）：朱紅，和漲跌紅分開，與 mobile 一致
    danger: string;
    dangerDim: string;
    // 白字實心底（按鈕、徽章）：深色朱紅太亮，白字不足 4.5:1，改用較深的朱紅
    dangerSolid: string;
    // 日內區間軌的引線（影線）：漲跌色往 wickBase 混到 wickShare，霧面淡色但對背景仍過 3:1
    wickBase: string;
    wickShare: string;
    // focus ring：鍵盤焦點的外框色（強調色半透明），所有控制項共用
    ring: string;
    // 浮層陰影：深色底陰影要更重才看得出層次；淺色底收斂
    shadowSm: string;
    shadowMd: string;
    shadowLg: string;
}

// 深色＝原本的純黑（使用者 2026-09-29 決定只留純黑與淺色）
const dark: Palette = {
    background: '#000000',
    panel: '#0a0c10',
    panelRaised: '#10131a',
    inset: '#040508',
    foreground: '#d5dbe8',
    muted: '#14181f',
    mutedForeground: '#7e8798',
    border: '#1a1f29',
    borderBright: '#2a3140',
    accent: '#3d8bff',
    accentDim: 'rgba(61, 139, 255, 0.12)',
    amber: '#e0a43c',
    red: '#f23645',
    redDim: 'rgba(242, 54, 69, 0.13)',
    redFlash: 'rgba(242, 54, 69, 0.2)',
    green: '#16b389',
    greenDim: 'rgba(22, 179, 137, 0.13)',
    greenFlash: 'rgba(22, 179, 137, 0.18)',
    // 對 panel 6.92:1；白字對 dangerSolid 4.87:1
    danger: '#ff6a4d',
    dangerDim: 'rgba(255, 106, 77, 0.13)',
    dangerSolid: '#d03a24',
    // 往灰色混：紅 #b85e6e 4.53:1、綠 #4a9d90 6.07:1（對 panel）
    wickBase: '#7e8798',
    wickShare: '50%',
    ring: 'rgba(61, 139, 255, 0.5)',
    shadowSm: '0 1px 2px rgba(0, 0, 0, 0.4)',
    shadowMd: '0 6px 20px rgba(0, 0, 0, 0.35)',
    shadowLg: '0 18px 48px rgba(0, 0, 0, 0.45)',
};

const light: Palette = {
    background: '#eef0f3',
    panel: '#ffffff',
    panelRaised: '#f7f8fa',
    inset: '#f1f3f6',
    foreground: '#1c2433',
    muted: '#e9ecf1',
    mutedForeground: '#5f6b80',
    border: '#dde2e9',
    borderBright: '#c3ccd9',
    accent: '#2962ff',
    accentDim: 'rgba(41, 98, 255, 0.10)',
    amber: '#b97f14',
    red: '#d6213a',
    redDim: 'rgba(214, 33, 58, 0.10)',
    redFlash: 'rgba(214, 33, 58, 0.16)',
    green: '#0a8a66',
    greenDim: 'rgba(10, 138, 102, 0.10)',
    greenFlash: 'rgba(10, 138, 102, 0.14)',
    // 對 panel 5.41:1、對 background 4.74:1；白字對 dangerSolid 5.41:1
    danger: '#c5341a',
    dangerDim: 'rgba(197, 52, 26, 0.10)',
    dangerSolid: '#c5341a',
    // 淺色的灰比實體深，往灰混會比實體還搶眼，改往白混：紅 #de4d61 3.93:1、綠 #3ba185 3.17:1
    wickBase: '#ffffff',
    wickShare: '80%',
    ring: 'rgba(41, 98, 255, 0.45)',
    shadowSm: '0 1px 2px rgba(16, 24, 40, 0.06)',
    shadowMd: '0 6px 20px rgba(16, 24, 40, 0.12)',
    shadowLg: '0 18px 48px rgba(16, 24, 40, 0.18)',
};

// tw: red = up (台股慣例); intl: green = up
function makeTokens(p: Palette, convention: 'tw' | 'intl') {
    const up = convention === 'tw' ? p.red : p.green;
    const upDim = convention === 'tw' ? p.redDim : p.greenDim;
    const upFlash = convention === 'tw' ? p.redFlash : p.greenFlash;
    const down = convention === 'tw' ? p.green : p.red;
    const downDim = convention === 'tw' ? p.greenDim : p.redDim;
    const downFlash = convention === 'tw' ? p.greenFlash : p.redFlash;
    return {
        color: {
            background: p.background,
            panel: p.panel,
            panelRaised: p.panelRaised,
            inset: p.inset,
            foreground: p.foreground,
            muted: p.muted,
            mutedForeground: p.mutedForeground,
            border: p.border,
            borderBright: p.borderBright,
            accent: p.accent,
            accentDim: p.accentDim,
            magenta: p.mutedForeground,
            amber: p.amber,
            up,
            upDim,
            upFlash,
            down,
            downDim,
            downFlash,
            wickUp: `color-mix(in srgb, ${up} ${p.wickShare}, ${p.wickBase})`,
            wickDown: `color-mix(in srgb, ${down} ${p.wickShare}, ${p.wickBase})`,
            flat: p.mutedForeground,
            // 狀態色（成功／錯誤／正式環境等）固定，不隨漲跌配色翻轉；
            // 錯誤用朱紅 danger，不沿用漲跌紅，避免台股配色下錯誤和「漲」同色。
            // 價格、買賣方向才用 up／down
            success: p.green,
            successDim: p.greenDim,
            danger: p.danger,
            dangerDim: p.dangerDim,
            // 白字實心底專用（按鈕、徽章）；文字、邊框、點、淡底仍用 danger
            dangerSolid: p.dangerSolid,
            // 鍵盤焦點外框（:focus-visible），見 docs/DESIGN_SYSTEM.md
            ring: p.ring,
        },
        space: {
            xs: '0.25rem',
            sm: '0.5rem',
            md: '1rem',
            lg: '1.5rem',
            xl: '2rem',
        },
        radius: {
            sm: '0.25rem',
            md: '0.375rem',
            lg: '0.5rem',
        },
        // 字級五階：由現有最常用的幾種收斂（交易終端密度，比 shadcn 預設小）
        fontSize: {
            xs: '0.6rem', // 角標、徽章、圖例
            sm: '0.66rem', // 表格、清單、次要說明（最常用）
            md: '0.72rem', // 控制項文字、一般內文
            lg: '0.8rem', // 面板標題、對話框內文
            xl: '1rem', // 對話框標題、強調數字
        },
        // 控制項高度：按鈕、輸入框、下拉選單、滑桿的點擊區
        controlHeight: {
            sm: '20px',
            md: '24px',
        },
        shadow: {
            sm: p.shadowSm, // 浮起的按鈕、thumb
            md: p.shadowMd, // 下拉、popover、tooltip
            lg: p.shadowLg, // 對話框
        },
        // 疊層順序：新元件用這組，舊程式的寫死值遷移時改用
        zIndex: {
            raised: '1',
            sticky: '10',
            dropdown: '1000',
            overlay: '2000',
            modal: '2100',
            toast: '2200',
        },
        motion: {
            fast: '120ms', // hover、focus、按下
            normal: '200ms', // 展開、淡入
            easing: 'cubic-bezier(0.2, 0, 0, 1)',
        },
        font: {
            display:
                "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
            mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
            body: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
        },
    };
}

export const [darkTwClass, vars] = createTheme(makeTokens(dark, 'tw'));

export const themeClasses: Record<string, string> = {
    'dark-tw': darkTwClass,
    'dark-intl': createTheme(vars, makeTokens(dark, 'intl')),
    'light-tw': createTheme(vars, makeTokens(light, 'tw')),
    'light-intl': createTheme(vars, makeTokens(light, 'intl')),
};

// price-update flash animations follow the active theme
globalKeyframes('flash-up', {
    '0%': { background: vars.color.upFlash },
    '100%': { background: 'transparent' },
});

globalKeyframes('flash-down', {
    '0%': { background: vars.color.downFlash },
    '100%': { background: 'transparent' },
});

globalStyle('html, body', {
    background: vars.color.background,
    color: vars.color.foreground,
});

globalStyle('body', {
    fontFamily: vars.font.body,
});

// native <option> popups don't inherit the themed select colors on
// Linux/Windows — without this, dark themes render white-on-white text
// in every dropdown (issue #1)
globalStyle('select option', {
    background: vars.color.panel,
    color: vars.color.foreground,
});

globalStyle('::-webkit-scrollbar', { width: '8px', height: '8px' });
globalStyle('::-webkit-scrollbar-track', { background: 'transparent' });
globalStyle('::-webkit-scrollbar-thumb', {
    background: vars.color.border,
    borderRadius: '4px',
});
globalStyle('::-webkit-scrollbar-thumb:hover', {
    background: vars.color.borderBright,
});
