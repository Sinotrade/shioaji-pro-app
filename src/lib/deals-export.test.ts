import { describe, expect, it, vi } from 'vitest';
import { buildDealsCsv, contractNameKey, contractsMissingName, csvCell, csvIdCell, dealTsMs, dealsFileName, fmtDealTime, lookupContractNames, sortDeals, twDealRows, twDealsIncomplete, usDealRows, usDealsIncomplete } from './deals-export';
import type { Trade } from './types/order';
import type { AccountedUsTrade } from './types/us';

// 測試資料皆為虛構
function trade(over: { code?: string; name?: string; action?: 'Buy' | 'Sell'; lot?: string; octype?: string; deals?: Trade['status']['deals']; sec?: string } = {}): Trade {
    return {
        contract: { code: over.code ?? '2330', name: over.name ?? '台積電', security_type: over.sec ?? 'STK', exchange: 'TSE' } as Trade['contract'],
        order: { id: 'id1', seqno: 'S0001', ordno: 'X0001', action: over.action ?? 'Buy', price: 100, quantity: 2, price_type: 'LMT', order_type: 'ROD', order_lot: over.lot ?? 'Common', octype: over.octype },
        status: { id: 'id1', status: 'Filled', status_code: '00', order_quantity: 2, deal_quantity: 2, cancel_quantity: 0, modified_price: 0, msg: '', deals: over.deals ?? [] },
    };
}

describe('dealTsMs', () => {
    it('normalises seconds, ms, us and ns to ms', () => {
        const ms = 1_789_200_000_000;
        expect(dealTsMs(1_789_200_000)).toBe(ms);
        expect(dealTsMs(ms)).toBe(ms);
        expect(dealTsMs(ms * 1000)).toBe(ms);
        expect(dealTsMs(ms * 1_000_000)).toBe(ms);
        expect(dealTsMs(0)).toBeNull();
        expect(dealTsMs(undefined)).toBeNull();
    });
});

describe('twDealRows', () => {
    it('one row per deal with unit by market and lot', () => {
        const rows = twDealRows([
            { t: trade({ deals: [{ seq: 'd1', price: 100, quantity: 1, ts: 1_789_200_000 }, { seq: 'd2', price: 100.5, quantity: 1, ts: 1_789_200_010 }] }), market: 'S', account: { broker_id: '9A95', account_id: '0000001' } },
            { t: trade({ lot: 'IntradayOdd', deals: [{ seq: 'd3', price: 99, quantity: 30, ts: 1_789_200_005 }] }), market: 'S', account: null },
            { t: trade({ code: 'TXFL6', name: '臺股期貨', action: 'Sell', octype: 'DayTrade', sec: 'FUT', deals: [{ seq: 'd4', price: 23000, quantity: 2, ts: 1_789_200_001 }] }), market: 'F', account: { broker_id: 'F002000', account_id: '1234567' } },
            { t: trade({ deals: [] }), market: 'S', account: null },
        ]);
        expect(rows.map(r => [r.dealSeq, r.unit, r.market, r.account])).toEqual([
            ['d1', '張', '證券', '9A95-0000001'],
            ['d2', '張', '證券', '9A95-0000001'],
            ['d3', '股', '證券', ''],
            ['d4', '口', '期貨', 'F002000-1234567'],
        ]);
        expect(rows[3]).toMatchObject({ action: '賣', detail: 'LMT ROD 當沖', name: '臺股期貨', currency: '' });
        expect(rows[0]!.currency).toBe('TWD');
        expect(sortDeals(rows).map(r => r.dealSeq)).toEqual(['d1', 'd4', 'd3', 'd2']);
    });
});

it('leaves the book number empty while the order has none', () => {
    const deals = [{ seq: 'd1', price: 100, quantity: 1, ts: 1_789_200_000 }];
    const ordnoOf = (ordno: string) => {
        const t = trade({ deals });
        t.order.ordno = ordno;
        return twDealRows([{ t, market: 'S', account: null }])[0]!.ordno;
    };
    expect(['     ', '00000', '', 'X0001'].map(ordnoOf)).toEqual(['', '', '', 'X0001']);
});

