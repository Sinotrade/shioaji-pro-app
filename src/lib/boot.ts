import { canTrade } from './account-tradable';
import { createAccountQuery } from './account-query';
import type { Account } from './types/portfolio';
// src/lib/boot.ts — startup orchestration:
// 1. Desktop: auto-start the bundled shioaji server when keys are saved.
// 2. If the app booted while the server was unreachable, watch /health and
//    reload once it comes up so every panel bootstraps cleanly. Transient
//    outages after a healthy boot are handled by the SSE self-heal instead.

import { agentModule } from './features';
import { describeOrderReport } from './order-report';
import {
    blockForeignServerPort,
    EXPECTED_SERVER_VERSION,
    sameServerVersion,
    foreignServerPortBlocked,
    getApiPort,
    getApiScheme,
    isTauri,
    setApiPort,
    setApiScheme,
} from './runtime';
import { setServerAttachment } from './server-adoption';
import { holdServerReads, releaseServerReads } from './server-read-gate';
import {
    fetchHealth,
    fetchInfo,
    fetchTradeCacheHealth,
    subscribeTradeEvents,
} from './shioaji';
import { ensureStream, getStreamStatus, holdStream, onOrderEvent, releaseStream, subscribeStatusStore } from './stream';
import {
    harnessOwnershipCompatible,
    caActive,
    consumeTrayReadyOnReload,
    foreignServerCheck,
    learnOwnIdentity,
    ownsServer,
    loadDesktopSettings,
    localTlsCertExists,
    markTrayReadyOnReload,
    nativeOwnsHarnessSidecar,
    reloadIfConfiguredServerHealthy,
    reloadWhenHealthy,
    serverStart,
    serverStatus,
    type DesktopSettings,
    type ServerStatus,
    setTrayStatus,
} from './tauri';
import {
    beginBootTiming,
    endTiming,
    getActiveTiming,
    markStage,
    peekActiveTiming,
    reloadedIntoHealthyServer,
    type TimingOutcome,
} from './startup-timing';
import { appReadySignals, startStallProbe, watchFrontendReady } from './frontend-ready';
import { ensureAccounts, getAccountState, loadAccountsShared } from './account-store';
import { isNoTradePermissionError, NO_TRADE_PERMISSION, NO_TRADE_PERMISSION_GUIDANCE } from './trade-permission';
import {
    cancelPaperReportRetries, isPaperReportError, isPaperReportNotConfirmedError, isPaperReportRetrying, isPaperSessionInvalidError,
    disposePaperReportRetries, markPaperReportDown, markPaperReportUp, paperReportAccountStatus, paperReportDownNotice,
    paperReportPendingError, paperReportStatus, prunePaperReport, settlePaperReport, startPaperReportRetry,
    type PaperRetryOutcome,
} from './paper-report-subscription';
import { timedAutostart } from './server-actions';
import { autoRestartVerdict, clearAutoRestarts, isDevkitShell, noteAutoRestart, TOO_MANY_RESTARTS_NOTICE, versionMismatchNotice } from './boot-auto-restart';
import { refreshTradingStateForModeChange, reportedOrderRemaining, startTradingState } from './trading-state';
import { watchProtectionEnv } from './protection-env';
import { serverStartErrorCopy } from './server-start-error';
import { SERVER_DISCONNECTED_TEXT, serverHealthIssue, serverHealthReady } from './server-health';
import { FAST_START_SCHEDULE, pollDelay } from './poll-until';
import { serverReadsReady, setServerIdentityVerified, setServerReadsReady } from './server-identity';
import { logNotice, notify } from './trade';
import { isChildWindow } from './window-role';
import { getServerModeVersion, knownServerInfo, subscribeServerInfo } from './server-info-store';

let booted = false;
let tradingStarted = false;

function startTradingStateOnce() {
    if (tradingStarted) return;
    tradingStarted = true;
    markStage('trading-start');
    startTradingState();
}

async function matchesServerIdentity(status: ServerStatus | null, settings: DesktopSettings, own?: boolean): Promise<boolean> {
    if (!status?.running) return false;
    const { getStoredSpawnKeyHash, shouldForceRespawn } = await import('./spawn-keys');
    if ((own ?? await ownsServer(status)) && shouldForceRespawn(getStoredSpawnKeyHash(), settings.credentialRevision)) return false;
    // An HTTPS listener proves its cert exists. Only an HTTP listener needs
    // the file check before deciding the setting is incompatible.
    const scheme = status.scheme ?? 'http';
    const schemeOk = settings.httpsEnabled
        ? scheme === 'https' || !(await localTlsCertExists().catch(() => false))
        : scheme === 'http';
    const harnessOwned = harnessOwnershipCompatible(
        settings.agentHarnessEnabled,
        !!status.port && await nativeOwnsHarnessSidecar(status.port),
    );
    if (status.simulation !== !settings.production || !schemeOk || !harnessOwned ||
        (EXPECTED_SERVER_VERSION !== '' && status.version !== undefined && !sameServerVersion(status.version, EXPECTED_SERVER_VERSION))) {
        return false;
    }
    return true;
}

