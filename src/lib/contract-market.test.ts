import { describe, expect, it } from 'vitest';
import { contractMarket, hasMarketLevel, isWarrant } from './contract-market';
import type { ContractBase } from './types/contract';

describe('contractMarket', () => {
    it.each(['STK', 'WRT'])('%s 走證券帳戶', (type) => {
        expect(contractMarket(type)).toBe('S');
    });

    it.each(['FUT', 'OPT'])('%s 走期貨帳戶', (type) => {
        expect(contractMarket(type)).toBe('F');
    });

    it.each(['IND', null, undefined, ''])('%s 不能下單，也不猜市場', (type) => {
        expect(contractMarket(type)).toBeNull();
    });
});

describe('isWarrant', () => {
    it('只認 WRT；對帳回來標成 STK 的權證仍由 contractMarket 歸到證券', () => {
        expect(isWarrant('WRT')).toBe(true);
        expect(isWarrant('STK')).toBe(false);
    });
});

describe('hasMarketLevel（五檔的市價檔）', () => {
    const c = (over: Partial<ContractBase> & { combo?: unknown }) => ({ region: 'TW', exchange: 'TSE', code: '2316', security_type: 'STK', target_code: null, ...over }) as ContractBase;

    it.each([
        ['上市股票 2316', c({})],
        ['上市股票 7765', c({ code: '7765' })],
        ['上櫃股票', c({ exchange: 'OTC', code: '6488' })],
        ['ETF（STK）', c({ code: '0050' })],
        ['沒有 region 的舊合約', c({ region: undefined })],
    ])('%s：有', (_name, contract) => {
        expect(hasMarketLevel(contract)).toBe(true);
    });

    it.each([
        ['權證 WRT 030392', c({ code: '030392', security_type: 'WRT' })],
        ['標成 STK 的權證代號', c({ code: '030392' })],
        ['上櫃 STK 權證代號', c({ exchange: 'OTC', code: '73000P' })],
        ['興櫃股票', c({ exchange: 'OES', code: '7777' })],
        ['期貨 TXFL6', c({ exchange: 'TAIFEX', code: 'TXFL6', security_type: 'FUT' })],
        ['選擇權', c({ exchange: 'TAIFEX', code: 'TXO23000L6', security_type: 'OPT' })],
        ['組合商品', c({ exchange: 'TAIFEX', code: 'TXFI6/J6', security_type: 'FUT', combo: { legs: [] } })],
        ['美股', c({ region: 'US', exchange: 'NASDAQ', code: 'AAPL' })],
        ['指數', c({ code: '001', security_type: 'IND' })],
        ['合約還沒載入', undefined],
    ])('%s：沒有', (_name, contract) => {
        expect(hasMarketLevel(contract)).toBe(false);
    });
});
