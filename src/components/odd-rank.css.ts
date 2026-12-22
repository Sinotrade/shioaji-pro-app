// src/components/odd-rank.css.ts — 零股撿便宜排行榜
//
// 按鈕、輸入框、下拉選單、分頁、表格、標籤用 controls.css.ts；這裡只放版面與文字顏色，
// 值一律用設計變數（docs/design/ui-design-system.md，UI-KIT-1）。

import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

export const shell = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    height: '100%',
    minHeight: 0,
    padding: vars.space[3],
    boxSizing: 'border-box',
    fontSize: vars.fontSize[2],
    color: vars.color.foreground,
});

// 工具列：放不下時整個控制項換到下一列，不擠成兩行（〈寬度不夠時〉）
export const toolbar = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space[3],
});

export const spacer = style({ flex: 1 });

// 「前 N 名」「更新」「市值 ≥ … 億」：文字＋控制項
export const field = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[2],
    color: vars.color.mutedForeground,
    whiteSpace: 'nowrap',
});

// 原生下拉選單預設跟著容器撐滿；工具列裡只要選項的寬度
export const fitSelect = style({ width: 'auto' });
export const capInput = style({ width: '5em' });

export const scope = style({ color: vars.color.mutedForeground, whiteSpace: 'nowrap' });
export const strong = style({
    color: vars.color.foreground,
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
});
export const muted = style({ color: vars.color.mutedForeground });
export const warnText = style({ color: vars.color.warning });

// 說明（HoverPopover 裡）：多行說明的行高 1.5
export const help = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
});
export const helpText = style({ margin: 0 });
export const helpTitle = style({ fontWeight: 600 });

// 熱門名單：展開後的內容留內距，焦點外框不會被切掉
export const hotPanel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    padding: vars.space[3],
});
export const hotText = style({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '4.5em',
    padding: `${vars.space[3]} ${vars.space[4]}`,
    resize: 'vertical',
    fontFamily: vars.font.mono,
    fontSize: vars.fontSize[2],
    lineHeight: 1.5,
    color: vars.color.foreground,
    background: vars.color.inset,
    border: `1px solid ${vars.color.input}`,
    borderRadius: vars.radius.sm,
    boxShadow: vars.shadow.xs,
    selectors: {
        '&:hover:not(:focus)': { borderColor: vars.color.borderBright },
        '&::placeholder': { color: vars.color.mutedForeground },
    },
    // 和 controls.css.ts 的輸入框同一種焦點外框：外框換強調色＋3px ring，outline 換成透明（不是拿掉）
    ':focus-visible': {
        outline: '2px solid transparent',
        outlineOffset: '2px',
        borderColor: vars.color.accent,
        boxShadow: `0 0 0 3px ${vars.color.ring}`,
    },
});
export const hotActions = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space[3],
    color: vars.color.mutedForeground,
});

// 帶進下單匣、集合競價、收盤的提示
const noticeBase = {
    padding: `${vars.space[2]} ${vars.space[4]}`,
    borderRadius: vars.radius.sm,
    lineHeight: 1.5,
} as const;
export const notice = styleVariants({
    info: { ...noticeBase, color: vars.color.infoForeground, background: vars.color.infoBg },
    warn: { ...noticeBase, color: vars.color.warningForeground, background: vars.color.warningBg },
});

// 分頁的外層與內容：表格只在這裡面捲動，不撐出面板（字級 150% 也一樣）
export const tabs = style({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
});
export const tabPanel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[3],
    flex: 1,
    minHeight: 0,
    paddingTop: vars.space[3],
});
export const tableWrap = style({
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
});
// 表頭固定在上方（〈表格〉）
export const stickyHead = style({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    background: vars.color.panel,
});
export const right = style({ textAlign: 'right' });
export const row = style({ cursor: 'pointer' });
export const sym = style({
    display: 'inline-flex',
    alignItems: 'baseline',
    gap: vars.space[3],
});
export const code = style({
    fontFamily: vars.font.mono,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
});
export const name = style({
    color: vars.color.mutedForeground,
    maxWidth: '8em',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
});
export const ask = style({ fontWeight: 600 });
// 扣費後：負的＝扣完還是比較便宜（跟漲跌一樣，負號用 down 色）；正的＝費用吃掉了折價
export const net = styleVariants({
    cheaper: { color: vars.color.down },
    gone: { color: vars.color.mutedForeground },
});
export const empty = style({
    display: 'flex',
    justifyContent: 'center',
    padding: vars.space[6],
});

export const compliance = style({
    margin: 0,
    color: vars.color.mutedForeground,
    fontSize: vars.fontSize[1],
    lineHeight: 1.5,
});
