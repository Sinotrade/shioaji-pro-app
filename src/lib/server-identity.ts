// A desktop order mutation needs this page's boot to verify the listener's
// mode, version, scheme and Harness ownership. Persist the gate across the
// post-start reload and share it with child windows on the same origin.
// The same gate also tells the trading stores whether this page has a
// healthy server at all: until boot confirms one (not started, stopped,
// still warming up), they send no trading queries and report no failures.
import { getApiBase, isTauri } from './runtime';
import { forgetServerInfo } from './server-info-store';

const KEY = 'sj-pro-server-identity-verified';
const listeners = new Set<() => void>();

export function setServerIdentityVerified(verified: boolean): void {
    if (!isTauri) return;
    if (!verified) forgetServerInfo(getApiBase());
    const changed = serverIdentityVerified() !== verified;
    try { localStorage.setItem(KEY, verified ? '1' : '0'); }
    catch { /* unavailable storage keeps desktop mutations blocked */ }
    if (changed) listeners.forEach(listener => listener());
}

export function serverIdentityVerified(): boolean {
    if (!isTauri) return true;
    try { return localStorage.getItem(KEY) === '1'; }
    catch { return false; }
}

let watchingOtherWindows = false;
/** Called after every change of the gate, by this window or another one. */
export function subscribeServerIdentity(listener: () => void): () => void {
    if (!watchingOtherWindows && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        watchingOtherWindows = true;
        // popouts follow the main window's boot
        window.addEventListener('storage', (event) => {
            if (event.key === KEY) listeners.forEach(listener => listener());
        });
    }
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
