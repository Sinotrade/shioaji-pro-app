import { describe, expect, it } from 'vitest';
import { memberType, orWarrant } from './watchlist-member-type';
import { sameMember, sameStored, stillListed } from './watchlist-confirm';

const c = (security_type: string | null, region?: string) => ({ code: '043693', security_type, region, exchange: 'TSE' }) as never;

describe('自選成員的類型比對', () => {
    it.each([
        ['STK', 'WRT', 'TW', true], ['STK', 'WRT', undefined, true], ['STK', 'WRT', 'US', false],
        ['IND', 'STK', 'TW', false], ['IND', 'WRT', 'TW', false], ['FUT', 'OPT', 'TW', false], ['FUT', 'WRT', 'TW', false],
        [null, 'WRT', 'TW', true],
    ])('%s 與 %s（%s）→ %s', (a, b, region, same) => {
        expect(sameMember(c(a, region), c(b, region))).toBe(same);
        expect(sameStored([c(a, region)], [c(b, region)])).toBe(same);
        if (a) expect(memberType(c(a, region)) === memberType(c(b, region))).toBe(same);
    });
    it('移除後同代碼的權證還在就是沒移除，指數不算', () => {
        expect(stillListed([c('STK')], c('WRT'))).toBe(true);
        expect(stillListed([c('IND')], c('WRT'))).toBe(false);
    });
});

it('只有股票查到 404、代碼是權證時才改查權證', async () => {
    const run = async (code: string, type: 'STK' | 'WRT' | 'IND', status?: number) => {
        const asked: unknown[] = [];
        await orWarrant(code, type, async (t) => { asked.push(t); throw Object.assign(new Error(), { status }); }).catch(() => undefined);
        return asked;
    };
    expect(await run('043693', 'STK', 404)).toEqual(['STK', 'WRT']);
    expect(await run('2330', 'STK', 404)).toEqual(['STK']);
    expect(await run('043693', 'STK', 403)).toEqual(['STK']);
    expect(await run('043693', 'STK')).toEqual(['STK']);
    expect(await run('043693', 'WRT', 404)).toEqual(['WRT']);
    expect(await run('043693', 'IND', 404)).toEqual(['IND']);
});
