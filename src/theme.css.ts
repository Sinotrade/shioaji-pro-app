// src/theme.css.ts — themeable design tokens.
// 2 modes (dark / light) × 2 price-color conventions
// (tw: red-up green-down, intl: green-up red-down) = 4 theme classes.

import {
    createGlobalTheme,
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
    // 控制項的淡底（分段切換的軌道、一般按鈕）：半透明，放在 panel、panelRaised 上都比底色深一點
    controlFill: string;
    // 分段切換選中那一段的選取塊
    segmentSelected: string;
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
    // 浮層（選單、提示）與對話框的陰影；淺色需較淡，否則顯得生硬
    shadowPopover: string;
    shadowDialog: string;
    // 分段切換的選取塊：下方一點陰影加 0.5px 細邊
    shadowSegment: string;
    // 對話框後方的遮罩
    overlay: string;
    // shadcn 式的語意色（docs/design/ui-design-system.md〈色彩〉）：
    // 輸入框、下拉選單、核取方塊、開關關閉時的外框與軌道
    input: string;
    // 鍵盤焦點的外框（:focus-visible）：強調色半透明
    ring: string;
    // 主要動作的實心底與上面的字：深色的強調色太亮，白字不足 4.5:1，改用較深的藍
    primary: string;
    primaryForeground: string;
    // 開關關閉時的圓點
    thumb: string;
    // 輸入框、按鈕下方的極淡陰影（shadcn 的 shadow-xs）；深色看不出來，設成 none
    shadowXs: string;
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
    controlFill: 'rgba(255, 255, 255, 0.055)',
    segmentSelected: 'rgba(255, 255, 255, 0.12)',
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
    shadowPopover: '0 12px 32px rgba(0, 0, 0, 0.35)',
    shadowDialog: '0 18px 48px rgba(0, 0, 0, 0.45)',
    shadowSegment: '0 1px 2px rgba(0, 0, 0, 0.55), 0 0 0 0.5px rgba(255, 255, 255, 0.06)',
    overlay: 'rgba(0, 0, 0, 0.45)',
    // 等於 borderBright：純黑底上 border（#1a1f29）的輸入框邊界看不出來
    input: '#2a3140',
    ring: 'rgba(61, 139, 255, 0.5)',
    // 白字 4.90:1
    primary: '#2b6be0',
    primaryForeground: '#ffffff',
    thumb: '#d5dbe8',
    shadowXs: 'none',
};

const light: Palette = {
    background: '#eef0f3',
    panel: '#ffffff',
    panelRaised: '#f7f8fa',
    inset: '#f1f3f6',
    foreground: '#1c2433',
    muted: '#e9ecf1',
    mutedForeground: '#5f6b80',
    // foreground 6%
    controlFill: 'rgba(28, 36, 51, 0.06)',
    segmentSelected: '#ffffff',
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
    // 以 slate12（#1c2024）為陰影色，比純黑柔和
    shadowPopover: '0 8px 24px rgba(28, 32, 36, 0.12)',
    shadowDialog: '0 16px 48px rgba(28, 32, 36, 0.18)',
    shadowSegment: '0 1px 2px rgba(28, 32, 36, 0.16), 0 0 0 0.5px rgba(28, 32, 36, 0.08)',
    overlay: 'rgba(0, 0, 0, 0.45)',
    input: '#c3ccd9',
    ring: 'rgba(41, 98, 255, 0.4)',
    // 白字 4.90:1
    primary: '#2962ff',
    primaryForeground: '#ffffff',
    thumb: '#ffffff',
    shadowXs: '0 1px 2px rgba(28, 32, 36, 0.05)',
};

// 預設字級（115%）時的根字級：16px × 1.15。字級、間距、控制項高度以這個根字級下的 px 訂，
// 寫成 rem 跟著字級設定縮放（字級 100% 時是 0.87 倍、130% 時是 1.13 倍）
export const ROOT_PX = 18.4;
const px = (n: number) => `calc(${n}rem / ${ROOT_PX})`;