// A healthy server of the configured mode, version and scheme whose CA is
// not active: let the trading stores read it, as they did before reads were
// gated on boot (ordering stays blocked until the CA is ready). Only when it
// answers where this page already points; otherwise the watchdog reloads.
function markReadsReady(status: ServerStatus) {
    if (status.port && status.port !== getApiPort()) return;
    if (status.scheme && status.scheme !== getApiScheme()) return;
    if (status.port && foreignServerPortBlocked() === status.port) return;
    setServerReadsReady();
}

async function serverCaReady(status: ServerStatus, settings: DesktopSettings): Promise<boolean> {
    return !settings.production || !settings.caPath ||
        (!!status.port && await caActive(status.port, status.scheme));
}

// #285: the server this window is about to use — label it when another
// program started it; learn this App's own account from its own server
function noteAdopted(status: ServerStatus, own: boolean) {
    if (!status.port) return;
    if (foreignServerPortBlocked() === status.port) blockForeignServerPort(null);
    if (own) {
        setServerAttachment({ kind: 'own', port: status.port });
        void learnOwnIdentity(status);
    } else {
        setServerAttachment({ kind: 'external', port: status.port, simulation: status.simulation === true });
    }
}

// #285: the block of another program's server is re-decided by every main
// window boot BEFORE it releases any read: whatever an earlier run persisted
// (that server may be gone, or this App's own server may answer on that port
// now) is replaced by this run's verdict. A server this App started is never
// blocked; nothing else on the App's port that is not used is always blocked.
function decideForeignBlock(status: ServerStatus | null | undefined, own: boolean, usable: boolean) {
    const port = status?.running && status.port && !own && !usable && getApiPort() === status.port
        ? status.port : null;
    blockForeignServerPort(port);
}

// #285: another program's server that is not used — say so, and keep this
// page from reading it while it still points there
function noteRefused(port: number, simulation: boolean | undefined, text: string,
    reason: 'mode' | 'account' | 'unverified' = 'mode') {
    setServerAttachment({ kind: 'refused', port, simulation, reason, text });
    if (getApiPort() === port) blockForeignServerPort(port);
}

// Windows/WebView2 keyboard-focus self-heal. The native window can be
// ACTIVE while the webview holds no keyboard focus — mouse keeps working
// but every keystroke is dropped (對話框打不了字，重啟才會好). Whenever
// the window reports focus (or the user clicks into the page), check
// shortly after whether the document really took focus, and hand it back
// to the webview if not. The hasFocus() guard is what keeps this safe:
// re-focusing UNCONDITIONALLY on every focus event creates a native
// focus ping-pong storm that itself kills keyboard input.
function installKeyboardFocusHeal() {
    if (!isTauri) return;
    let pending = 0;
    const healSoon = () => {
        if (pending) return;
        pending = window.setTimeout(() => {
            pending = 0;
            if (document.hasFocus()) return;
            void import('@tauri-apps/api/webview')
                .then(({ getCurrentWebview }) =>
                    getCurrentWebview().setFocus(),
                )
                .catch(() => undefined);
        }, 150);
    };
    void import('@tauri-apps/api/webviewWindow')
        .then(({ getCurrentWebviewWindow }) =>
            getCurrentWebviewWindow().onFocusChanged(({ payload }) => {
                if (payload) healSoon();
            }),
        )
        .catch(() => undefined);
    window.addEventListener('pointerdown', healSoon, true);
}

