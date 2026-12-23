// src/components/panel-chrome.css.ts

import {
    createContainer,
    style,
    styleVariants,
    type StyleRule,
} from '@vanilla-extract/css';
import { vars } from '../theme.css';

// ---- 標題列版面（#125）----
//
// 標題列本身是 inline-size container（寬度由面板決定）。依
// data-controls（none＝彈出視窗無按鈕、linked＝連動鈕、pinned＝鎖定
// 輸入框＋鈕）分別設定門檻，因為各組合佔掉的寬度不同。
//
// 優先順序（窄→寬）：代碼 > 商品名稱 > 面板名稱 > 按鈕文字／彈出鈕
//   - 代碼：不縮、不換行，群組最小寬＝代碼寬，永遠可見
//   - 商品名稱：放在自己的換行盒，剩餘寬度不足約三個字時整段換到
//     被裁掉的第二行 — 不留孤立的省略號；足夠時省略號截斷
//   - 面板名稱：標題列低於門檻時隱藏（並排價梯的面板名稱都一樣）
//   - 標題列極窄（內容寬 ≤200px）：連動/鎖定鈕只留圖示、隱藏裝飾條、
//     收窄間距與鎖定輸入框；≤150px 再隱藏彈出鈕
// 已實測 135 / 200 / 265 / 320px 面板寬。
const titleBarContainer = createContainer();

export const titleBar = style({
    containerName: titleBarContainer,
    containerType: 'inline-size',
});

const bar = (maxContent: number) =>
    `${titleBarContainer} (max-width: ${maxContent}px)`;

// 隱藏面板名稱的門檻（標題列內容寬，不含左右 padding）：群組需容納
// 面板名稱＋代碼（選擇權代碼最長）＋間距約 150px，再加上該組合的按鈕
// 寬（實測）。鎖定時代碼在輸入框、按鈕最寬，面板名稱只在名稱仍有
// 足夠空間（約 120px）時才顯示 — 名稱優先於面板名稱。
// 連動時代碼短（股票、期貨月份碼）的面板放得下，門檻較低：先讓商品名稱變短，面板名稱留著。
const LABEL_HIDE: Record<string, number> = {
    '[data-controls="none"]': 160,
    '[data-controls="linked"]:not([data-code="short"])': 232,
    '[data-controls="linked"][data-code="short"]': 205,
    '[data-controls="pinned"]': 330,
};

// titleBar 的 [data-controls] 決定門檻；suffix 可指定 ::before
const whenLabelHidden = (suffix: string, rule: StyleRule) => ({
    '@container': Object.fromEntries(
        Object.entries(LABEL_HIDE).map(([controls, width]) => [
            bar(width),
            {
                selectors: {
                    [`${titleBar}${controls} &${suffix}`]: rule,
                },
            },
        ]),
    ),
});

const NARROW = bar(200);
const TINY = bar(150);

export const deco = style({
    '@container': { [NARROW]: { display: 'none' } },
});

export const titleGroup = style({
    flex: '1 1 0',
    // min-width: auto → 最小寬＝不縮的代碼（＋顯示中的面板名稱）
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    '@container': {
        // 極窄時吃掉一部分標題列左右 padding
        [NARROW]: { marginLeft: '-10px' },
    },
});

// 無商品的面板標題：單純省略號截斷
export const titleText = style({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
});

// 帶商品的面板名稱
export const symbolLabel = style({
    flexShrink: 0,
    whiteSpace: 'nowrap',
    ...whenLabelHidden('', { display: 'none' }),
});

export const symbolCode = style({
    flexShrink: 0,
    whiteSpace: 'nowrap',
    selectors: {
        '&::before': { content: "'· '" },
    },
    // 面板名稱隱藏時不留孤立的分隔點
    ...whenLabelHidden('::before', { content: 'none' }),
});

// 名稱的換行盒：固定一行高、超出裁掉；寬度不計入群組最小寬
export const nameBox = style({
    flex: '1 1 0',
    width: 0,
    minWidth: 0,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    height: '1.4em',
    overflow: 'hidden',
});

// 零寬的第一個項目 — 讓名稱成為可換行的第二項
export const nameBreak = style({ width: 0, height: '1.4em' });

const nameBase = style({
    flex: '1 1 3em',
    minWidth: '3em',
    maxWidth: 'max-content',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    lineHeight: '1.4em',
    textTransform: 'none',
    letterSpacing: 0,
    fontFamily: vars.font.body,
    fontWeight: 500,
    color: vars.color.mutedForeground,
    opacity: 0.8,
});

// 名稱維持原字形（標題列為大寫＋字距的 display 字型），前景較淡。
// afterLabel：鎖定時代碼不在標題，名稱直接接面板名稱，補分隔點
export const symbolName = styleVariants({
    afterCode: [nameBase],
    afterLabel: [
        nameBase,
        {
            selectors: { '&::before': { content: "'· '" } },
            ...whenLabelHidden('::before', { content: 'none' }),
        },
    ],
});

// 連動/鎖定鈕的文字：極窄時只留圖示
export const pinText = style({
    '@container': { [NARROW]: { display: 'none' } },
});

export const popoutBtn = style({
    '@container': { [TINY]: { display: 'none' } },
});

// 極窄時按鈕間距 8→4px，最後一顆吃掉部分右 padding
const compactControl: StyleRule = {
    '@container': {
        [NARROW]: {
            marginLeft: '-4px',
            selectors: { '&:last-child': { marginRight: '-10px' } },
        },
    },
};

const pinBase = style({
    ...compactControl,
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    fontWeight: 600,
    padding: '1px 7px',
    cursor: 'pointer',
    borderRadius: '999px',
    border: '1px solid',
    transition: 'all 0.12s',
    flexShrink: 0,
    textTransform: 'none',
    letterSpacing: 0,
});

