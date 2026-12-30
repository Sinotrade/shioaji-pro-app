// src/components/order-ticket.css.ts

import { createContainer, globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const ticketBox = createContainer();
/** 下單面板（台股、美股）的外層：窄面板的排法只看這一層的寬度，不看內容，也不看有沒有捲軸，操作時欄位不會跳動 */
export const frame = style({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
    containerName: ticketBox,
    containerType: 'inline-size',
});

// 價格、數量要放得下 7 個字（2512.35、16543.5；一個字 0.552rem）。
// 一列放不下：左右留白 2rem＋標題 3.4rem＋間距 0.75rem＋7 個字，加步進鈕 52px＋輸入框 10px＋捲軸 8px
const NARROW = `${ticketBox} (max-width: calc(10.02rem + 70px))`;
// 標題移到上面還是放不下（最窄又放大字級）：左右留白減半
const TIGHT = `${ticketBox} (max-width: calc(6.37rem + 70px))`;
// 數字靠右，數字框左邊的 8px 留白看不出來：窄面板拿掉它，多放得下一個字，標題就能多留在同一列。
// 寬度是美股一列放得下 8 個字的 14.45rem＋32px（us-ticket.css.ts）加這 8px；更寬時留白和原本一樣
const SNUG = `${ticketBox} (max-width: calc(14.45rem + 40px))`;

export const body = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.sm,
    padding: vars.space.md,
    // the ticket sits directly inside the panel section (overflow:hidden);
    // with the split section (分倉) open the content can exceed the panel
    // height — the body itself must scroll or the exec button becomes
    // unreachable at compact panel sizes.
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    '@container': { [TIGHT]: { paddingLeft: vars.space.sm, paddingRight: vars.space.sm } },
});

export const sideTabs = style({
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: vars.space.xs,
});

const sideBase = style({
    fontFamily: vars.font.display,
    fontSize: '0.8rem',
    fontWeight: 700,
    letterSpacing: '0.04em',
    padding: '7px 0',
    cursor: 'pointer',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    transition: 'all 0.12s',
});

export const buyTab = styleVariants({
    off: [sideBase, { ':hover': { color: vars.color.up } }],
    on: [
        sideBase,
        {
            color: vars.color.upForeground,
            background: vars.color.upSolid,
            borderColor: vars.color.upSolid,
        },
    ],
});

export const sellTab = styleVariants({
    off: [sideBase, { ':hover': { color: vars.color.down } }],
    on: [
        sideBase,
        {
            color: vars.color.downForeground,
            background: vars.color.downSolid,
            borderColor: vars.color.downSolid,
        },
    ],
});

export const fieldRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    // 放不下時整個控制項換到下一列（ui-design-system〈寬度不夠時〉）
    '@container': { [NARROW]: { flexWrap: 'wrap' } },
});

export const fieldLabel = style({
    width: '3.4rem',
    fontFamily: vars.font.display,
    fontSize: '0.66rem',
    fontWeight: 500,
    color: vars.color.mutedForeground,
    flexShrink: 0,
});

export const numInput = style({
    flex: 1,
    minWidth: 0,
    fontFamily: vars.font.mono,
    fontSize: '0.92rem',
    fontWeight: 600,
    textAlign: 'right',
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '5px 8px',
    '@container': { [SNUG]: { paddingLeft: 0 } },
    outline: 'none',
    fontVariantNumeric: 'tabular-nums',
    ':focus': {
        borderColor: vars.color.accent,
    },
});

export const stepBtn = style({
    fontFamily: vars.font.mono,
    fontSize: '0.8rem',
    fontWeight: 600,
    width: '26px',
    height: '30px',
    cursor: 'pointer',
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    ':hover': {
        borderColor: vars.color.borderBright,
        background: vars.color.panelRaised,
    },
});

// 價格、數量：標題佔滿上面一行，步進鈕和輸入框留在同一行
globalStyle(`${fieldLabel}:has(+ ${stepBtn})`, { '@container': { [NARROW]: { width: '100%' } } });

export const segGroup = style({
    display: 'flex',
    flex: 1,
    gap: '2px',
});

const segBase = style({
    flex: 1,
    fontFamily: vars.font.body,
    fontSize: '0.68rem',
    fontWeight: 500,
    padding: '4px 0',
    cursor: 'pointer',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.mutedForeground,
    transition: 'all 0.12s',
    // 不支援的組合（例：零股的市價／IOC）顯示為停用，title 說明原因
    ':disabled': { opacity: 0.35, cursor: 'not-allowed' },
});

export const seg = styleVariants({
    off: [segBase, { ':hover': { color: vars.color.foreground } }],
    on: [
        segBase,
        {
            color: vars.color.accent,
            borderColor: vars.color.accent,
            background: vars.color.accentDim,
            fontWeight: 600,
        },
    ],
});

