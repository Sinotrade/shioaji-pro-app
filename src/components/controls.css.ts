// src/components/controls.css.ts — 共用控制元件樣式：按鈕、圖示按鈕、輸入框、原生下拉選單、分段切換、分頁列、
// 核取方塊、單選圓點、標籤、表格（docs/design/ui-design-system.md〈現在必須用什麼〉，UI-KIT-1）。
// 外觀是 shadcn/ui（new-york）的語言：中性底、1px 外框、焦點外框（ring）、同一套高度；密度照交易終端，
// 預設高度 28px（字級 115% 時），工具列與表格內 24px。
// 舊面板之後改用時沿用自己的匯出名稱、組合這裡的 recipe。

import { globalStyle, keyframes, style, styleVariants } from '@vanilla-extract/css';
import { recipe } from '@vanilla-extract/recipes';
import { REDUCED_MOTION, TOUCH } from '../lib/breakpoints';
import { ease, vars } from '../theme.css';

const fadeIn = keyframes({ from: { opacity: 0 } });

// 鍵盤焦點：強調色半透明的 3px 外框（shadcn 的 ring）。用 box-shadow 畫，圓角跟著元件；
// outline 換成透明而不是拿掉：高對比模式（forced-colors）會拿掉 box-shadow，透明的 outline 會變成系統色畫出來
const RING = `0 0 0 3px ${vars.color.ring}`;
const focusRing = {
    outline: '2px solid transparent',
    outlineOffset: '2px',
    boxShadow: RING,
} as const;

// 選中的外觀照 App 既有的慣例（order-ticket.css.ts 的 seg、hud-header.css.ts 的 opt）：
// 選中＝強調色外框＋accentDim 淡底＋強調色字；沒選中＝border 色外框、透明底、次要文字色
const SELECTED = { color: vars.color.accent, borderColor: vars.color.accent, background: vars.color.accentDim, fontWeight: 600 } as const;

// 分段切換的每一段（圓角矩形）。單獨用時（pill: false）選中那一段自己畫強調色的外框與淡底；
// src/ui 的 Segmented 用 pill：選中的外框與淡底由滑動的 segmentPill 畫，那一段本身的外框透明，只換字色
export const segment = recipe({
    base: {
        flex: 1,
        // 圓潤時兩端是半圓：寬度至少約高度的 1.7 倍，單字的選項也不會變成圓球（ui-design-system.md〈圓角〉）
        minWidth: '3.5em',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: vars.space[2],
        fontFamily: vars.font.body,
        fontSize: vars.fontSize[3],
        fontWeight: 500,
        lineHeight: 1.2,
        cursor: 'pointer',
        background: 'transparent',
        border: `1px solid ${vars.color.border}`,
        borderRadius: vars.radius.sm,
        color: vars.color.mutedForeground,
        position: 'relative',
        transition: 'background-color 0.12s, border-color 0.12s, color 0.12s, box-shadow 0.12s',
        selectors: {
            // 按下變淡
            '&:active:not(:disabled)': { opacity: 0.7 },
        },
        ':focus-visible': focusRing,
        // 停用
        ':disabled': { opacity: 0.5, cursor: 'default' },
        // 觸控時每段本身至少 44×44px。不用 ::before 往外擴：擴出去的範圍會蓋到隔壁，點邊緣時點到隔壁（ui-design-system.md〈觸控〉）
        // 寬度取 44px 和 3.5em 大的那個：字級 100% 時 3.5em 不到 44px
        '@media': { [TOUCH]: { minWidth: 'max(44px, 3.5em)', minHeight: '44px' } },
    },
    variants: {
        size: {
            sm: { padding: `0 ${vars.space[3]}`, minHeight: vars.controlHeight.sm, fontSize: vars.fontSize[2] },
            md: { padding: `0 ${vars.space[4]}`, minHeight: vars.controlHeight.md },
        },
        active: {
            true: SELECTED,
            false: {
                selectors: {
                    '&:hover:not(:disabled)': { color: vars.color.foreground, borderColor: vars.color.borderBright },
                },
            },
        },
        pill: {
            // 疊在選取塊上面
            true: { zIndex: 1 },
            false: {},
        },
    },
    compoundVariants: [
        // 選中那一段：外框與淡底由選取塊畫（會滑動），這一段的外框透明、底透明，字用強調色
        { variants: { pill: true, active: true }, style: { color: vars.color.accent, background: 'transparent', borderColor: 'transparent' } },
    ],
    defaultVariants: { size: 'md', active: false, pill: false },
});