export function bootstrap() {
    if (booted) return;
    booted = true;
    watchProtectionEnv();
    if (isTauri && !isChildWindow()) setServerIdentityVerified(false);
    installKeyboardFocusHeal();
    // agent scheduled/triggered tasks run for the app's lifetime
    agentModule?.ensureScheduler();
    if (isTauri && !isChildWindow()) {
        const syncTray = () => {
            const state = getStreamStatus();
            setTrayStatus(state === 'live' ? 'idle' : state === 'connecting' ? 'conn' : 'error');
        };
        subscribeStatusStore(syncTray);
        const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
        motion.addEventListener('change', syncTray);
        const initialTrayStatus = consumeTrayReadyOnReload() ? 'ready' : 'cold';
        syncTray();
        setTrayStatus(initialTrayStatus);
    }
    // every order event lands in the 通知中心 log (toasts stay separate)
    onOrderEvent((ev) => {
        if (ev.kind === 'deal') setTrayStatus('filled');
        else if (ev.failed) setTrayStatus('error');
        else if (ev.opType === 'New') setTrayStatus('order');
        const d = describeOrderReport(ev, reportedOrderRemaining(ev));
        logNotice({
            kind: d.kind === 'err' ? 'err' : 'info',
            title: d.title,
            body: d.lines.map((l) => l.text).join(' ｜ '),
        });
    });
    // Right after our own post-start reload the server is known healthy:
    // open the quote/order stream now instead of after the dashboard's
    // first render (the stream opened ~2 s after boot-checked natively,
    // #142). ensureStream is idempotent; panels mounting later reuse it.
    // measure the main thread from page load (the first render included)
    if (isTauri && !isChildWindow() && (peekActiveTiming() || !pageWasReloaded())) {
        startStallProbe();
    }
    if (shouldOpenStreamEarly()) {
        ensureStream();
        // and the trading snapshot: its first read starts as soon as the
        // stream is live (subscribe-before-snapshot rule unchanged), no
        // longer after the dashboard mounted
        startTradingStateOnce();
    }
    // A real App launch: until boot knows whether this page will be
    // replaced by the post-start reload, don't let the dashboard open a
    // stream to a server that may not be up (released on every path that
    // keeps this page; expires on its own after 30 s)
    else if (isTauri && !isChildWindow() && !pageWasReloaded()) holdStream();
    // #285: the main window reads nothing until boot has checked the server
    // on its port (not on the reload right after this App's own check)
    if (isTauri && !isChildWindow() && !shouldOpenStreamEarly()) holdServerReads();
    void run().finally(releaseServerReads);
}

// only the main window, only on a reload that a timing run marked as
// "server healthy → reload" — never on a cold start, where an early
// connection would only fail and back off against a server still starting
function shouldOpenStreamEarly(): boolean {
    if (!isTauri || isChildWindow()) return false;
    return reloadedIntoHealthyServer(pageWasReloaded(), peekActiveTiming());
}

