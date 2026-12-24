import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getApiBase } from '../lib/runtime';
import { createAccountQuery } from '../lib/account-query';
import { getServerModeVersion, knownServerInfo, subscribeServerInfo } from '../lib/server-info-store';
import type { Account } from '../lib/types/portfolio';

interface Result<T> { data?: T; error: string | null; loading: boolean; updatedAt: number | null }
interface Entry { result: Result<unknown>; listeners: Set<() => void>; pending?: Promise<void>; attempted: boolean; nextAt: number; dropped?: boolean }
/** createAccountQuery and the US batch both report a mode change with this text */
const MODE_CHANGED = '查詢期間伺服器模式已變更';
const cache = new Map<string, Entry>();
function entryFor(key: string) {
    let entry = cache.get(key);
    if (!entry) {
        entry = { result: { error: null, loading: false, updatedAt: null }, listeners: new Set(), attempted: false, nextAt: 0 };
        cache.set(key, entry);
    }
    return entry;
}
/** Answers dropped because the mode was learned meanwhile; then the normal error */
const MAX_FIRST_MODE_REREADS = 3;

// A server that comes back in the other mode (simulation ↔ production) is
// another server: nothing read before may be shown under the new mode. Its
// entries are dropped whatever their key, and mounted panels read again. A
// reconnect that finds the same mode again keeps them.
const lastMode = new Map<string, boolean>();
function dropOtherMode() {
    const base = getApiBase();
    const mode = knownServerInfo()?.simulation;
    if (typeof mode !== 'boolean') return;
    const previous = lastMode.get(base);
    lastMode.set(base, mode);
    if (previous === undefined || previous === mode) return;
    for (const [key, entry] of [...cache]) {
        if (!key.startsWith(`${base}:`)) continue;
        // a read still under way settles in the dropped entry, unseen
        cache.delete(key);
        entry.result = { error: null, loading: false, updatedAt: null };
        entry.dropped = true;
        entry.listeners.forEach(l => l());
    }
}
// installed by the first read: before it there is nothing to drop
let stopServerInfo: (() => void) | undefined;
function watchMode() {
    if (stopServerInfo) return;
    dropOtherMode();
    stopServerInfo = subscribeServerInfo(dropOtherMode);
}
import.meta.hot?.dispose(() => stopServerInfo?.());

const empty: Result<unknown> = { error: null, loading: false, updatedAt: null };

/** Session snapshot shared by scope; only first use and refresh() query.
 * No focus/reconnect/timer refresh of its own (the scanner ranking adds one with
 * useAutoRefresh), no queued clicks, and failed refreshes keep data.
 */
export function useQuery<T>(fetcher: () => Promise<T>, key: string, enabled = true, accounts?: readonly Account[]) {
    const accountScope = accounts?.map(a => `${a.account_type}:${a.broker_id}:${a.account_id}`).join('|');
    const base = getApiBase();
    const entry = entryFor(`${base}:${key}`);
    const result = useSyncExternalStore(useCallback((listener: () => void) => {
        entry.listeners.add(listener);
        return () => { entry.listeners.delete(listener); };
    }, [entry]), () => enabled ? entry.result : empty) as Result<T>;
    const refresh = useCallback((): Promise<void> => {
        if (!enabled || entry.dropped) return Promise.resolve();
        if (entry.pending) return entry.pending;
        if (Date.now() < entry.nextAt) return Promise.resolve();
        watchMode();
        entry.attempted = true;
        const emit = () => entry.listeners.forEach(l => l());
        entry.result = { ...entry.result, error: null, loading: true };
        emit();
        const read = async (rereads = 0): Promise<T> => {
            const version = getServerModeVersion();
            const modeKnown = typeof knownServerInfo()?.simulation === 'boolean';
            const query = accounts && createAccountQuery();
            const assertCurrent = () => {
                query?.assertCurrent();
                for (const account of accounts ?? []) query!.account(account.account_type as 'S' | 'F', account);
            };
            // Start on a microtask so synchronous throws also reach the error path.
            await Promise.resolve();
            try {
                assertCurrent();
                const data = await fetcher();
                assertCurrent();
                return data;
            } catch (error) {
                // At page start a read can begin before the first /info answer.
                // Learning the mode is not a switch (same rule as #287 in
                // trading-state): drop this answer and read again. A known
                // mode that is lost meanwhile still ends in the error.
                const firstMode = rereads < MAX_FIRST_MODE_REREADS && !modeKnown && getApiBase() === base && getServerModeVersion() !== version;
                if (firstMode && error instanceof Error && error.message.includes(MODE_CHANGED)) return read(rereads + 1);
                throw error;
            }
        };
        entry.pending = read().then(data => {
            if (entry.dropped) return;
            entry.result = { data, error: null, loading: false, updatedAt: Date.now() };
        }).catch(error => {
            if (entry.dropped) return;
            entry.result = { ...entry.result, loading: false, error: error instanceof Error ? error.message : String(error) };
        }).finally(() => { entry.pending = undefined; entry.nextAt = Date.now() + 1500; emit(); });
        return entry.pending;
    }, [entry, base, enabled, fetcher, accountScope]);
    useEffect(() => { if (enabled && !entry.attempted) void refresh(); }, [entry, enabled, refresh]);
    return { ...result, refresh };
}
