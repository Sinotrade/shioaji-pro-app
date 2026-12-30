import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../test/server-mode-confirmed';

const H = { account_type: 'H', person_id: 'P', broker_id: '9A95', account_id: '0000001', signed: true, username: 'u' };
const m = vi.hoisted(() => ({ refresh: vi.fn(), rows: [] as unknown[] }));
vi.mock('../account-store', () => ({ getAccountState: () => ({ accounts: [H] }) }));
vi.mock('./us-trading-state', () => ({ refreshUsAccount: m.refresh, getUsTradingState: () => ({ trades: m.rows }) }));

import { classifyOrderError } from '../order-outcome';
import { placeUsOrder } from './us-api';
import { lookUpUsSend } from './us-unknown-send';

const T0 = Date.parse('2026-12-22T15:00:00Z');
let code = 0; // a code of its own per test: sends stay open between tests

const answer = (status: number, message: string) => vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(JSON.stringify({ code: status, message }), { status, headers: { 'Content-Type': 'application/json' } })));
const send = () => placeUsOrder({ code: `T${code}`, exchange: 'NASDAQ' }, { action: 'Buy', price: '173.97', quantity: 10, price_type: 'LMT', time_in_force: 'DAY' }, H as never)
    .then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Error & Record<string, unknown>);
const listed = (id: string, order: object = {}, order_ts = T0 / 1000 + 5, account: object = H) => ({
    account, contract: { code: `T${code}` },
    order: { id, ordno: 'A1', action: 'Buy', price: '173.9700', quantity: '10', price_type: 'LMT', ...order },
    status: { id, status: 'Submitted', status_code: '00', msg: '', order_ts },
});

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); code += 1; m.rows = []; m.refresh.mockReset().mockResolvedValue(undefined); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('a 400 with a readable reason is a refusal, a 500 an unknown result', async () => {
    answer(400, '餘額不足');
    const refused = await send();
    expect(classifyOrderError(refused)).toBe('rejected');
    expect(refused.message).toContain('餘額不足');
    answer(500, 'Internal Server Error');
    expect(classifyOrderError(await send())).toBe('unknown');
});

describe('after an unknown result', () => {
    beforeEach(() => answer(500, 'Internal Server Error'));

    it('reads at once, at 22 s and at 125 s, and the result stays unknown', async () => {
        const e = await send();
        m.refresh.mockRejectedValueOnce(new Error('503'));
        const done = lookUpUsSend(e, H as never);
        await vi.advanceTimersByTimeAsync(21_000);
        expect(m.refresh).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(m.refresh).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(101_000);
        expect(m.refresh).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(m.refresh).toHaveBeenCalledTimes(3);
        await done;
        expect(classifyOrderError(e)).toBe('unknown');
    });

    it('stops once the order is listed', async () => {
        const done = lookUpUsSend(await send(), H as never);
        await vi.advanceTimersByTimeAsync(1_000);
        m.rows = [listed('n1')];
        await vi.advanceTimersByTimeAsync(200_000);
        await done;
        expect(m.refresh).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['side', { action: 'Sell' }], ['price', { price: '173.98' }], ['quantity', { quantity: '9' }],
        ['time', {}, T0 / 1000 - 60], ['account', {}, undefined, { ...H, account_id: '2' }],
    ])('an order with another %s is not it', async (_name, order, ts?: number, account?: object) => {
        m.rows = [listed('n1', order, ts, account)];
        void lookUpUsSend(await send(), H as never);
        await vi.advanceTimersByTimeAsync(130_000);
        expect(m.refresh).toHaveBeenCalledTimes(3);
    });

    it('two sends with the same content need two orders', async () => {
        const first = await send();
        await send();
        m.rows = [listed('n1')];
        void lookUpUsSend(first, H as never);
        await vi.advanceTimersByTimeAsync(23_000);
        expect(m.refresh).toHaveBeenCalledTimes(2);
        m.rows = [listed('n1'), listed('n2')];
        await vi.advanceTimersByTimeAsync(110_000);
        expect(m.refresh).toHaveBeenCalledTimes(3);
    });
});