// Segmented 的外框：每段等寬、之間隔 space[1]，沒有底色與外框（每段自己有外框）。每格至少和 segment 的最小寬度一樣
// （3.5 個字寬，觸控時至少 44px）：格子比按鈕窄時按鈕會蓋到隔壁一格；寬度不夠時整組超出容器，由外層換行（〈寬度不夠時〉）
const SEGMENT_MIN = `calc(${vars.fontSize[3]} * 3.5)`;
export const segmentGroup = style({
    display: 'grid',
    gridAutoFlow: 'column',
    gridAutoColumns: `minmax(${SEGMENT_MIN}, 1fr)`,
    '@media': { [TOUCH]: { gridAutoColumns: `minmax(max(44px, ${SEGMENT_MIN}), 1fr)` } },
    gap: vars.space[1],
    position: 'relative',
});

// 選中那一段底下的選取塊（強調色外框＋淡底）：放在第一格、和一段一樣大，Segmented 用 transform 移到選中的那一格。
// gridArea 要寫結束線：只寫開始線時，絕對定位的格線子元素會延伸到容器的內距邊緣
export const segmentPill = style({
    position: 'absolute',
    gridArea: '1 / 1 / 2 / 2',
    inset: 0,
    boxSizing: 'border-box',
    borderRadius: vars.radius.sm,
    background: vars.color.accentDim,
    border: `1px solid ${vars.color.accent}`,
    transition: `transform 0.32s ${ease.spring}`,
    '@media': {
        [REDUCED_MOTION]: { transition: 'none' },
        // 高對比模式會拿掉底色，選取塊改畫系統色的外框
        '(forced-colors: active)': { outline: '2px solid Highlight', outlineOffset: '-2px' },
    },
});

// 分頁列：src/ui 的 Tabs 的樣式參數用這三個。外觀和 Segmented 一樣：每頁有 border 色外框，
// 選中那一頁底下的選取塊（tabIndicator，給 Tabs 的 indicatorClassName，位置由 Tabs 量）是強調色外框＋淡底
export const tabList = style({
    display: 'inline-flex',
    alignItems: 'stretch',
    gap: vars.space[1],
    selectors: { '&[data-orientation="vertical"]': { flexDirection: 'column' } },
});

export const tab = recipe({
    base: {
        position: 'relative',
        zIndex: 1,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: vars.space[2],
        minHeight: vars.controlHeight.md,
        padding: `0 ${vars.space[5]}`,
        fontFamily: vars.font.body,
        fontSize: vars.fontSize[3],
        fontWeight: 500,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        background: 'transparent',
        border: `1px solid ${vars.color.border}`,
        borderRadius: vars.radius.sm,
        transition: 'color 0.12s, border-color 0.12s, box-shadow 0.12s',
        ':focus-visible': focusRing,
        ':disabled': { opacity: 0.5, cursor: 'default' },
        '@media': { [TOUCH]: { minHeight: '44px' } },
    },
    variants: {
        // 預設 md（28px）；工具列、面板標題列裡的分頁列用 sm（24px，〈控制項高度〉）。觸控時一樣至少 44px
        size: {
            sm: { minHeight: vars.controlHeight.sm, padding: `0 ${vars.space[4]}`, fontSize: vars.fontSize[2], '@media': { [TOUCH]: { minHeight: '44px' } } },
            md: {},
        },
        on: {
            // 外框與淡底由 tabIndicator 畫
            true: { color: vars.color.accent, fontWeight: 600, borderColor: 'transparent' },
            false: {
                color: vars.color.mutedForeground,
                selectors: { '&:hover:not(:disabled)': { color: vars.color.foreground, borderColor: vars.color.borderBright } },
            },
        },
    },
    defaultVariants: { on: false, size: 'md' },
});

