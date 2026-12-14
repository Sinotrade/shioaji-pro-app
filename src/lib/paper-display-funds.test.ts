import { expect, it } from 'vitest';
import { paperDisplayFunds } from './paper-display-funds';
import type { Account, AccountFunds, AccountedPosition, Margin } from './types/portfolio';

const account = { broker_id: 'LOCAL', account_type: 'F', account_id: 'PAPER-F' } as Account;
const strategy = { ...account, account_id: 'PAPER-AUTO-F' };
const row: AccountFunds = { account, updatedAt: 100,
    margin: { today_balance: 999900, equity: 999920, future_open_position: 20 } as Margin };
const position: AccountedPosition = { account, id: 1, code: 'TMFL6', direction: 'Buy',
    price: 37400, last_price: 37410, quantity: 1, pnl: 100, markedAt: 101 };

it('replaces the old open P&L once, keeping separate manual and strategy equity', () => {
    const positions = [position, { ...position, account: strategy, pnl: -70 }];
    expect(paperDisplayFunds(row, positions).margin).toMatchObject({
        equity: 1000000, equity_amount: 1000000, available_margin: 1000000, future_open_position: 100,
    });
    expect(paperDisplayFunds({ ...row, account: strategy }, positions).margin?.equity).toBe(999830);
    expect(row.margin?.equity).toBe(999920);
});

it('keeps snapshots for broker funds, errors, stale marks and empty accounts', () => {
    expect(paperDisplayFunds(row, [])).toBe(row);
    expect(paperDisplayFunds(row, [{ ...position, markedAt: 99 }])).toBe(row);
    const broker = { ...account, broker_id: 'FUBON' };
    const live = { ...row, account: broker };
    expect(paperDisplayFunds(live, [{ ...position, account: broker }])).toBe(live);
    const failed = { ...row, error: 'offline' };
    expect(paperDisplayFunds(failed, [position])).toBe(failed);
});
