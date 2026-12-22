import { describe, expect, it } from 'vitest';
import { contractLinkKey, isUsIndexKey, isUsKey, parseContractLinkKey, sameContract, usIndexLinkKey, usLinkKey } from './contract-key';

describe('contract link key', () => {
    it('keeps TW codes bare and prefixes US codes', () => {
        expect(contractLinkKey({ code: '2330', region: 'TW' })).toBe('2330');
        expect(contractLinkKey({ code: '2330' })).toBe('2330');
        expect(contractLinkKey({ code: 'aapl', region: 'US' })).toBe('US:AAPL');
        expect(usLinkKey(' nvda ')).toBe('US:NVDA');
    });
    it('round-trips', () => {
        expect(parseContractLinkKey('US:AAPL')).toEqual({ region: 'US', code: 'AAPL', securityType: 'STK' });
        expect(parseContractLinkKey('TXFR1')).toEqual({ region: 'TW', code: 'TXFR1' });
        expect(isUsKey('US:A')).toBe(true);
        expect(isUsKey('2330')).toBe(false);
    });
    it('never equates a US symbol with a TW code of the same text', () => {
        expect(sameContract({ code: 'T', region: 'US' }, { code: 'T', region: 'TW' })).toBe(false);
        expect(sameContract({ code: 'T', region: 'US' }, { code: 't', region: 'US' })).toBe(true);
    });
});

describe('US index link key', () => {
    it('adds the IND segment only for US indices', () => {
        expect(contractLinkKey({ code: 'comp', region: 'US', security_type: 'IND' })).toBe('US:IND:COMP');
        expect(contractLinkKey({ code: 'COMP', region: 'US', security_type: 'STK' })).toBe('US:COMP');
        expect(contractLinkKey({ code: 'COMP', region: 'US' })).toBe('US:COMP');
        expect(contractLinkKey({ code: 'IX0001', region: 'TW', security_type: 'IND' })).toBe('IX0001');
        expect(usIndexLinkKey(' ndx ')).toBe('US:IND:NDX');
    });
    it('parses old keys as stocks and the IND segment as an index', () => {
        expect(parseContractLinkKey('US:IND:COMP')).toEqual({ region: 'US', code: 'COMP', securityType: 'IND' });
        expect(parseContractLinkKey('US:COMP')).toEqual({ region: 'US', code: 'COMP', securityType: 'STK' });
        expect(isUsKey('US:IND:COMP')).toBe(true);
        expect(isUsIndexKey('US:IND:COMP')).toBe(true);
        expect(isUsIndexKey('US:COMP')).toBe(false);
    });
    it('never equates the COMP index with the COMP stock', () => {
        expect(sameContract({ code: 'COMP', region: 'US', security_type: 'IND' }, { code: 'COMP', region: 'US', security_type: 'STK' })).toBe(false);
        expect(sameContract({ code: 'COMP', region: 'US', security_type: 'IND' }, { code: 'comp', region: 'US', security_type: 'IND' })).toBe(true);
    });
});
