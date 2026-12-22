// src/components/shortcuts/shortcuts.css.ts — 設定 → 快捷鍵、快捷鍵一覽

import { globalStyle, style } from '@vanilla-extract/css';
import { TOUCH } from '../../lib/breakpoints';
import { vars } from '../../theme.css';
import * as ui from '../../ui/ui.css';

const NARROW = 'screen and (max-width: 640px)';

// ---- 鍵帽 ----

export const keys = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[2], whiteSpace: 'nowrap' });

export const cap = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    boxSizing: 'border-box',
    minWidth: '1.1rem',
    height: '1rem',
    padding: `0 ${vars.space[2]}`,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[2],
    lineHeight: 1,
    color: vars.color.foreground,
    background: vars.color.panel,
    border: `1px solid ${vars.color.borderBright}`,
    borderRadius: vars.radius.sm,
});

export const or = style({ fontSize: vars.fontSize[2], color: vars.color.mutedForeground });
export const unset = style({ color: vars.color.mutedForeground });

// ---- 搜尋框 ----

export const search = style({ position: 'relative', flex: 1, minWidth: 0 });
export const searchIcon = style({ position: 'absolute', left: vars.space[4], top: '50%', transform: 'translateY(-50%)', color: vars.color.mutedForeground, pointerEvents: 'none' });
// 圖示 14px，左右各隔 space[4]
globalStyle(`${search} > input`, { paddingLeft: `calc(${vars.space[7]} + ${vars.space[3]})` });

// ---- 設定頁 ----

export const settings = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[4],
    flex: 1,
    minHeight: 0,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
});

export const toolbar = style({ display: 'flex', alignItems: 'center', gap: vars.space[4], padding: vars.space[1] });

// 搜尋列不跟著捲
export const list = style({ flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', scrollbarGutter: 'stable' });

export const groupHead = style({
    display: 'flex',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    columnGap: vars.space[4],
    margin: 0,
    padding: `${vars.space[5]} ${vars.space[3]} ${vars.space[2]}`,
    fontSize: vars.fontSize[2],
    fontWeight: 600,
    selectors: { [`${list} > :first-child > &`]: { paddingTop: vars.space[1] } },
});

export const when = style({ fontWeight: 400, color: vars.color.mutedForeground });

export const row = style({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto auto',
    alignItems: 'center',
    gap: vars.space[2],
    minHeight: vars.controlHeight.md,
    padding: `0 ${vars.space[1]} 0 ${vars.space[3]}`,
    borderRadius: vars.radius.sm,
    selectors: {
        '&:hover, &:focus-within, &[data-active]': { background: vars.color.muted },
    },
    '@media': { [TOUCH]: { minHeight: '44px' } },
});

export const label = style({ display: 'flex', alignItems: 'center', gap: vars.space[4], minWidth: 0 });
export const labelText = style({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
export const actions = style({ display: 'flex', gap: vars.space[1] });

// 清除鈕：滑到那一列或焦點在那一列時才出現；觸控時一直在
export const reveal = style({
    opacity: 0,
    selectors: { [`${row}:hover &, ${row}:focus-within &`]: { opacity: 1 } },
    '@media': { [TOUCH]: { opacity: 1 } },
});

export const keyButton = style({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: vars.space[2],
    boxSizing: 'border-box',
    minHeight: vars.controlHeight.sm,
    padding: `0 ${vars.space[2]}`,
    fontFamily: vars.font.body,
    fontSize: vars.fontSize[3],
    color: vars.color.foreground,
    background: 'transparent',
    border: '1px solid transparent',
    borderRadius: vars.radius.sm,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    selectors: {
        '&:hover': { background: vars.color.inset, borderColor: vars.color.borderBright },
        // 錄製中：焦點可能不是鍵盤來的，不靠 :focus-visible
        '&[aria-pressed="true"]': { background: vars.color.inset, borderColor: vars.color.accent, boxShadow: `0 0 0 3px ${vars.color.ring}`, padding: `0 ${vars.space[4]}` },
    },
    ':focus-visible': { outline: '2px solid transparent', outlineOffset: '2px', boxShadow: `0 0 0 3px ${vars.color.ring}` },
    '@media': { [TOUCH]: { minWidth: '44px', minHeight: '44px' } },
});

export const recordHint = style({ fontSize: vars.fontSize[2], color: vars.color.mutedForeground });

export const fixedKeys = style({ gridColumn: '2 / 4', padding: `0 ${vars.space[2]}` });

export const notice = style({
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: vars.space[4],
    margin: `${vars.space[1]} 0 ${vars.space[3]}`,
    padding: vars.space[4],
    background: vars.color.panel,
    border: `1px solid ${vars.color.warning}`,
    borderRadius: vars.radius.sm,
    lineHeight: 1.5,
});
export const noticeText = style({ flex: '1 1 12rem', minWidth: 0, display: 'flex', gap: vars.space[4] });
export const noticeIcon = style({ color: vars.color.warning, marginTop: vars.space[1] });
export const noticeSub = style({ display: 'block', fontSize: vars.fontSize[2], color: vars.color.mutedForeground });
export const noticeActions = style({ display: 'flex', gap: vars.space[3], marginLeft: 'auto' });

export const fold = style({ marginTop: vars.space[4], borderTop: `1px solid ${vars.color.border}` });
export const hint = style({ margin: 0, padding: vars.space[3], fontSize: vars.fontSize[2], lineHeight: 1.5, color: vars.color.mutedForeground });

// ---- 一覽 ----

export const sheet = style([ui.dialog, {
    width: `min(40rem, calc(100vw - ${vars.space[8]}))`,
    padding: vars.space[6],
    gap: vars.space[5],
    boxSizing: 'border-box',
}]);
export const sheetHead = style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between' });
export const sheetSearch = style({ display: 'flex', flexShrink: 0 });
export const columns = style({
    minHeight: 0,
    overflowY: 'auto',
    columnCount: 2,
    columnGap: vars.space[7],
    '@media': { [NARROW]: { columnCount: 1 } },
});
export const section = style({ breakInside: 'avoid', paddingBottom: vars.space[5] });
export const sectionHead = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[4],
    margin: 0,
    paddingBottom: vars.space[2],
    marginBottom: vars.space[1],
    borderBottom: `1px solid ${vars.color.border}`,
    fontSize: vars.fontSize[2],
    fontWeight: 600,
});
export const helpRow = style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: vars.space[4], minHeight: vars.rowHeight.base });
export const helpNote = style({ marginLeft: vars.space[4], fontSize: vars.fontSize[2], color: vars.color.mutedForeground });
export const sheetFoot = style({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: vars.space[4],
    paddingTop: vars.space[5],
    borderTop: `1px solid ${vars.color.border}`,
    fontSize: vars.fontSize[2],
    color: vars.color.mutedForeground,
});
