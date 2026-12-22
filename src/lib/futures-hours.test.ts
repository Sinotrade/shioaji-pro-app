// 期交所各類商品的時段（規格頁與 stockLists，2026-12-23 核對）
import { expect, it } from 'vitest';
import { FUTURES_HOURS, futuresKind, minuteText } from './futures-hours';

it.each([
    ['指數', { code: 'TXFL6', underlying_kind: 'I' }, 'FUT'],
    ['週選', { code: 'TX452000X6', underlying_kind: 'I' }, 'FUT'],
    ['美國指數', { code: 'UNFL6', underlying_kind: 'I' }, 'FUT'],
    ['個股選擇權', { code: 'CDO02200L6', underlying_kind: 'S' }, 'FUT'],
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

// 期交所公告的每一類代碼（stockLists 的股票類代碼加上 F／O）；沒有列出的股票與 ETF 都是 08:45–13:45、沒有夜盤
const roots = (codes: string, suffix = 'F') => codes.split(' ').map(c => c + suffix);
it.each([
    ['08:45–13:45、15:00', 'FUT', ['TXF', 'MXF', 'TMF', 'EXF', 'ZEF', 'FXF', 'ZFF', 'SOF', 'M1F', 'TXO', 'UDF', 'SPF', 'UNF', 'SXF', 'F1F', 'BRF']],
    ['08:45–13:45，沒有夜盤', 'FUT', ['XIF', 'GTF', 'G2F', 'E4F', 'BTF', 'SHF', 'TEO', 'TFO', ...roots('CA CB PF SS RI RY SM SN SU VH VW VX VY'), ...roots('CC CD NY', 'O')]],
    ['08:45–13:45、17:25', 'FUT_LATE', roots('CC CD QF NY SR')],
    ['08:45–16:15、17:25', 'FUT_LONG', ['RZF', 'RHF', 'RTF', 'XEF', 'XJF', 'XBF', 'XAF', 'GDF', 'TGF', 'TGO']],
    ['08:45–16:15，沒有夜盤', 'FUT_LONG', [...roots('OA OB OJ OK OO RX SG SI SQ UJ UK UR US'), ...roots('OA OB OJ OK OO', 'O')]],
    ['08:00–16:15、17:25', 'FUT_TOPIX', ['TJF']],
] as const)('%s', (hours, kind, codes) => {
    for (const root of codes) expect([root, futuresKind({ root })]).toEqual([root, kind]);
    const { dayOpen, dayClose, nightOpen } = FUTURES_HOURS[kind];
    expect(hours).toContain(`${minuteText(dayOpen)}–${minuteText(dayClose)}`);
    if (!hours.includes('沒有夜盤')) expect(hours).toContain(`、${minuteText(nightOpen)}`);
});
