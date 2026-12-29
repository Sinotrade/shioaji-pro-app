// 排行榜與報價板用同一個 sectorLabel 決定要不要放產業標籤：沒有名稱的代碼（例：ETF 的 00）兩邊都不放。
// 「其他」是既有的差異：排行榜照樣顯示，報價板不顯示。
import { createElement, type ReactElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let category = '';
const STOCK = { code: '9103', name: '美德醫療-DR', exchange: 'TSE' };
const ROWS = [{ ...STOCK, close: 11, change_price: 1, total_volume: 1000, total_amount: 11e6 }];
const TICK = { close: '11', price_chg: '1', open: '10.5', high: '11', low: '10', total_volume: 1000, volume: 1, time: '10:00:00' };
vi.mock('../hooks/use-query', () => ({
    useQuery: (_fetcher: unknown, key: string) => ({
        data: key.startsWith('scanner:') ? ROWS : undefined, error: null, loading: false, updatedAt: 1, refresh: async () => undefined,
    }),
}));
vi.mock('../hooks/use-display-book', () => ({ useSnapshotBaseline: () => ({ snapshot: undefined }) }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: TICK }) }));
vi.mock('../lib/stock-index', async (orig) => ({
    ...(await orig<object>()),
    loadStockDetails: async () => [{ ...STOCK, category }],
}));

import type { ContractInfo } from '../lib/types/contract';
import { QuoteBoard } from './quote-board';
import { ScannerPanel } from './scanner-panel';

const mounted: ReactTestRenderer[] = [];
async function mount(element: ReactElement): Promise<ReactTestInstance> {
    let root!: ReactTestRenderer;
    await act(async () => { root = create(element); });
    mounted.push(root);
    return root.root;
}
const tags = (root: ReactTestInstance) =>
    root.findAll((n) => n.type === 'button' && n.props.title === '跳到此類股熱力圖').map((n) => n.children.join(''));

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
});
afterEach(async () => {
    for (const root of mounted.splice(0)) await act(async () => root.unmount());
    vi.unstubAllGlobals();
});

it.each([
    { code: '91', movers: ['存託憑證'], tip: '美德醫療-DR・存託憑證', board: ['存託憑證'] },
    { code: '20', movers: ['其他'], tip: '美德醫療-DR・其他', board: [] },
    { code: '00', movers: [], tip: '美德醫療-DR', board: [] },
    { code: '34', movers: [], tip: '美德醫療-DR', board: [] },
    { code: '', movers: [], tip: '美德醫療-DR', board: [] },
])('產業代碼「$code」：排行榜的標籤 $movers，報價板的標籤 $board', async ({ code, movers, tip, board }) => {
    category = code;
    const list = await mount(createElement(ScannerPanel, { onPick: () => undefined }));
    expect(tags(list)).toEqual(movers);
    expect(list.findAll((n) => n.type === 'div' && n.props.title === tip)).toHaveLength(1);

    const contract = { ...STOCK, category, security_type: 'STK', target_code: null, reference: 10, limit_up: 11, limit_down: 9 };
    const quote = await mount(createElement(QuoteBoard, { contract: contract as unknown as ContractInfo }));
    // 日內區間軌畫出來時，報價板才有放產業標籤的位置
    expect(quote.findAll((n) => n.type === 'div' && n.props.role === 'img')).toHaveLength(1);
    expect(tags(quote)).toEqual(board);
});
