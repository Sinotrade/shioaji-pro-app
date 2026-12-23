import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { cancelErrorNotice, cancellationOutcome, cancellationSummary, observeTradeMutation, onTradeMutation } from './trade-mutations';
import type { Trade } from './types/order';
const trade = (status: string) => ({ order: { id: 'fixture' }, status: { status } }) as Trade;
beforeEach(() => {
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, callback: (lock: object) => unknown) => callback({}) } });
});
afterEach(() => vi.unstubAllGlobals());
describe('manual mutation acknowledgement', () => {
    it('does not call HTTP 200 or a filled order a confirmed cancellation', () => {
        expect(cancellationOutcome(trade('Cancelled'))).toBe('confirmed');
        for (const status of ['Submitted', 'PartFilled', 'PendingSubmit']) expect(cancellationOutcome(trade(status))).toBe('pending');
        expect(cancellationOutcome(trade('Filled'))).toBe('filled');
        for (const status of ['Failed', 'Inactive']) expect(cancellationOutcome(trade(status))).toBe('unknown');
        expect(cancellationSummary([{status:'fulfilled', value:trade('Submitted')}, {status:'rejected', reason: new Error('timeout')}])).toMatchObject({kind:'err'});
    });
    it('observes begin before request, preserves success despite a throwing display listener', async () => {
        const calls: string[] = [];
        const off = onTradeMutation(e => { calls.push(e.phase); throw new Error('display'); });
        const result = trade('Cancelled');
        const request = vi.fn(async () => { expect(calls).toEqual(['begin']); return result; });
        try { await expect(observeTradeMutation('fixture', request)).resolves.toBe(result); expect(calls).toEqual(['begin', 'settled']); expect(request).toHaveBeenCalledOnce(); }
        finally { off(); }
    });
    it('preserves unknown failure without retry or mutationNotStarted fabrication', async () => {
        const failure = new Error('timeout'); const request = vi.fn().mockRejectedValue(failure);
        const events: unknown[] = []; const off = onTradeMutation(e => events.push(e));
        try {
            await expect(observeTradeMutation('fixture', request)).rejects.toBe(failure);
            expect(request).toHaveBeenCalledOnce(); expect(failure).not.toHaveProperty('mutationNotStarted');
            expect(events).toHaveLength(2); expect(events[1]).not.toHaveProperty('trade');
        } finally { off(); }
    });
});
it('refuses a duplicate pending mutation rather than queueing or sending it', async () => {
    let resolve!: (trade: Trade) => void;
    const first = observeTradeMutation('duplicate', () => new Promise<Trade>(r => { resolve = r; }));
    const second = vi.fn(async () => trade('Cancelled'));
    await expect(observeTradeMutation('duplicate', second)).rejects.toThrow('已有');
    expect(second).not.toHaveBeenCalled();
    resolve(trade('Cancelled')); await first;
});

it('refuses dispatch without Web Locks rather than guessing when a remote request finished', async () => {
    vi.stubGlobal('navigator', {});
    const request = vi.fn(async () => trade('Cancelled'));
    await expect(observeTradeMutation('unsupported', request)).rejects.toThrow('Web Locks');
    expect(request).not.toHaveBeenCalled();
});
it('a lost remote settled event cannot retain a gate after the window releases its Web Lock', async () => {
    vi.resetModules();
    let receive!: (event: { data: unknown }) => void;
    vi.stubGlobal('BroadcastChannel', class {
        addEventListener(_type: string, listener: typeof receive) { receive = listener; }
        postMessage() {}
        close() {}
    });
    let held = true;
    vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: unknown, callback: (lock: object | null) => unknown) => callback(held ? null : {}) } });
    const { getApiBase } = await import('./runtime');
    const mutations = await import('./trade-mutations');
    const request = vi.fn(async () => trade('Cancelled'));
    receive({ data: { token: 'closed-window', base: getApiBase(), tradeId: 'remote', phase: 'begin' } });
    await expect(mutations.observeTradeMutation('remote', request)).rejects.toThrow('已有');
    expect(request).not.toHaveBeenCalled();
    // Closing the owner releases the browser lock, without a settled broadcast.
    held = false;
    expect(request).not.toHaveBeenCalled(); // no automatic retry
    await expect(mutations.observeTradeMutation('remote', request)).resolves.toEqual(trade('Cancelled'));
    expect(request).toHaveBeenCalledOnce();
});

