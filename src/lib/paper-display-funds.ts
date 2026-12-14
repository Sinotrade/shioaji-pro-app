import { accountMatches } from './flash-account';
import type { AccountedPosition, AccountFunds } from './types/portfolio';

// Display only. Broker.margin() defines local paper equity as settled cash
// plus open P&L. Never apply that rule to broker accounts or trading checks.
export function paperDisplayFunds(row: AccountFunds, positions: AccountedPosition[]): AccountFunds {
    const { account, margin } = row;
    if (!margin || row.error || account.account_type !== 'F' || account.broker_id !== 'LOCAL' ||
        !['PAPER-F', 'PAPER-AUTO-F'].includes(account.account_id)) return row;
    const held = positions.filter(p => accountMatches(p.account, account));
    if (!held.some(p => p.markedAt && p.markedAt >= (row.updatedAt ?? 0))) return row;
    const pnl = held.reduce((sum, p) => sum + p.pnl, 0);
    const equity = margin.today_balance + pnl;
    if (!Number.isFinite(equity)) return row;
    return { ...row, margin: { ...margin, future_open_position: pnl,
        equity, equity_amount: equity, available_margin: equity } };
}
