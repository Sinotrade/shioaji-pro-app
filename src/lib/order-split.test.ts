// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./stream', () => ({ getQuote: () => undefined, onAnyTick: () => () => undefined }));

import { getAutoSplit, getSplitRecords, partsList, partsText, planText, REVERSE_NOTE, reservationTime, sendParts, setAutoSplit, splitInterrupted, splitLine, splitParts, splitStoppedText, stopSplits } from './order-split';
import type { ContractBase } from './types/contract';
import type { Trade } from './types/order';

const tpe = (d: string, t: string) => new Date(`${d}T${t}:00+08:00`).getTime();
const DAY = tpe('2026-12-22', '10:00');
const NIGHT = tpe('2026-12-22', '21:00');
const TXF = { code: 'TXFR1', target_code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I' } as ContractBase;
const TXO = { code: 'TXO27000A7', security_type: 'OPT', exchange: 'TAIFEX', underlying_kind: 'I' } as unknown as ContractBase;
const ACCOUNT = { account_type: 'F' as const, broker_id: 'F1', account_id: 'demo' };
const job = (parts: number[]) => ({ contract: TXF, account: ACCOUNT, action: 'Sell' as const, parts });
const trade = (id: string) => ({ order: { id }, status: { status: 'PendingSubmit' } }) as unknown as Trade;
const refused = (m: string) => Object.assign(new Error(m), { mutationNotStarted: true });

beforeEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('自動拆單的開關', () => {
    it('is on when nothing is stored, and keeps what the user chose', () => {
        expect(getAutoSplit()).toBe(true);
        setAutoSplit(false);
        expect([getAutoSplit(), localStorage.getItem('sj-pro-order-auto-split')]).toEqual([false, '0']);
        setAutoSplit(true);
        expect(localStorage.getItem('sj-pro-order-auto-split')).toBe('1');
    });
});

describe('怎麼拆', () => {
    const parts = (c: ContractBase, price_type: 'MKT' | 'LMT' | 'MKP', quantity: number, now: number, more = {}) =>
        splitParts(c, { price_type, quantity, entry: true, ...more }, { now });
    it('fills each part up to the limit of the session it is sent in', () => {
        expect(parts(TXF, 'MKT', 12, NIGHT)).toEqual({ parts: [5, 5, 2] });
        expect(parts(TXF, 'MKT', 12, DAY)).toEqual({ parts: [10, 2] });
        expect(parts(TXF, 'MKT', 5, NIGHT)).toEqual({ parts: [5] });
        expect(parts(TXF, 'LMT', 250, NIGHT)).toEqual({ parts: [100, 100, 50] });
        expect(parts(TXF, 'MKP', 101, DAY)).toEqual({ parts: [100, 1] });
        expect(parts(TXO, 'LMT', 201, DAY)).toEqual({ parts: [200, 1] });
        expect(parts({ ...TXF, code: '2330', security_type: 'STK' } as ContractBase, 'MKT', 700, DAY)).toEqual({ parts: [700] });
    });
    it('splits a market order before the night open (it is matched at the open)', () => {
        expect(parts(TXF, 'MKT', 6, tpe('2026-12-22', '14:55'))).toEqual({ parts: [5, 1] });
    });
    it('refuses instead of splitting: FOK, a reservation, the switch off, too many entry parts', () => {
        const problem = (r: ReturnType<typeof splitParts>) => 'problem' in r ? r.problem : '';
        expect(problem(parts(TXF, 'LMT', 101, DAY, { order_type: 'FOK' }))).toContain('FOK');
        expect(problem(parts(TXF, 'MKT', 11, tpe('2026-12-22', '06:00')))).toContain('預約單');
        expect(problem(parts(TXF, 'MKT', 101, NIGHT))).toContain('21 筆');
        expect(parts(TXF, 'MKT', 101, NIGHT, { entry: false })).toHaveProperty('parts');
        setAutoSplit(false);
        expect(problem(parts(TXF, 'MKT', 6, NIGHT))).toContain('自動拆單');
        // the user's own 「拆單送出」 of a held condition
        expect(splitParts(TXF, { price_type: 'MKT', quantity: 6, entry: false }, { now: NIGHT, auto: true })).toEqual({ parts: [5, 1] });
    });

    it('收盤後還不收單的時段用日盤的上限：不先用夜盤上限擋，由不收單的檢查說明', () => {
        const gap = Date.parse('2026-12-22T14:00:00+08:00');
        expect(splitParts(TXF, { price_type: 'MKT', order_type: 'IOC', quantity: 8, entry: false }, { now: gap, auto: false })).toEqual({ parts: [8] });
        expect(splitParts(TXF, { price_type: 'MKT', order_type: 'IOC', quantity: 8, entry: false }, { now: Date.parse('2026-12-22T15:30:00+08:00'), auto: true })).toEqual({ parts: [5, 3] });
    });
    it('knows when an order becomes a reservation', () => {
        expect([['2026-12-26', '10:00'], ['2026-12-27', '10:00'], ['2026-12-22', '05:01'], ['2026-12-22', '08:29']].map(([d, t]) => reservationTime(TXF, tpe(d!, t!))))
            .toEqual([true, true, true, true]);
        expect([['2026-12-26', '04:00'], ['2026-12-22', '08:30'], ['2026-12-22', '14:55'], ['2026-12-22', '10:00']].map(([d, t]) => reservationTime(TXF, tpe(d!, t!))))
            .toEqual([false, false, false, false]);
    });
    it('writes the parts shortly', () => {
        expect([partsList([5, 3]), partsList([5, 5, 5, 5, 5, 5, 2]), partsList([5, 5, 5, 5])]).toEqual(['5 口、3 口', '5 口 × 6 筆、2 口 × 1 筆', '5 口 × 4 筆']);
        expect(planText({ steps: [{ label: '平倉賣出', parts: [5, 3] }, { label: '開倉賣出', parts: [5, 3] }], type: '市價', note: REVERSE_NOTE }))
            .toBe('平倉賣出 5 口、3 口，再開倉賣出 5 口、3 口，共 4 筆（市價），依序送出；各筆成交價可能不同。平倉沒有全部完成就不會開倉');
        expect([partsText([5, 5, 2]), partsText([5, 5, 5, 5, 5, 2]), partsText([5, 5, 5, 5, 5])]).toEqual(['5＋5＋2', '5×5＋2', '5×5']);
    });
});

describe('數量旁的那一行', () => {
    const line = (quantity: number, now: number, price_type: 'MKT' | 'LMT' = 'MKT') => splitLine(TXF, { price_type, quantity, entry: true }, { now });
    it('says how it is split, or that it will not be sent', () => {
        expect(line(12, NIGHT)).toEqual({ text: '市價拆 3 筆：5 口、5 口、2 口，成交價可能不同', tone: 'info' });
        setAutoSplit(false);
        expect(line(12, NIGHT)).toEqual({ text: '每筆最多 5 口，不會送出', tone: 'warn' });
    });
    it('puts the time first when nothing is taken now', () => {
        expect(line(12, tpe('2026-12-22', '14:00'))).toEqual({ text: '夜盤 14:50 起可下單', tone: 'warn' });
    });
    it('is quiet for an ordinary order', () => {
        expect(line(1, NIGHT)?.tone).toBe('muted');
        expect(line(1, NIGHT, 'LMT')).toBeNull();
    });
});

describe('依序送出', () => {
    it('sends the next part only after the previous one was accepted, and leaves a record', async () => {
        const order: string[] = [];
        const out = await sendParts(job([5, 5, 2]), async (q, i) => {
            order.push(`send ${q}`);
            await Promise.resolve();
            order.push(`ok ${i}`);
            return trade(`T${i}`);
        });
        expect(order).toEqual(['send 5', 'ok 0', 'send 5', 'ok 1', 'send 2', 'ok 2']);
        expect(out).toMatchObject({ sent: 12, unsent: 0, unknown: 0 });
        expect(getSplitRecords()).toMatchObject([{ code: 'TXFA7', total: 12, sent: 12, state: 'done', orderIds: ['T0', 'T1', 'T2'] }]);
        expect(JSON.stringify(getSplitRecords())).not.toContain('price');
    });
    it('stops at a refused part: nothing is sent again', async () => {
        const send = vi.fn(async (_: number, i: number) => { if (i === 1) throw refused('保證金不足'); return trade(`T${i}`); });
        const out = await sendParts(job([5, 5, 2]), send);
        expect(send).toHaveBeenCalledTimes(2);
        expect(out).toMatchObject({ sent: 5, unknown: 0, unsent: 7, stopped: '保證金不足' });
        expect(splitStoppedText(out)).toContain('已送出 5 口、7 口沒有送出');
        expect(getSplitRecords()).toMatchObject([{ state: 'stopped', sent: 5, reason: '保證金不足' }]);
    });
    it('a part without an answer may be out: stops, and is counted apart', async () => {
        const out = await sendParts(job([5, 5, 2]), async (_, i) => { if (i === 1) throw Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true }); return trade(`T${i}`); });
        expect(out).toMatchObject({ sent: 5, unknown: 5, unsent: 2 });
        expect(splitStoppedText(out)).toContain('結果不明');
    });
    it('the first part failing is the error itself, and says the rest was not sent', async () => {
        await expect(sendParts(job([5, 1]), async () => { throw refused('風控'); })).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('6 口都沒有送出') });
        const lost = Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true });
        await expect(sendParts(job([5, 1]), async () => { throw lost; })).rejects.toMatchObject({ mutationOutcomeUnknown: true, message: expect.stringContaining('其餘 1 口沒有送出') });
    });
    it('cancelling one of its orders, or everything, stops the parts not sent yet', async () => {
        const stopAfterFirst = (stop: () => void) => sendParts(job([5, 5, 2]), async (_, i) => { if (i === 0) setTimeout(stop); await new Promise(r => setTimeout(r, 5)); return trade(`T${i}`); });
        const all = await stopAfterFirst(() => stopSplits({}, '全部刪單'));
        expect(all).toMatchObject({ sent: 5, unsent: 7, stopped: '全部刪單' });
        const other = await stopAfterFirst(() => stopSplits({ codes: ['MXFA7'] }, '其他商品'));
        expect(other).toMatchObject({ sent: 12 });
        const one = await sendParts(job([5, 5, 2]), async (_, i) => { if (i === 1) stopSplits({ orderId: 'T0' }, '已刪單'); return trade(`T${i}`); });
        expect(one).toMatchObject({ sent: 10, unsent: 2, stopped: '已刪單' });
    });
    it('checks again before each later part', async () => {
        const check = vi.fn((q: number) => q === 2 ? '可平口數不足' : null);
        const out = await sendParts(job([5, 5, 2]), async (_, i) => trade(`T${i}`), check);
        expect(check.mock.calls.map(c => c[0])).toEqual([5, 2]);
        expect(out).toMatchObject({ sent: 10, unsent: 2, stopped: '可平口數不足' });
    });
    it('a record left while sending is shown as interrupted, and one of another day is gone', async () => {
        await sendParts(job([5, 1]), async (_, i) => trade(`T${i}`));
        const [r] = getSplitRecords();
        expect(splitInterrupted({ ...r!, state: 'sending', at: Date.now() - 120_000 })).toBe(true);
        expect(splitInterrupted(r!)).toBe(false);
        expect(getSplitRecords(Date.now() + 3 * 86_400_000)).toEqual([]);
    });
});
