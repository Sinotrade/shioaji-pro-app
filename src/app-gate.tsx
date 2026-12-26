// src/app-gate.tsx — first render decision per window.
//
// Main window: a fresh desktop install has no API key saved yet — the
// dashboard would otherwise render fully but every panel silently fails
// against a server that was never even asked to start. Gate on that state
// with a full-screen setup screen instead.
//
// Child windows (popouts, tray panel) have no credential-command or store
// permission. They only need "is setup done", which the main window publishes
// as a non-secret flag (desktop-setup-state). Web builds are always backed by
// a running server, so no gate applies there.

import { useEffect, useState, useSyncExternalStore } from 'react';
import App from './App';
import {
    ChildSetupNotice,
    SettingsLoadError,
} from './components/child-setup-notice';
import { OnboardingSetup } from './components/onboarding-setup';
import {
    readDesktopConfigured,
    subscribeDesktopConfigured,
} from './lib/desktop-setup-state';
import { isTauri, loadDesktopSettings } from './lib/tauri';
import { isChildWindow } from './lib/window-role';
import { settingsReadFailure } from './lib/desktop-credentials';
import { beginTiming, endTiming, markStage } from './lib/startup-timing';

type MainGateState = 'loading' | 'setup' | 'app' | 'error';

function MainWindowGate() {
    const [state, setState] = useState<MainGateState>(
        isTauri ? 'loading' : 'app',
    );
    useEffect(() => {
        if (!isTauri) return;
        let cancelled = false;
        const startedAt = Date.now();
        const read = loadDesktopSettings();
        read
            .then((s) => {
                if (!cancelled) setState(!s.configured ? 'setup' : 'app');
            })
            .catch(() => {
                // Never fall through to first-run setup here: a transient read
                // failure must not invite the user to overwrite saved keys.
                if (cancelled) return;
                setState('error');
                // Cold boot normally starts timing only after settings arrive.
                const detail = `app-gate settings ${settingsReadFailure(read)}`;
                if (beginTiming('cold-start', { startedAt })) endTiming('failed', detail);
                else markStage('app-js-start', detail);
            });
        return () => {
            cancelled = true;
        };
    }, []);
    // parent effects run after the whole subtree committed: this marks the
    // dashboard's first mount for startup timing (#142; no-op without a run)
    useEffect(() => {
        if (state === 'app') markStage('app-mounted');
    }, [state]);
    if (state === 'loading') return null; // instant local read, no flash
    if (state === 'error') {
        // Bootstrap shares the failed read and has stopped. Reload the main
        // WebView so retry also runs server startup and identity checks.
        return <SettingsLoadError onRetry={() => window.location.reload()} />;
    }
    return state === 'setup' ? <OnboardingSetup /> : <App />;
}

function ChildWindowGate() {
    const configured = useSyncExternalStore(
        subscribeDesktopConfigured,
        readDesktopConfigured,
        () => null,
    );
    if (isTauri && configured !== true) return <ChildSetupNotice />;
    return <App />;
}

export function AppGate() {
    const [child] = useState(isChildWindow);
    return child ? <ChildWindowGate /> : <MainWindowGate />;
}
