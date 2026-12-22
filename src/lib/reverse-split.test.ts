// @vitest-environment happy-dom
// 反手超過每筆口數上限：先平倉、確認沒有部位、再開倉。全部是假的，沒有送出委託。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { ContractBase } from './types/contract';
const m = vi.hoisted(() => ({ place: vi.fn(), held: vi.fn(), confirm: vi.fn(), risk: null as string | null }));
vi.mock('./stream', () => ({ getQuote: () => undefined }));
vi.mock('./trade', () => ({ placeQuickOrder: m.place, OrderConfirmCancelled: class extends Error { mutationNotStarted = true; } }));
vi.mock('./flash-conditional', () => ({ flashReadHeld: m.held }));
vi.mock('./order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: () => 'demo' }));
vi.mock('./risk', () => ({ checkOrderAllowed: () => m.risk }));
vi.mock('./server-info-store', () => ({ captureServerMode: () => () => true, knownServerInfo: () => null, SERVER_MODE_CHANGED_MESSAGE: '' }));
import { reversePlan, stopSplits } from './order-split';
import { reverseInParts } from './reverse-split';

const account = { account_type: 'F', broker_id: 'b', account_id: 'demo' } as Account;
const TXF = { code: 'TXFR1', target_code: 'TXFA7', security_type: 'FUT', exchange: 'TAIFEX', underlying_kind: 'I' } as ContractBase;
const done = { order: { id: 'x' }, split: { trades: [], parts: 2, total: 6, sent: 6, unknown: 0, unsent: 0 } };
const run = () => reverseInParts(TXF, { direction: 'Buy', quantity: 6 }, account, reversePlan(TXF, 6)!, { waitMs: 20, pollMs: 1 });
const sent = () => m.place.mock.calls.map(c => [c[1], c[3], (c[4] as { ocType: string }).ocType]);
const plain = (e: unknown) => (e as Error).message.replace(/[\u2060-\u2064]/g, '');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-22T21:00:00+08:00') });
    localStorage.clear();
    for (const f of [m.place, m.held, m.confirm]) f.mockReset();
    m.risk = null;
    m.confirm.mockResolvedValue(true);
    m.place.mockResolvedValue(done);
    m.held.mockResolvedValue(0);
});
afterEach(() => { vi.useRealTimers(); });

it('is one order while 2N lots fit', () => {
    expect(reversePlan(TXF, 2)).toBeNull();
    expect(reversePlan(TXF, 3)).toEqual({ close: [3], open: [3] });
    expect(reversePlan(TXF, 6)).toEqual({ close: [5, 1], open: [5, 1] });
});

it('always asks, closes, sees the position at 0, then opens', async () => {
    m.held.mockResolvedValueOnce(2);
    await run();
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ plan: { steps: [{ label: '平倉賣出', parts: [5, 1] }, { label: '開倉賣出', parts: [5, 1] }], type: '市價', note: '平倉沒有全部完成就不會開倉' }, reverse: { result: '多 6 口 → 空 6 口' } });
    // 送出時帶著確認過的那一份
    expect(m.place.mock.calls.map(c => (c[4] as { split: { parts: number[] } }).split.parts)).toEqual([[5, 1], [5, 1]]);
    expect(sent()).toEqual([['Sell', 6, 'Cover'], ['Sell', 6, 'Auto']]);
    expect(m.held).toHaveBeenCalledTimes(2);
});

it('sends nothing when not confirmed or not allowed', async () => {
    m.confirm.mockResolvedValueOnce(false);
    await expect(run()).rejects.toMatchObject({ mutationNotStarted: true });
    m.risk = '超過單筆上限';
    await expect(run()).rejects.toMatchObject({ mutationNotStarted: true });
    expect(m.place).not.toHaveBeenCalled();
});

it.each([
    ['a close part is refused', () => m.place.mockResolvedValueOnce({ ...done, split: { ...done.split, sent: 5, unsent: 1, stopped: '被退' } })],
    ['the position is not 0 in time', () => undefined],
    ['the position cannot be read', () => m.held.mockRejectedValue(new Error('x'))],
])('does not open when %s, and shows the position read back', async (_name, arrange) => {
    m.held.mockResolvedValue(1);
    arrange();
    const e = await run().catch(x => x);
    expect(sent()).toEqual([['Sell', 6, 'Cover']]);
    expect(plain(e)).toMatch(/反手沒有完成.*沒有送出開倉.*(目前多單 1 口|請到持倉核對)/);
});

it('全平 pressed while it waits: no opening order', async () => {
    m.held.mockImplementation(async () => { stopSplits({ account }, '已按全平並取消'); return 0; });
    expect(plain(await run().catch(x => x))).toContain('已按全平並取消');
    expect(sent()).toHaveLength(1);
});
