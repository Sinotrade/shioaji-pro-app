// #405：已實現損益 CSV（測試資料皆為虛構）
import { describe, expect, it, vi } from 'vitest';
import { buildRealizedCsv, lookupRealizedNames, realizedFileName, realizedNameKey, type RealizedExportSource } from './realized-export';
import type { Account } from './types/portfolio';

const S: Account = { account_type: 'S', broker_id: 'BR', account_id: '0000001', signed: true, person_id: '', username: '' };
const F: Account = { account_type: 'F', broker_id: 'BR', account_id: '0000002', signed: true, person_id: '', username: '' };
const stock = (over: object = {}): RealizedExportSource => ({ account: S, market: 'S',
    row: { id: 1, code: '0050', quantity: 1500, pnl: -320, date: '20261217', dseq: '00123', price: 61.35, pr_ratio: 0.1, cond: 'MarginTrading', seqno: 'S1', ...over } });
const future = (over: object = {}): RealizedExportSource => ({ account: F, market: 'F',
    row: { id: 2, code: 'TXFL6', quantity: -1, pnl: 2000, date: '20261218', direction: 'Buy', entry_price: 23000, cover_price: 23010, fee: 40.1, tax: 46, ...over } });
const lines = (rows: RealizedExportSource[], names?: Map<string, string>) => buildRealizedCsv(rows, names).slice(1).split('\r\n');
/** 欄名 → 值（測試資料沒有逗號） */
const record = (row: RealizedExportSource) => {
    const [head, body] = lines([row]);
    const cells = body!.split(',');
    return Object.fromEntries(head!.split(',').map((h, i) => [h, cells[i]]));
};

describe('buildRealizedCsv', () => {
    it('和匯出成交同一種格式：BOM、CRLF、中文欄名、開頭 0 的代碼與書號保留', () => {
        const csv = buildRealizedCsv([future(), stock()], new Map([[realizedNameKey('S', '0050'), '元大台灣50']]));
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        expect(csv.slice(1).split('\r\n')).toEqual([
            '日期,市場,帳號,代碼,名稱,多空,條件,數量,單位,進場價,成交價,損益,手續費,期交稅,淨損益,委託書號,備註',
            '2026-12-17,證券,BR-0000001,="0050",元大台灣50,,融資,1500,股,,61.35,-320,,,-320,="00123",損益已含手續費與交易稅',
            '2026-12-18,期貨,BR-0000002,TXFL6,,多,,1,口,23000,23010,2000,40.1,46,1913.9,,',
            '',
        ]);
    });

    it.each([
        ['手續費', { fee: undefined }, '', '46'],
        ['期交稅', { tax: null }, '40.1', ''],
        ['兩者', { fee: '', tax: 'x' }, '', ''],
    ])('期貨缺%s：該欄與淨損益留空，不當成 0', (_name, over, fee, tax) => {
        expect(record(future(over))).toMatchObject({ 損益: '2000', 手續費: fee, 期交稅: tax, 淨損益: '', 備註: '缺手續費或期交稅，淨損益未計算' });
    });

    it('手續費與稅確定是 0 時寫 0，淨損益照算', () => {
        expect(record(future({ fee: 0, tax: 0 }))).toMatchObject({ 手續費: '0', 期交稅: '0', 淨損益: '2000', 備註: '' });
    });

    it('缺損益時損益與淨損益都留空', () => {
        expect(record(future({ pnl: undefined }))).toMatchObject({ 損益: '', 淨損益: '' });
        expect(record(stock({ pnl: null }))).toMatchObject({ 損益: '', 淨損益: '' });
    });

    it('像公式的文字前置單引號', () => {
        expect(lines([stock({ code: '=1+1' })])[1]).toContain(",'=1+1,");
    });
});

describe('lookupRealizedNames', () => {
    it('同代碼只查一次；查不到、失敗或只回代碼時不放', async () => {
        const resolve = vi.fn(async (code: string) => {
            if (code === 'BAD') throw new Error('x');
            return code === '0050' ? '元大台灣50' : code;
        });
        const names = await lookupRealizedNames([stock(), stock(), future(), stock({ code: 'BAD' })], resolve);
        expect(resolve).toHaveBeenCalledTimes(3);
        expect([...names]).toEqual([['S:0050', '元大台灣50']]);
    });

    it('逾時就用已查到的名稱，不卡住匯出', async () => {
        const names = await lookupRealizedNames([stock(), future()], code => code === '0050' ? Promise.resolve('元大台灣50') : new Promise(() => {}), 5);
        expect([...names.keys()]).toEqual(['S:0050']);
    });
});

it('檔名帶匯出時間', () => {
    expect(realizedFileName(new Date(2026, 11, 22, 9, 5))).toBe('已實現損益-20261222-0905.csv');
});