// 選中那一頁底下的選取塊：和那一頁一樣大（位置與長度由 src/ui 的 tabIndicator 給）
export const tabIndicator = style({
    zIndex: 0,
    boxSizing: 'border-box',
    background: vars.color.accentDim,
    border: `1px solid ${vars.color.accent}`,
    borderRadius: vars.radius.sm,
    selectors: {
        // 上緣與高度跟著選中的分頁：分頁列換行時（〈寬度不夠時〉）選取塊只蓋住那一頁，不會撐滿兩列
        '&[data-orientation="horizontal"]': { top: 'var(--active-tab-top)', height: 'var(--active-tab-height)' },
        '&[data-orientation="vertical"]': { left: 0, right: 0 },
    },
    '@media': { '(forced-colors: active)': { outline: '2px solid Highlight', outlineOffset: '-2px' } },
});

// lucide 圖示的大小（docs/design/ui-design-system.md〈圖示〉）：sm 控制項（24px）裡用 icon.sm（14px），
// md／lg 控制項裡用 icon.md（16px），夾在文字裡的用 icon.inline（1em）。都跟著字級設定縮放。
// lucide 的 size 屬性收不到 CSS 變數：寫 className={icon.sm}，不寫 size={12}；線寬用 lucide 預設的 2，不寫 strokeWidth
export const icon = styleVariants({
    sm: { width: vars.iconSize.sm, height: vars.iconSize.sm, flexShrink: 0 },
    md: { width: vars.iconSize.md, height: vars.iconSize.md, flexShrink: 0 },
    inline: { width: '1em', height: '1em', flexShrink: 0, verticalAlign: '-0.125em' },
});

// 圖示按鈕（shadcn 的 ghost＋icon）：無邊框，滑過才出現底色。開啟狀態寫 aria-pressed="true"，外觀跟著變成強調色：
// 螢幕閱讀器與操作畫面的 AI agent 讀得到的是 aria-pressed，不是顏色
export const iconButton = recipe({
    base: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        flexShrink: 0,
        padding: 0,
        fontFamily: vars.font.display,
        fontSize: vars.fontSize[3],
        cursor: 'pointer',
        background: 'transparent',
        border: '1px solid transparent',
        borderRadius: vars.radius.sm,
        color: vars.color.mutedForeground,
        transition: 'background-color 0.12s, color 0.12s, box-shadow 0.12s',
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
        ':focus-visible': focusRing,
        // 停用
        ':disabled': { opacity: 0.5, cursor: 'default' },
        // 觸控時按鈕本身 44×44px。不用 ::before 往外擴：工具列的圖示按鈕間距只有 4–5px，擴出去會蓋到隔壁，
        // 點「建立」的右緣會點到旁邊的「刪除」（ui-design-system.md〈觸控〉）
        '@media': { [TOUCH]: { width: '44px', height: '44px' } },
    },
    variants: {
        size: {
            sm: { width: vars.controlHeight.sm, height: vars.controlHeight.sm },
            md: { width: vars.controlHeight.md, height: vars.controlHeight.md },
            lg: { width: vars.controlHeight.lg, height: vars.controlHeight.lg },
        },
        // outline：有外框的圖示按鈕（例：下單面板的 −／＋）
        outline: {
            true: {
                borderColor: vars.color.border,
                background: vars.color.muted,
                color: vars.color.foreground,
                selectors: { '&:hover:not(:disabled)': { borderColor: vars.color.borderBright, background: vars.color.panelRaised } },
            },
            false: {},
        },
    },
    defaultVariants: { size: 'sm', outline: false },
});

