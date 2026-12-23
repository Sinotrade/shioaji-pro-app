// src/lib/held-watch.ts — a manual close goes out with the quantity taken at
// the click. A stop may fire and fill while its confirmation is open: sending
// it then sells what is no longer held.

import { accountMatches } from './flash-account';
import { tradingSnapshot } from './trading-snapshot';
import type { Action } from './types/order';
import type { Account, AccountedPosition } from './types/portfolio';
import { remainingWorkingOrderQuantity } from './working-order-quantity';

export const HELD_CHANGED = '按下之後持倉或同方向的委託有變動（例如停損停利已觸發），未送出；請看最新的持倉與委託再決定';

/** Call at the click. The answer is called right before the first order goes
 * out (not again after it): it throws when the position it closes changed
 * since, a report about it cannot be placed, or another order on the same
 * side came. */
export function watchHeld(account: Account, codes: readonly string[], exit: Action,
    rows: () => readonly AccountedPosition[] = () => tradingSnapshot().positions): () => void {
    const start = Date.now();
    const quantity = () => rows().reduce((n, p) => accountMatches(p.account, account) && codes.includes(p.code) && p.direction !== exit ? n + p.quantity : n, 0);
    // cost-estimate: the quantity is right, only the cost is estimated
    const issues = () => tradingSnapshot().positionIssues.filter(i => i.reason !== 'cost-estimate'
        && accountMatches(i.account, account) && codes.includes(i.code)).map(i => i.reportKey);
    const orders = () => tradingSnapshot().trades.filter(t => accountMatches(t.account ?? t.order.account, account)
        && codes.includes(t.contract.code) && t.order.action === exit
        && (remainingWorkingOrderQuantity(t) > 0 || Number(t.status.deal_quantity) > 0)
        // an older order that was only read now is no news
        && !(Number(t.status.order_ts) * 1000 < start - 5000)).map(t => t.order.id);
    const [held, known, sent] = [quantity(), new Set(issues()), new Set(orders())];
    return () => {
        if (quantity() !== held || issues().some(k => !known.has(k)) || orders().some(id => !sent.has(id)))
            throw Object.assign(new Error(HELD_CHANGED), { mutationNotStarted: true as const });
    };
}

/** `check` before the first call only: the second leg of a close follows its own first one. */
export function once(check: () => void): () => void {
    let done = false;
    return () => { if (!done) check(); done = true; };
}
