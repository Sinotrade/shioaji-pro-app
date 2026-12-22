import { describe, expect, it } from 'vitest';
import { matchesMember, pickActiveList, pickTabOf, popoutUrlWithCode, watchMembers } from './flash-pick';

describe('獨立視窗閃電下單的換商品', () => {
    it('搜尋建議分到四類；指數不能下單、不列', () => {
        expect(pickTabOf({ security_type: 'STK' })).toBe('stock');
        expect(pickTabOf({ security_type: 'FUT' })).toBe('futures');
        expect(pickTabOf({ security_type: 'OPT' })).toBe('futures');
        expect(pickTabOf({ security_type: 'STK', region: 'US' })).toBe('us');
        expect(pickTabOf({ security_type: 'IND' })).toBeNull();
    });

    it('自選成員：美股用 US: 開頭的 key、指數略過、重複只列一次', () => {
        const list = { id: 'a', name: '自選1', contracts: [
            { security_type: 'STK' as const, exchange: 'TSE', code: '2330' },
            { security_type: 'IND' as const, exchange: 'TSE', code: '001' },
            { security_type: 'FUT' as const, exchange: 'TAIFEX', code: 'TXFR1' },
            { security_type: 'STK' as const, exchange: 'NASDAQ', code: 'AAPL', region: 'US' as const },
            { security_type: 'STK' as const, exchange: 'TSE', code: '2330' },
        ] };
        expect(watchMembers(list).map(m => m.key)).toEqual(['2330', 'TXFR1', 'US:AAPL']);
        expect(watchMembers(undefined)).toEqual([]);
    });

    it('主視窗選的清單優先，找不到就第一份', () => {
        const lists = [{ id: 'a', name: 'A', contracts: [] }, { id: 'b', name: 'B', contracts: [] }];
        expect(pickActiveList(lists, 'b')?.id).toBe('b');
        expect(pickActiveList(lists, 'gone')?.id).toBe('a');
        expect(pickActiveList([], null)).toBeUndefined();
    });

    it('自選篩選看代碼或名稱', () => {
        const m = { key: '2330', code: '2330', securityType: 'STK' as const, us: false };
        expect(matchesMember(m, '台積電', '')).toBe(true);
        expect(matchesMember(m, '台積電', '233')).toBe(true);
        expect(matchesMember(m, '台積電', '台積')).toBe(true);
        expect(matchesMember(m, '台積電', '2317')).toBe(false);
    });

    it('換商品後網址的 code 跟著換；上一檔的點價 price 拿掉，其他參數不動', () => {
        const next = new URL(popoutUrlWithCode('http://127.0.0.1:1420/?popout=flash&code=2330&win=w1&price=1430', 'US:AAPL'));
        expect(next.searchParams.get('code')).toBe('US:AAPL');
        expect(next.searchParams.get('price')).toBeNull();
        expect(next.searchParams.get('popout')).toBe('flash');
        expect(next.searchParams.get('win')).toBe('w1');
    });
});
