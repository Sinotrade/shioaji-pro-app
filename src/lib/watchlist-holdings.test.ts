import { expect, it } from 'vitest';
import type { Account } from './types/portfolio';
import { holdingsView } from './watchlist-holdings';

const stock: Account = { account_type: 'S', account_id: '1234567', broker_id: '9A95', signed: true, username: '', person_id: '' };
const other = { ...stock, account_id: '2345678' };
const futures = { ...stock, account_type: 'F' };
const us = { ...stock, account_type: 'H' };
const input = {
    connected: true, loaded: true, loadError: false, accounts: [stock, other, futures, us],
    tw: [
        { account: stock, code: 'T', quantity: 1, cond: 'MarginTrading' },
        { account: other, code: 'T', quantity: -1, cond: 'ShortSelling' },
        { account: other, code: '2330', quantity: 1, direction: 'Sell' },
        { account: stock, code: '2330', quantity: 0 },
        { account: futures, code: 'TXFA7', quantity: 1, direction: 'Sell' },
        { account: futures, code: 'TXO30000A7', quantity: -2 },
    ],
    intl: [{ account: us, code: 't', quantity: '0.01' }, { account: us, code: 'AAPL', quantity: '0.000' }],
    status: () => 'ready' as const,
};

it('keeps query order across long, short and credit books, separating H from S with the same account and code', () => {
    const all = holdingsView(input, '');
    expect(all.keys).toEqual(['T', '2330', 'TXFA7', 'TXO30000A7', 'US:T']);
    expect(all.phase).toBe('ready');
    const selected = all.options[3]!.value;
    expect(selected).not.toContain(stock.account_id);
    expect(holdingsView(input, selected).keys).toEqual(['US:T']);
    expect(holdingsView({ ...input, accounts: [stock] }, selected)).toMatchObject({ selected: '', keys: ['T'] });
});

it('never calls unconfirmed accounts empty and limits failures to the selected scope', () => {
    const empty = { ...input, tw: [], intl: [] };
    const partial = { ...empty, status: (a: Account) => a === other ? 'error' as const : 'ready' as const };
    const view = holdingsView(partial, '');
    expect(view.phase).toBe('partial');
    expect(holdingsView(partial, view.options[0]!.value).phase).toBe('empty');
    expect(holdingsView(partial, view.options[1]!.value).phase).toBe('error');
    expect(holdingsView({ ...input, connected: false }, '')).toMatchObject({ phase: 'signedOut', keys: [], options: [] });
    expect(holdingsView({ ...empty, loaded: false }, '').phase).toBe('loading');
    expect(holdingsView({ ...empty, status: () => 'loading' }, '').phase).toBe('loading');
    expect(holdingsView({ ...empty, accounts: [], loadError: true }, '').phase).toBe('error');
    expect(holdingsView({ ...input, status: () => 'error' }, '')).toMatchObject({ phase: 'error', keys: expect.arrayContaining(['US:T']) });
});

it('keeps an invalid quantity from turning a failed result into an empty portfolio', () => {
    expect(holdingsView({ ...input, accounts: [us], tw: [], intl: [{ account: us, code: 'AAPL', quantity: '' }] }, '').phase).toBe('error');
});

it('distinguishes partial success from a failed subset that includes no previous rows', () => {
    const result = holdingsView({ ...input, status: a => a === stock ? 'error' : 'ready' }, '');
    expect(result).toMatchObject({ phase: 'partial', retained: true });
    const missing = holdingsView({ ...input, tw: [], status: a => a === stock ? 'error' : 'ready' }, '');
    expect(missing).toMatchObject({ phase: 'partial', retained: false });
});

it('orders rows by account so one account’s re-read cannot reshuffle the list', () => {
    // trading-state appends the account it just read: the same rows arrive as F, S or S, F.
    const rows = [input.tw[4]!, input.tw[0]!, input.tw[2]!];
    const keys = holdingsView({ ...input, tw: rows, intl: [] }, '').keys;
    expect(keys).toEqual(['T', '2330', 'TXFA7']);
    expect(holdingsView({ ...input, tw: [...rows].reverse(), intl: [] }, '').keys).toEqual(keys);
});

it('treats a row without a code as a failed read instead of throwing in the main window', () => {
    const broken = [{ account: stock, code: null as unknown as string, quantity: 1 }];
    expect(holdingsView({ ...input, accounts: [stock], tw: broken, intl: [] }, '')).toMatchObject({ phase: 'error', keys: [] });
    const numeric = [{ account: stock, code: 2330 as unknown as string, quantity: 1 }];
    expect(holdingsView({ ...input, accounts: [stock], tw: numeric, intl: [] }, '')).toMatchObject({ phase: 'error', keys: [] });
});