export const pinBtn = styleVariants({
    linked: [
        pinBase,
        {
            color: vars.color.accent,
            borderColor: 'transparent',
            background: vars.color.accentDim,
            ':hover': { borderColor: vars.color.accent },
        },
    ],
    pinned: [
        pinBase,
        {
            color: vars.color.warning,
            borderColor: vars.color.warning,
            background: 'transparent',
        },
    ],
});

// 面板自己的圖示開關鈕（成交明細漏斗＝一般成交過濾）：與彈出／關閉同尺寸的圖示鈕，按下＝accent 底
const iconToggleBase = style({
    ...compactControl,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    padding: 0,
    lineHeight: 0,
    width: '18px',
    height: '18px',
    cursor: 'pointer',
    border: 'none',
    borderRadius: vars.radius.sm,
    flexShrink: 0,
});
export const iconToggleBtn = styleVariants({
    off: [
        iconToggleBase,
        {
            color: vars.color.mutedForeground,
            background: 'transparent',
            ':hover': { color: vars.color.foreground, background: vars.color.muted },
        },
    ],
    on: [
        iconToggleBase,
        {
            color: vars.color.accent,
            background: vars.color.accentDim,
        },
    ],
});

export const pinInput = style({
    width: '4.2rem',
    '@container': {
        [NARROW]: { width: '3.4rem', marginLeft: '-4px' },
    },
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    fontWeight: 600,
    color: vars.color.warning,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '1px 6px',
    outline: 'none',
    textTransform: 'uppercase',
    ':focus': { borderColor: vars.color.warning },
});

export const closeBtn = style({
    ...compactControl,
    fontFamily: vars.font.mono,
    fontSize: '0.7rem',
    lineHeight: 1,
    width: '18px',
    height: '18px',
    cursor: 'pointer',
    background: 'transparent',
    border: 'none',
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    flexShrink: 0,
    ':hover': {
        color: vars.color.danger,
        background: vars.color.muted,
    },
});

// ---- 連動群組（A 紫／B 橘／C 青：圖表系列色 chart4／chart5／chart3）----
// 和 panel-chrome.tsx 的 GROUP_COLOR 同一組
const GROUP_COLORS = { A: vars.color.chart4, B: vars.color.chart5, C: vars.color.chart3 } as const;

// 選單以整個面板定位（panel 是 position: relative），窄面板也不被裁切
export const linkAnchor = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space.sm,
    flexShrink: 0,
});

// 面板頂端 2px 色條（panel 是 position: relative）
export const groupBar = styleVariants(GROUP_COLORS, (c) => ({
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 2,
    background: c,
    pointerEvents: 'none',
}));

export const groupBtn = styleVariants(GROUP_COLORS, (c) => [
    pinBase,
    {
        color: c,
        borderColor: 'transparent',
        background: 'transparent',
        position: 'relative',
        isolation: 'isolate',
        ':hover': { borderColor: c },
        // 一成六的群組色淡底：圖表色沒有 'r, g, b' 版本（tint() 不收），改用文字色（currentColor）的半透明底層
        '::before': {
            content: '""',
            position: 'absolute',
            inset: '-1px',
            zIndex: -1,
            borderRadius: 'inherit',
            background: 'currentColor',
            opacity: 0.16,
            pointerEvents: 'none',
        },
    },
]);

export const groupInput = styleVariants(GROUP_COLORS, (c) => [
    pinInput,
    { color: c, selectors: { '&:focus': { borderColor: c } } },
]);

export const groupDot = style({
    display: 'inline-block',
    width: 7,
    height: 7,
    borderRadius: '50%',
    marginRight: 3,
    verticalAlign: '0',
    background: vars.color.accent,
    flexShrink: 0,
});

export const menuBackdrop = style({ position: 'fixed', inset: 0, zIndex: 40 });

export const linkMenu = style({
    position: 'absolute',
    top: 30,
    right: 4,
    zIndex: 41,
    width: 'min(200px, calc(100% - 8px))',
    padding: 4,
    display: 'flex',
    flexDirection: 'column',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.md,
    boxShadow: vars.shadow.popover,
    textTransform: 'none',
    letterSpacing: 0,
});

export const linkItem = style({
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    padding: '5px 8px',
    fontFamily: vars.font.body,
    fontSize: '0.7rem',
    fontWeight: 500,
    color: vars.color.foreground,
    background: 'transparent',
    border: 'none',
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    textAlign: 'left',
    ':hover': { background: vars.color.muted },
});

export const linkNote = style({
    marginLeft: 'auto',
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
});

export const linkHint = style({
    padding: '5px 8px 3px',
    marginTop: 3,
    borderTop: `1px solid ${vars.color.border}`,
    fontFamily: vars.font.body,
    fontSize: '0.6rem',
    lineHeight: 1.45,
    color: vars.color.mutedForeground,
});

// 期貨月份／到期標籤（#423）：不縮、不截斷；放不下時在名稱盒裡換行被裁掉。
// 跟名稱同字形；名稱最少保留約三個字寬，之後才輪到標籤讓位。
const tagBase = style([nameBase, {
    flex: '0 0 auto',
    minWidth: 'auto',
    maxWidth: 'none',
    overflow: 'visible',
    selectors: { '&::before': { content: "'· '" } },
}]);

export const symbolTag = styleVariants({
    afterName: [tagBase, { paddingLeft: '0.35em' }],
    afterCode: [tagBase],
    afterLabel: [tagBase, whenLabelHidden('::before', { content: 'none' })],
});
