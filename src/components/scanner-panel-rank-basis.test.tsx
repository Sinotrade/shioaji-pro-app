// 排行列帶著榜別（data-mode）：樣式靠它判斷第 2 行的量、額是不是排名依據。
// 榜別列套用換列的樣式，讀取失敗的說明用可以換行的樣式。樣式本身的宣告在 scanner-panel.css.test.ts。
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));
vi.mock('../hooks/use-query', () => ({ useQuery: () => ({ ...h.query, refresh: async () => undefined }) }));
vi.mock('../lib/stock-index', () => ({ loadStockDetails: async () => [], categoryOf: () => null, sectorLabel: () => '' }));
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

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(async () => {
    await act(async () => root.unmount());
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
