// 期交所各類商品的時段（規格頁與 stockLists，2026-12-23 核對）
import { expect, it } from 'vitest';
import { futuresKind } from './futures-hours';

it.each([
    ['指數', { code: 'TXFL6', underlying_kind: 'I' }, 'FUT'],
    ['週選', { code: 'TX452000X6', underlying_kind: 'I' }, 'FUT'],
    ['美國指數', { code: 'UNFL6', underlying_kind: 'I' }, 'FUT'],
    ['個股期', { code: 'CDFL6', underlying_kind: 'S' }, 'FUT'],
    ['個股選擇權', { code: 'CDO02200L6', underlying_kind: 'S' }, 'FUT'],
    ['國內成分 ETF', { code: 'NYFL6', underlying_kind: 'S' }, 'FUT'],
    ['布蘭特原油', { code: 'BRFL6', underlying_kind: 'C' }, 'FUT'],
    ['國外成分 ETF', { code: 'RZFL6', underlying_kind: 'S' }, 'FUT_LONG'],
    ['國外成分 ETF 選擇權', { code: 'OAO02200L6', underlying_kind: 'S' }, 'FUT_LONG'],
    ['匯率', { code: 'RHFL6', underlying_kind: 'E' }, 'FUT_LONG'],
    ['黃金', { root: 'GDF', underlying_kind: 'C' }, 'FUT_LONG'],
    ['黃金選擇權', { category: 'TGO' }, 'FUT_LONG'],
    ['連續月、沒有標的類別', { code: 'TGFR1' }, 'FUT_LONG'],
    ['東證', { code: 'TJFL6', underlying_kind: 'I' }, 'FUT_TOPIX'],
    ['認不出來的', { code: '???' }, 'FUT'],
    ['沒有資料', {}, 'FUT'],
] as const)('%s', (_, contract, kind) => {
    expect(futuresKind(contract)).toBe(kind);
});
