// src/components/controls.css.ts — 共用控制元件樣式：分段切換的外觀、圖示按鈕、原生下拉選單、按鈕、輸入框、標籤
// （docs/design/ui-design-system.md〈現在必須用什麼〉，UI-KIT-1）。
// 舊面板之後改用時沿用自己的匯出名稱、組合這裡的 recipe。

import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { recipe } from '@vanilla-extract/recipes';
import { REDUCED_MOTION, TOUCH } from '../lib/breakpoints';
import { ease, vars } from '../theme.css';

const fadeIn = keyframes({ from: { opacity: 0 } });

// 分段切換的外觀（圓角矩形）。單獨用時每段等寬、各有外框，選中用強調色；
// src/ui 的 Segmented 用 pill：每段放在 segmentGroup 裡，選中由滑動的 segmentPill 表示
export const segment = recipe({
    base: {
        flex: 1,
        // 圓潤（sm 1rem）時兩端是半圓：寬度至少約高度的 1.7 倍，單字的選項也不會變成圓球（ui-design-system.md〈圓角〉）
        minWidth: '3.5em',
        fontFamily: vars.font.body,
        fontWeight: 500,
        cursor: 'pointer',
        background: vars.color.inset,
        border: `1px solid ${vars.color.border}`,
        borderRadius: vars.radius.sm,
        color: vars.color.mutedForeground,
        position: 'relative',
        transition: 'background-color 0.12s, border-color 0.12s, color 0.12s',
        // 按下變淡
        selectors: { '&:active:not(:disabled)': { opacity: 0.7 } },
        // 停用
        ':disabled': { opacity: 0.4, cursor: 'default' },
        // 觸控時每段本身至少 44×44px。不用 ::before 往外擴：擴出去的範圍會蓋到隔壁，點邊緣時點到隔壁（ui-design-system.md〈觸控〉）
        // 寬度取 44px 和 3.5em 大的那個：字級 100% 時 3.5em 不到 44px
        '@media': { [TOUCH]: { minWidth: 'max(44px, 3.5em)', minHeight: '44px' } },
    },
    variants: {
        size: {
            md: { fontSize: vars.fontSize.body, padding: `${vars.space[2]} ${vars.space[3]}` },
        },
        active: {
            true: {
                // 字用前景色：淺色時強調色字配淡強調色底只有 4.27:1，小字要 4.5:1。選中靠外框、底色與字重分辨
                color: vars.color.foreground,
                borderColor: vars.color.accent,
                background: vars.color.accentDim,
                fontWeight: 600,
            },
            false: { selectors: { '&:hover:not(:disabled)': { color: vars.color.foreground } } },
        },
        // 外框留著但透明，尺寸和單獨用時一樣
        pill: { true: { background: 'transparent', borderColor: 'transparent' }, false: {} },
    },
    compoundVariants: [
        // 選中那一段：選取塊和底色的對比不高，字另外加粗（沿用 active 的 600），看字也分得出哪一段選中
        { variants: { pill: true, active: true }, style: { color: vars.color.foreground, background: 'transparent', borderColor: 'transparent' } },
    ],
    defaultVariants: { size: 'md', active: false, pill: false },
});

// Segmented 的外框：每段等寬。每格至少和 segment 的最小寬度一樣（3.5 個 body 字寬，觸控時至少 44px）：
// 格子比按鈕窄時按鈕會蓋到隔壁一格，點邊緣選到隔壁；寬度不夠時整組超出容器，由外層換行（ui-design-system.md〈寬度不夠時〉）
const SEGMENT_MIN = `calc(${vars.fontSize.body} * 3.5)`;
export const segmentGroup = style({
    display: 'grid',
    gridAutoFlow: 'column',
    gridAutoColumns: `minmax(${SEGMENT_MIN}, 1fr)`,
    '@media': { [TOUCH]: { gridAutoColumns: `minmax(max(44px, ${SEGMENT_MIN}), 1fr)` } },
    gap: vars.space[1],
    padding: vars.space[1],
    position: 'relative',
    // 軌道只有淡底；外框留著但透明，選取塊的圓角公式（減 1px 外框）不變
    background: vars.color.controlFill,
    border: '1px solid transparent',
    // 和按鈕同一個圓角：放在工具列角落時才和容器的角對齊（ui-design-system.md〈角落對齊〉）
    borderRadius: vars.radius.sm,
});

