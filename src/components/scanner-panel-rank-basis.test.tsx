// 排行列帶著榜別（data-mode）：樣式靠它判斷第 2 行的量、額是不是排名依據。
// 榜別列套用換列的樣式，讀取失敗的說明用可以換行的樣式。樣式本身的宣告在 scanner-panel.css.test.ts。
// 後半是量、額顯示值的既有行為（這次沒有改）：零、負值、缺值留白，低於 500 萬的額是 0.0億，
// 量跟著「數字千分位」設定，名次照伺服器回來的順序。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));
vi.mock('../hooks/use-query', () => ({ useQuery: () => ({ ...h.query, refresh: async () => undefined }) }));
vi.mock('../lib/stock-index', () => ({ loadStockDetails: async () => [], categoryOf: () => null, sectorLabel: () => '' }));
import { setNumberGrouping } from '../lib/number-format-prefs';
import { quotaUsedText } from '../lib/quote-quota';
import { ScannerPanel } from './scanner-panel';
import * as styles from './scanner-panel.css';

// 兩檔都過得了複選的預設門檻（漲幅 2%、量 5 千張、額 1 億）
const ROWS = [
    { code: '2330', name: '台積電', close: 1100, change_price: 100, total_volume: 34_567, total_amount: 345.6e8 },
    { code: '2317', name: '鴻海', close: 210, change_price: 10, total_volume: 23_456, total_amount: 46.9e8 },
];
let root: ReactTestRenderer;
async function mount(mode: string, query: Record<string, unknown>) {
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'sj-pro-scanner-mode' ? mode : null, setItem: () => undefined });
    h.query = query;
    await act(async () => { root = create(createElement(ScannerPanel, { onPick: () => undefined })); });
}
const classesOf = (node: ReactTestInstance) => String(node.props.className ?? '').split(' ');
const loaded = (data: unknown[]) => ({ data, error: null, loading: false, updatedAt: 1 });
// 一列排行資料：收盤與漲跌和量額無關，固定就好
const row = (code: string, values: Record<string, unknown>) => ({ code, name: code, close: 50, change_price: 1, total_volume: 1000, total_amount: 1e8, ...values });
// 每一列某一格的字，照畫面由上到下
const textsOf = (className: string) => root.root
    .findAll(node => node.type === 'span' && classesOf(node).includes(className))
    .map(node => node.children.join(''));
// 「數字千分位」在 App 最上層訂閱（App.tsx 的 useNumberGrouping），切換後整個版面重畫
async function rerender() {
    await act(async () => { root.update(createElement(ScannerPanel, { onPick: () => undefined })); });
}

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(async () => {
    await act(async () => root.unmount());
    setNumberGrouping(true);
    vi.unstubAllGlobals();
});

it.each(['gain', 'loss', 'vol', 'amt', 'multi'])('%s 榜的每一列都帶著榜別', async (mode) => {
    await mount(mode, { data: ROWS, error: null, loading: false, updatedAt: 1 });
    const rows = root.root.findAll(node => node.type === 'div' && classesOf(node).includes(styles.row));
    expect(rows.map(row => row.props['data-mode'])).toEqual([mode, mode]);
});

it('只有榜別列套用換列的樣式，複選的做多、放空維持原本的排法', async () => {
    await mount('multi', { data: ROWS, error: null, loading: false, updatedAt: 1 });
    const switchers = root.root.findAll(node => node.type === 'div' && classesOf(node).includes(styles.switcher));
    expect(switchers.map(node => classesOf(node).includes(styles.modeSwitcher))).toEqual([true, false]);
});

it('流量用完的說明用可以換行的樣式，不用截成一行的名稱樣式', async () => {
    const text = quotaUsedText();
    await mount('gain', { error: text, loading: false, updatedAt: null });
    const alert = root.root.findByProps({ role: 'alert' });
    expect(JSON.stringify(root.toJSON())).toContain(text);
    expect(classesOf(alert)).toContain(styles.errorText);
    expect(classesOf(alert)).not.toContain(styles.scName);
});

it('量榜：量是零、負值、缺值時留白', async () => {
    await mount('vol', loaded([
        row('1101', { total_volume: 12_345 }),
        row('1102', { total_volume: 0 }),
        row('1103', { total_volume: -5 }),
        row('1104', { total_volume: undefined }),
        row('1105', { total_volume: null }),
        row('1106', { total_volume: Number.NaN }),
    ]));
    expect(textsOf(styles.scSub)).toEqual(['12,345', '', '', '', '', '']);
});

it('額榜：額是零、負值、缺值時留白', async () => {
    await mount('amt', loaded([
        row('1101', { total_amount: 12.3e8 }),
        row('1102', { total_amount: 0 }),
        row('1103', { total_amount: -5e8 }),
        row('1104', { total_amount: undefined }),
        row('1105', { total_amount: null }),
        row('1106', { total_amount: Number.NaN }),
    ]));
    expect(textsOf(styles.scSub)).toEqual(['12.3億', '', '', '', '', '']);
});

it('額榜：低於 500 萬的正額顯示 0.0億，500 萬起是 0.1億', async () => {
    await mount('amt', loaded([
        row('1101', { total_amount: 5_000_000 }),
        row('1102', { total_amount: 4_990_000 }),
        row('1103', { total_amount: 1 }),
    ]));
    expect(textsOf(styles.scSub)).toEqual(['0.1億', '0.0億', '0.0億']);
});

it('量跟著「數字千分位」設定：開是 34,567，關是 34567', async () => {
    await mount('vol', loaded([row('2330', { total_volume: 34_567 })]));
    expect(textsOf(styles.scSub)).toEqual(['34,567']);
    setNumberGrouping(false);
    await rerender();
    expect(textsOf(styles.scSub)).toEqual(['34567']);
    setNumberGrouping(true);
    await rerender();
    expect(textsOf(styles.scSub)).toEqual(['34,567']);
});

it.each([true, false])('額不加千分位，「數字千分位」設定是 %s 都一樣', async (grouping) => {
    setNumberGrouping(grouping);
    await mount('amt', loaded([row('2330', { total_amount: 1234.5e8 })]));
    expect(textsOf(styles.scSub)).toEqual(['1234.5億']);
});

const SAME_TEXT: [string, Record<string, unknown>, Record<string, unknown>, string][] = [
    ['amt', { total_amount: 12.34e8 }, { total_amount: 12.26e8 }, '12.3億'],
    ['vol', { total_volume: 5000 }, { total_volume: 5000 }, '5,000'],
];
it.each(SAME_TEXT)('%s 榜：兩檔顯示成同一個數字時，名次仍照伺服器回來的順序', async (mode, first, second, shown) => {
    await mount(mode, loaded([row('2303', first), row('2408', second)]));
    expect(textsOf(styles.scSub)).toEqual([shown, shown]);
    expect(textsOf(styles.rank)).toEqual(['01', '02']);
    expect(textsOf(styles.scCode)).toEqual(['2303', '2408']);
});