// 輸入框、下拉選單按鈕共用的外觀（shadcn 的 Input）：inset 底、input 色的 1px 外框；焦點時外框換成強調色並加 ring
const fieldBase = {
    boxSizing: 'border-box',
    width: '100%',
    minWidth: 0,
    height: vars.controlHeight.md,
    padding: `0 ${vars.space[4]}`,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.input}`,
    borderRadius: vars.radius.sm,
    boxShadow: vars.shadow.xs,
    transition: 'border-color 0.12s, box-shadow 0.12s',
} as const;

// 下拉選單：選項多、或每個選項需要說明時用；寬度跟著容器。原生外觀換成和輸入框一樣，右邊用兩個漸層畫出箭頭（不寫色碼）
export const select = style([fieldBase, {
    appearance: 'none',
    paddingRight: vars.space[7],
    cursor: 'pointer',
    backgroundImage: `linear-gradient(45deg, transparent 50%, ${vars.color.mutedForeground} 50%), linear-gradient(135deg, ${vars.color.mutedForeground} 50%, transparent 50%)`,
    backgroundPosition: `calc(100% - ${vars.space[5]}) 50%, calc(100% - ${vars.space[5]} + ${vars.space[2]}) 50%`,
    backgroundSize: `${vars.space[2]} ${vars.space[2]}`,
    backgroundRepeat: 'no-repeat',
    selectors: {
        '&:hover:not(:disabled)': { borderColor: vars.color.borderBright },
        '&:active:not(:disabled)': { opacity: 0.85 },
    },
    ':focus-visible': { ...focusRing, borderColor: vars.color.accent },
    // 停用
    ':disabled': { opacity: 0.5, cursor: 'default' },
    // 觸控時最小高度 44px；原生 <select> 不能用 ::before
    '@media': { [TOUCH]: { minHeight: '44px' } },
}]);

// src/ui 的 Select 的按鈕：和原生下拉選單同一個外觀，箭頭由元件畫（lucide 的 ChevronDown）
export const selectButton = style([fieldBase, {
    cursor: 'pointer',
    selectors: {
        '&:hover:not([data-disabled])': { borderColor: vars.color.borderBright },
        '&[data-popup-open]': { borderColor: vars.color.accent },
    },
    ':focus-visible': { ...focusRing, borderColor: vars.color.accent },
    '@media': { [TOUCH]: { minHeight: '44px' } },
}]);

// 按鈕（shadcn 的 Button）：tone 是語意。
// primary 主要動作（強調色實心，同 App 既有的主要按鈕）、neutral 一般（muted 底＋外框，同 panel.css.ts 的 btn）、outline 次要（透明底＋外框）、ghost 工具列（滑過才有底色）、
// danger 危險動作（實心）、up／down 買賣方向（實心，和下單面板的送出鍵一樣）。
// 處理中（aria-busy="true"）與完成（data-done）時滑過不變
const HOVER = '&:hover:not(:disabled):not([aria-busy="true"]):not([data-done])';
const PRESS = '&:active:not(:disabled):not([aria-busy="true"])';
const solid = (bg: string, fg: string, hover: string) => ({
    color: fg,
    background: bg,
    borderColor: bg,
    // 滑過：換成對應的 *SolidHover token（不用 filter: brightness()）
    selectors: { [HOVER]: { background: hover, borderColor: hover } },
});
export const button = recipe({
    base: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: vars.space[3],
        position: 'relative',
        boxSizing: 'border-box',
        fontFamily: vars.font.display,
        fontWeight: 500,
        lineHeight: 1.2,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        border: '1px solid transparent',
        borderRadius: vars.radius.sm,
        transition: `background-color 0.12s, border-color 0.12s, color 0.12s, box-shadow 0.12s, transform 0.14s ${ease.out}`,
        selectors: {
            // 按下縮一點
            [PRESS]: { transform: 'scale(0.97)' },
            // 處理中：一般按鈕寫 aria-busy 加 aria-disabled（焦點留在按鈕上；aria-disabled 不擋點擊，處理中時 onClick 直接 return）；
            // 送單按鈕要真的 disabled，文字照樣看得清楚
            '&[aria-busy="true"]': { cursor: 'progress' },
            '&[aria-busy="true"]:disabled': { opacity: 1, cursor: 'progress' },
            // 完成（例：已儲存、已複製）：成功不是顏色（照 shadcn／Sonner），一般文字配 drawnCheck 的勾號
            '&[data-done]': { color: vars.color.foreground, background: vars.color.muted, borderColor: vars.color.border },
        },
        ':focus-visible': focusRing,
        // 停用
        ':disabled': { opacity: 0.5, cursor: 'default' },
        '@media': {
            // 觸控時最小高度 44px
            [TOUCH]: { minHeight: '44px' },
            // 減少動態效果：按下不縮，改成變淡（選擇器要和上面的一樣，權重才夠）
            [REDUCED_MOTION]: { selectors: { [PRESS]: { transform: 'none', opacity: 0.7 } } },
        },
    },
    variants: {
        tone: {
            // 強調色實心（shadcn 的 primary）：字色 accentForeground 依對比自動配黑或白，滑過用 accentHover
            primary: {
                color: vars.color.accentForeground,
                background: vars.color.accent,
                borderColor: vars.color.accent,
                selectors: { [HOVER]: { background: vars.color.accentHover, borderColor: vars.color.accentHover } },
            },
            // App 既有的一般按鈕（panel.css.ts 的 btn）：muted 底＋border 外框，滑過外框變亮
            neutral: {
                color: vars.color.foreground,
                background: vars.color.muted,
                borderColor: vars.color.border,
                selectors: { [HOVER]: { borderColor: vars.color.borderBright, background: vars.color.panelRaised } },
            },
            // 透明底＋border 外框（例：買賣切換沒選中的那一邊）
            outline: {
                color: vars.color.foreground,
                background: 'transparent',
                borderColor: vars.color.border,
                boxShadow: vars.shadow.xs,
                selectors: { [HOVER]: { borderColor: vars.color.borderBright, background: vars.color.muted } },
            },
            ghost: {
                color: vars.color.foreground,
                background: 'transparent',
                selectors: { [HOVER]: { background: vars.color.muted } },
            },
            danger: solid(vars.color.dangerSolid, vars.color.dangerSolidForeground, vars.color.dangerSolidHover),
            // 買賣實心底已加深到白字 ≥ 4.5:1（upSolid／downSolid）
            up: solid(vars.color.upSolid, vars.color.upForeground, vars.color.upSolidHover),
            down: solid(vars.color.downSolid, vars.color.downForeground, vars.color.downSolidHover),
        },
        size: {
            sm: { height: vars.controlHeight.sm, padding: `0 ${vars.space[4]}`, fontSize: vars.fontSize[2] },
            md: { height: vars.controlHeight.md, padding: `0 ${vars.space[5]}`, fontSize: vars.fontSize[3] },
            // 下單面板的買賣切換與送出
            lg: { height: vars.controlHeight.lg, padding: `0 ${vars.space[6]}`, fontSize: vars.fontSize[4], fontWeight: 600 },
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

// 輸入框（shadcn 的 Input）：文字與數字共用，寬度跟著容器。數字（價格、數量、金額）加 numeric：等寬字、靠右；
// 數字框不寫 type="number"，改用 inputMode（UI-KIT-1）。
// 錯誤時寫 aria-invalid="true"，錯誤文字放在 fieldError，用 aria-describedby 連到輸入框
export const input = recipe({
    base: [fieldBase, {
        selectors: {
            '&:hover:not(:disabled):not(:focus)': { borderColor: vars.color.borderBright },
            '&::placeholder': { color: vars.color.mutedForeground },
            // 錯誤：外框用錯誤色，滑過也不變；焦點外框也換成錯誤色
            '&[aria-invalid="true"], &[aria-invalid="true"]:hover:not(:disabled)': { borderColor: vars.color.danger },
            '&[aria-invalid="true"]:focus-visible': { boxShadow: `0 0 0 3px ${vars.color.dangerBg}` },
        },
        ':focus-visible': { ...focusRing, borderColor: vars.color.accent },
        // 停用
        ':disabled': { opacity: 0.5, cursor: 'default' },
        // 觸控時最小高度 44px
        '@media': { [TOUCH]: { minHeight: '44px' } },
    }],
    variants: {
        size: {
            sm: { height: vars.controlHeight.sm, padding: `0 ${vars.space[3]}`, fontSize: vars.fontSize[2] },
            md: {},
            // 下單面板的價格、數量
            lg: { height: vars.controlHeight.lg, fontSize: vars.fontSize[4] },
        },
        numeric: {
            true: { fontFamily: vars.font.mono, fontVariantNumeric: 'tabular-nums', textAlign: 'right', fontWeight: 500 },
            false: {},
        },
    },
    defaultVariants: { size: 'md', numeric: false },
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

// 欄位名稱（shadcn 的 Label）：表單左側或上方的文字
export const fieldLabel = style({
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
    fontWeight: 500,
    color: vars.color.mutedForeground,
    userSelect: 'none',
});

// 輸入框下方的錯誤文字。元素一直掛著、加 aria-live="polite"，沒有錯誤時內容是空字串（不能只靠透明藏起來，
// 螢幕閱讀器還會讀到）；出錯時同一次放文字並加 data-on 才會淡入。先留好一行的高度，出現時版面不跳
export const fieldError = style({
    // 行內元素的 minHeight、transform 沒有作用
    display: 'block',
    margin: 0,
    minHeight: '1.5em',
    color: vars.color.danger,
    fontSize: vars.fontSize[2],
    opacity: 0,
    transform: 'translateY(-3px)',
    transition: `opacity 0.2s, transform 0.24s ${ease.out}`,
    selectors: { '&[data-on]': { opacity: 1, transform: 'none' } },
    '@media': { [REDUCED_MOTION]: { transform: 'none' } },
});

// 核取方塊（shadcn 的 Checkbox）：原生 <input type="checkbox"> 加這個樣式，名稱用外層的 <label>。
// 勾號用 ::before 的 clip-path 畫（不往外擴，〈觸控〉）；觸控時可點範圍是整個 <label>
export const checkbox = style({
    appearance: 'none',
    flexShrink: 0,
    display: 'inline-grid',
    placeContent: 'center',
    width: vars.fontSize[4],
    height: vars.fontSize[4],
    margin: 0,
    background: vars.color.inset,
    border: `1px solid ${vars.color.input}`,
    borderRadius: `calc(${vars.radius.sm} * 0.75)`,
    boxShadow: vars.shadow.xs,
    cursor: 'pointer',
    transition: 'background-color 0.12s, border-color 0.12s, box-shadow 0.12s',
    selectors: {
        '&::before': {
            content: '""',
            width: '0.62em',
            height: '0.62em',
            background: vars.color.accentForeground,
            clipPath: 'polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%)',
            transform: 'scale(0)',
            transition: 'transform 0.12s',
        },
        '&:checked': { background: vars.color.accent, borderColor: vars.color.accent },
        '&:checked::before': { transform: 'scale(1)' },
        '&:hover:not(:disabled):not(:checked)': { borderColor: vars.color.borderBright },
    },
    ':focus-visible': { ...focusRing, borderColor: vars.color.accent },
    ':disabled': { opacity: 0.5, cursor: 'default' },
    '@media': { [REDUCED_MOTION]: { selectors: { '&::before': { transition: 'none' } } } },
});

// 單選的一列（給 src/ui 的 RadioGroup 的 itemClassName）：圓點加文字，整列可點
export const radioItem = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[4],
    minHeight: vars.controlHeight.sm,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
    cursor: 'pointer',
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

// 單選圓點（shadcn 的 RadioGroupItem；給 RadioGroup 的 dotClassName，選中由 Base UI 的 data-checked 決定）
export const radio = style({
    flexShrink: 0,
    display: 'inline-grid',
    placeContent: 'center',
    width: vars.fontSize[4],
    height: vars.fontSize[4],
    padding: 0,
    background: vars.color.inset,
    border: `1px solid ${vars.color.input}`,
    borderRadius: '50%',
    boxShadow: vars.shadow.xs,
    cursor: 'pointer',
    transition: 'border-color 0.12s, box-shadow 0.12s',
    selectors: {
        '&::after': {
            content: '""',
            width: '0.5em',
            height: '0.5em',
            borderRadius: '50%',
            background: vars.color.accent,
            transform: 'scale(0)',
            transition: 'transform 0.12s',
        },
        '&[data-checked]': { borderColor: vars.color.accent },
        '&[data-checked]::after': { transform: 'scale(1)' },
        '&[data-disabled]': { opacity: 0.5, cursor: 'default' },
    },
    ':focus-visible': { ...focusRing, borderColor: vars.color.accent },
    '@media': { [REDUCED_MOTION]: { selectors: { '&::after': { transition: 'none' } } } },
});

// 標籤、徽章（shadcn 的 Badge）：不能點的狀態標示。一定要有文字，不只靠顏色（UI-KIT-1）
export const tag = recipe({
    base: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: vars.space[1],
        padding: `${vars.space[1]} ${vars.space[3]}`,
        fontFamily: vars.font.body,
        fontSize: vars.fontSize[1],
        fontWeight: 500,
        lineHeight: 1.2,
        whiteSpace: 'nowrap',
        border: '1px solid transparent',
        borderRadius: vars.radius.sm,
    },
    variants: {
        tone: {
            neutral: { color: vars.color.mutedForeground, background: vars.color.muted, borderColor: vars.color.border },
            outline: { color: vars.color.foreground, borderColor: vars.color.input },
            accent: { color: vars.color.accent, background: vars.color.accentDim },
            // 狀態標籤：shadcn「新增顏色」的底＋字一對（成功不是顏色，沒有 success）
            danger: { color: vars.color.dangerForeground, background: vars.color.dangerBg },
            warning: { color: vars.color.warningForeground, background: vars.color.warningBg },
            info: { color: vars.color.infoForeground, background: vars.color.infoBg },
            // 價格方向（例：漲停、跌停），跟著台式／國際配色翻轉
            up: { color: vars.color.up, background: vars.color.upDim },
            down: { color: vars.color.down, background: vars.color.downDim },
        },
    },
    defaultVariants: { tone: 'neutral' },
});

// 表格（shadcn 的 Table）：列高 24px、字級 2（12px），列之間一條 border；數字欄加 numCell（等寬、靠右）。
// 會送單、刪單的列不做滑過以外的動畫（UX-TRADE-10）
export const table = style({
    width: '100%',
    borderCollapse: 'collapse',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
    color: vars.color.foreground,
});

export const th = style({
    height: vars.controlHeight.sm,
    padding: `0 ${vars.space[3]}`,
    textAlign: 'left',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    borderBottom: `1px solid ${vars.color.border}`,
});

export const td = style({
    height: vars.controlHeight.sm,
    padding: `0 ${vars.space[3]}`,
    whiteSpace: 'nowrap',
    borderBottom: `1px solid ${vars.color.border}`,
});

// 列：滑過是 muted 底；選中寫 aria-selected="true"（強調色淡底）
export const tr = style({
    transition: 'background-color 0.12s',
    selectors: {
        '&:hover': { background: vars.color.muted },
        '&[aria-selected="true"]': { background: vars.color.accentDim },
    },
});

export const numCell = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'right',
});