async function run() {
    // only the main window may auto-start the server — the tray panel,
    // popouts and flash tiles each run their own bootstrap(), and concurrent
    // serverStarts race for the same port and clobber the pid record. They
    // still get the health watchdog below.
    // (they also have no settings-store permission: see window-role.ts)
    const isPopout = isChildWindow();
    // startup timing (issue #142) is owned by the main window: a run begun
    // before a reload (start/restart/switch) continues here; an app launch
    // retires the previous session's leftover and, with autostart, opens a
    // cold-start run from the webview's navigation start.
    const timed = isTauri && !isPopout;
    let coldStart = false;
    let bootTimed = false;
    let expectedSettings: DesktopSettings | null = null;
    let settingsLoaded = !isTauri || isPopout;
    const openBootTiming = (autoStart: boolean) => {
        if (!timed || bootTimed) return;
        bootTimed = true;
        coldStart =
            beginBootTiming({
                reloaded: pageWasReloaded(),
                autoStart,
                navigationStart: Math.round(performance.timeOrigin),
            }) === 'cold-start';
    };
    if (isTauri && !isPopout) {
        try {
            const settings = await loadDesktopSettings();
            settingsLoaded = true;
            expectedSettings = settings;
            const autoStart =
                settings.autoStart && settings.configured;
            openBootTiming(autoStart);
            if (autoStart) {
                markStage('probe');
                const statusProbeStarted = Date.now();
                const status = await serverStatus();
                markStage('probe', `status ${Date.now() - statusProbeStarted}ms`);
                // another program's server: also the same environment and
                // account as this App's own server had (#285)
                const foreign = status?.running ? await foreignServerCheck(status, settings) : null;
                const own = await ownsServer(status);
                const matches = !foreign && await matchesServerIdentity(status, settings, own);
                // another program's server that is not used: nothing on this
                // page reads it, from now on (#285)
                decideForeignBlock(status, own, matches);
                releaseServerReads();
                markStage('probe', 'identity checked');
                // identity match: right mode, right listener scheme, right
                // version — health is judged separately so a server that is
                // merely WARMING UP (login + contract load, /health not yet
                // 200) is never killed. Restart-kill during warmup was a
                // reload loop: each reload landed inside the next server's
                // warmup window and killed it again.
                // #506: automatic restarts of this App's own server are
                // bounded — a restart that brings back the same wrong
                // version (an old sidecar binary) or keeps failing used to
                // loop forever through the post-start reload. Another
                // program's server is never stopped (ours starts elsewhere),
                // but those starts count too; its version is not ours to judge.
                const restartTarget = status?.running && !own ? {} : status ?? {};
                const restart = matches ? null : autoRestartVerdict(restartTarget, EXPECTED_SERVER_VERSION);
                if (matches && status?.healthy) {
                    clearAutoRestarts(); // a usable server ends the restart count
                    if (!(await serverCaReady(status, settings))) {
                        notify({ kind: 'err', title: 'CA 尚未啟用',
                            body: '正式環境 CA 未通過，交易已暫停。請檢查憑證並在伺服器面板手動重啟以套用設定。' });
                        // only ordering waits for the CA: reads load as before
                        markReadsReady(status);
                    } else {
                        // daemon survived from a previous run (possibly on a
                        // non-default port) — make sure the API base follows it
                        const schemeChanged = status.scheme
                            ? setApiScheme(status.scheme)
                            : false;
                        if (
                            (status.port && setApiPort(status.port)) ||
                            schemeChanged
                        ) {
                            markStage('reload', 'port/scheme moved');
                            window.location.reload();
                            return;
                        }
                        noteAdopted(status, own);
                        settleBootRun(coldStart ? 'attached' : 'ok');
                        setServerIdentityVerified(true);
                        releaseStream('server confirmed');
                        startTradingStateOnce();
                        return;
                    }
                } else if (matches && status) {
                    // the right server is starting up — adopt its address
                    // and reload once /health answers, on the same fast
                    // health wait as a fresh start (was: the 4 s watchdog
                    // below). Past its 90 s budget, fall through to that
                    // watchdog, which keeps waiting without a limit.
                    if (status.port) setApiPort(status.port);
                    if (status.scheme) setApiScheme(status.scheme);
                    markStage('attach', 'server still starting');
                    if (await reloadWhenHealthy()) return;
                } else if (restart?.kind === 'version-stuck') {
                    // restarted once already and still the wrong version:
                    // say which one is needed; the watchdog below waits
                    notify({ kind: 'err', ...versionMismatchNotice(restart.running, restart.expected, await isDevkitShell()) });
                } else if (restart?.kind === 'too-many') {
                    notify({ kind: 'err', ...TOO_MANY_RESTARTS_NOTICE });
                } else {
                    // not running, unhealthy, or wrong mode — serverStart
                    // stops a broken daemon and starts fresh
                    if (restart) noteAutoRestart(restartTarget, EXPECTED_SERVER_VERSION);
                    const versionRestart = restart?.kind === 'restart' && restart.reason === 'version';
                    if (status?.running && !own) {
                        notify({
                            kind: 'info',
                            title: '🚀 自動啟動本 App 的 shioaji server…',
                            body: `${foreign?.text ?? `:${status.port} 上另一個程式啟動的伺服器與本 App 設定不符，未連上`}；模式：${settings.production ? '⚠ 正式環境' : '模擬環境'}`,
                        });
                    } else if (status?.running) {
                        notify({
                            kind: 'info',
                            title: `♻️ 伺服器${versionRestart ? '版本不符' : '狀態異常'}，自動重啟…`,
                            body: `${versionRestart ? `server v${status.version}，需 v${EXPECTED_SERVER_VERSION}；` : ''}模式：${settings.production ? '⚠ 正式環境' : '模擬環境'}`,
                        });
                    } else {
                        notify({
                            kind: 'info',
                            title: '🚀 自動啟動 shioaji server…',
                            body: `模式：${settings.production ? '⚠ 正式環境' : '模擬環境'}`,
                        });
                    }
                    // the probe above is milliseconds old: hand it over
                    // instead of probing everything a second time
                    const res = await timedAutostart(() =>
                        serverStart({ ...settings, knownStatus: status }),
                    );
                    if (res.foreign) {
                        notify({
                            kind: res.ok ? 'info' : 'err',
                            title: '未使用另一個程式的伺服器',
                            body: res.ok
                                ? `${res.foreign.text}；本 App 的伺服器改在 port ${res.port} 啟動`
                                : res.foreign.text,
                        });
                        if (!res.ok) noteRefused(res.foreign.port, res.foreign.simulation, res.foreign.text, foreign?.reason);
                    }
                    if (!res.ok) {
                        notify({
                            kind: 'err',
                            title: '伺服器自動啟動失敗',
                            body: res.error?.kind === 'login_limited' ? serverStartErrorCopy(res.error).body : res.output.slice(0, 120),
                        });
                        // The identity-aware watchdog below can recover if
                        // a compatible server appears later. It must never
                        // adopt a foreign or wrong-mode listener by health.
                    } else if (!res.attached || res.portChanged) {
                        // the daemon (re)started while panels were already
                        // firing their one-shot requests into the gap —
                        // reload once healthy so everything boots cleanly
                        notify({
                            kind: 'info',
                            title: '⏳ 伺服器啟動中…',
                            body: '就緒後畫面將自動重新載入',
                        });
                        // sequential, immediate-first health poll (was a
                        // 2 s interval whose first check waited 2 s)
                        void reloadWhenHealthy(90_000, reloadIfConfiguredServerHealthy).then((reloading) => {
                            // health wait gave up: this page stays (and keeps watching)
                            if (!reloading) releaseStream('health wait ended');
                        });
                        return;
                    } else {
                        // A concurrent healthy attach may carry a different
                        // account snapshot than this page. Refresh once.
                        markStage('healthy', 'attached server');
                        markStage('reload', 'attached server');
                        markTrayReadyOnReload();
                        window.location.reload();
                        return;
                    }
                }
            } else {
                // Autostart disabled: an existing desktop listener still
                // needs the configured mode, scheme, CA and ownership before
                // it can authorize mutations. If absent, keep watching.
                const status = await serverStatus();
                const foreign = status?.running ? await foreignServerCheck(status, settings) : null;
                const own = await ownsServer(status);
                const readable = !!status?.healthy && !foreign && await matchesServerIdentity(status, settings, own);
                const adopt = readable && !!status && await serverCaReady(status, settings);
                decideForeignBlock(status, own, adopt);
                // production CA not active: ordering stays blocked, reads load as before
                if (readable && !adopt && status) markReadsReady(status);
                if (adopt && status) {
                    clearAutoRestarts();
                    noteAdopted(status, own);
                    releaseServerReads();
                    const portMoved = status.port ? setApiPort(status.port) : false;
                    const schemeMoved = status.scheme ? setApiScheme(status.scheme) : false;
                    const moved = portMoved || schemeMoved;
                    if (moved) { window.location.reload(); return; }
                    setServerIdentityVerified(true);
                    settleBootRun('ok');
                    releaseStream('server confirmed');
                    startTradingStateOnce();
                    return;
                }
                if (status?.running && status.port && !own) {
                    // not started by this App and not usable: never adopted,
                    // offered a server of its own (header) instead
                    const text = foreign?.text ?? `:${status.port} 上另一個程式啟動的伺服器與本 App 設定不符，未連上`;
                    noteRefused(status.port, status.simulation, text, foreign?.reason);
                    notify({ kind: 'err', title: '未使用另一個程式的伺服器', body: `${text}。可在頁首「啟動本 App 的伺服器」改用自己的伺服器。` });
                }
            }
        } catch {
            // sidecar unavailable — fall through to the health watchdog
        }
        openBootTiming(false); // settings unreadable: still continue/retire
    }

    // this page is kept (no reload is under way): let its stream connect
    releaseStream('boot kept page');

    // bootstrap watchdog: reload once the server becomes reachable. Uses
    // the scheme-agnostic status probe (NOT fetchHealth, which is locked to
    // the persisted scheme) so it still finds the server after a 本機 HTTPS
    // toggle left localStorage pointing at the other listener type.
    if (!settingsLoaded && isTauri && !isPopout) {
        endTiming('failed', 'desktop settings unavailable');
        return;
    }
    if (!expectedSettings) {
        try {
            const health = await fetchHealth();
            if (serverHealthReady(health) && await serverVersionOk()) {
                if (!isPopout) setServerIdentityVerified(true);
                if (timed) settleBootRun('ok');
                if (!isPopout) startTradingStateOnce();
                // The shared trading store subscribes before its initial snapshot.
                return; // server was up at boot — components loaded normally
            }
            // wrong-version server answering on the persisted port — fall
            // through to the watchdog: adopt it only after it's replaced.
            // A session that is down (503 report) is waited for too, but
            // say why: a disconnected one does not come back by itself.
            const issue = serverHealthIssue(health);
            if (issue) {
                notify({
                    kind: 'info',
                    title: issue === 'recovering' ? '伺服器行情連線恢復中…' : '伺服器與券商連線中斷',
                    body: issue === 'recovering' ? '恢復後將自動載入畫面' : `${SERVER_DISCONNECTED_TEXT}；恢復後將自動載入畫面`,
                });
            }
        } catch {
            notify({
                kind: 'info',
                title: '等待 shioaji server…',
                body: '伺服器就緒後將自動載入畫面',
            });
        }
    }
    // Keep the unlimited watchdog for servers that outlive the initial
    // health wait, but check immediately and back off sequentially. A fixed
    // 4 s interval made a healthy server sit idle for up to four seconds.
    let attempt = 0;
    let reloading = false;
    const check = async () => {
        try {
            const st = isTauri
                ? await serverStatus(expectedSettings
                    ? async (candidate) => candidate.healthy === true &&
                        !(await foreignServerCheck(candidate, expectedSettings!)) &&
                        await matchesServerIdentity(candidate, expectedSettings!) &&
                        await serverCaReady(candidate, expectedSettings!)
                    : undefined)
                : null;
            if (st) {
                if (!st.running || !st.healthy) return;
                if (expectedSettings && !(await matchesServerIdentity(st, expectedSettings))) return;
                if (expectedSettings && await foreignServerCheck(st, expectedSettings)) return;
                if (
                    EXPECTED_SERVER_VERSION !== '' &&
                    st.version !== undefined &&
                    !sameServerVersion(st.version, EXPECTED_SERVER_VERSION)
                ) {
                    return; // wrong-version server — keep waiting
                }
                if (st.port) setApiPort(st.port);
                if (st.scheme) setApiScheme(st.scheme);
            } else {
                if (!serverHealthReady(await fetchHealth())) return;
                if (!(await serverVersionOk())) return; // warned; keep waiting
            }
            reloading = true;
            if (timed) {
                markStage('healthy', 'boot watchdog');
                markStage('reload');
            }
            markTrayReadyOnReload();
            window.location.reload();
        } catch {
            // keep waiting
        } finally {
            if (!reloading) window.setTimeout(check, pollDelay(++attempt, FAST_START_SCHEDULE));
        }
    };
    void check();
}

