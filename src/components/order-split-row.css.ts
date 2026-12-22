import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// 固定高度：文字出現或改變都不移動下面的按鈕。下單面板放兩行（中途停止的紀錄、這筆的內容），
// 閃電放三行（再加平倉的內容）。只有自己把口數改到超過限價上限時，閃電才多一行
export const row = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    alignContent: 'center',
    gap: `0 ${vars.space.sm}`,
    height: vars.controlHeight.lg,
    minWidth: 0,
    flexShrink: 0,
    overflow: 'hidden',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    lineHeight: 1.25,
});
const LINE = '14px';
export const inPanel = style({ height: `calc(${vars.controlHeight.lg} + ${LINE})`, padding: `0 ${vars.space.sm}`, borderBottom: `1px solid ${vars.color.border}` });

export const lines = style({ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' });
const text = style({ minWidth: 0, overflow: 'hidden', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, textWrap: 'pretty' });
/** 自己一行，用整列寬度 */
export const wide = style({ flexBasis: '100%' });
export const withLimit = style({ height: `calc(${vars.controlHeight.lg} + ${LINE} * 2)` });
export const line = styleVariants({
    muted: [text, { color: vars.color.mutedForeground }],
    info: [text, { color: vars.color.foreground }],
    warn: [text, { color: vars.color.warning }],
});

/** 只占一行 */
export const single = style({ WebkitLineClamp: 1, wordBreak: 'break-all' });

export const toggle = style({
    display: 'inline-flex',
    alignItems: 'center',
    gap: vars.space[3],
    flexShrink: 0,
    whiteSpace: 'nowrap',
    padding: 0,
    border: 'none',
    background: 'none',
    font: 'inherit',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
});
export const dismiss = style({
    display: 'inline-flex',
    flexShrink: 0,
    padding: vars.space[1],
    border: 'none',
    background: 'none',
    color: vars.color.mutedForeground,
    cursor: 'pointer',
    ':hover': { color: vars.color.foreground },
});
export const beside = style({ marginLeft: vars.space.sm, fontFamily: vars.font.body, fontSize: vars.fontSize[1], color: vars.color.foreground, whiteSpace: 'nowrap' });
/** 批次平倉列：自己一行，在按鈕上方 */
export const ownLine = style({ flexBasis: '100%', fontFamily: vars.font.body, fontSize: vars.fontSize[1], color: vars.color.foreground });