it('summarises confirmed, sent-but-unconfirmed, not-sent and unknown cancellations separately', async () => {
    const { cancellationSummary: summary } = await import('./trade-mutations');
    const unconfirmed = Object.assign(new Error('刪單已送出但未確認取消'), { code: 'CANCEL_UNCONFIRMED', mutationOutcomeUnknown: true });
    const notSent = Object.assign(new Error('委託或帳戶歸屬不明'), { mutationNotStarted: true });
    expect(summary([{ status: 'fulfilled', value: trade('Cancelled') }, { status: 'fulfilled', value: trade('Cancelled') }]))
        .toEqual({ kind: 'ok', body: '已確認取消 2 筆。' });
    const mixed = summary([{ status: 'fulfilled', value: trade('Cancelled') }, { status: 'rejected', reason: unconfirmed },
        { status: 'rejected', reason: notSent }, { status: 'rejected', reason: new Error('timeout') }]);
    expect(mixed.kind).toBe('err');
    expect(mixed.body).toBe('已確認取消 1 筆；已送出未確認 1 筆；未送出 1 筆（委託或帳戶歸屬不明）；失敗或結果未知 1 筆（timeout）。未確認項目請手動更新委託核對，勿自動重送。');
    expect(summary([{ status: 'rejected', reason: notSent }]).kind).toBe('err');
    expect(summary([{ status: 'fulfilled', value: trade('Filled') }])).toEqual({ kind: 'info', body: '已確認取消 0 筆；已全部成交、無可取消 1 筆。' });
});
it('masks identity numbers in failure reasons and marks mixed reasons as an example (#244)', async () => {
    const { cancellationSummary: summary, maskIdentifiers } = await import('./trade-mutations');
    expect(maskIdentifiers('400 CA not activated for: A123456789')).toBe('400 CA not activated for: ***');
    expect(maskIdentifiers('帳號 9A95-1234567 拒絕')).toBe('帳號 9A95-*** 拒絕');
    expect(maskIdentifiers('委託 38tQF4 序號 018838')).toBe('委託 38tQF4 序號 018838');
    const rejected = (reason: unknown): PromiseSettledResult<Trade> => ({ status: 'rejected', reason });
    expect(summary([rejected(new Error('400 CA not activated for: A123456789')), rejected('400 CA not activated for: B223456789')]).body)
        .toContain('失敗或結果未知 2 筆（400 CA not activated for: ***）');
    expect(summary([rejected(new Error('400 CA not activated for: A123456789')), rejected(new Error('timeout'))]).body)
        .toContain('失敗或結果未知 2 筆（其中一筆：400 CA not activated for: ***）');
    expect(summary([rejected(new Error('timeout')), { status: 'fulfilled', value: trade('Failed') }]).body)
        .toContain('失敗或結果未知 2 筆（其中一筆：timeout）');
});
it('flags only read-back confirmed results as confirmed', async () => {
    vi.resetModules();
    vi.stubGlobal('BroadcastChannel', undefined);
    const m = await import('./trade-mutations');
    const events: { phase: string; confirmed?: boolean }[] = [];
    const off = m.onTradeMutation(e => events.push(e));
    try {
        await m.observeTradeMutation('plain', async () => trade('Cancelled'));
        await m.observeTradeMutation('verified', async () => m.markConfirmedCancellation(trade('Cancelled')));
        expect(events.filter(e => e.phase === 'settled').map(e => e.confirmed)).toEqual([undefined, true]);
    } finally { off(); }
});

it('counts a zero-remaining Submitted read-back as confirmed and shows the broker status in Chinese', async () => {
    const { cancellationSummary: summary, cancellationOutcome: outcome } = await import('./trade-mutations');
    const row = { order: { id: 'fixture', quantity: 2 }, status: { status: 'Submitted', cancel_quantity: 2, deal_quantity: 0 } } as unknown as Trade;
    expect(outcome(row)).toBe('confirmed');
    expect(summary([{ status: 'fulfilled', value: row }])).toEqual({ kind: 'ok', body: '已確認取消 1 筆（1 筆券商狀態仍為已委託，取消量已涵蓋全部）。' });
    const partial = { order: { id: 'fixture', quantity: 2 }, status: { status: 'Submitted', cancel_quantity: 1, deal_quantity: 0 } } as unknown as Trade;
    expect(outcome(partial)).toBe('pending');
});

it('a refused cancel reads 刪單被拒 with the reason, alone and in a batch', () => {
    const reason = Object.assign(new Error('該筆委託已無剩餘量，請檢查是否已成交'), { orderRefused: true });
    expect(cancelErrorNotice(reason)).toEqual({ kind: 'err', title: '刪單被拒', body: `${reason.message}；請看委託列` });
    expect(cancellationSummary([{ status: 'rejected', reason }])).toMatchObject({ kind: 'err', body: expect.stringContaining('刪單被拒 1 筆（該筆委託已無剩餘量，請檢查是否已成交）') });
});
it('a delete after a partial fill is a confirmed cancellation, though it is listed as Filled', async () => {
    const m = await import('./trade-mutations');
    const row = (status: string, deal_quantity: number, cancel_quantity: number) =>
        ({ order: { id: 'part', quantity: 3 }, status: { status, deal_quantity, cancel_quantity } }) as Trade;
    const summary = (t: Trade) => m.cancellationSummary([{ status: 'fulfilled', value: t }]);
    expect(summary(m.markConfirmedCancellation(row('Filled', 1, 2), row('PartFilled', 1, 0))))
        .toEqual({ kind: 'ok', body: '已確認取消 1 筆（1 筆部分成交，其餘已取消）。' });
    // reduced by one earlier, then the rest filled before this cancel: nothing was cancelled now
    expect(summary(m.markConfirmedCancellation(row('Filled', 2, 1), row('Submitted', 0, 1))).body).toContain('無可取消 1 筆');
    // the exchange returned the rest of a market order: not 全部成交
    expect(summary(row('Filled', 1, 0))).toEqual({ kind: 'info', body: '已確認取消 0 筆；部分成交後已結束、無可取消 1 筆。' });
    expect(summary(m.markConfirmedCancellation(row('Filled', 3, 0), row('Submitted', 0, 0))).body).toContain('無可取消 1 筆');
});