// the server is healthy: the run ends once the front end is usable
// (accounts, first positions snapshot, live stream) — see frontend-ready
let settling = false;
function settleBootRun(outcome: TimingOutcome) {
    const run = getActiveTiming();
    if (!run || settling) return;
    settling = true;
    releaseStream('server confirmed');
    // separates boot's own server checks from the front-end wait below
    markStage('boot-checked', undefined, { runId: run.id });
    // the server is up: start the account read now rather than whenever
    // the first panel that needs it mounts (shared, never duplicated)
    ensureAccounts();
    watchFrontendReady(run.id, appReadySignals(), { outcome });
}

// an app launch navigates; our own post-start reloads (and a user's F5)
// report "reload" — only the former may open a cold-start timing run
function pageWasReloaded(): boolean {
    try {
        const nav = performance.getEntriesByType('navigation')[0] as
            | PerformanceNavigationTiming
            | undefined;
        return nav?.type === 'reload';
    } catch {
        return false;
    }
}

// Health alone must not adopt a server: the persisted port key can be stale,
// and whatever answers there (e.g. an old CLI daemon someone started on 8080)
// would silently hijack every panel — the serverStart/autoStart version
// handshakes never run on this passive path. Desktop-only: the web build is
// served by the very server it talks to, so there's nothing to cross-check.
let versionWarned = false;
async function serverVersionOk(): Promise<boolean> {
    if (!isTauri || EXPECTED_SERVER_VERSION === '') return true;
    try {
        const info = await fetchInfo();
        if (!info.version || sameServerVersion(info.version, EXPECTED_SERVER_VERSION)) {
            return true;
        }
        if (!versionWarned) {
            versionWarned = true;
            notify({
                kind: 'err',
                title: '伺服器版本不符，未採用',
                body: `port 上的 server 是 ${info.version}，本版需要 ${EXPECTED_SERVER_VERSION}——請停掉它，或到「伺服器」面板重新啟動`,
            });
        }
        return false;
    } catch {
        return false; // /info unreachable — transient; keep waiting
    }
}

