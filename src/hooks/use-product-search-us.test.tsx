// 商品搜尋什麼時候才去載入美股清單（約 1.3 萬檔）：像代碼、或命中美股名稱；台股輸入不載入
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
    ensure: vi.fn(),
    search: vi.fn(),
}));
vi.mock('../lib/us/us-contracts', () => ({
    ensureUsContracts: mocks.ensure,
    subscribeUsContracts: () => () => undefined,
    usCatalogStatus: () => 'idle',
}));
vi.mock('../lib/product-search', () => ({ searchProducts: mocks.search }));

import { useProductSearch } from './use-product-search';
import { setUsNamesForTest, setUsNamesSourceForTest } from '../lib/us/us-names';
import type { UsNameRecord } from '../lib/company-data/types';
import usCompanies from '../lib/company-data/__fixtures__/us-companies.json';

// shioaji-data 中文名：真實資料子集，已載入（不打網路）
beforeEach(() => setUsNamesForTest(usCompanies as UsNameRecord[]));

let r: ReactTestRenderer | null = null;
afterEach(() => { act(() => r?.unmount()); r = null; vi.clearAllMocks(); });

function Probe({ query }: { query: string }) {
    useProductSearch(query, { limit: 8 });
    return null;
}
function typed(query: string) {
    mocks.ensure.mockResolvedValue(undefined);
    mocks.search.mockResolvedValue([]);
    act(() => { r = create(createElement(Probe, { query })); });
}

describe('when useProductSearch loads the US catalog', () => {
    // 前兩個像代碼；其餘不像代碼（中文、含空白、含 &、超過 10 字），只靠名稱表命中才會載入
    it.each(['AAPL', 'apple', '蘋果', 'Coca Cola', 'johnson & johnson', 'berkshire hathaway', 'microsoft corp'])('loads it for %s', (query) => {
        typed(query);
        expect(mocks.ensure).toHaveBeenCalledTimes(1);
    });

    // 台股常見輸入、泛用詞（含台股也有的兩字詞：電子、國際、美國、第一、聯合）、沒有名稱的中文都不該去載入 1.3 萬檔清單
    it.each(['2330', '鴻海', '台積電期', '科技', '半導體', '電子股', '銀行', '金融', '電子', '國際', '美國', '第一', '聯合', '台積', ''])('does not load it for %j', (query) => {
        typed(query);
        expect(mocks.ensure).not.toHaveBeenCalled();
    });

    it('loads it once the Chinese names arrive for a query typed before they were read', async () => {
        const pending: ((value: unknown) => void)[] = [];
        const getDataset = vi.fn(() => new Promise(r => { pending.push(r); }));
        setUsNamesSourceForTest({ getDataset } as never);
        typed('美鋁');
        expect(getDataset).toHaveBeenCalledTimes(2);
        expect(mocks.ensure).not.toHaveBeenCalled();
        await act(async () => {
            pending[0]!({ data: usCompanies, meta: { sha256: 'a'.repeat(64) } });
            pending[1]!({ data: [], meta: { sha256: 'b'.repeat(64) } });
            await new Promise(r => setTimeout(r, 0));
        });
        expect(mocks.ensure).toHaveBeenCalledTimes(1);
    });

    it('does not read shioaji-data for Taiwan digit codes', () => {
        const getDataset = vi.fn(() => new Promise(() => undefined));
        setUsNamesSourceForTest({ getDataset } as never);
        typed('2330');
        expect(getDataset).not.toHaveBeenCalled();
    });

    it('reads shioaji-data for English input too, so its English brand names (facebook → META) work from a fresh start', async () => {
        const pending: ((value: unknown) => void)[] = [];
        const getDataset = vi.fn(() => new Promise(r => { pending.push(r); }));
        setUsNamesSourceForTest({ getDataset } as never);
        typed('facebook inc');
        expect(getDataset).toHaveBeenCalledTimes(2);
        expect(mocks.ensure).not.toHaveBeenCalled();
        await act(async () => {
            pending[0]!({ data: usCompanies, meta: { sha256: 'a'.repeat(64) } });
            pending[1]!({ data: [], meta: { sha256: 'b'.repeat(64) } });
            await new Promise(r => setTimeout(r, 0));
        });
        expect(mocks.ensure).toHaveBeenCalledTimes(1);
    });

    it('loads it once when the query changes from one name to another', () => {
        typed('Coca Cola');
        act(() => r!.update(createElement(Probe, { query: 'Coca Cola Co' })));
        expect(mocks.ensure).toHaveBeenCalledTimes(1);
    });
});