// 選中那一段底下的選取塊：放在第一格，Segmented 用 transform 移到選中的那一格。
// gridArea 要寫結束線：只寫開始線時，絕對定位的格線子元素會延伸到容器的內距邊緣
export const segmentPill = style({
    position: 'absolute',
    gridArea: '1 / 1 / 2 / 2',
    inset: 0,
    // 和外框同心：外框圓角減去內距與 1px 外框
    borderRadius: `max(calc(${vars.radius.sm} - ${vars.space[1]} - 1px), 0px)`,
    // 比軌道亮、帶一點陰影
    background: vars.color.segmentSelected,
    boxShadow: vars.shadow.segment,
    transition: `transform 0.32s ${ease.spring}`,
    '@media': {
        [REDUCED_MOTION]: { transition: 'none' },
        // 高對比模式會拿掉底色與陰影，選取塊改畫系統色的外框；不畫時選中的那一段只剩字變粗
        '(forced-colors: active)': { outline: '2px solid Highlight', outlineOffset: '-2px' },
    },
});

// 圖示按鈕（圓角矩形）：無邊框，滑過才出現底色。開啟狀態寫 aria-pressed="true"，外觀跟著變成強調色：
// 螢幕閱讀器與操作畫面的 AI agent 讀得到的是 aria-pressed，不是顏色
export const iconButton = recipe({
    base: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '24px',
        height: '24px',
        position: 'relative',
        flexShrink: 0,
        padding: 0,
        fontFamily: vars.font.display,
        fontSize: vars.fontSize.body,
        cursor: 'pointer',
        background: 'transparent',
        border: '1px solid transparent',
        borderRadius: vars.radius.sm,
        color: vars.color.mutedForeground,
        transition: 'background 0.12s, color 0.12s',
        selectors: {
            // 寫在滑過前面，滑過時照樣換成滑過的底色
            '&[aria-pressed="true"]': { color: vars.color.accent, background: vars.color.accentDim },
            '&:hover:not(:disabled)': {
                color: vars.color.foreground,
                background: vars.color.muted,
            },
            // 按下變淡
            '&:active:not(:disabled)': { opacity: 0.7 },
        },
        // 停用
        ':disabled': { opacity: 0.4, cursor: 'default' },
        // 觸控時按鈕本身 44×44px。不用 ::before 往外擴：工具列的圖示按鈕間距只有 4–5px，擴出去會蓋到隔壁，
        // 點「建立」的右緣會點到旁邊的「刪除」（ui-design-system.md〈觸控〉）
        '@media': { [TOUCH]: { width: '44px', height: '44px' } },
    },
});

