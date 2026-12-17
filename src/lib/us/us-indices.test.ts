// 美股指數（SDK 1.8.1）：清單、搜尋（代碼、英文名稱、中文別名）、商品資訊與合約
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ list: vi.fn(), info: vi.fn() }));
vi.mock('./us-api', () => ({ fetchUsIndexList: m.list, fetchUsIndexInfo: m.info }));

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
};

import * as idx from './us-indices';
import { contractLinkKey } from '../contract-key';

const rec = (code: string) => ({ security_type: 'IND', region: 'US', exchange: 'NASDAQ', code, target_code: null });
// 1.8.1 sidecar 的 /info 實際回應（dataset US/IND）
const compInfo = { dataset: 'US/IND', security_type: 'IND', region: 'US', exchange: 'NASDAQ', code: 'COMP', target_code: null, name: 'NASDAQ Composite', reference: 24063.3819, open_time: '09:30', close_time: '16:00', update_date: '2026-12-10' };

beforeEach(() => {
    store.clear();
    m.list.mockReset();
    m.info.mockReset();
    idx.resetUsIndicesForTest();
});

describe('US index list', () => {
    it('loads the IND list; an old sidecar (empty or failed) is unsupported', async () => {
        m.list.mockResolvedValueOnce({ contracts: [rec('COMP'), rec('NDX'), rec('SOX')] });
        await idx.ensureUsIndices();
        expect(idx.usIndexCatalogStatus()).toBe('ready');
        expect(idx.getUsIndexRecord('comp')?.code).toBe('COMP');
        idx.resetUsIndicesForTest();
        m.list.mockRejectedValueOnce(new Error('400'));
        await idx.ensureUsIndices();
        expect(idx.usIndexCatalogStatus()).toBe('unsupported');
        expect(idx.searchUsIndices('COMP')).toEqual([]);
    });

    it('drops rows that are not US indices', async () => {
        m.list.mockResolvedValueOnce({ contracts: [rec('COMP'), { ...rec('AAPL'), security_type: 'STK' }] });
        await idx.ensureUsIndices();
        expect(idx.getUsIndexRecord('AAPL')).toBeUndefined();
    });

    it('finds indices by code, Chinese alias and cached English name', async () => {
        m.list.mockResolvedValueOnce({ contracts: ['COMP', 'NDX', 'NDXE', 'SOX', 'NBI'].map(rec) });
        await idx.ensureUsIndices();
        expect(idx.searchUsIndices('comp').map(r => r.code)).toEqual(['COMP']);
        expect(idx.searchUsIndices('NDX').map(r => r.code)).toEqual(['NDX', 'NDXE']);
        expect(idx.searchUsIndices('費半').map(r => r.code)).toEqual(['SOX']);
        expect(idx.searchUsIndices('那斯達克').map(r => r.code)[0]).toBe('COMP');
        m.info.mockResolvedValueOnce({ ...compInfo, code: 'NBI', name: 'NASDAQ Biotechnology' });
        await idx.loadUsIndexInfo('NBI');
        expect(idx.searchUsIndices('biotech').map(r => r.code)).toEqual(['NBI']);
        expect(idx.searchUsIndices('2330')).toEqual([]);
    });

    it('keeps Taiwan generic and numeric searches free of US indices', async () => {
        m.list.mockResolvedValueOnce({ contracts: ['COMP', 'NDX', 'SOX', 'NBI', 'BKX'].map(rec) });
        await idx.ensureUsIndices();
        for (const q of ['00', '100', '0050', '半導體', '銀行', '生技']) expect(idx.searchUsIndices(q)).toEqual([]);
        expect(idx.searchUsIndices('那斯達克100').map(r => r.code)).toEqual(['NDX']);
        expect(idx.searchUsIndices('費城半').map(r => r.code)).toEqual(['SOX']);
    });
});

describe('US index contract', () => {
    it('resolves an IND contract with the US:IND link key, name and previous close', async () => {
        m.list.mockResolvedValueOnce({ contracts: [rec('COMP')] });
        m.info.mockResolvedValueOnce(compInfo);
        const c = await idx.resolveUsIndexContract('comp');
        expect(m.info).toHaveBeenCalledWith('COMP');
        expect(c).toMatchObject({ region: 'US', security_type: 'IND', exchange: 'NASDAQ', code: 'COMP', name: 'NASDAQ Composite', reference: 24063.3819, currency: 'USD' });
        expect(contractLinkKey(c)).toBe('US:IND:COMP');
        // 今天查過：同步讀快取、不再發請求
        await idx.loadUsIndexInfo('COMP');
        expect(m.info).toHaveBeenCalledTimes(1);
    });

    it('rejects an info response that is not an index (never turns into the COMP stock)', async () => {
        m.list.mockResolvedValueOnce({ contracts: [] });
        m.info.mockResolvedValueOnce({ ...compInfo, dataset: 'US/STK', security_type: 'STK', exchange: 'NYSE' });
        await expect(idx.resolveUsIndexContract('COMP')).rejects.toThrow('不是美股指數');
    });
});
