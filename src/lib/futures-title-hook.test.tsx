// useFuturesTitleTag：連續月改看 target_code 的實際月份合約（#423）

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from './types/contract';

const cache = new Map<string, ContractInfo>();
const ensureContract = vi.fn(async (_code: string, _type?: string) => undefined);
vi.mock('./contracts-cache', () => ({
    useContract: (code: string | null) => (code ? cache.get(code) : undefined),
    ensureContract: (code: string, type?: string) => ensureContract(code, type),
}));

const { useFuturesTitleTag } = await import('./futures-title');

const base = {
    security_type: 'FUT', exchange: 'TAIFEX', currency: 'TWD', limit_up: 0, limit_down: 0, reference: 0, day_trade: 'No',
    update_date: '', category: 'TXF', margin_trading_balance: 0, short_selling_balance: 0,
} as const;
const alias: ContractInfo = { ...base, code: 'TXFR1', name: '臺股期貨 近月', target_code: 'TXFZ9', delivery_month: '209912' };
const real: ContractInfo = { ...base, code: 'TXFZ9', name: '臺股期貨', target_code: null, delivery_month: '209912', last_trading_date: '2099-12-16' };

function tags(contract: ContractInfo | null) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let out: string[] | null = null;
    const Probe = () => { out = useFuturesTitleTag(contract, { month: true }); return null; };
    act(() => { create(createElement(Probe)); });
    return out;
}

afterEach(() => { cache.clear(); ensureContract.mockClear(); });

it('實際月份合約還沒進快取：查一次，先用別名本身的欄位', () => {
    expect(tags(alias)).toEqual(['209912']);
    expect(ensureContract).toHaveBeenCalledWith('TXFZ9', 'FUT');
});

it('快取有實際月份合約：用它的最後交易日', () => {
    cache.set('TXFZ9', real);
    expect(tags(alias)).toEqual(['209912', '12/16 到期']);
    expect(ensureContract).not.toHaveBeenCalled();
});

it('非期貨不查', () => {
    expect(tags({ ...alias, security_type: 'STK' })).toBeNull();
    expect(tags(null)).toBeNull();
    expect(ensureContract).not.toHaveBeenCalled();
});