// 交易所規則不收（外國標的權證市價）：比一般停用更明顯 — 虛線框、刪除線、鎖頭
export const segRuleLocked = style({
    borderStyle: 'dashed',
    textDecoration: 'line-through',
});

export const segLockIcon = style({
    verticalAlign: '-1px',
    marginRight: 2,
});

export const ruleNote = style({
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    marginLeft: `calc(3.4rem + ${vars.space.xs})`,
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    lineHeight: 1.35,
    color: vars.color.warning,
});

const iconToggleBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    flexShrink: 0,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    background: 'transparent',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    transition: 'all 0.12s',
});

export const iconToggle = styleVariants({
    off: [
        iconToggleBase,
        { ':hover': { color: vars.color.foreground, borderColor: vars.color.borderBright } },
    ],
    on: [
        iconToggleBase,
        {
            color: vars.color.accent,
            borderColor: vars.color.accent,
            background: vars.color.accentDim,
        },
    ],
});

const execBase = style({
    fontFamily: vars.font.display,
    fontSize: '0.82rem',
    fontWeight: 700,
    letterSpacing: '0.04em',
    padding: '9px 0',
    marginTop: vars.space.xs,
    cursor: 'pointer',
    border: '1px solid',
    borderRadius: vars.radius.sm,
    transition: 'all 0.12s',
    ':disabled': { opacity: 0.35, cursor: 'not-allowed' },
});

export const execBtn = styleVariants({
    buy: [
        execBase,
        {
            color: vars.color.upForeground,
            background: vars.color.upSolid,
            borderColor: vars.color.upSolid,
            ':hover': { background: vars.color.upSolidHover, borderColor: vars.color.upSolidHover },
        },
    ],
    sell: [
        execBase,
        {
            color: vars.color.downForeground,
            background: vars.color.downSolid,
            borderColor: vars.color.downSolid,
            ':hover': { background: vars.color.downSolidHover, borderColor: vars.color.downSolidHover },
        },
    ],
    armed: [
        execBase,
        {
            color: vars.color.warningSolidForeground,
            background: vars.color.warning,
            borderColor: vars.color.warning,
            animation: 'pulse-glow 0.9s infinite',
        },
    ],
});

/** 送出鈕和結果訊息（ticket-submit-bar.tsx）：欄位放不下時固定在底部，放得下時接在最後一欄下面 */
export const submitBar = style({
    position: 'sticky',
    // 捲動區（body）的下留白也算進固定的位置，扣掉才會貼齊面板底部
    bottom: `calc(-1 * ${vars.space.md})`,
    // 不設 zIndex：設了會蓋住面板右下角拉大小的把手
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.xs,
    background: vars.color.panel,
    // 蓋到四周的留白上，捲到後面的欄位不會從旁邊露出來
    margin: `calc(-1 * ${vars.space.sm}) calc(-1 * ${vars.space.sm}) 0`,
    padding: `${vars.space.sm} ${vars.space.sm} ${vars.space.xs}`,
    selectors: { '&:last-child': { marginBottom: `calc(-1 * ${vars.space.md})` } },
});

/** 鍵盤移到被固定列擋住的欄位時，捲到它上面（高度由 ticket-submit-bar.tsx 量）。
 *  只在焦點在欄位上時設：送出鈕得到焦點或被捲進畫面時，欄位不會跟著捲 */
globalStyle(`${body}:has(> :not(${submitBar}):focus-within)`, { scrollPaddingBottom: 'var(--submit-bar-height)' });

/** 固定留一行：結果出現時按鈕不會移動。長訊息最多六行，超過的自己捲動 */
export const submitResult = style({
    display: 'grid',
    alignContent: 'start',
    gap: vars.space.xs,
    lineHeight: '0.92rem',
    minHeight: '0.92rem',
    maxHeight: '5.52rem',
    overflowY: 'auto',
});

// ---- account chip (multi-account routing) ----

export const chipRow = style({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.xs,
    minWidth: 0,
});

const chipBase = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    minWidth: 0,
    maxWidth: '100%',
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    padding: '3px 8px',
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

export const acctChip = styleVariants({
    // single signed account — pure display, no affordance
    single: [chipBase, { cursor: 'default' }],
    // >=2 accounts — clickable, switches the GLOBAL selected account
    multi: [
        chipBase,
        {
            cursor: 'pointer',
            ':hover': {
                borderColor: vars.color.borderBright,
                background: vars.color.muted,
            },
        },
    ],
    // production mode — danger outline as the wrong-account last line of
    // defense (danger applies whether clickable or not)
    dangerSingle: [
        chipBase,
        { cursor: 'default', borderColor: vars.color.danger },
    ],
    dangerMulti: [
        chipBase,
        {
            cursor: 'pointer',
            borderColor: vars.color.danger,
            ':hover': { background: vars.color.muted },
        },
    ],
});

