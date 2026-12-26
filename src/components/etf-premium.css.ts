// src/components/etf-premium.css.ts — ETF 折溢價排行（只用設計變數；表格用 controls.css.ts 的 table／th／td／tr／numCell）

import { createContainer, globalStyle, style } from '@vanilla-extract/css';
import { vars } from '../theme.css';

// 完整檢視：面板窄時收掉預估淨值、昨日溢價、時間三欄
const list = createContainer();
const NARROW = `${list} (max-width: 34rem)`;
// 再窄：儲存格內距縮小，完整檢視的名稱排到代號下面
const COMPACT = `${list} (max-width: 25rem)`;
// 320px 加上字級 150%：精簡檢視的淨值時間換到下一行，折溢價才不會被切到
const TINY = `${list} (max-width: 16rem)`;

export const wrap = style({
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    containerName: list,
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
// 成交值、漲跌還沒到或讀不到時的說明（完整檢視、或依成交值篩選時才出現）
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

// 精簡：每檔兩行，名稱／代號、市價／淨值，不畫分隔線；完整：一行一檔，COMPACT 時名稱排到代號下面
export const simple = style({});
export const full = style({});
globalStyle(`${simple} tbody td`, { height: '2.5rem', borderBottom: 'none', fontSize: vars.fontSize[3] });

// ETF 欄只用數字欄剩下的寬度，太長的名稱截斷
export const symCell = style({
    width: '100%',
    minWidth: '4.5rem',
    maxWidth: 0,
    '@container': { [COMPACT]: { selectors: { [`${full} &`]: { height: '2.25rem' } } } },
});
export const sym = style({
    display: 'flex',
    alignItems: 'center',
    gap: vars.space[3],
    minWidth: 0,
    selectors: { [`${simple} &`]: { flexDirection: 'column', alignItems: 'flex-start', gap: 0 } },
    '@container': { [COMPACT]: { selectors: { [`${full} &`]: { flexWrap: 'wrap', columnGap: vars.space[2], rowGap: 0 } } } },
});
export const code = style({
    fontFamily: vars.font.mono,
    fontWeight: 600,
    flexShrink: 0,
    selectors: { [`${simple} &`]: { fontSize: vars.fontSize[1], fontWeight: 400, color: vars.color.mutedForeground } },
});
export const name = style({
    display: 'inline-block',
    maxWidth: '11rem',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    verticalAlign: 'middle',
    selectors: { [`${simple} &`]: { maxWidth: '100%', fontSize: vars.fontSize[3], fontWeight: 600 } },
    '@container': { [COMPACT]: { selectors: { [`${full} &`]: { order: 1, flexBasis: '100%', maxWidth: '100%' } } } },
});

export const wide = style({ '@container': { [NARROW]: { display: 'none' } } });

// 完整檢視：高於 3% 的標籤（用警示色，不用紅色：紅色在這裡是「漲」）：數字和同一欄其他列同字體、同字級，往右移回標籤的內距與外框，小數點才會對齊
export const alert = style({
    selectors: {
        '&&': { fontFamily: vars.font.mono, fontSize: 'inherit', fontWeight: 600, marginRight: `calc(-1px - ${vars.space[3]})` },
    },
});
// 完整檢視：高於 1% 只換字色、不加粗
export const watch = style({ color: vars.color.warning });
// 精簡檢視：折溢價是主角，高於 3% 只換字色，不加底色
export const prem = style({ fontWeight: 600 });
export const premAlert = style([prem, { color: vars.color.warning }]);
export const nav = style({
    display: 'block',
    fontSize: vars.fontSize[1],
    color: vars.color.mutedForeground,
    '@container': { [TINY]: { whiteSpace: 'normal', wordBreak: 'keep-all' } },
});
export const late = style({ color: vars.color.mutedForeground });
