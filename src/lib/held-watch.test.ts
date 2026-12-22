// A manual close: the position is checked again right before it goes out.
import { beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';

const m = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
import { HELD_CHANGED, once, watchHeld } from './held-watch';
import { provideTradingSnapshot } from './trading-snapshot';

const S = { account_type: 'S', broker_id: 'BR', account_id: 'DEMO' } as Account;
const row = (over: object = {}) => ({ account: S, code: '2330', direction: 'Buy', quantity: 2000, ...over });
const order = (id: string, over: object = {}, status: object = {}) => ({ account: S, contract: { code: '2330' },
    order: { id, action: 'Sell', quantity: 2, ...over }, status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0, order_ts: Date.now() / 1000, ...status } });
beforeEach(() => { provideTradingSnapshot(() => m.state); m.state = { positions: [row()], positionIssues: [], trades: [order('resting')] }; });
const watch = () => watchHeld(S, ['2330'], 'Sell');

it('nothing changed, or only something else did: it goes out', () => {
    const check = watch();
    m.state = { ...m.state, positions: [row(), row({ code: '2317' }), row({ account: { ...S, account_id: 'OTHER' } })],
        positionIssues: [{ account: S, code: '2330', reason: 'cost-estimate', reportKey: 'c' }, { account: S, code: '2317', reason: 'metadata-missing', reportKey: 'x' }],
        trades: [order('resting'), order('buy', { action: 'Buy' }), order('gone', {}, { status: 'Cancelled', cancel_quantity: 2 }),
            order('read late', {}, { order_ts: Date.now() / 1000 - 600 })] };
    expect(check).not.toThrow();
});
it.each([
    ['the stop filled', { positions: [] }],
    ['it filled in part', { positions: [row({ quantity: 1000 })] }],
    ['more was bought', { positions: [row({ quantity: 3000 })] }],
    ['a deal cannot be placed yet', { positionIssues: [{ account: S, code: '2330', reason: 'metadata-missing', reportKey: 'd1' }] }],
    ['the stop is out, not filled yet', { trades: [order('resting'), order('stop')] }],
    ['the stop filled, the position does not show it yet', { trades: [order('resting'), order('stop', {}, { status: 'Filled', deal_quantity: 2 })] }],
])('%s: nothing goes out', (_, change) => {
    const check = watch();
    m.state = { ...m.state, ...change };
    expect(check).toThrow(HELD_CHANGED);
    try { check(); } catch (e) { expect(e).toMatchObject({ mutationNotStarted: true }); }
});
it('only before the first leg: the second one follows its own first one', () => {
    const check = once(watch());
    check();
    m.state = { ...m.state, positions: [row({ quantity: 500 })] };
    expect(check).not.toThrow();
    const late = once(watch());
    m.state = { ...m.state, positions: [] };
    expect(late).toThrow(HELD_CHANGED);
    expect(late).toThrow(HELD_CHANGED); // a refused first leg stays refused
});
