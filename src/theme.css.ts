// src/theme.css.ts — themeable design tokens.
// 2 modes (dark / light) × 2 price-color conventions
// (tw: red-up green-down, intl: green-up red-down) = 4 theme classes.

import {
    createGlobalTheme,
    createTheme,
    globalKeyframes,
    globalStyle,
} from '@vanilla-extract/css';

import { FIXED, STANDARD, themeColors, type Base } from './lib/theme-palette';

// 顏色的值都在 src/lib/theme-palette.ts（單一來源）；這裡只把它們變成 CSS 變數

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
function makeTokens(base: Base, convention: 'tw' | 'intl') {
    const f = FIXED[base];
    return {
        color: themeColors(STANDARD[base], convention),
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
        // 資料列高（使用者 2026-12-10 決定）：一般表格與清單 24px（＝controlHeight.sm），
        // 五檔、閃電價梯、成交明細 22px（docs/design/ui-design-system.md〈列高〉）
        rowHeight: {
            base: px(24),
            dense: px(22),
        },
        // 圖示大小（使用者 2026-12-10 決定）：sm 控制項（24px）裡 14px，md／lg 控制項裡 16px；夾在文字裡的用 1em。
        // lucide 的 size 屬性收不到 CSS 變數，用 controls.css.ts 的 icon.sm／icon.md（docs/design/ui-design-system.md〈圖示〉）
        iconSize: {
            sm: px(14),
            md: px(16),
        },
        // 層級（docs/design/ui-design-system.md〈層級〉）：面板內的堆疊直接寫 1–9，10 以上一律用這裡的名字
        z: {
            panelOverlay: '40',
            header: '100',
            dialog: '200',
            popover: '300',
            toast: '400',
            confirm: '500',
        },
        // 動態時間（docs/design/ui-design-system.md〈動態〉）：顏色與外框 fast、浮層 base、展開與選取塊 slow
        duration: {
            fast: '120ms',
            base: '180ms',
            slow: '300ms',
        },
        shadow: {
            xs: f.shadowXs,
            sm: f.shadowSm,
            popover: f.shadowPopover,
            dialog: f.shadowDialog,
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

export const [darkTwClass, vars] = createTheme(makeTokens('dark', 'tw'));

export const themeClasses: Record<string, string> = {
    'dark-tw': darkTwClass,
    'dark-intl': createTheme(vars, makeTokens('dark', 'intl')),
    'light-tw': createTheme(vars, makeTokens('light', 'tw')),
    'light-intl': createTheme(vars, makeTokens('light', 'intl')),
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