// 間距階梯（docs/design/ui-design-system.md〈間距階梯〉）：space[1]–[8] 在預設字級時是
// 2/4/6/8/12/16/24/32px。xs–xl 是既有畫面用的舊名稱，值不變（例：sm 是 0.5rem，預設字級時 9.2px），新樣式檔不用。
// SPACE_PX 匯出給只收 px 數字的地方（src/ui/base.tsx 的定位參數），依當時的根字級換算
export const SPACE_PX = { 1: 2, 2: 4, 3: 6, 4: 8, 5: 12, 6: 16, 7: 24, 8: 32 } as const;
const SPACE = {
    xs: '0.25rem',
    sm: '0.5rem',
    md: '1rem',
    lg: '1.5rem',
    xl: '2rem',
    1: px(SPACE_PX[1]),
    2: px(SPACE_PX[2]),
    3: px(SPACE_PX[3]),
    4: px(SPACE_PX[4]),
    5: px(SPACE_PX[5]),
    6: px(SPACE_PX[6]),
    7: px(SPACE_PX[7]),
    8: px(SPACE_PX[8]),
} as const;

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
            controlFill: p.controlFill,
            segmentSelected: p.segmentSelected,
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
            overlay: p.overlay,
            input: p.input,
            ring: p.ring,
            primary: p.primary,
            primaryForeground: p.primaryForeground,
            thumb: p.thumb,
        },
        space: SPACE,
        // 八級字級（使用者 2026-12-08 決定）：預設字級時 11/12/13/14/16/18/20/24px。
        // 1 角標、徽章；2 表格、清單、說明；3 預設（控制項、內文）；4 面板內的強調數字；
        // 5 對話框標題；6 區塊大標；7 卡片主要數字；8 主報價大字（docs/design/ui-design-system.md〈字級〉）
        fontSize: {
            1: px(11),
            2: px(12),
            3: px(13),
            4: px(14),
            5: px(16),
            6: px(18),
            7: px(20),
            8: px(24),
        },
        // 控制項高度（按鈕、輸入框、下拉選單、分段切換）：sm 工具列與表格內、md 預設、lg 下單面板的主要欄位與送出
        controlHeight: {
            sm: px(24),
            md: px(28),
            lg: px(32),
        },
        shadow: {
            xs: p.shadowXs,
            popover: p.shadowPopover,
            dialog: p.shadowDialog,
            segment: p.shadowSegment,
        },
        radius: {
            sm: '0.25rem',
            md: '0.375rem',
            lg: '0.5rem',
            // 膠囊形（狀態標籤、大畫面上的主要動作、開關軌道）
            pill: '999px',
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

// 動畫曲線（docs/design/ui-design-system.md〈動態〉）：和配色無關，四個主題共用，所以放在 :root、不放進 makeTokens
export const ease = createGlobalTheme(':root', {
    // 進場、展開：一開始快，越接近終點越慢
    out: 'cubic-bezier(0.16, 1, 0.3, 1)',
    // 選取塊、指示線的滑動：一開始快、接近終點很慢，不會超過終點。建置目標含 safari13，不支援 linear() 的 WebView 用這個值
    spring: 'cubic-bezier(0.22, 1, 0.36, 1)',
});

// 變數裡放 linear() 一定會被接受、不會自動退回，所以用 @supports 換值
globalStyle(':root', {
    '@supports': {
        '(transition-timing-function: linear(0, 1))': {
            vars: {
                [ease.spring]:
                    'linear(0, 0.075, 0.228, 0.391, 0.537, 0.657, 0.751, 0.822, 0.874, 0.912, 0.939, 0.958, 0.971, 0.98, 0.987, 0.991, 0.994, 0.996, 0.997, 0.998, 1)',
            },
        },
    },
});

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
