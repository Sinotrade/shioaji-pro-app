import { describe, expect, it, vi } from 'vitest';
import type { Trade } from '../lib/types/order';
// 委託表併入美股列：美股操作模組在 import 時碰 window，測試裡換成空殼
vi.mock('./bottom-dock-us', () => ({ usAccountGroupKey: () => '', UsOrderActions: () => null, usOrderPriceText: () => '', usOrderRowKey: () => '', usStatusBucket: () => 'dead', UsTag: () => null }));
vi.mock('../lib/us/us-trading-state', () => ({ usRemaining: () => '0' }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: vi.fn(), updateOrderPrice: vi.fn(), updateOrderQty: vi.fn() }));
import { twOrderRowKey } from './bottom-dock-orders';

const trade = (id: string, code: string) => ({ order: { id }, contract: { code } }) as Trade;

describe('台股委託列 key', () => {
    it('有委託序號時用序號', () => {
        expect(twOrderRowKey(trade('0D8257', '2890'), 3)).toBe('0D8257');
    });

    it('#561 兩個帳戶同一天有相同序號時各自一列', () => {
        const of = (account_id: string) => ({ ...trade('0D8257', '2890'), account: { account_type: 'S', broker_id: 'b', account_id } }) as unknown as Trade;
        expect(twOrderRowKey(of('1'), 0)).not.toBe(twOrderRowKey(of('2'), 1));
        expect(twOrderRowKey(of('1'), 0)).toBe(twOrderRowKey(of('1'), 5));
    });

    // SDK 1.8.1（!527）：沒拿到序號就被拒的單各自一列、序號都是空字串
    it('多筆空序號的被拒單各有不同的 key', () => {
        const rows = [trade('', '2884'), trade('', '2890'), trade('', '2890'), trade('0D8257', '2890')];
        const keys = rows.map(twOrderRowKey);
        expect(new Set(keys).size).toBe(rows.length);
        expect(keys).not.toContain('');
    });
});