export const prodTag = style({
    fontFamily: vars.font.display,
    fontSize: '0.6rem',
    fontWeight: 700,
    letterSpacing: '0.06em',
    color: vars.color.danger,
    flexShrink: 0,
});

export const modeUnknownTag = style({
    fontSize: '0.6rem',
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    flexShrink: 0,
});

export const acctMenu = style({
    position: 'absolute',
    top: 'calc(100% + 4px)',
    left: 0,
    zIndex: 50,
    minWidth: '13rem',
    maxWidth: '100%',
    display: 'flex',
    flexDirection: 'column',
    padding: '3px',
    gap: '2px',
    background: vars.color.panelRaised,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.sm,
    boxShadow: vars.shadow.popover,
});

const acctMenuItemBase = style({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    fontFamily: vars.font.mono,
    fontSize: '0.66rem',
    fontVariantNumeric: 'tabular-nums',
    padding: '5px 8px',
    cursor: 'pointer',
    textAlign: 'left',
    background: 'transparent',
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});

export const acctMenuItem = styleVariants({
    off: [acctMenuItemBase, { ':hover': { background: vars.color.muted } }],
    on: [
        acctMenuItemBase,
        {
            color: vars.color.accent,
            background: vars.color.accentDim,
            fontWeight: 600,
        },
    ],
});

// ---- split-order (分倉) section ----

export const splitBox = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space.xs,
    padding: vars.space.sm,
    background: vars.color.inset,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
});

export const splitAcctLabel = style({
    flexShrink: 0,
    width: '7.6rem',
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    // 帳號自己佔一行時寬度跟著字走，不撐出左右捲軸
    '@container': { [NARROW]: { width: 'auto' } },
});

export const splitInput = style({
    flex: 1,
    minWidth: '3rem',
    fontFamily: vars.font.mono,
    fontSize: '0.78rem',
    fontWeight: 600,
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '3px 6px',
    outline: 'none',
    ':focus': { borderColor: vars.color.accent },
});

export const splitUnit = style({
    flexShrink: 0,
    width: '1.4rem',
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
});

export const splitHint = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    fontVariantNumeric: 'tabular-nums',
});

export const splitError = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    fontWeight: 600,
    color: vars.color.danger,
    fontVariantNumeric: 'tabular-nums',
});

export const previewTable = style({
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    padding: `${vars.space.xs} 0 0`,
    borderTop: `1px dashed ${vars.color.border}`,
});

export const previewRow = style({
    display: 'flex',
    justifyContent: 'space-between',
    gap: vars.space.xs,
    fontFamily: vars.font.mono,
    fontSize: '0.64rem',
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.foreground,
});

export const previewTotal = style({
    display: 'flex',
    justifyContent: 'space-between',
    gap: vars.space.xs,
    fontFamily: vars.font.mono,
    fontSize: '0.64rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: vars.color.accent,
});

export const presetRow = style({
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    flexWrap: 'wrap',
});

export const presetSelect = style({
    flex: 1,
    minWidth: '5rem',
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    color: vars.color.foreground,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '3px 4px',
    outline: 'none',
    ':focus': { borderColor: vars.color.accent },
});

export const presetInput = style({
    flex: 1,
    minWidth: '4rem',
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    color: vars.color.foreground,
    background: vars.color.panel,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    padding: '3px 6px',
    outline: 'none',
    ':focus': { borderColor: vars.color.accent },
});

export const presetBtn = style({
    flexShrink: 0,
    fontFamily: vars.font.body,
    fontSize: '0.62rem',
    fontWeight: 500,
    padding: '3px 8px',
    cursor: 'pointer',
    background: vars.color.muted,
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.sm,
    color: vars.color.foreground,
    ':hover': { borderColor: vars.color.borderBright },
    ':disabled': { opacity: 0.4, cursor: 'not-allowed' },
});

export const costRow = style({
    fontFamily: vars.font.mono,
    fontSize: '0.62rem',
    color: vars.color.mutedForeground,
    fontVariantNumeric: 'tabular-nums',
});

export const feedback = style({
    fontFamily: vars.font.mono,
    fontSize: '0.68rem',
    minHeight: '1.2em',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-all',
});

// 括號單 損/利：兩個價格欄在窄面板（~200px）時換行成兩列，不裁切數字；
// 標題旁邊放不下 7 個字時整組換到標題下面
export const bracketInputs = style({
    display: 'flex',
    flexWrap: 'wrap',
    gap: vars.space.xs,
    flex: '1 1 calc(3.87rem + 10px)',
    minWidth: 0,
});

export const bracketInput = style([numInput, {
    flex: '1 1 5.5rem',
    minWidth: 'calc(3.87rem + 10px)',
}]);