// Shioaji 1.7.7 restores the token's original trade subscriptions on cached
// login. Check each tradable account before subscribing: a duplicate subscribe
// can clear another account's relay record on the same session (sw#183).
// A missing/failed health route falls back to subscribe for older servers.
// Share the account read with the early trading snapshot and update the store.
let tradeSubscriptionInFlight: Promise<void> | null = null;
let stopTradeSubscriptionMode: (() => void) | undefined;
let tradeSubscriptionModeQueued = false;
function willRerunTradeSubscription() {
    return tradeSubscriptionModeQueued && typeof knownServerInfo()?.simulation === 'boolean';
}
// 金鑰沒有交易權限（403）時只通知一次：之後的斷線重連、健康檢查還會再呼叫訂閱，
// 不能每次都跳通知。一般重連也會讓 getServerModeVersion 遞增，不能拿它判斷；
// 改看 sidecar 的 instance_id（每次啟動不同）：重啟伺服器（重新登入）或訂閱成功後才會再通知。
// 舊 sidecar 沒有 instance_id、或重連中 /info 尚未取得時，都視為同一個伺服器；
// 通知時還不知道 instance 的，之後第一次看到的 instance 就當成它（不再通知），
// 這樣之後重啟換了 instance 仍認得出來。
// 模擬環境委託回報未接上（401 PAPER_SESSION_INVALID，或 503 自動重試三次仍失敗，#507）同樣只在
// 每個 sidecar instance 提示一次；503 重試期間不通知，只在委託／持倉分頁顯示狀態。
type SubscribeNoticeKind = 'no-trade-permission' | 'paper-report-down';
const subscribeNotices = new Map<SubscribeNoticeKind, { instance?: string }>();
function shouldNotifySubscribeFailure(kind: SubscribeNoticeKind): boolean {
    const instance = knownServerInfo()?.instance_id;
    const last = subscribeNotices.get(kind);
    if (last) {
        if (!instance || instance === last.instance) return false;
        if (!last.instance) { last.instance = instance; return false; }
    }
    subscribeNotices.set(kind, { instance });
    return true;
}
/** paper 專屬的處理不用在正式環境（#507）。模式未知時（/info 還沒回來就先訂閱）仍當成可能是模擬：這兩段文字只有 paper 會回 */
const paperMode = () => knownServerInfo()?.simulation !== false;
const accountKeyOf = (a: Pick<Account, 'account_type' | 'broker_id' | 'account_id'>) => `${a.account_type}:${a.broker_id}:${a.account_id}`;
/** 一個訂閱被伺服器接受：重新允許通知。還有模擬帳戶未接上時，不重新允許那一種，
 *  避免別的帳戶成功後同一個 instance 又跳一次「未接上」 */
