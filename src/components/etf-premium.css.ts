// src/components/etf-premium.css.ts — ETF 折溢價排行（只用設計變數；表格用 controls.css.ts 的 table／th／td／tr／numCell）

import { createContainer, globalStyle, style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

const box = createContainer();
// 面板窄時：收掉成交值，儲存格內距縮小
const COMPACT = `${box} (max-width: 25rem)`;
// 320px 加上字級 150%：淨值前的時間換到下一行，名稱才有位置
const TINY = `${box} (max-width: 16rem)`;

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    containerName: box,
    containerType: 'inline-size',
});

export const bar = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: vars.space[3],
    padding: vars.space[3],
    flexShrink: 0,
});

export const searchBox = style({ flex: '1 1 3.5rem', minWidth: '3.5rem' });

// 讀不到新資料、或盤中所有投信都停更時才出現
export const stale = style({ padding: `0 ${vars.space[3]} ${vars.space[2]}`, fontSize: vars.fontSize[1], color: vars.color.warning, flexShrink: 0 });

// 成交值、漲跌還沒到或讀不到時的說明
export const aux = style({ display: 'flex', padding: `0 ${vars.space[3]} ${vars.space[2]}`, fontSize: vars.fontSize[1], color: vars.color.mutedForeground, flexShrink: 0 });

export const foot = style({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: vars.space[3],
    padding: `${vars.space[1]} ${vars.space[3]}`,
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
    borderTop: `1px solid ${vars.color.border}`,
    flexShrink: 0,
});
export const source = style({ display: 'inline-flex', alignItems: 'center', gap: vars.space[1] });
export const updated = style({ marginLeft: 'auto', marginRight: vars.space[3], fontVariantNumeric: 'tabular-nums' });

export const body = style({
    flex: 1,
    minHeight: 0,
    overflow: 'auto',
});

globalStyle(`${body} :is(th, td)`, { '@container': { [COMPACT]: { padding: `0 ${vars.space[2]}` } } });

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

// 每檔兩行，不畫分隔線
export const list = style({});
globalStyle(`${list} tbody td`, { height: '2.5rem', borderBottom: 'none', fontSize: vars.fontSize[3] });

// ETF 欄只用數字欄剩下的寬度，太長的名稱截斷
export const symCell = style({ width: '100%', minWidth: '4.5rem', maxWidth: 0 });
export const name = style({ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', fontWeight: 600 });
// 第二行：漲跌用 sub 加漲跌色；代號、淨值用 note
export const sub = style({
    display: 'block',
    fontSize: vars.fontSize[1],
    '@container': { [TINY]: { whiteSpace: 'normal', wordBreak: 'keep-all' } },
});
export const note = style([sub, { color: vars.color.mutedForeground }]);
export const amount = style({ '@container': { [COMPACT]: { display: 'none' } } });

// 折溢價是主角；高於 3% 只換字色，用警示色不用紅色（紅色在這裡是「漲」）
export const prem = style({ fontWeight: 600 });
export const premAlert = style([prem, { color: vars.color.warning }]);
