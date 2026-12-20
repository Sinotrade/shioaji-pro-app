import { contractLinkKey } from './contract-key';
import type { Account } from './types/portfolio';
import { decCompare } from './us/decimal';

// A local URI, never a server watchlist path segment.
export const HOLDINGS_ID = 'sj-pro-watchlist://holdings';

type Position = { account?: Account; code: string; quantity: string | number };
type Input = {
    connected: boolean;
    loaded: boolean;
    loadError: boolean;
    accounts: Account[];
    tw: Position[];
    intl: Position[];
    status: (account: Account) => 'ready' | 'loading' | 'error';
};

export const accountKey = (a: Account) => `${a.account_type}:${a.broker_id}:${a.account_id}`;

// Stable local preference across account reordering. Never use the actual
// account key for a menu value, DOM attribute or persisted filter.
function optionValue(account: Account) {
    let hash = 14695981039346656037n;
    for (const ch of accountKey(account)) hash = BigInt.asUintN(64, (hash ^ BigInt(ch.charCodeAt(0))) * 1099511628211n);
    return hash.toString(36);
}

export function holdingsView(input: Input, saved: string) {
    const options = (input.connected ? input.accounts : []).map(account => ({ account, value: optionValue(account) }));
    const chosen = options.find(o => o.value === saved);
    const scope = chosen ? [chosen.account] : options.map(o => o.account);
    const status = new Map(scope.map(a => [accountKey(a), input.status(a)]));
    let retained = false;
    const keys = new Set<string>();
    function collect(rows: Position[], region: 'TW' | 'US') {
        for (const p of rows) {
            if (!p.account) continue;
            const id = accountKey(p.account);
            if (!status.has(id)) continue;
            const qty = region === 'US' ? decCompare(p.quantity, '0') : p.quantity;
            if (!Number.isFinite(qty) || !p.code.trim()) {
                status.set(id, 'error');
                continue;
            }
            if (qty === 0) continue;
            if (input.loadError || status.get(id) === 'error') retained = true;
            keys.add(contractLinkKey({ region, code: p.code }));
        }
    }
    collect(input.tw, 'TW');
    collect(input.intl, 'US');
    const failed = scope.filter(a => status.get(accountKey(a)) === 'error');
    const phase: 'signedOut' | 'error' | 'loading' | 'partial' | 'ready' | 'empty' = !input.connected ? 'signedOut'
        : input.loadError ? 'error'
        : !input.loaded ? 'loading'
        : !scope.length ? 'signedOut'
        : failed.length ? failed.length === scope.length ? 'error' : 'partial'
        : [...status.values()].includes('loading') ? 'loading'
        : keys.size ? 'ready' : 'empty';
    return { options, selected: chosen?.value ?? '', keys: [...keys], phase, failed, retained };
}

export type WatchlistHoldings = Omit<ReturnType<typeof holdingsView>, 'failed'> & {
    select(value: string): void;
    retry(): void;
};