// 下拉選單：選項多、或每個選項需要說明時用；寬度跟著容器
export const select = style({
    width: '100%',
    padding: `${vars.space[2]} ${vars.space[3]}`,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize.body,
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    // 焦點用瀏覽器預設的外框，和其他控制元件一樣（UI-KIT-1）
    transition: 'border-color 0.12s',
    selectors: {
        '&:hover:not(:disabled)': { borderColor: vars.color.borderBright },
        // 按下變淡
        '&:active:not(:disabled)': { opacity: 0.7 },
    },
    // 停用
    ':disabled': { opacity: 0.4, cursor: 'default' },
    // 觸控時最小高度 44px；原生 <select> 不能用 ::before
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

// 按鈕：tone 是語意。主要動作用 primary，危險動作用 danger，買賣方向用 up／down；其餘用 neutral。
// 有顏色的四種只用該語意色的文字、外框與淡底。
// 處理中（aria-busy="true"）與完成（data-done）時滑過不變
const HOVER = '&:hover:not(:disabled):not([aria-busy="true"]):not([data-done])';
const PRESS = '&:active:not(:disabled):not([aria-busy="true"])';
const tinted = (color: string, dim: string) => ({
    color,
    background: dim,
    borderColor: color,
    // 滑過：外框加粗
    selectors: { [HOVER]: { boxShadow: 'inset 0 0 0 1px currentColor' } },
});
export const button = recipe({
    base: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: vars.space[2],
        position: 'relative',
        fontFamily: vars.font.display,
        fontSize: vars.fontSize.body,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        border: `1px solid ${vars.color.border}`,
        borderRadius: vars.radius.sm,
        // 焦點用瀏覽器預設的外框，和其他控制元件一樣（UI-KIT-1）
        transition: `background-color 0.12s, border-color 0.2s, color 0.2s, transform 0.14s ${ease.out}`,
        selectors: {
            // 按下縮一點
            [PRESS]: { transform: 'scale(0.97)' },
            // 處理中：一般按鈕寫 aria-busy 加 aria-disabled（焦點留在按鈕上；aria-disabled 不擋點擊，處理中時 onClick 直接 return）；
            // 送單按鈕要真的 disabled，文字照樣看得清楚
            '&[aria-busy="true"]': { cursor: 'progress' },
            '&[aria-busy="true"]:disabled': { opacity: 1, cursor: 'progress' },
            // 完成（例：已儲存、已複製）：成功色，內容用 drawnCheck 的勾號加文字
            '&[data-done]': { color: vars.color.success, background: vars.color.successDim, borderColor: vars.color.success },
        },
        // 停用
        ':disabled': { opacity: 0.4, cursor: 'default' },
        '@media': {
            // 觸控時最小高度 44px
            [TOUCH]: { minHeight: '44px' },
            // 減少動態效果：按下不縮，改成變淡（選擇器要和上面的一樣，權重才夠）
            [REDUCED_MOTION]: { selectors: { [PRESS]: { transform: 'none', opacity: 0.7 } } },
        },
    },
    variants: {
        tone: {
            // 和分段切換的軌道同一種淡底，沒有外框
            neutral: {
                color: vars.color.foreground,
                background: vars.color.controlFill,
                borderColor: 'transparent',
                // 滑過：同一種淡底再疊一層。不換成 panelRaised：對話框的底就是 panelRaised，淡底會消失
                selectors: { [HOVER]: { backgroundImage: `linear-gradient(${vars.color.controlFill}, ${vars.color.controlFill})` } },
            },
            primary: tinted(vars.color.accent, vars.color.accentDim),
            danger: tinted(vars.color.danger, vars.color.dangerDim),
            up: tinted(vars.color.up, vars.color.upDim),
            down: tinted(vars.color.down, vars.color.downDim),
        },
        size: {
            sm: { padding: `${vars.space[1]} ${vars.space[4]}` },
            md: { padding: `${vars.space[2]} ${vars.space[5]}` },
        },
    },
    defaultVariants: { tone: 'neutral', size: 'md' },
});

// 按鈕換內容（處理中 → 完成 → 原本的文字）時，包住內容的 span 用這個淡入；
// span 要給不同的 key（例：key={state}），重新掛上才會再播一次
const swap = keyframes({ from: { opacity: 0, transform: 'translateY(3px)' } });
export const swapIn = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    animation: `${swap} 0.18s ${ease.out}`,
    '@media': { [REDUCED_MOTION]: { animation: `${fadeIn} 0.12s ease-out` } },
});

// 完成時的勾號用畫的：給 lucide-react 的 Check（路徑長約 22.6）
const draw = keyframes({ from: { strokeDashoffset: 24 } });
export const drawnCheck = style({});
globalStyle(`${drawnCheck} path`, {
    strokeDasharray: '24',
    animation: `${draw} 0.26s 0.06s ${ease.out} backwards`,
    '@media': { [REDUCED_MOTION]: { animation: 'none' } },
});

