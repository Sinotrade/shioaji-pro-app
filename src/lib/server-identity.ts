// A desktop order mutation needs this page's boot to verify the listener's
// mode, version, scheme, CA and Harness ownership. Persist the gate across
// the post-start reload and share it with child windows on the same origin.
//
// Trading READS have a looser gate: until boot finds a healthy server whose
// mode, version and scheme match (not started, stopped, still warming up),
// the trading stores send no queries and report no failures. A production
// server whose CA is not active yet still serves reads (only ordering is
// blocked), so boot marks it read-ready without verifying its identity.
import { getApiBase, isTauri } from './runtime';
import { forgetServerInfo } from './server-info-store';

const KEY = 'sj-pro-server-identity-verified';
const READ_KEY = 'sj-pro-server-reads-ready';
const listeners = new Set<() => void>();

function store(key: string, value: boolean) {
    try { localStorage.setItem(key, value ? '1' : '0'); }
    catch { /* unavailable storage keeps desktop mutations blocked */ }
}
function stored(key: string): boolean {
    try { return localStorage.getItem(key) === '1'; }
    catch { return false; }
}
function update(write: () => void) {
    const before = serverReadsReady();
    write();
    if (serverReadsReady() !== before) listeners.forEach(listener => listener());
}

export function setServerIdentityVerified(verified: boolean): void {
    if (!isTauri) return;
    if (!verified) forgetServerInfo(getApiBase());
    update(() => { store(KEY, verified); store(READ_KEY, verified); });
}

export function serverIdentityVerified(): boolean {
    if (!isTauri) return true;
    return stored(KEY);
}

/** Boot found a healthy server of the configured mode, version and scheme
 *  that is not verified for ordering (production CA not active yet). */
export function setServerReadsReady(): void {
    if (!isTauri) return;
    update(() => store(READ_KEY, true));
}

/** Whether trading reads (report subscription, positions, orders, account)
 *  may run: a verified server, or a matching one whose CA is not ready. */
export function serverReadsReady(): boolean {
    if (!isTauri) return true;
    return stored(KEY) || stored(READ_KEY);
}

let watchingOtherWindows = false;
/** Called after every change of serverReadsReady(), by this window or another one. */
export function subscribeServerIdentity(listener: () => void): () => void {
    if (!watchingOtherWindows && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        watchingOtherWindows = true;
        // popouts follow the main window's boot
        window.addEventListener('storage', (event) => {
            if (event.key === KEY || event.key === READ_KEY) listeners.forEach(listener => listener());
        });
    }
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
