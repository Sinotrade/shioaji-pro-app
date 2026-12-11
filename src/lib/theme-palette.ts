// src/lib/theme-palette.ts — 色彩的單一來源（docs/design/ui-design-system.md〈色彩〉）。
// 標準深色／淺色的值只寫在這裡；theme.css.ts、custom-theme.ts、theme-store.ts 的圖表色都從這裡讀，不再手抄。
// 衍生色（強調淡底、滑過、上面的字、實心買賣底、引線等）一律用 JS 算成固定色碼，不用 CSS color-mix()：
// 建置目標含 Safari 13–15 的 WKWebView（舊 Intel Mac），不支援 color-mix()；canvas 圖表也要讀實際色碼。
// theme.css.ts 會在建置時引用這個檔，所以這裡不引用任何樣式檔。

export type Base = 'dark' | 'light';
export type PriceConvention = 'tw' | 'intl';

// ---- 色彩運算 ----

function rgb(hex: string): [number, number, number] {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** a→b 依 t（0–1）混色，回傳 #rrggbb */
export function mix(a: string, b: string, t: number): string {
    const [ar, ag, ab] = rgb(a);
    const [br, bg, bb] = rgb(b);
    const c = (x: number, y: number) => Math.round(x + (y - x) * t).toString(16).padStart(2, '0');
    return `#${c(ar, br)}${c(ag, bg)}${c(ab, bb)}`;
}

export function alpha(hex: string, a: number): string {
    const [r, g, b] = rgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** WCAG 2.x 相對亮度 */
export function luminance(hex: string): number {
    const f = (c: number) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const [r, g, b] = rgb(hex);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** 兩色的對比（WCAG） */
export function contrast(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
}

/** 色相（0–360）與彩度（HSL 的 s，0–1） */
export function hueSat(hex: string): { hue: number; sat: number } {
    const [r, g, b] = rgb(hex).map((v) => v / 255) as [number, number, number];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;
    if (d === 0) return { hue: 0, sat: 0 };
    const sat = d / (1 - Math.abs(2 * l - 1));
    let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
    return { hue, sat };
}

export const WHITE = '#ffffff';
// shadcn 的 --primary-foreground（淺色主題／深色主題）
const ON_LIGHT = '#fafafa';
const ON_DARK = '#171717';

/** 主要按鈕的字、開關圓鈕、勾號：在 #fafafa 與 #171717 中挑對比高的；兩個都不到 4.5 時用純白或純黑 */
export function onAccent(accent: string): string {
    const a = contrast(ON_LIGHT, accent);
    const b = contrast(ON_DARK, accent);
    if (Math.max(a, b) >= 4.5) return a >= b ? ON_LIGHT : ON_DARK;
    return contrast(WHITE, accent) >= contrast('#000000', accent) ? WHITE : '#000000';
}

/** 主要按鈕滑過：等於 shadcn 的 bg-primary/90；字對比不到 4.5 時改往遠離字色的方向混 10% */
export function hoverOf(accent: string, panel: string, fg: string): string {
    const h = mix(panel, accent, 0.9);
    if (contrast(fg, h) >= 4.5) return h;
    return mix(accent, luminance(fg) > 0.5 ? '#000000' : WHITE, 0.1);
}

/** 實心底上的字：白字對比 ≥ 4.5 時用白，不然照 onAccent 挑 */
export function onSolid(solid: string): string {
    return contrast(WHITE, solid) >= 4.5 ? WHITE : onAccent(solid);
}

/** 讓 c 在 bg 上當文字也 ≥ min：往黑或白（對 bg 對比較高的那一個）混，每次 1%；本來就夠時原樣回傳 */
export function readableOn(c: string, bg: string, min = 4.5): string {
    const to = contrast(WHITE, bg) >= contrast('#000000', bg) ? WHITE : '#000000';
    for (let i = 0; i <= 100; i++) {
        const s = mix(c, to, i / 100);
        if (contrast(s, bg) >= min) return s;
    }
    return to;
}

/** CSS 的 rgba(var(--x), a) 用：'r, g, b'（舊版 WKWebView 沒有 color-mix()，透明淡色一律這樣寫） */
export function channels(hex: string): string {
    return rgb(hex).join(', ');
}

/** 白字實心底：c 往黑混，每次 1%，直到白字對比 ≥ 4.5:1；本來就夠時原樣回傳 */
export function solidFor(c: string): string {
    for (let i = 0; i <= 100; i++) {
        const s = mix(c, '#000000', i / 100);
        if (contrast(WHITE, s) >= 4.5) return s;
    }
    return '#000000';
}

// ---- 標準色票 ----

/** 一個主題的來源色：使用者挑的 6 色加上推得出的底色層級（標準主題用手調值，自訂主題用公式推） */
export interface PaletteRow {
    base: Base;
    background: string;
    panel: string;
    panelRaised: string;
    inset: string;
    muted: string;
    foreground: string;
    mutedForeground: string;
    border: string;
    borderBright: string;
    accent: string;
    red: string;
    green: string;
    /** 價格跳動的閃動透明度（紅、綠） */
    redFlash: number;
    greenFlash: number;
}

export const STANDARD: Record<Base, PaletteRow> = {
    // 深色＝原本的純黑（使用者 2026-09-29 決定只留純黑與淺色）
    dark: {
        base: 'dark',
        background: '#000000',
        panel: '#0a0c10',
        panelRaised: '#10131a',
        inset: '#040508',
        muted: '#14181f',
        foreground: '#d5dbe8',
        mutedForeground: '#7e8798',
        border: '#1a1f29',
        borderBright: '#2a3140',
        // shadcn v4 neutral 的 --primary（使用者 2026-12-09 決定）；原本的藍改成自訂主題的「藍」預設組
        accent: '#e5e5e5',
        red: '#f23645',
        green: '#16b389',
        redFlash: 0.2,
        greenFlash: 0.18,
    },
    light: {
        base: 'light',
        background: '#eef0f3',
        panel: '#ffffff',
        panelRaised: '#f7f8fa',
        inset: '#f1f3f6',
        muted: '#e9ecf1',
        foreground: '#1c2433',
        mutedForeground: '#5f6b80',
        border: '#dde2e9',
        borderBright: '#c3ccd9',
        accent: '#171717',
        red: '#d6213a',
        green: '#0a8a66',
        redFlash: 0.16,
        greenFlash: 0.14,
    },
};

/** 自訂主題「藍」預設組的強調色（main 到 v0.1.62 的標準強調色） */
export const BLUE_ACCENT: Record<Base, string> = { dark: '#3d8bff', light: '#2962ff' };

/**
 * 只跟起始底色的固定色：狀態色（Tailwind v3.4 amber、red、blue、green）、圖表系列色、遮罩與陰影。
 * 不跟使用者挑的任何顏色。成功不是顏色（照 shadcn／Sonner），沒有 success；
 * ok（連線／運作正常）只用於連線與伺服器狀態的指示點，不用於行情漲跌與損益、一般的成功通知
 */
export const FIXED = {
    dark: {
        warning: '#fbbf24', // amber-400
        warningBg: '#451a03', // amber-950
        warningForeground: '#fde68a', // amber-200
        danger: '#f87171', // red-400
        dangerBg: '#450a0a', // red-950
        dangerForeground: '#fecaca', // red-200
        dangerSolid: '#dc2626', // red-600，白字 4.83
        info: '#60a5fa', // blue-400
        infoBg: '#172554', // blue-950
        infoForeground: '#bfdbfe', // blue-200
        // 連線／運作正常：Tailwind green（色相 142°），和跌的綠 #16b389（164°）分得開；emerald（158°）太近不用
        ok: '#4ade80', // green-400
        okBg: '#052e16', // green-950
        okForeground: '#bbf7d0', // green-200
        chart1: '#3d8bff',
        chart2: '#e0a43c',
        chart3: '#19b6c9',
        chart4: '#b06fff',
        chart5: '#ff8a3d',
        chart6: '#8b94a7',
        // K 線成交標記「買賣各一色」沒自選時的買／賣色（chart-fill-prefs.ts）：藍／橘色覺差異也分得開，
        // 和 K 棒紅綠不同色相；在標籤底色上對比 8 以上
        fillBuy: '#38bdf8',
        fillSell: '#fb923c',
        // Agent 程式碼區塊的字串色（中性暖米色；不放紅綠）
        codeString: '#c4b598',
        overlay: 'rgba(0, 0, 0, 0.45)',
        shadowXs: 'none',
        shadowSm: '0 1px 3px rgba(0, 0, 0, 0.35)',
        shadowPopover: '0 12px 32px rgba(0, 0, 0, 0.35)',
        shadowDialog: '0 18px 48px rgba(0, 0, 0, 0.45)',
    },
    light: {
        warning: '#b45309', // amber-700
        warningBg: '#fef3c7', // amber-100
        warningForeground: '#92400e', // amber-800
        danger: '#b91c1c', // red-700
        dangerBg: '#fee2e2', // red-100
        dangerForeground: '#991b1b', // red-800
        dangerSolid: '#dc2626', // red-600
        info: '#1d4ed8', // blue-700
        infoBg: '#dbeafe', // blue-100
        infoForeground: '#1e40af', // blue-800
        // 和跌的綠 #0a8a66（163°）分得開
        ok: '#15803d', // green-700
        okBg: '#dcfce7', // green-100
        okForeground: '#166534', // green-800
        chart1: '#2962ff',
        chart2: '#9a6a0c',
        chart3: '#0b7d8c',
        chart4: '#8b3dff',
        chart5: '#c45508',
        chart6: '#6b7385',
        // 淺色底用深一階、橘偏琥珀，離台股漲色 #d6213a 遠一點（ΔE2000 32）；在 panelRaised #f7f8fa 上對比 5.58:1
        fillBuy: '#0369a1',
        fillSell: '#8a5a00',
        codeString: '#51607a',
        overlay: 'rgba(0, 0, 0, 0.45)',
        // 以 slate12（#1c2024）為陰影色，比純黑柔和
        shadowXs: '0 1px 2px rgba(28, 32, 36, 0.05)',
        shadowSm: '0 1px 3px rgba(28, 32, 36, 0.15)',
        shadowPopover: '0 8px 24px rgba(28, 32, 36, 0.12)',
        shadowDialog: '0 16px 48px rgba(28, 32, 36, 0.18)',
    },
} as const;

// ---- 推導 ----

/** 來源色＋漲跌配色推出全部 color token（鍵名同 theme.css.ts 的 vars.color） */
export function themeColors(p: PaletteRow, convention: PriceConvention) {
    const dark = p.base === 'dark';
    const f = FIXED[p.base];
    const tw = convention === 'tw';
    const up = tw ? p.red : p.green;
    const down = tw ? p.green : p.red;
    const upFlashA = tw ? p.redFlash : p.greenFlash;
    const downFlashA = tw ? p.greenFlash : p.redFlash;
    const dim = dark ? 0.13 : 0.1;
    const accentForeground = onAccent(p.accent);
    const upSolid = solidFor(up);
    const downSolid = solidFor(down);
    const dangerSolidForeground = onSolid(f.dangerSolid);
    return {
        background: p.background,
        panel: p.panel,
        panelRaised: p.panelRaised,
        inset: p.inset,
        foreground: p.foreground,
        muted: p.muted,
        mutedForeground: p.mutedForeground,
        flat: p.mutedForeground,
        border: p.border,
        borderBright: p.borderBright,
        // 輸入框、下拉選單、核取方塊、單選圓點的外框（滑過換 borderBright，焦點換 accent）
        input: p.border,
        // 強調色只負責：選中、鍵盤焦點、主要按鈕、開關與勾選、連結
        accent: p.accent,
        accentDim: alpha(p.accent, dark ? 0.12 : 0.1),
        accentForeground,
        accentHover: hoverOf(p.accent, p.panel, accentForeground),
        ring: alpha(p.accent, dark ? 0.25 : 0.2),
        up,
        upDim: alpha(up, dim),
        upFlash: alpha(up, upFlashA),
        // 不透明的淡底（疊在面板上的 upDim）：要蓋住底下內容的格子（固定欄、整列底色）用這個
        upBg: mix(p.panel, up, dim),
        // 次要的漲跌字（圖例、氣泡圖標籤）：往次要文字色混兩成，比 up 安靜
        upMuted: mix(up, p.mutedForeground, 0.2),
        upSolid,
        upSolidHover: hoverOf(upSolid, p.panel, WHITE),
        upForeground: WHITE,
        down,
        downDim: alpha(down, dim),
        downFlash: alpha(down, downFlashA),
        downBg: mix(p.panel, down, dim),
        downMuted: mix(down, p.mutedForeground, 0.2),
        downSolid,
        downSolidHover: hoverOf(downSolid, p.panel, WHITE),
        downForeground: WHITE,
        // 日內區間軌的引線：深底往次要文字色混一半、淺底往面板混兩成（霧面淡色，對面板仍過 3:1）
        wickUp: dark ? mix(up, p.mutedForeground, 0.5) : mix(up, p.panel, 0.2),
        wickDown: dark ? mix(down, p.mutedForeground, 0.5) : mix(down, p.panel, 0.2),
        // 狀態色固定，不跟漲跌配色翻轉，也不跟自訂的紅綠或強調色
        warning: f.warning,
        warningBg: f.warningBg,
        // 實心 warning 底（作用中的工具鈕、標記）上的字：照 onAccent 在 #fafafa 與 #171717 中挑
        warningSolidForeground: onAccent(f.warning),
        warningForeground: f.warningForeground,
        danger: f.danger,
        dangerBg: f.dangerBg,
        // 舊名稱，等於 dangerBg
        dangerDim: f.dangerBg,
        dangerForeground: f.dangerForeground,
        dangerSolid: f.dangerSolid,
        // 實心危險鈕的字與滑過：字依底色自動選（白字夠 4.5 用白），滑過同主要按鈕的算法，不用 filter: brightness()
        dangerSolidForeground,
        dangerSolidHover: hoverOf(f.dangerSolid, p.panel, dangerSolidForeground),
        info: f.info,
        infoBg: f.infoBg,
        infoForeground: f.infoForeground,
        // 連線／運作正常（伺服器運行中且行情即時）的指示點；只用於連線與運作狀態，不用於行情漲跌與損益
        ok: f.ok,
        okBg: f.okBg,
        okForeground: f.okForeground,
        // 圖表資料系列（產業鏈、分組、多系列圖）：固定，不放紅綠，避免和漲跌混淆
        chart1: f.chart1,
        chart2: f.chart2,
        chart3: f.chart3,
        chart4: f.chart4,
        chart5: f.chart5,
        chart6: f.chart6,
        // Agent 程式碼區塊的語法色：在程式碼底（inset）上當文字一律 ≥ 4.5（不放紅綠）
        codeKeyword: readableOn(f.chart1, p.inset),
        codeNumber: readableOn(f.chart2, p.inset),
        codeString: readableOn(f.codeString, p.inset),
        overlay: f.overlay,
        // 透明淡色用的 'r, g, b'：寫成 rgba(var(--x), a)（src/ui/tint.ts 的 tint()），舊版 WKWebView 沒有 color-mix()
        foregroundRgb: channels(p.foreground),
        mutedForegroundRgb: channels(p.mutedForeground),
        panelRgb: channels(p.panel),
        panelRaisedRgb: channels(p.panelRaised),
        borderRgb: channels(p.border),
        accentRgb: channels(p.accent),
        upRgb: channels(up),
        downRgb: channels(down),
        warningRgb: channels(f.warning),
        dangerRgb: channels(f.danger),
        infoRgb: channels(f.info),
        okRgb: channels(f.ok),
    };
}

/** 有 'r, g, b' 版本、可以用 tint() 做透明淡色的 token */
export const TINTABLE = [
    'foreground',
    'mutedForeground',
    'panel',
    'panelRaised',
    'border',
    'accent',
    'up',
    'down',
    'warning',
    'danger',
    'info',
    'ok',
] as const;
export type Tintable = (typeof TINTABLE)[number];

export type ColorTokens = ReturnType<typeof themeColors>;

export interface ChartColors {
    up: string;
    upVol: string;
    down: string;
    downVol: string;
    text: string;
    grid: string;
    crosshair: string;
    border: string;
    labelBg: string;
}

/** canvas 圖表用的顏色（和 themeColors 同一個來源） */
export function chartColors(p: PaletteRow, convention: PriceConvention): ChartColors {
    const t = themeColors(p, convention);
    const dark = p.base === 'dark';
    const redVol = alpha(p.red, dark ? 0.45 : 0.4);
    const greenVol = alpha(p.green, dark ? 0.4 : 0.35);
    const tw = convention === 'tw';
    return {
        up: t.up,
        upVol: tw ? redVol : greenVol,
        down: t.down,
        downVol: tw ? greenVol : redVol,
        text: t.mutedForeground,
        grid: alpha(p.border, dark ? 0.7 : 0.9),
        // 十字線用次要文字的灰（同 TradingView 預設），不跟強調色
        crosshair: t.mutedForeground,
        border: t.border,
        labelBg: t.panelRaised,
    };
}