// 輸入框：文字與數字共用，寬度跟著容器。數字（價格、數量、金額）加 numeric：等寬字、靠右；
// 數字框不寫 type="number"，改用 inputMode（UI-KIT-1）。
// 錯誤時寫 aria-invalid="true"，錯誤文字放在 fieldError，用 aria-describedby 連到輸入框
export const input = recipe({
    base: {
        width: '100%',
        padding: `${vars.space[2]} ${vars.space[3]}`,
        fontFamily: vars.font.body,
        fontSize: vars.fontSize.body,
        color: vars.color.foreground,
        background: vars.color.inset,
        border: `1px solid ${vars.color.border}`,
        borderRadius: vars.radius.sm,
        // 焦點用瀏覽器預設的外框，和其他控制元件一樣（UI-KIT-1）
        transition: 'border-color 0.2s',
        selectors: {
            '&:hover:not(:disabled)': { borderColor: vars.color.borderBright },
            '&::placeholder': { color: vars.color.mutedForeground },
            // 錯誤：外框用錯誤色，滑過也不變；焦點外框移到框外，錯誤色的外框才看得到
            '&[aria-invalid="true"], &[aria-invalid="true"]:hover:not(:disabled)': { borderColor: vars.color.danger },
            '&[aria-invalid="true"]:focus-visible': { outlineOffset: '2px' },
        },
        // 停用
        ':disabled': { opacity: 0.4, cursor: 'default' },
        // 觸控時最小高度 44px
        '@media': { [TOUCH]: { minHeight: '44px' } },
    },
    variants: {
        numeric: {
            true: { fontFamily: vars.font.mono, fontVariantNumeric: 'tabular-nums', textAlign: 'right' },
            false: {},
        },
    },
    defaultVariants: { numeric: false },
});

// 檢查不通過時左右晃一下、越晃越小：使用者送出或離開欄位時由頁面加上，onAnimationEnd 時拿掉。
// 不得因為行情更新觸發的檢查而晃（UX-TRADE-6）。減少動態效果時不晃，animationend 也不會觸發
const shake = keyframes({
    '0%, 100%': { transform: 'translateX(0)' },
    '14%': { transform: 'translateX(-6px)' },
    '30%': { transform: 'translateX(5px)' },
    '46%': { transform: 'translateX(-3.5px)' },
    '62%': { transform: 'translateX(2.5px)' },
    '78%': { transform: 'translateX(-1.5px)' },
    '90%': { transform: 'translateX(0.5px)' },
});
export const inputShake = style({
    animation: `${shake} 0.42s linear`,
    '@media': { [REDUCED_MOTION]: { animation: 'none' } },
});

// 輸入框下方的錯誤文字。元素一直掛著、加 aria-live="polite"，沒有錯誤時內容是空字串（不能只靠透明藏起來，
// 螢幕閱讀器還會讀到）；出錯時同一次放文字並加 data-on 才會淡入。先留好一行的高度，出現時版面不跳
export const fieldError = style({
    // 行內元素的 minHeight、transform 沒有作用
    display: 'block',
    margin: 0,
    minHeight: '1.5em',
    color: vars.color.danger,
    fontSize: vars.fontSize.callout,
    opacity: 0,
    transform: 'translateY(-3px)',
    transition: `opacity 0.2s, transform 0.24s ${ease.out}`,
    selectors: { '&[data-on]': { opacity: 1, transform: 'none' } },
    '@media': { [REDUCED_MOTION]: { transform: 'none' } },
});

// 標籤、徽章：不能點的狀態標示，膠囊形。一定要有文字，不只靠顏色（UI-KIT-1）
export const tag = recipe({
    base: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: vars.space[1],
        padding: `${vars.space[1]} ${vars.space[3]}`,
        fontFamily: vars.font.body,
        fontSize: vars.fontSize.subheadline,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        border: '1px solid transparent',
        borderRadius: vars.radius.pill,
    },
    variants: {
        tone: {
            neutral: { color: vars.color.mutedForeground, background: vars.color.muted, borderColor: vars.color.border },
            accent: { color: vars.color.accent, background: vars.color.accentDim },
            success: { color: vars.color.success, background: vars.color.successDim },
            danger: { color: vars.color.danger, background: vars.color.dangerDim },
            // 警示（例：模擬環境）：amber 沒有淡底色，用外框
            warning: { color: vars.color.amber, background: vars.color.muted, borderColor: vars.color.amber },
        },
    },
    defaultVariants: { tone: 'neutral' },
});
