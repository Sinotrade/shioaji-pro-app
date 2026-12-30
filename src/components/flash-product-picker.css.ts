// src/components/flash-product-picker.css.ts — 獨立視窗閃電下單的「換商品」對話框
//
// 對話框外框用 src/ui 的 Dialog（預設寬度）；分頁、輸入框、下拉選單用 controls.css.ts，
// 結果列沿用 search-surface.css.ts（跟命令面板同一套列）。這裡只放版面，值一律用設計變數。

import { style } from '@vanilla-extract/css';
import { vars } from '../theme.css';
import { resultCodeWeight, resultDetailSize, resultTextSize, searchResults } from './search-surface.css';

export const trigger = style({ flexShrink: 0 });

export const tabs = style({ display: 'flex', flexDirection: 'column', minHeight: 0 });

export const panel = style({
    display: 'flex',
    flexDirection: 'column',
    gap: vars.space[4],
    paddingTop: vars.space[4],
    minHeight: 0,
});

export const inputRow = style({ display: 'flex', alignItems: 'center', gap: vars.space[3] });
export const input = style({ flex: 1, minWidth: 0 });
// 原生下拉選單預設撐滿；這裡和輸入框並排，最多占四成
export const listSelect = style({ width: 'auto', maxWidth: '40%' });

// 結果列：固定高度在框裡捲動，切分類時對話框不會忽大忽小
export const results = style({
    ...searchResults,
    height: '16rem',
    maxHeight: '45vh',
    overflowY: 'auto',
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
});

export const row = style({
    minHeight: '2.4rem',
    padding: `${vars.space[2]} ${vars.space[5]}`,
    vars: { [resultTextSize]: vars.fontSize[3], [resultCodeWeight]: '700', [resultDetailSize]: vars.fontSize[1] },
});

export const err = style({ color: vars.color.danger });
