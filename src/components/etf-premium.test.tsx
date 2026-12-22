// @vitest-environment happy-dom
// ETF 溢價排行面板：讀取中、表格、3% 以上用警示標籤、點一列換商品、類型篩選、讀不到時的訊息
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EtfPremData } from '../lib/etf-premium';

const mocks = vi.hoisted(() => ({ load: vi.fn(), catalog: vi.fn(), snapshots: vi.fn() }));
vi.mock('../lib/etf-premium', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/etf-premium')>()),
    loadEtfPremium: mocks.load,
}));
vi.mock('../lib/stock-index', () => ({ loadStockCatalog: mocks.catalog }));
vi.mock('../lib/shioaji', () => ({ fetchSnapshots: mocks.snapshots }));

import { EtfPremiumPanel } from './etf-premium';

const DATA: EtfPremData = {
    fetchedAt: 0,
    rows: [
        { code: '00909', name: null, price: 21.4, nav: 20.7, prem: 3.43, prevNav: 20.6, time: '10:12:15' },
        { code: '0050', name: '元大台灣50', price: 72.5, nav: 72.4, prem: 0.14, prevNav: 72.1, time: '10:12:15' },
        { code: '00679B', name: '元大美債20年', price: 28.1, nav: 28.3, prem: -1.2, prevNav: 28.2, time: '10:12:00' },
    ],
};

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    localStorage.clear();
    vi.clearAllMocks();
});

async function mount(onPick = vi.fn()) {
    mocks.catalog.mockResolvedValue([
        { code: '00909', name: '國泰數位支付服務', category: '', exchange: 'TSE', kind: 'ETF' },
        { code: '0050', name: '元大台灣50', category: '', exchange: 'TSE', kind: 'ETF' },
        { code: '00679B', name: '元大美債20年', category: '', exchange: 'OTC', kind: 'ETF' },
    ]);
    mocks.snapshots.mockResolvedValue([{ code: '0050', close: 72.5, change_price: 0.5, change_rate: 0.69, total_amount: 3e9 }]);
    await act(async () => {
        renderer = create(<EtfPremiumPanel onPick={onPick} />);
    });
    await act(async () => {});
    return onPick;
}

const text = () => JSON.stringify(renderer!.toJSON());
const rows = () => renderer!.root.findAll((n) => n.type === 'tr' && n.props.tabIndex === 0);

describe('ETF 溢價排行面板', () => {
    it('依溢價排序，名稱用股票目錄；點一列或按 Enter 換商品', async () => {
        mocks.load.mockResolvedValue(DATA);
        const onPick = await mount();
        expect(rows().map((r) => r.props['data-code'])).toEqual(['00909', '0050', '00679B']);
        expect(text()).toContain('國泰數位支付服務');
        expect(text()).toContain('+3.43%');
        expect(text()).toContain('折溢價 3% 以上 1 檔、1% 以上 1 檔');
        act(() => rows()[1]!.props.onClick());
        act(() => rows()[2]!.props.onKeyDown({ key: 'Enter' }));
        expect(onPick.mock.calls).toEqual([['0050'], ['00679B']]);
        expect(mocks.snapshots).toHaveBeenCalled();
    });

    it('類型篩選存起來，下次打開照用', async () => {
        mocks.load.mockResolvedValue(DATA);
        await mount();
        const kind = renderer!.root.find((n) => n.type === 'select' && n.props['aria-label'] === 'ETF 類型');
        act(() => kind.props.onChange({ target: { value: 'bond' } }));
        expect(rows()).toHaveLength(1);
        expect(JSON.parse(localStorage.getItem('sj-pro-etfprem-v1')!)).toMatchObject({ kind: 'bond' });
    });

    it('讀不到時顯示原因，不顯示空表格', async () => {
        mocks.load.mockRejectedValue(new Error('這個環境沒有證交所資料的轉送路徑'));
        await mount();
        expect(text()).toContain('這個環境沒有證交所資料的轉送路徑');
        expect(rows()).toHaveLength(0);
    });
});