describe('futures name fallback (#542)', () => {
    // 期貨委託回來的 contract 沒帶 name
    const fut = (code: string, deals: Trade['status']['deals'] = [{ seq: 'f1', price: 39433, quantity: 1, ts: 1_789_200_000 }]) => {
        const t = trade({ code, sec: 'FUT', action: 'Sell', deals });
        delete t.contract.name;
        return t;
    };

    it('fills an empty name from the contract cache and keeps currency empty', () => {
        const rows = twDealRows([{ t: fut('MXFA7'), market: 'F', account: null }], new Map([[contractNameKey('MXFA7', 'FUT'), '小型臺指01']]));
        expect(rows[0]).toMatchObject({ code: 'MXFA7', name: '小型臺指01', currency: '' });
        expect(buildDealsCsv(rows).split('\r\n')[1]).toContain(',MXFA7,小型臺指01,賣,');
    });

    it('prefers the name on the trade and leaves unknown codes empty', () => {
        const names = new Map([[contractNameKey('2330', 'STK'), '快取名稱'], [contractNameKey('ZZZA7', 'STK'), '型別不同不可補']]);
        const rows = twDealRows([
            { t: trade({ deals: [{ seq: 's1', price: 100, quantity: 1, ts: 1 }] }), market: 'S', account: null },
            { t: fut('ZZZA7'), market: 'F', account: null },
        ], names);
        expect(rows.map(r => r.name)).toEqual(['台積電', '']);
        expect(twDealRows([{ t: fut('MXFA7'), market: 'F', account: null }])[0]!.name).toBe('');
    });

    it('lists each nameless traded code once', () => {
        const sameCodeStock = trade({ code: 'MXFA7', deals: [{ seq: 's2', price: 1, quantity: 1, ts: 1 }] });
        delete sameCodeStock.contract.name;
        const trades = [fut('MXFA7'), fut('MXFA7'), fut('TMFA7', []), trade({ deals: [{ seq: 's1', price: 1, quantity: 1, ts: 1 }] }), sameCodeStock].map(t => ({ t }));
        expect(contractsMissingName(trades)).toEqual([{ code: 'MXFA7', securityType: 'FUT' }, { code: 'MXFA7', securityType: 'STK' }]);
    });

    it('looks up names, skips failures and does not wait past the timeout', async () => {
        vi.useFakeTimers();
        try {
            const resolve = vi.fn((code: string) => code === 'MXFA7'
                ? Promise.resolve({ name: '小型臺指01' })
                // 權證沒進快取時名稱是代碼本身（佔位），不當成名稱
                : code === '030156' ? Promise.resolve({ name: '030156' })
                : code === 'BAD' ? Promise.reject(new Error('404')) : new Promise<{ name?: string }>(() => {}));
            const pending = lookupContractNames([
                { code: 'MXFA7', securityType: 'FUT' }, { code: '030156', securityType: 'WRT' }, { code: 'BAD', securityType: 'FUT' }, { code: 'HANG', securityType: null },
            ], resolve, 3000);
            await vi.advanceTimersByTimeAsync(3000);
            expect(await pending).toEqual(new Map([[contractNameKey('MXFA7', 'FUT'), '小型臺指01']]));
            expect(resolve).toHaveBeenCalledWith('MXFA7', 'FUT');
            expect(await lookupContractNames([], resolve)).toEqual(new Map());
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('usDealRows', () => {
    it('keeps decimal strings verbatim', () => {
        const t = {
            account: { account_type: 'H', broker_id: '9A95', account_id: '0000009' },
            contract: { security_type: 'STK', exchange: 'NASDAQ', code: 'AAPL', currency: 'USD' },
            order: { id: 'u1', seqno: 'U1', ordno: 'UO1', action: 'Buy', price: '190.12', quantity: '0.5', price_type: 'LMT', time_in_force: 'DAY' },
            status: { id: 'u1', status: 'Filled', status_code: '', order_quantity: '0.5', deal_quantity: '0.5', cancel_quantity: '0', msg: '', deals: [{ seq: 'ud1', price: '190.1200', quantity: '0.5', ts: 1_789_200_000 }] },
        } as unknown as AccountedUsTrade;
        expect(usDealRows([t])[0]).toMatchObject({ market: '美股', price: '190.1200', quantity: '0.5', unit: '股', currency: 'USD', detail: 'LMT DAY', account: '9A95-0000009', note: '' });
    });

    it('marks the single aggregated deal from update_status', () => {
        const t = {
            account: { account_type: 'H', broker_id: '9A95', account_id: '0000009' },
            contract: { security_type: 'STK', exchange: 'NASDAQ', code: 'AAPL' },
            order: { id: 'u1', seqno: 'U1', ordno: 'UO1', action: 'Sell', price: '0', quantity: '10' },
            status: { id: 'u1', status: 'Filled', status_code: '', order_quantity: '10', deal_quantity: '10', cancel_quantity: '0', msg: '', deals: [{ seq: '1', price: '173.9', quantity: '10', ts: 0 }] },
        } as unknown as AccountedUsTrade;
        expect(usDealRows([t])[0]).toMatchObject({ tsMs: null, dealSeq: '', note: '彙總成交（均價）', currency: 'USD' });
    });
});

describe('incomplete deals', () => {
    it('tw: deal_quantity must match the sum of deals', () => {
        const t = trade({ deals: [{ seq: 'd1', price: 100, quantity: 1, ts: 1 }] });
        expect(twDealsIncomplete(t)).toBe(true); // deal_quantity 2
        expect(twDealsIncomplete({ ...t, status: { ...t.status, deal_quantity: 1 } })).toBe(false);
        expect(twDealsIncomplete({ ...t, status: { ...t.status, deal_quantity: 0, deals: [] } })).toBe(false);
    });

    it('us: decimal comparison', () => {
        const partial = { status: { deal_quantity: '1.5', deals: [{ seq: 'a', price: '1', quantity: '1', ts: 1 }] } } as unknown as AccountedUsTrade;
        expect(usDealsIncomplete(partial)).toBe(true);
        const full = { status: { deal_quantity: '1.5', deals: [{ seq: 'a', price: '1', quantity: '1', ts: 1 }, { seq: 'b', price: '1', quantity: '0.50', ts: 2 }] } } as unknown as AccountedUsTrade;
        expect(usDealsIncomplete(full)).toBe(false);
    });
});

describe('buildDealsCsv', () => {
    it('starts with BOM, uses CRLF and Chinese headers', () => {
        const csv = buildDealsCsv(twDealRows([{ t: trade({ name: 'A,"B"', deals: [{ seq: 'd1', price: 100, quantity: 1, ts: 1_789_200_000 }] }), market: 'S', account: null }]));
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        const lines = csv.slice(1).split('\r\n');
        expect(lines[0]).toBe('成交時間（台北）,市場,帳號,代碼,名稱,買賣,成交價,成交數量,單位,幣別,委託類別,委託書號,委託序號,成交序號,備註');
        expect(lines[1]).toBe('2026-09-12 16:00:00,證券,,2330,"A,""B""",買,100,1,張,TWD,LMT ROD,X0001,S0001,d1,');
        expect(lines[2]).toBe('');
    });

    it('guards formula-like text but keeps negative numbers', () => {
        expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
        expect(csvCell('-1.5')).toBe('-1.5');
        expect(csvCell('@a')).toBe("'@a");
        expect(csvCell('＝1+1')).toBe("'＝1+1");
        expect(csvCell('\nx')).toBe(`"'\nx"`);
    });

    it('keeps leading zeros of ids for Excel', () => {
        expect(csvIdCell('0050')).toBe('="0050"');
        expect(csvIdCell('1234567890123456')).toBe('="1234567890123456"');
        expect(csvIdCell('2330')).toBe('2330');
        expect(csvIdCell('0')).toBe('0');
        expect(csvIdCell('X0001')).toBe('X0001');
    });

    it('formats time in Taipei regardless of the machine time zone', () => {
        expect(fmtDealTime(Date.UTC(2026, 8, 25, 1, 5, 0, 600))).toBe('2026-09-25 09:05:00');
        expect(fmtDealTime(null)).toBe('');
    });
});

describe('dealsFileName', () => {
    it('stamps local date and time', () => {
        expect(dealsFileName(new Date(2026, 11, 18, 9, 5))).toBe('成交明細-20261218-0905.csv');
    });
});