function rearmSubscribeNotices() {
    subscribeNotices.delete('no-trade-permission');
    if (paperReportStatus() === null) subscribeNotices.delete('paper-report-down');
}
/** 送出時的 sidecar 還在嗎：送出前不知道 instance（舊 sidecar、/info 未回）就不判斷 */
const sameInstance = (instance: string | undefined) => instance === undefined || knownServerInfo()?.instance_id === instance;
/** 背景重試放棄時已經通知過的錯誤：同一輪訂閱再丟出來時不重複通知 */
const notifiedErrors = new WeakSet<object>();
/** 訂閱失敗的通知：前景訂閱與背景重試共用 */
function notifySubscribeFailure(error: unknown) {
    // 403：金鑰沒有交易權限，重試不會好；行情與商品檔不受影響
    if (isNoTradePermissionError(error)) {
        if (shouldNotifySubscribeFailure('no-trade-permission')) {
            notify({ kind: 'err', title: NO_TRADE_PERMISSION, body: `無法訂閱委託回報，下單、改單、刪單與帳務查詢也會被拒。${NO_TRADE_PERMISSION_GUIDANCE}` });
        }
    } else if (paperMode() && (isPaperSessionInvalidError(error) || isPaperReportNotConfirmedError(error))) {
        // 401 paper 登入失效、或 503 重試用完：回報未接上（#507）
        if (shouldNotifySubscribeFailure('paper-report-down')) notify(paperReportDownNotice());
    } else if (paperMode() && isPaperReportError(error)) {
        // 503 背景重試中：不通知，委託／持倉分頁顯示狀態
    } else {
        notify({ kind: 'err', title: '委託回報訂閱失敗', body: '資料可能過期；請使用委託分頁右側的更新圖示重試。' });
    }
}
/** 一次背景重試（#507）：伺服器停了、換了 instance／模式或這個帳戶不可用就取消，不送出。
 *  每個帳戶各自驗證，別的帳戶被移除不影響它。 */
