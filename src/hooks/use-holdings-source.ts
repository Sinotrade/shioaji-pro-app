import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { refreshAccounts, useAccounts } from '../lib/account-store';
import { canTrade } from '../lib/account-tradable';
import { serverReadsReady, subscribeServerIdentity } from '../lib/server-identity';
import { refreshProtectionEnv } from '../lib/protection-env';
import { getServerModeVersion, subscribeServerInfo } from '../lib/server-info-store';
import { getStreamStatus, subscribeStatusStore } from '../lib/stream';
import { positionRowsCurrent, positionRowsUnconfirmed, retryPositions, type TradingState } from '../lib/trading-state';
import type { Account } from '../lib/types/portfolio';
import { getUsTradingState, refreshUsPositions, subscribeUsTradingState } from '../lib/us/us-trading-state';
import { accountKey, holdingsView, type WatchlistHoldings } from '../lib/watchlist-holdings';

const FILTER = 'sj-pro-watchlist-holdings-account';

// MainApp already starts both stores. Ignore changes to US orders and tick P&L:
// this hook runs in MainApp even when another list is shown.
function usRevision() {
    const us = getUsTradingState();
    return `${us.positionsVersion}:${us.positionsStatus}:${us.positionsMissed ?? 0}`;
}

// Automatic read: US only (TW reconciles itself) and independent of a manual retry.
const readUs = () => { void refreshUsPositions().catch(() => undefined); };

const streamDown = () => getStreamStatus() !== 'live';

// The saved filter is kept when its account is missing: the list falls back to
// all accounts, and an account that is only absent for now (its tradability
// depends on the server mode, learned after boot) gets its choice back.
export function useHoldingsSource(trading: TradingState): WatchlistHoldings {
    const connected = useSyncExternalStore(subscribeServerIdentity, serverReadsReady);
    const { accounts, loaded, loadError } = useAccounts();
    const revision = useSyncExternalStore(subscribeUsTradingState, usRevision);
    const us = useMemo(getUsTradingState, [revision]);
    // The US store re-reads orders, not positions, after a gap or reconnect, so
    // a fill may be missing: one new position read is needed from that moment.
    const usUnread = us.positionsMissed || (us.positionsStatus === 'idle' ? -1 : 0);
    // While reports are cut off no read can confirm the US rows; the reconnect asks for a new one.
    const down = useSyncExternalStore(subscribeStatusStore, streamDown);
    const usLost = down && usUnread > 0;
    const mode = useSyncExternalStore(subscribeServerInfo, getServerModeVersion);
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
    // A query failure can be isolated by account. A stream gap or pending
    // reconciliation invalidates the shared baseline.
    const unreconciled = q.reasons.some(reason => reason !== 'query-failed' && reason !== 'cost-estimate');
    const view = useMemo(() => {
        function status(a: Account) {
            const key = accountKey(a);
            if (a.account_type === 'H') {
                if (us.positionsStatus === 'loading') return 'loading';
                const specific = us.positionStatusByAccount?.[key];
                if (specific) return specific === 'ready' && usUnread ? usLost ? 'error' : 'loading' : specific;
                if (us.positionsStatus === 'error' || us.positionsStatus === 'unsupported') return 'error';
                return 'loading';
            }
            const specific = positionStatusByAccount?.[key];
            if (specific === 'loading' || (!specific && loading)) return 'loading';
            if (unreconciled || positionRowsUnconfirmed(a)) return 'error';
            // Rows of the previous mode are left out below; the mode change asks for a new read.
            if (specific === 'ready' && !positionRowsCurrent(a)) return 'loading';
            if (specific) return specific;
            return q.error || q.updatedAt !== null ? 'error' : 'loading';
        }
        return holdingsView({
            connected, loaded, loadError,
            accounts: accounts.filter(a => ['S', 'F', 'H'].includes(a.account_type) && canTrade(a)),
            tw: positions.filter(p => !p.account || positionRowsCurrent(p.account)), intl: us.positions, status,
        }, saved);
    }, [accounts, connected, loaded, loadError, saved, us, usUnread, usLost, mode, positions, positionStatusByAccount, q, unreconciled, loading]);

    const { failed, ...result } = view;
    const unread = connected && view.options.some(o => o.account.account_type === 'H' && (!view.selected || o.value === view.selected)) && !usLost ? usUnread : 0;
    const [retrying, setRetrying] = useState(false);
    const retry = async () => {
        if (retrying) return;
        setRetrying(true);
        try {
            if (loadError) await refreshAccounts();
            // Without the mode a new read stays unconfirmed.
            if (failed.some(a => a.account_type !== 'H' && positionRowsUnconfirmed(a))) await refreshProtectionEnv();
            await Promise.allSettled([
                (loadError || failed.some(a => a.account_type !== 'H')) && retryPositions(),
                (unread !== 0 || failed.some(a => a.account_type === 'H')) && refreshUsPositions(),
            ]);
        } finally {
            setRetrying(false);
        }
    };
    return {
        ...result, phase: retrying && connected ? 'loading' : result.phase,
        reconcile: !loadError && failed.some(a => a.account_type !== 'H' ? unreconciled || positionRowsUnconfirmed(a)
            : usLost && us.positionStatusByAccount?.[accountKey(a)] === 'ready'),
        unread, read: readUs, select, retry,
    };
}
