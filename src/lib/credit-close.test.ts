// #263 了結信用部位的檢查：只看同一帳戶、同一檔、同一信用條件的持倉
import { describe, expect, it, vi } from 'vitest';
vi.stubGlobal('window', new EventTarget());
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
const { creditCloseCond, creditCloseLots, creditCloseProblem, CREDIT_CLOSE_TEXT } = await import('./credit-close');
type State = NonNullable<Parameters<typeof creditCloseProblem>[1]>;
const S = { account_type: 'S', broker_id: 'b', account_id: '1' };
const row = (cond: string, quantity: number, direction: 'Buy' | 'Sell', extra: object = {}) => ({ account: S, code: '2330', cond, quantity, yd_quantity: quantity, direction, ...extra });
const order = (action: string, quantity: number, order_cond?: string, extra: object = {}) => ({ account: S, contract: { code: '2330' },
    order: { id: `${action}${quantity}${order_cond}`, action, quantity, order_cond, order_lot: 'Common', ...extra }, status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0 } });
const state = (positions: unknown[], more: { trades?: unknown[]; at?: number | null; reconcile?: boolean; issues?: unknown[] } = {}) => ({
    positions, trades: more.trades ?? [], positionIssues: more.issues ?? [],
    queries: { positions: { updatedAt: more.at === undefined ? 1 : more.at, needsReconcile: !!more.reconcile, error: null, reasons: [] },
        orders: { updatedAt: 1, needsReconcile: false, error: null, reasons: [] } } }) as unknown as State;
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
        expect(short(2, state(held, { trades: [order('Buy', 1, 'ShortSelling')] }))).toContain('同方向委託');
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
    it('only yesterday’s part counts: by 昨餘, and less what was opened today when 昨餘 stays at its opening value', () => {
        const now = Date.now() / 1000;
        const opened = (order_ts: number) => { const t = order('Sell', 1, 'ShortSelling'); return { ...t, status: { status: 'Filled', deal_quantity: 1, cancel_quantity: 0, order_ts } }; };
        const s = (yd: number, trades: unknown[] = []) => state([row('ShortSelling', 2000, 'Sell', { yd_quantity: yd })], { trades });
        expect(short(2, s(1000))).toContain('融資買進沖銷'); expect(short(1, s(1000))).toBeNull();
        expect(short(2, s(2000, [opened(now)]))).toContain('融資買進沖銷'); expect(short(1, s(2000, [opened(now)]))).toBeNull();
        expect(short(2, s(2000, [opened(now - 3 * 86400)]))).toBeNull();
        expect(margin(1, state([row('MarginTrading', 1000, 'Buy', { yd_quantity: 0 })]))).toContain('融券賣出沖銷');
        expect(short(1, s(NaN))).toBe(CREDIT_CLOSE_TEXT.unknown);
    });
    it('昨餘 can be negative: its size counts', () => {
        expect(short(2, state([row('ShortSelling', 2000, 'Sell', { yd_quantity: -2000 })]))).toBeNull();
        expect(short(2, state([row('ShortSelling', 2000, 'Sell', { yd_quantity: -1000 })]))).toContain('融資買進沖銷');
    });
    it('closed part today, and new lots the same day', () => {
        const fill = (action: string, lots: number) => ({ ...order(action, lots, 'ShortSelling'), status: { status: 'Filled', deal_quantity: lots, cancel_quantity: 0, order_ts: Date.now() / 1000 } });
        const s = (quantity: number, yd: number, ...trades: unknown[]) => state([row('ShortSelling', quantity, 'Sell', { yd_quantity: yd })], { trades });
        const lots = (st: State) => creditCloseLots({ account: S, code: '2330', cond: 'ShortSelling' }, st);
        // 3 left from yesterday, 1 closed today
        expect(lots(s(2000, 3000, fill('Buy', 1)))).toBe(2);
        expect(lots(s(2000, 2000, fill('Buy', 1)))).toBe(1);
        expect(short(2, s(2000, 2000, fill('Buy', 1)))).toContain('無法確認');
        expect(short(2, s(2000, 2000, fill('Buy', 1)))).not.toContain('今天融券賣出的部分');
        // … and 2 sold short today: yesterday’s 2 at most
        expect(lots(s(4000, 3000, fill('Buy', 1), fill('Sell', 2)))).toBe(2);
        expect(lots(s(4000, 2000, fill('Buy', 1), fill('Sell', 2)))).toBe(1);
        expect(short(3, s(4000, 3000, fill('Buy', 1), fill('Sell', 2)))).toContain('融資買進沖銷');
        // the new lots not in the order list: 昨餘 alone still holds them back
        expect(lots(s(4000, 3000, fill('Buy', 1)))).toBe(2);
        // a close still working is taken off as well
        expect(lots(s(2000, 3000, fill('Buy', 1), order('Buy', 1, 'ShortSelling')))).toBe(1);
        expect(lots(s(1000, 0, fill('Sell', 1)))).toBe(0);
    });
    it('whole lots only', () => { expect(short(0, state([row('ShortSelling', 999, 'Sell')]))).toContain('整張'); });
});