function paperRetryAttempt(account: Account, version: number, instance: string | undefined): (isCancelled: () => boolean) => Promise<PaperRetryOutcome> {
    const stale = () => {
        if (!serverReadsReady() || !sameInstance(instance) || !paperMode()) return true;
        try {
            const query = createAccountQuery();
            if (query.version !== version) return true;
            query.account(account.account_type as 'S' | 'F', account);
            return false;
        } catch { return true; }
    };
    return async (isCancelled) => {
        if (stale()) return 'cancelled';
        try {
            // 送出前再看一次：已訂閱就不重送（重複訂閱會清掉同 session 其他帳戶的 relay 紀錄，sw#183）
            const health = await fetchTradeCacheHealth(account.account_type as 'S' | 'F', account).catch(() => null);
            if (stale() || isCancelled()) return 'cancelled';
            if (health && !health.reasons.some(r => r.reason === 'NotSubscribed')) { rearmSubscribeNotices(); return 'ok'; }
            await subscribeTradeEvents(account);
        } catch (error) {
            return stale() ? 'cancelled' : { error };
        }
        if (stale()) return 'cancelled';
        rearmSubscribeNotices();
        return 'ok';
    };
}
export function subscribeTradeReports(): Promise<void> {
    // Install only once subscriptions are actually used (main window).
    // A new known version must recover even after same-mode reconnects;
    // ordinary /info refreshes keep the version and need no new queries.
    if (!stopTradeSubscriptionMode) {
        let version = getServerModeVersion();
        stopTradeSubscriptionMode = subscribeServerInfo(() => {
            const next = getServerModeVersion();
            if (next === version) return;
            version = next;
            // 重連、重啟（換 instance）或換模式：舊的回報訂閱重試作廢，下面重新訂閱時再判斷
            cancelPaperReportRetries();
            if (typeof knownServerInfo()?.simulation !== 'boolean') return;
            void refreshTradingStateForModeChange();
            if (tradeSubscriptionInFlight) tradeSubscriptionModeQueued = true;
            else void subscribeTradeReports().catch(() => undefined);
        });
    }
    if (tradeSubscriptionInFlight) return tradeSubscriptionInFlight;
    // No healthy server confirmed by boot (not started, stopped, still
    // warming up): a subscription can only fail on the connection, which is
    // not a report problem. Send nothing and say nothing; the trading store
    // subscribes once boot confirms the server.
    if (!serverReadsReady()) return Promise.reject(new Error('伺服器尚未就緒'));
    // instance 要在送出前記下：回應回來時 sidecar 可能已換掉（#507）
    const instance = knownServerInfo()?.instance_id;
    const run = Promise.resolve().then(async () => {
        const retryFailures: unknown[] = [];
        const sent = new Set<string>();
        let modeChangedBeforeDispatch = false;
        async function check(accounts: Account[], mayRestart: boolean): Promise<void> {
            const query = createAccountQuery();
            const tradable = accounts.filter(a => canTrade(a));
            const keys = tradable.map(accountKeyOf);
            prunePaperReport(keys);
            for (const account of tradable) {
                const key = accountKeyOf(account);
                if (sent.has(key)) continue;
                // 等健康檢查期間這個帳戶的背景重試可能已結束：那時就不再送出（重複訂閱，sw#183）
                const wasRetrying = isPaperReportRetrying(key);
                let subscribed = false;
                try {
                    const health = await query.read(account.account_type as 'S' | 'F', account,
                        current => fetchTradeCacheHealth(current.account_type as 'S' | 'F', current));
                    query.assertCurrent();
                    subscribed = !health.reasons.some(r => r.reason === 'NotSubscribed');
                } catch {
                    // Pre-1.7.6 sidecar or a transient health read failure.
                }
                let current: Account;
                try {
                    query.assertCurrent();
                    current = query.account(account.account_type as 'S' | 'F', account);
                } catch (error) {
                    // Late /info may have queued a fresh pass. A list change alone
                    // has no such listener: recheck the latest accounts once.
                    if (query.version !== getServerModeVersion()) {
                        modeChangedBeforeDispatch = true;
                    } else if (mayRestart && serverReadsReady() && sameInstance(instance)) {
                        const latest = getAccountState().accounts;
                        if (latest !== accounts && latest.some(canTrade)) return check(latest, false);
                    }
                    throw error;
                }
                // 已訂閱（例如 sidecar 自己接回來）：之前的重試與未接上狀態作廢（#507）
                if (subscribed) { settlePaperReport(key); continue; }
                // 這個帳戶正在自動重試、或剛重試完：不重疊送出，以重試的結果為準
                if (wasRetrying || isPaperReportRetrying(key)) continue;
                try {
                    await subscribeTradeEvents(current);
                } catch (error) {
                    if (!serverReadsReady() || !sameInstance(instance)) throw error;
                    // Only a dispatch blocked by the mode guard is superseded.
                    // Keep the original error if the request actually failed.
                    if (query.version !== getServerModeVersion()) {
                        modeChangedBeforeDispatch = typeof error === 'object' && error !== null
                            && 'subscriptionNotStarted' in error && error.subscriptionNotStarted === true;
                        throw error;
                    }
                    query.assertCurrent();
                    if (paperMode()) {
                        if (isPaperReportNotConfirmedError(error)) {
                            // 503：paper 回報服務沒及時確認，用同一個 token 在背景重試；其他帳戶照常訂閱
                            startPaperReportRetry(key, paperRetryAttempt(current, query.version, instance ?? knownServerInfo()?.instance_id), e => {
                                notifySubscribeFailure(e);
                                if (typeof e === 'object' && e !== null) notifiedErrors.add(e);
                                retryFailures.push(e);
                            });
                            continue;
                        }
                        if (isPaperSessionInvalidError(error)) markPaperReportDown(key);
                    }
                    throw error;
                }
                sent.add(key);
                markPaperReportUp(key);
            }
            // only a subscribe the server accepted re-arms the notices: a run
            // where every account was already subscribed proves nothing (#507)
            if (sent.size) rearmSubscribeNotices();
            // 以結束時的狀態為準：等待期間其他帳戶的重試可能已經成功，或已經放棄
            if (retryFailures.length && !keys.some(key => paperReportAccountStatus(key))) throw retryFailures[0];
            if (keys.some(key => paperReportAccountStatus(key))) throw paperReportPendingError();
        }
        try {
            // An empty response during startup does not mean there is
            // nothing to subscribe to. Retry once, then use retained rows.
            const rows = await loadAccountsShared();
            if (!rows.length) await loadAccountsShared();
            await check(rows.length ? rows : getAccountState().accounts, true);
        } catch (error) {
            if (modeChangedBeforeDispatch && willRerunTradeSubscription()) throw error;
            // the server went away or was replaced meanwhile (stopped or restarting):
            // the outcome belongs to the old sidecar, say nothing (#507)
            if (!serverReadsReady() || !sameInstance(instance)) throw error;
            if (!(typeof error === 'object' && error !== null && notifiedErrors.has(error))) notifySubscribeFailure(error);
            throw error;
        } finally {
            // No promise turn between suppressing a notice and starting the queued check.
            tradeSubscriptionInFlight = null;
            const rerun = willRerunTradeSubscription();
            tradeSubscriptionModeQueued = false;
            if (rerun) void subscribeTradeReports().catch(() => undefined);
        }
    });
    tradeSubscriptionInFlight = run;
    return run;
}
import.meta.hot?.dispose(() => { stopTradeSubscriptionMode?.(); disposePaperReportRetries(); });
