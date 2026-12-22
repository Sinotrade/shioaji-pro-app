// #263 了結信用部位的檢查：只看同一帳戶、同一檔、同一信用條件的持倉
import { describe, expect, it, vi } from 'vitest';
vi.stubGlobal('window', new EventTarget());
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
const { creditCloseCond, creditCloseLots, creditCloseProblem, CREDIT_CLOSE_TEXT } = await import('./credit-close');
type State = NonNullable<Parameters<typeof creditCloseProblem>[1]>;
const S = { account_type: 'S', broker_id: 'b', account_id: '1' };
const row = (cond: string, quantity: number, direction: 'Buy' | 'Sell', extra: object = {}) => ({ account: S, code: '2330', cond, quantity, direction, ...extra });
const order = (action: string, quantity: number, order_cond?: string, extra: object = {}) => ({ account: S, contract: { code: '2330' },
    order: { id: `${action}${quantity}${order_cond}`, action, quantity, order_cond, order_lot: 'Common', ...extra }, status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0 } });
const state = (positions: unknown[], more: { trades?: unknown[]; at?: number | null; reconcile?: boolean; issues?: unknown[] } = {}) => ({
    positions, trades: more.trades ?? [], positionIssues: more.issues ?? [],
    queries: { positions: { updatedAt: more.at === undefined ? 1 : more.at, needsReconcile: !!more.reconcile, error: null, reasons: [] } } }) as unknown as State;
const short = (lots: number, s: State, simulation: boolean | undefined = false) => creditCloseProblem({ account: S, code: '2330', cond: 'ShortSelling', lots }, s, simulation);
const margin = (lots: number, s: State, simulation: boolean | undefined = false) => creditCloseProblem({ account: S, code: '2330', cond: 'MarginTrading', lots }, s, simulation);

describe('creditCloseCond', () => {
    it.each([['Sell', 'MarginTrading', 'MarginTrading'], ['Buy', 'ShortSelling', 'ShortSelling'], ['Buy', 'MarginTrading', null], ['Sell', 'ShortSelling', null],
        ['Buy', 'SBLShort', null], ['Sell', 'Cash', null], ['Buy', undefined, null]])('%s + %s → %s', (a, c, want) => { expect(creditCloseCond(a!, c as string)).toBe(want); });
});

describe('creditCloseProblem', () => {
    it('within the holding of that credit book: allowed', () => {
        expect(short(2, state([row('ShortSelling', 2000, 'Sell')]))).toBeNull();
        expect(margin(3, state([row('MarginTrading', 3500, 'Buy')]))).toBeNull();
    });
    it('other books, accounts and products never count', () => {
        expect(short(1, state([row('Cash', 5000, 'Sell'), row('MarginTrading', 5000, 'Buy')]))).toContain('沒有 2330 的融券持倉');
        expect(margin(1, state([row('Cash', 5000, 'Buy')]))).toContain('沒有 2330 的融資持倉');
        expect(short(1, state([row('ShortSelling', 1000, 'Sell', { account: { ...S, account_id: '2' } })]))).toContain('沒有');
        expect(short(1, state([row('ShortSelling', 1000, 'Sell', { code: '2317' })]))).toContain('沒有');
    });
    it('more than held, or already taken by working orders of the same side', () => {
        expect(short(3, state([row('ShortSelling', 2999, 'Sell')]))).toContain('超過');
        const held = [row('ShortSelling', 2000, 'Sell')];
        expect(short(2, state(held, { trades: [order('Buy', 1, 'ShortSelling')] }))).toContain('在場上的同方向委託');
        expect(short(1, state(held, { trades: [order('Buy', 1, 'ShortSelling')] }))).toBeNull();
        // a cash buy does not cover; an order without its condition may
        expect(short(2, state(held, { trades: [order('Buy', 1, 'Cash')] }))).toBeNull();
        expect(short(2, state(held, { trades: [order('Buy', 1)] }))).not.toBeNull();
    });
    it('unconfirmed positions block', () => {
        const held = [row('ShortSelling', 2000, 'Sell')];
        expect(short(1, state(held, { at: null }))).toBe(CREDIT_CLOSE_TEXT.unknown);
        expect(short(1, state(held, { reconcile: true }))).toBe(CREDIT_CLOSE_TEXT.unknown);
        expect(short(1, state(held, { issues: [{ code: '2330', account: S, condition: 'ShortSelling' }] }))).toBe(CREDIT_CLOSE_TEXT.unknown);
        expect(short(1, state([{ ...held[0], reconcileReason: 'x' }]))).toBe(CREDIT_CLOSE_TEXT.unknown);
        expect(short(1, state([row('ShortSelling', 2000, 'Buy')]))).toBe(CREDIT_CLOSE_TEXT.unknown);
        expect(creditCloseLots({ account: S, code: '2330', cond: 'ShortSelling' }, state(held, { at: null }))).toBeNull();
        expect(creditCloseLots({ account: S, code: '2330', cond: 'ShortSelling' }, state(held))).toBe(2);
    });
    it('simulation keeps no credit books: blocked even when a local fill estimate shows one; unknown mode too', () => {
        expect(short(1, state([row('ShortSelling', 2000, 'Sell')]), true)).toBe(CREDIT_CLOSE_TEXT.shortSimulation);
        expect(margin(1, state([row('MarginTrading', 2000, 'Buy')]), true)).toBe(CREDIT_CLOSE_TEXT.simulation);
        expect(creditCloseProblem({ account: S, code: '2330', cond: 'ShortSelling', lots: 1 }, state([row('ShortSelling', 2000, 'Sell')]))).toBe(CREDIT_CLOSE_TEXT.mode);
    });
    it('whole lots only', () => { expect(short(0, state([row('ShortSelling', 999, 'Sell')]))).toContain('整張'); });
});
