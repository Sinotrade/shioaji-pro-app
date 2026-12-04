// 台式與國際配色只互換漲跌色，圖表的其他顏色不變（UI-KIT-1，docs/design/README.md〈介面規範〉）
import { expect, it, vi } from 'vitest';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
vi.stubGlobal('document', { documentElement: { classList: { add() {}, remove() {} }, style: { setProperty() {}, removeProperty() {} } } });
const { getChartColors } = await import('./theme-store');

it.each(['dark', 'light', 'custom'] as const)('UI-KIT-1：%s 主題的台式與國際配色，漲跌色剛好互換', (mode) => {
    const tw = getChartColors({ mode, convention: 'tw', fontScale: 1.15 });
    const intl = getChartColors({ mode, convention: 'intl', fontScale: 1.15 });
    expect(tw.up, 'UI-KIT-1：漲和跌不能同色').not.toBe(tw.down);
    expect([intl.up, intl.down], 'UI-KIT-1：國際配色的漲跌色要是台式的對調').toEqual([tw.down, tw.up]);
    const rest = ({ up: _u, down: _d, upVol: _uv, downVol: _dv, ...others }: typeof tw) => others;
    expect(rest(intl), 'UI-KIT-1：漲跌以外的圖表顏色不隨配色改變').toEqual(rest(tw));
});

// 自訂配色的成交量色由漲跌色另算透明度，兩邊不同，不比
it.each(['dark', 'light'] as const)('UI-KIT-1：%s 主題的台式與國際配色，成交量的漲跌色剛好互換', (mode) => {
    const tw = getChartColors({ mode, convention: 'tw', fontScale: 1.15 });
    const intl = getChartColors({ mode, convention: 'intl', fontScale: 1.15 });
    expect([intl.upVol, intl.downVol], 'UI-KIT-1：國際配色的成交量漲跌色要是台式的對調').toEqual([tw.downVol, tw.upVol]);
});
