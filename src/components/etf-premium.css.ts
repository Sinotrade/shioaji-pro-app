// src/components/etf-premium.css.ts — ETF 溢價排行（只用設計變數；表格用 controls.css.ts 的 table／th／td／tr／numCell）

import { createContainer, style } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { select } from './controls.css';

// 面板窄時收掉預估淨值、昨日溢價、時間三欄
const list = createContainer();
const NARROW = `${list} (max-width: 34rem)`;

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
});

export const bar = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space[3],
    padding: vars.space[3],
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});

export const searchBox = style({ flex: '1 1 7rem', minWidth: '6rem' });
export const kindBox = style({ flex: '0 0 7rem' });
export const amountBox = style({ flex: '0 0 9.5rem' });

// 工具列裡的下拉選單和輸入框、分段切換同高（〈控制項高度〉）
export const barSelect = style({
    selectors: {
        [`${select}&`]: { height: vars.controlHeight.sm, fontSize: vars.fontSize[2] },
    },
});

export const info = style({
    display: 'flex',
    flexWrap: 'wrap',
    columnGap: vars.space[5],
    rowGap: vars.space[1],
    padding: `${vars.space[2]} ${vars.space[3]}`,
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
    borderBottom: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});
export const infoWarn = style({ color: vars.color.warning });

export const body = style({
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
    containerName: list,
    containerType: 'inline-size',
});

export const status = style({ padding: vars.space[5] });

export const headCell = style({
    position: 'sticky',
    top: 0,
    zIndex: 1,
    background: vars.color.panel,
});

export const row = style({
    cursor: 'pointer',
    ':focus-visible': { outline: `2px solid ${vars.color.ring}`, outlineOffset: '-2px' },
});

export const sym = style({ display: 'flex', alignItems: 'center', gap: vars.space[3], minWidth: 0 });
export const code = style({ fontFamily: vars.font.mono, fontWeight: 600, flexShrink: 0 });
export const name = style({
    display: 'inline-block',
    maxWidth: '11rem',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    verticalAlign: 'middle',
    color: vars.color.mutedForeground,
});

export const wide = style({ '@container': { [NARROW]: { display: 'none' } } });

export const watch = style({ color: vars.color.warning, fontWeight: 600 });
export const late = style({ color: vars.color.mutedForeground });
