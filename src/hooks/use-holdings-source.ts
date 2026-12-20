import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { refreshAccounts, useAccounts } from '../lib/account-store';
import { canTrade } from '../lib/account-tradable';
import { serverReadsReady, subscribeServerIdentity } from '../lib/server-identity';
import { retryPositions, type TradingState } from '../lib/trading-state';
import type { Account } from '../lib/types/portfolio';
import { getUsTradingState, refreshUsPositions, subscribeUsTradingState } from '../lib/us/us-trading-state';
import { accountKey, holdingsView, type WatchlistHoldings } from '../lib/watchlist-holdings';

const FILTER = 'sj-pro-watchlist-holdings-account';

// MainApp already starts both stores. Ignore changes to US orders and tick P&L.
function usRevision() {
    const us = getUsTradingState();
    return `${us.positionsVersion}:${us.positionsStatus}:${us.positionStatusByAccount ? 'settled' : 'pending'}`;
}

export function useHoldingsSource(trading: TradingState): WatchlistHoldings {
    const connected = useSyncExternalStore(subscribeServerIdentity, serverReadsReady);
    const { accounts, loaded, loadError } = useAccounts();
    const revision = useSyncExternalStore(subscribeUsTradingState, usRevision);
    const us = useMemo(getUsTradingState, [revision]);
    const [saved, setSaved] = useState(() => {
        try { return localStorage.getItem(FILTER) ?? ''; } catch { return ''; }
    });
    const select = useCallback((value: string) => {
        setSaved(value);
        try {
            if (value) localStorage.setItem(FILTER, value);
            else localStorage.removeItem(FILTER);
        } catch { /* session only */ }
    }, []);
    const { positions, positionStatusByAccount, loading } = trading;
    const q = trading.queries.positions;
    const view = useMemo(() => {
        function status(a: Account) {
            const key = accountKey(a);
            if (a.account_type === 'H') {
                const specific = us.positionStatusByAccount?.[key];
                if (specific) return specific;
                if (us.positionsStatus === 'error' || us.positionsStatus === 'unsupported') return 'error';
                return 'loading';
            }
            const specific = positionStatusByAccount?.[key];
            if (specific === 'loading' || (!specific && loading)) return 'loading';
            // A query failure can be isolated by account. A stream gap or
            // pending reconciliation invalidates the shared baseline.
            if (q.reasons.some(reason => reason !== 'query-failed' && reason !== 'cost-estimate')) return 'error';
            if (specific) return specific;
            return q.error || q.updatedAt !== null ? 'error' : 'loading';
        }
        return holdingsView({
            connected, loaded, loadError,
            accounts: accounts.filter(a => ['S', 'F', 'H'].includes(a.account_type) && canTrade(a)),
            tw: positions, intl: us.positions, status,
        }, saved);
    }, [accounts, connected, loaded, loadError, saved, us, positions, positionStatusByAccount, q, loading]);
    useEffect(() => {
        if (connected && loaded && !loadError && saved && !view.selected) select('');
    }, [connected, loaded, loadError, saved, view.selected, select]);

    const { failed, ...result } = view;
    const [retrying, setRetrying] = useState(false);
    const retry = async () => {
        if (retrying) return;
        setRetrying(true);
        try {
            if (loadError) await refreshAccounts();
            await Promise.allSettled([
                (loadError || failed.some(a => a.account_type !== 'H')) && retryPositions(),
                failed.some(a => a.account_type === 'H') && refreshUsPositions(),
            ]);
        } finally {
            setRetrying(false);
        }
    };
    return { ...result, phase: retrying && connected ? 'loading' : result.phase, select, retry };
}
