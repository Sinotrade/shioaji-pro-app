import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// 固定高度（放得下兩行，拆單的內容在最窄的面板也看得完）：文字出現或改變都不移動下面的按鈕
export const row = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space.sm,
    height: vars.controlHeight.lg,
    minWidth: 0,
    flexShrink: 0,
    overflow: 'hidden',
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[1],
    lineHeight: 1.25,
});
export const inPanel = style({ padding: `0 ${vars.space.sm}`, borderBottom: `1px solid ${vars.color.border}` });

export const lines = style({ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' });
const text = style({ minWidth: 0, overflow: 'hidden', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, textWrap: 'pretty' });
/** 平倉的內容自己一行、用整列寬度，高度不變 */
export const twoLines = style({ flexWrap: 'wrap', alignContent: 'center', rowGap: 0 });
export const closeLine = style({ flexBasis: '100%' });
/** 兩段一起出現時各占一行 */
export const single = style({ WebkitLineClamp: 1, wordBreak: 'break-all' });
export const line = styleVariants({
    muted: [text, { color: vars.color.mutedForeground }],
    info: [text, { color: vars.color.foreground }],
    warn: [text, { color: vars.color.warning }],
});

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
