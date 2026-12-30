// src/lib/tauri.ts — desktop bridge: sidecar server management, popout
// windows, auto-updates. Every entry point is a no-op in the browser.

import type { DownloadEvent } from '@tauri-apps/plugin-updater';
import {
    type ApiScheme,
    DEFAULT_PORT,
    EXPECTED_SERVER_VERSION,
    sameServerVersion,
    LEGACY_PORT,
    blockForeignServerPort,
    foreignServerPortBlocked,
    getApiBase,
    getDevServerPort,
    getApiPort,
    getApiScheme,
    getServerPid,
    getSpawnPort,
    isTauri,
    setApiPort,
    setApiScheme,
    setServerPid,
    setSpawnPort,
} from './runtime';
import {
    getStoredSpawnKeyHash,
    setStoredSpawnKeyHash,
    shouldForceRespawn,
} from './spawn-keys';
import {
    harnessOwnershipCompatible,
    recoverHarnessOwnership,
} from './sidecar-ownership';
import { notify } from './trade';
import {
    type ForeignVerdict,
    foreignServerVerdict,
    hashPerson,
    knownPersonHash,
    recordOwnIdentity,
} from './server-adoption';
import { FAST_START_SCHEDULE, STOP_SCHEDULE, pollDelay, pollUntil, throttled } from './poll-until';
import { serverHealthReady } from './server-health';
import { BINARY_PROBLEM_TEXT, classifyServerStart, redactLogLine, type BinaryProblem, type ServerStartError, type StartFailureStage } from './server-start-error';
import { startLoginWait } from './login-wait';
import { serverIdentityVerified, serverReadsReady, setServerIdentityVerified } from './server-identity';
import {
    boundPorts,
    freePortAfterStop,
    waitForRememberedSpawn,
} from './startup-probes';

const PROCESS_ALIVE_INTERVAL_MS = 1500;

// native helpers for the start path; a missing command (older shell) or IPC
// failure must never read as "the process died" or "the port is free"
// one shared import for the fan-out below (14 concurrent find_free_port)
let coreModule: Promise<typeof import('@tauri-apps/api/core')> | null = null;
const core = () => (coreModule ??= import('@tauri-apps/api/core'));
async function processAlive(pid: number): Promise<boolean> {
    const { invoke } = await core();
    return invoke<boolean>('process_alive', { pid }).catch(() => true);
}
async function findFreePort(preferred: number): Promise<number> {
    const { invoke } = await core();
    return invoke<number>('find_free_port', { preferred });
}

// when we last stopped our own server: its port may need a moment before it
// is bindable again (replaces the fixed 1.2 s restart sleep)
let lastOwnStopAt = 0;
const RECENT_STOP_MS = 10_000;
import {
    endTiming,
    markStage,
    peekActiveTiming,
    subscribeTiming,
} from './startup-timing';
import { loadDesktopSettings, saveDesktopSettings, importCredentialEnv, type DesktopSettings, type CredentialEnvironment } from './desktop-credentials';
export { loadDesktopSettings, reloadDesktopSettings, saveDesktopSettings, saveCredentialProfile, selectCredentialProfile, deleteCredentialProfile, logoutCredentialProfile, EMPTY_DESKTOP_SETTINGS } from './desktop-credentials';
export type { DesktopSettings, CredentialProfile, CredentialDraft } from './desktop-credentials';
import { isChildWindow } from './window-role';
import { newPopoutWindowId } from './flash-account';

export { isTauri } from './runtime';
export {
    isAgentHarnessEnabled,
    subscribeAgentHarnessEnabled,
} from './agent-harness-state';
export { harnessOwnershipCompatible } from './sidecar-ownership';

// poll /health until the broker session is usable, then reload — used after a fresh start so
// every panel bootstraps cleanly instead of racing a server that's still
// warming up (login + CA activation + contract load). The first check runs
// immediately: by the time serverStart returns, /info already answered, so
// the old 2 s head start was pure dead time (issue #142).
//
// Only one wait at a time: a newer call, or a new timing run (the user
// clicked restart/stop/switch meanwhile), cancels this one — its timeout
// must neither close the newer run nor reload the page under it.
let healthWait: AbortController | null = null;
// Resolves true when it triggered the reload, false when it timed out or
// was cancelled.
export function reloadWhenHealthy(
    timeoutMs = 90_000,
    onTimeout?: () => void,
): Promise<boolean> {
    healthWait?.abort();
    const wait = new AbortController();
    healthWait = wait;
    const runId = peekActiveTiming()?.id;
    const off = subscribeTiming(() => {
        const active = peekActiveTiming();
        if (active && active.id !== runId) wait.abort();
    });
    markStage('wait-health', undefined, { runId });
    return (async () => {
        try {
            const res = await pollUntil(
                async (_attempt, signal) => {
                    const { fetchHealth } = await import('./shioaji');
                    const health = await fetchHealth({ signal });
                    return serverHealthReady(health) ? true : undefined;
                },
                { timeoutMs, attemptTimeoutMs: 5000, signal: wait.signal },
            );
            if (res.cancelled) return false;
            if (res.timedOut) {
                endTiming('failed', `health not ok after ${res.attempts} polls`, {
                    runId,
                });
                onTimeout?.();
                return false;
            }
            markStage('healthy', `polls=${res.attempts}`, { runId });
            markStage('reload', undefined, { runId });
            markTrayReadyOnReload();
            window.location.reload();
            return true;
        } finally {
            off();
            if (healthWait === wait) healthWait = null;
        }
    })();
}

const TRAY_READY_KEY = 'shioaji:tray-ready-after-reload';

export function markTrayReadyOnReload(): void {
    if (!isTauri || isChildWindow()) return;
    try { sessionStorage.setItem(TRAY_READY_KEY, '1'); } catch { /* storage may be unavailable */ }
}

export function consumeTrayReadyOnReload(): boolean {
    if (!isTauri || isChildWindow()) return false;
    try {
        const ready = sessionStorage.getItem(TRAY_READY_KEY) === '1';
        sessionStorage.removeItem(TRAY_READY_KEY);
        return ready;
    } catch { return false; }
}

export type TrayStatus = 'idle' | 'cold' | 'boot' | 'ready' | 'conn' | 'think' | 'order' | 'filled' | 'error';

export function setTrayStatus(status: TrayStatus): void {
    if (!isTauri || isChildWindow()) return;
    void import('@tauri-apps/api/core').then(({ invoke }) =>
        invoke('set_tray_status', {
            status,
            reduceMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        }),
    ).catch(() => undefined);
}

// ---- shioaji server sidecar ----

export interface ServerStatus {
    running: boolean;
    pid?: number;
    port?: number;
    healthy?: boolean;
    simulation?: boolean;
    version?: string;
    scheme?: ApiScheme;
    agentHarnessEnabled?: boolean;
}

export interface SidecarResult {
    ok: boolean;
    output: string;
}

// the CLI emits ANSI color escapes even when piped (sinotrade/shioaji#206)
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

// `shioaji server start` runs the server in the FOREGROUND — it never exits,
// so awaiting execute() hangs the UI on 啟動中 forever. Spawn it instead and
// poll health to know when it's actually up; surface the captured log only if
// the process dies with an error before the server answers.
//
// The spawn itself happens on the RUST side with output routed to a file:
// a plugin-shell spawn streams every output line through a webview channel,
// and the boot flow reloads the page right after the server turns healthy —
// the dead channel then ate a "Couldn't find callback" warning per line for
// the rest of the session, degrading WKWebView IPC until健康 servers got
// restarted by their own watchdog (2026-08-07 盤中).
async function spawnServer(
    args: string[],
    env: Record<string, string>,
    port: number,
    scheme: ApiScheme = 'http',
    agentHarnessEnabled = true,
    credentialRevision: string | null = null,
): Promise<SidecarResult & { stage?: StartFailureStage }> {
    const fullEnv = { NO_COLOR: '1', ...env };
    const { invoke } = await import('@tauri-apps/api/core');
    markStage('spawn', `port=${port} ${args.includes('--production') ? 'prod' : 'sim'}`);
    const startedAt = Date.now();
    let pid: number;
    try {
        setTrayStatus('boot');
        const receipt = await invoke<{ pid: number; credentialRevision: string }>('spawn_server', {
            args,
            env: fullEnv,
            port,
            agentHarnessEnabled,
            credentialRevision,
        });
        pid = receipt.pid;
        setStoredSpawnKeyHash(receipt.credentialRevision);
    } catch (e) {
        // the native refusal names its cause (an unusable bundled sidecar
        // also writes it to this port's log); keep it verbatim to classify
        return { ok: false, output: `啟動失敗：${String(e)}`, stage: 'spawn' };
    }
    setServerPid(pid);
    setSpawnPort(port);
    // the listener binds only after login + contract load; probe at once,
    // then quickly, backing off to 1 s (was: first probe after 1.5 s, then
    // every 1.5 s)
    markStage('wait-listener');
    // /info on the fast schedule; process_alive (PowerShell per call on
    // Windows) no more often than the old 1.5 s loop did
    const alive = throttled(
        () =>
            invoke<boolean>('process_alive', { pid }).catch(
                () => true, // transient IPC failure must not read as "died"
            ),
        PROCESS_ALIVE_INTERVAL_MS,
        true,
    );
    const waited = await pollUntil<'up' | 'died'>(
        async () => {
            if (await probeInfo(port, scheme)) return 'up';
            return (await alive()) ? undefined : 'died';
        },
        { timeoutMs: 45_000 },
    );
    if (waited.value === 'up') {
        markStage('listener-up', `polls=${waited.attempts}`);
        // The listener already answered. Reading the startup log through
        // plugin-fs can take seconds and held back the first health check.
        // Only production needs that log here to surface CA activation
        // failures; simulation has no CA to validate.
        return { ok: true, output: args.includes('--production') ? await readServerLog(port, startedAt) : '' };
    }
    if (waited.value === 'died') {
        setServerPid(null);
        return { ok: false, output: await readServerLog(port, startedAt), stage: 'died' };
    }
    return {
        ok: false,
        output: `${await readServerLog(port, startedAt)}\n啟動逾時（45 秒未就緒）`.trim(),
        stage: 'timeout',
    };
}

export async function nativeOwnsHarnessSidecar(port: number): Promise<boolean> {
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<boolean>('agent_harness_sidecar_owned', { port });
    } catch {
        return false;
    }
}

// Agent Harness ownership recovery — after a crash/force-quit the next app
// launch ADOPTS the healthy orphan sidecar (good for plain trading), but the
// harness signing boundary is process-local, so every harness entry point
// dead-ends with 「需要目前 App instance 自己啟動的…」 until the server is
// respawned by THIS process. Restart through serverStart: its harnessMismatch
// branch stops the unowned daemon only with full is-shioaji ownership proof
// (foreign servers are refused, fail-closed) and spawns fresh natively.
// Single-flight so a settings toggle and an agent start racing each other
// (or a boot-time restore) never stack concurrent respawns.
let harnessRecoveryInFlight: Promise<StartResult | null> | null = null;
let harnessRecoveryReloaded = false;
let harnessFailureWatch: object | null = null;
/** Keeps watching, without a time limit, until a server matching the saved
 *  settings is healthy, then reloads so boot verifies it. Use as the
 *  onTimeout of reloadWhenHealthy: until boot verifies a server this page
 *  sends no trading reads, so a page kept after the 90 s wait must not stay
 *  dark once a slow server comes up. */
export function reloadIfConfiguredServerHealthy(): void {
    if (harnessFailureWatch || isChildWindow()) return;
    const watch = {};
    harnessFailureWatch = watch;
    const runId = peekActiveTiming()?.id;
    const off = subscribeTiming(() => {
        const active = peekActiveTiming();
        if (active && active.id !== runId) {
            if (harnessFailureWatch === watch) harnessFailureWatch = null;
            off();
        }
    });
    let attempt = 0;
    const check = async () => {
        if (harnessFailureWatch !== watch) return;
        if (serverIdentityVerified()) {
            harnessFailureWatch = null;
            off();
            return;
        }
        try {
            const settings = await loadDesktopSettings();
            const status = await serverStatus(async (candidate) => {
                if (!candidate.healthy || candidate.simulation !== !settings.production) return false;
                if (EXPECTED_SERVER_VERSION && candidate.version && !sameServerVersion(candidate.version, EXPECTED_SERVER_VERSION)) return false;
                const scheme = candidate.scheme ?? 'http';
                if (settings.httpsEnabled
                    ? scheme !== 'https' && await localTlsCertExists()
                    : scheme !== 'http') return false;
                if (!harnessOwnershipCompatible(settings.agentHarnessEnabled,
                    !!candidate.port && await nativeOwnsHarnessSidecar(candidate.port))) return false;
                // another program's server: the same environment and account only (#285)
                if (await foreignServerCheck(candidate, settings)) return false;
                // CA only gates ordering: a page that cannot read yet reloads once the
                // server is healthy even with CA inactive (boot then opens reads only);
                // a page that already reads waits for CA before reloading again.
                return !settings.production || !settings.caPath || !serverReadsReady() ||
                    (!!candidate.port && await caActive(candidate.port, scheme));
            });
            if (harnessFailureWatch !== watch || !status?.running) return;
            harnessFailureWatch = null;
            off();
            if (status.port) setApiPort(status.port);
            if (status.scheme) setApiScheme(status.scheme);
            window.location.reload(); // boot verifies again before lifting the gate
        } catch {
            // Keep the mutation gate closed when identity cannot be proven.
        } finally {
            if (harnessFailureWatch === watch) {
                window.setTimeout(check, pollDelay(++attempt, FAST_START_SCHEDULE));
            }
        }
    };
    void check();
}
export function ensureHarnessOwnedServer(opts: { deferReload?: boolean } = {}): Promise<StartResult | null> {
    if (!harnessRecoveryInFlight) {
        harnessRecoveryInFlight = recoverHarnessOwnership({
            nativeOwned: () => nativeOwnsHarnessSidecar(getApiPort()),
            loadSettings: loadDesktopSettings,
            restart: async () => {
                setServerIdentityVerified(false);
                const settings = await loadDesktopSettings();
                return serverStart({ ...settings, agentHarnessEnabled: true });
            },
        }).finally(() => {
            harnessRecoveryInFlight = null;
        });
    }
    return harnessRecoveryInFlight.then((res) => {
        if (res && !opts.deferReload && !harnessRecoveryReloaded) {
            harnessRecoveryReloaded = true;
            void reloadWhenHealthy(90_000, reloadIfConfiguredServerHealthy);
        }
        return res;
    }).catch((error) => {
        if (!serverIdentityVerified()) void reloadIfConfiguredServerHealthy();
        throw error;
    });
}

// Pro's native shell captures stdout/stderr in ~/.shioaji/sjpro-server-<port>.log.
// SDK 1.7.9 also writes daily logs, while keeping its terminal output —
// read it back for error surfacing and the CA-activation warning scan
export async function serverLogPath(port: number): Promise<string> {
    const { homeDir, join } = await import('@tauri-apps/api/path');
    return join(await homeDir(), '.shioaji', `sjpro-server-${port}.log`);
}

/** Open the folder of the sidecar start logs (fixed natively: ~/.shioaji). */
export async function openServerLogFolder(): Promise<void> {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke<string>('open_server_log_folder');
}

async function readServerLog(port: number, startedAt: number): Promise<string> {
    try {
        const { readTextFile, stat } = await import('@tauri-apps/plugin-fs');
        const path = await serverLogPath(port);
        // Skip a previous capture only when clearly stale, allowing for coarse timestamps.
        try {
            const { mtime } = await stat(path);
            if (mtime && mtime.getTime() < startedAt - 2000) return '';
        } catch {
            // Older shells may allow reading the log without granting stat.
        }
        const text = await readTextFile(path);
        return redactLogLine(text.replace(ANSI_RE, '').trim()).slice(-4000);
    } catch {
        return '';
    }
}

// Ports a shioaji server could be answering on: whatever the app last used,
// the app default, and the CLI default (a user-run `shioaji server` daemon).
function candidatePorts(): number[] {
    if (getDevServerPort()) return [getDevServerPort()!];
    return [...new Set([getApiPort(), DEFAULT_PORT, LEGACY_PORT])];
}

// ---- 本機 HTTPS（mkcert 憑證）----
// The sidecar (shioaji ≥1.7.2) serves HTTPS with HTTP/2 when
// SJ_HTTP_TLS_CERT/KEY point at a certificate. mkcert is BUNDLED as a
// second sidecar (binaries/mkcert) so users never install anything — one
// click generates a local CA + a localhost / 127.0.0.1 / ::1 leaf under
// ~/.shioaji/tls (the upstream-documented location). The only interaction
// left is the OS-native trust dialog, which by design must be the user's
// own click (macOS asks for the login password, Windows shows a confirm).

const IS_WINDOWS =
    typeof navigator !== 'undefined' &&
    /Win/i.test(navigator.platform || navigator.userAgent);
const IS_MAC =
    typeof navigator !== 'undefined' &&
    /Mac/i.test(navigator.platform || navigator.userAgent);

async function tlsPaths(): Promise<{ dir: string; cert: string; key: string }> {
    const { homeDir, join } = await import('@tauri-apps/api/path');
    const home = await homeDir();
    const dir = await join(home, '.shioaji', 'tls');
    return {
        dir,
        cert: await join(dir, 'localhost.pem'),
        key: await join(dir, 'localhost-key.pem'),
    };
}

export async function localTlsCertExists(): Promise<boolean> {
    if (!isTauri) return false;
    try {
        const { exists } = await import('@tauri-apps/plugin-fs');
        const p = await tlsPaths();
        return (await exists(p.cert)) && (await exists(p.key));
    } catch {
        return false;
    }
}

// run a user shell command through the already-scoped agent-sh/agent-cmd
// shell entries (same mechanism the AI agent uses)
async function runUserShell(script: string): Promise<SidecarResult> {
    const { Command } = await import('@tauri-apps/plugin-shell');
    const cmd = IS_WINDOWS
        ? Command.create('agent-cmd', ['/C', script])
        : Command.create('agent-sh', ['-c', script]);
    const out = await cmd.execute();
    const text = `${out.stdout}\n${out.stderr}`.replace(ANSI_RE, '').trim();
    return { ok: out.code === 0, output: text };
}

// run the bundled mkcert sidecar
async function runMkcert(args: string[]): Promise<SidecarResult> {
    try {
        const { Command } = await import('@tauri-apps/plugin-shell');
        const out = await Command.sidecar('binaries/mkcert', args).execute();
        const text = `${out.stdout}\n${out.stderr}`.replace(ANSI_RE, '').trim();
        return { ok: out.code === 0, output: text };
    } catch (e) {
        // dev builds without scripts/fetch-mkcert.sh, or a broken bundle —
        // name the path and why (missing, 0 bytes, not executable)
        return { ok: false, output: `MKCERT_SIDECAR_MISSING: ${(await mkcertProblem()) ?? String(e)}` };
    }
}

type BundledBinaryStatus = { binary: string; path: string | null; problem: BinaryProblem | null };
async function mkcertProblem(): Promise<string | null> {
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const all = await invoke<BundledBinaryStatus[]>('bundled_binaries_status');
        const mk = all.find((b) => b.binary === 'mkcert');
        return mk?.problem ? `${mk.path ?? 'mkcert'}（${BINARY_PROBLEM_TEXT[mk.problem]}）` : null;
    } catch {
        return null; // older native shell without the command
    }
}

// make the OS trust the mkcert local CA, so both the WKWebView and the
// Rust HTTP layer (rustls-tls-native-roots) accept the leaf. Idempotent.
async function ensureCaTrusted(leafCert: string): Promise<SidecarResult> {
    if (IS_WINDOWS) {
        // mkcert -install on Windows writes to the CurrentUser Root store —
        // no admin needed; Windows itself pops the confirm dialog once and
        // mkcert skips silently when the CA is already installed.
        return runMkcert(['-install']);
    }
    if (IS_MAC) {
        // already trusted (System or login keychain)? then no dialog at all
        const verify = await runUserShell(
            `security verify-cert -c "${leafCert}" >/dev/null 2>&1`,
        );
        if (verify.ok) return { ok: true, output: '' };
        // mkcert -install would shell out to sudo (no TTY here) — instead
        // trust the CA in the *user* domain, which pops the native
        // "Certificate Trust Settings" password dialog and needs no admin.
        const caroot = await runMkcert(['-CAROOT']);
        if (!caroot.ok) return caroot;
        const add = await runUserShell(
            `security add-trusted-cert -r trustRoot -k "$HOME/Library/Keychains/login.keychain-db" "${caroot.output}/rootCA.pem"`,
        );
        if (!add.ok) return { ok: false, output: 'TRUST_DECLINED' };
        const recheck = await runUserShell(
            `security verify-cert -c "${leafCert}" >/dev/null 2>&1`,
        );
        return recheck.ok
            ? { ok: true, output: '' }
            : { ok: false, output: 'TRUST_DECLINED' };
    }
    // Linux: the system trust store needs root (update-ca-certificates) and
    // webkit2gtk only reads the system bundle — try, and hand over a manual
    // step when it fails. Pre-existing certs are assumed already trusted.
    const inst = await runMkcert(['-install']);
    return inst.ok ? inst : { ok: false, output: 'LINUX_MANUAL_TRUST' };
}

// generate + trust a local certificate using the bundled mkcert — fully
// automatic; at most one OS-native trust dialog on first enable.
export async function ensureLocalTlsCert(): Promise<SidecarResult> {
    if (!isTauri) return { ok: false, output: '桌面版限定' };
    const p = await tlsPaths();
    const had = await localTlsCertExists();
    if (!had) {
        const { mkdir } = await import('@tauri-apps/plugin-fs');
        await mkdir(p.dir, { recursive: true });
        // first run also creates the local CA in mkcert's default CAROOT —
        // shared with any pre-existing user mkcert install
        const gen = await runMkcert([
            '-cert-file', p.cert,
            '-key-file', p.key,
            'localhost', '127.0.0.1', '::1',
        ]);
        if (!gen.ok) return gen;
        if (!(await localTlsCertExists())) return { ok: false, output: gen.output };
    }
    // always re-check trust: cert files alone don't prove the CA is trusted,
    // and an untrusted CA is exactly what causes enable-then-restart loops
    if (!IS_WINDOWS && !IS_MAC && had) return { ok: true, output: '' };
    return ensureCaTrusted(p.cert);
}

// The CLI's `server status` only knows daemonized servers — a foreground
// `server start` (which is how this app spawns it) never appears there, and
// its state file goes stale. Ground truth is therefore an HTTP probe of the
// candidate ports; the CLI registry is only consulted as a last resort for
// daemons living on some other port.
export async function serverStatus(
    accept?: (status: ServerStatus) => Promise<boolean>,
): Promise<ServerStatus | null> {
    if (!isTauri) return null;
    const ports = candidatePorts();
    // probe all candidates at once but decide in order, returning as soon as
    // the first-in-order hit is known: when the App's own port answers
    // (every post-start reload), don't also wait for the refused http+https
    // probes of 8080 (issue #142: boot probe 2.2–2.5 s natively)
    const pending = ports.map((p) => probeInfoEither(p));
    for (const [i, port] of ports.entries()) {
        const hit = await pending[i];
        if (!hit) continue;
        const status: ServerStatus = {
            running: true,
            port,
            healthy: await probeHealthy(port, hit.scheme),
            simulation: hit.info.simulation,
            version: hit.info.version,
            scheme: hit.scheme,
            agentHarnessEnabled: hit.info.agentHarnessEnabled,
            // only claim a pid for the server we spawned — an attached
            // external server has an unknown pid, and showing our stale
            // record for it is misleading
            pid:
                getSpawnPort() === port
                    ? (getServerPid() ?? undefined)
                    : undefined,
        };
        if (!accept || await accept(status)) return status;
    }
    if (getDevServerPort()) return { running: false };
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const st = await invoke<ServerStatus>('sidecar_server_status');
        if (st.running && st.port && !ports.includes(st.port)) {
            const hit = await probeInfoEither(st.port);
            if (hit) {
                const status: ServerStatus = {
                    running: true,
                    port: st.port,
                    healthy: await probeHealthy(st.port, hit.scheme),
                    simulation: hit.info.simulation,
                    version: hit.info.version,
                    scheme: hit.scheme,
                    agentHarnessEnabled: hit.info.agentHarnessEnabled,
                    pid: st.pid,
                };
                if (!accept || await accept(status)) return status;
            }
        }
    } catch {
        // sidecar missing / failed
    }
    return { running: false };
}

// Plaintext localhost probes use the webview first; HTTPS and fallbacks use
// plugin-http with rustls-tls-native-roots. If Rust rejects a cert trusted
// only by the login keychain, fall back to the webview's OS networking stack.
async function probeFetch(
    url: string,
    timeoutMs: number,
): Promise<Response> {
    // The webview already reaches the local HTTP API for every panel. At
    // startup the plugin-http queue can take several seconds to answer even
    // while that API is healthy, delaying (or falsely failing) /info and
    // /health. Use the same fast path as the panels for plaintext localhost;
    // retain the native client for a CLI with restrictive CORS or HTTPS.
    if (url.startsWith('http://127.0.0.1:')) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), Math.min(timeoutMs, 1500));
        try {
            return await fetch(url, { signal: controller.signal });
        } catch {
            // Native fallback below.
        } finally {
            window.clearTimeout(timer);
        }
    }
    try {
        return await tauriFetchWithTimeout(url, timeoutMs);
    } catch (err) {
        if (url.startsWith('https://')) {
            const controller = new AbortController();
            const timer = window.setTimeout(
                () => controller.abort(),
                timeoutMs,
            );
            try {
                return await fetch(url, {
                    signal: controller.signal,
                });
            } catch (err2) {
                throw err2;
            } finally {
                window.clearTimeout(timer);
            }
        }
        throw err;
    }
}

// is a shioaji HTTP server answering on this port? (null = no / not shioaji)
async function probeInfo(
    port: number,
    scheme: ApiScheme = getApiScheme(),
): Promise<{
    version: string;
    simulation: boolean;
    agentHarnessEnabled: boolean;
} | null> {
    try {
        // generous timeout: at boot the plugin-http queue is congested and
        // a tight 1.5s deadline cancelled probes against LIVE servers —
        // "Request cancelled" read as 未運行 and the watchdog restarted a
        // perfectly healthy daemon (2026-08-07 盤中實錄)
        const res = await probeFetch(
            `${scheme}://127.0.0.1:${port}/api/v1/info`,
            5000,
        );
        if (!res.ok) return null;
        const info = (await res.json()) as {
            version?: string;
            simulation?: boolean;
            agent_harness?: { enabled?: boolean };
        };
        if (
            typeof info.version === 'string' &&
            typeof info.simulation === 'boolean'
        ) {
            return {
                version: info.version,
                simulation: info.simulation,
                agentHarnessEnabled: info.agent_harness?.enabled === true,
            };
        }
    } catch {
        // not answering
    }
    return null;
}

// probe both schemes (preferred first) — the listener is either plaintext or
// TLS, and around 本機 HTTPS transitions the persisted scheme can lag what
// the running server actually speaks
async function probeInfoEither(
    port: number,
    preferred: ApiScheme = getApiScheme(),
): Promise<{
    info: {
        version: string;
        simulation: boolean;
        agentHarnessEnabled: boolean;
    };
    scheme: ApiScheme;
} | null> {
    const other: ApiScheme = preferred === 'https' ? 'http' : 'https';
    for (const scheme of [preferred, other]) {
        const info = await probeInfo(port, scheme);
        if (info) return { info, scheme };
    }
    return null;
}

async function probeHealthy(
    port: number,
    scheme: ApiScheme = getApiScheme(),
): Promise<boolean> {
    try {
        const res = await probeFetch(
            `${scheme}://127.0.0.1:${port}/api/v1/health`,
            5000,
        );
        if (!res.ok) return false;
        // The server can answer 200 while its upstream session is dead or
        // recovering; the body decides readiness. "degraded" (token renewal
        // due) remains usable and must not cause restart churn.
        const body = (await res.json()) as { status?: string; session_recovering?: boolean };
        return serverHealthReady(body);
    } catch {
        return false;
    }
}

// is CA active on this daemon? production orders 400 without it. We only
// attach to / keep a daemon for production if its CA is live — otherwise the
// user sets CA in the app but the running daemon never had it (issue #1).
export async function caActive(
    port: number,
    scheme: ApiScheme = getApiScheme(),
): Promise<boolean> {
    try {
        const accRes = await probeFetch(
            `${scheme}://127.0.0.1:${port}/api/v1/auth/accounts`,
            2000,
        );
        if (!accRes.ok) return false;
        const accts = (await accRes.json()) as { person_id?: string }[];
        const pid = accts[0]?.person_id;
        if (!pid) return false;
        const caRes = await probeFetch(
            `${scheme}://127.0.0.1:${port}/api/v1/auth/ca_expiretime?person_id=${encodeURIComponent(pid)}`,
            2000,
        );
        if (!caRes.ok) return false; // 400 "CA not activated"
        const ca = (await caRes.json()) as { expire_time?: string };
        return !!ca.expire_time && new Date(ca.expire_time).getTime() > Date.now();
    } catch {
        return false;
    }
}

// The person a server is logged into, hashed (#285) — null when it cannot
// be read (still logging in, no accounts, not answering).
export async function serverPersonHash(
    port: number,
    scheme: ApiScheme = getApiScheme(),
): Promise<string | null> {
    try {
        const res = await probeFetch(`${scheme}://127.0.0.1:${port}/api/v1/auth/accounts`, 2000);
        if (!res.ok) return null;
        const accts = (await res.json()) as { person_id?: unknown }[];
        const pid = Array.isArray(accts) ? accts[0]?.person_id : undefined;
        return typeof pid === 'string' ? await hashPerson(pid) : null;
    } catch {
        return null;
    }
}

/**
 * Is this server one this App started? Its spawn record must name the port
 * AND the spawned process must still be alive (or the native shell owns it
 * in this App process) — a record left behind by a sidecar that exited
 * proves nothing about whoever listens on that port now (#285). The isolated
 * dev port (VITE_DEV_SERVER_PORT, dev and QA builds only) counts as this App's: the
 * developer chose exactly that server for this dev App.
 */
export async function ownsServer(status: ServerStatus | null | undefined): Promise<boolean> {
    if (!status?.port) return false;
    if (getDevServerPort() === status.port) return true;
    if (getSpawnPort() !== status.port) return false;
    if (await nativeOwnsHarnessSidecar(status.port)) return true;
    const pid = getServerPid();
    if (!pid) return false;
    try {
        const { invoke } = await core();
        return await invoke<boolean>('process_alive', { pid });
    } catch {
        return false; // unknown is not ours
    }
}

/**
 * #285: a server this App did not start is adopted only in the configured
 * environment and on the account this App's own server logged into before.
 * `null` = adoptable (or it is this App's own server).
 */
export async function foreignServerCheck(
    status: ServerStatus,
    settings: Pick<DesktopSettings, 'credentialRevision' | 'production'>,
): Promise<ForeignVerdict | null> {
    if (!status.running || !status.port || await ownsServer(status)) return null;
    const keyHash = settings.credentialRevision;
    const known = knownPersonHash(keyHash);
    // the account is only read when the environment already matches
    const modeOk = status.simulation !== undefined && status.simulation !== settings.production;
    const personHash = modeOk && known ? await serverPersonHash(status.port, status.scheme ?? 'http') : null;
    return foreignServerVerdict(
        { port: status.port, simulation: status.simulation, personHash },
        { production: settings.production, knownPersonHash: known },
    );
}

/** Remember the account this App's OWN server is logged into, under the
 * keys it was started with — what a foreign server is compared against. */
export async function learnOwnIdentity(status: ServerStatus): Promise<void> {
    if (!status.port || !(await ownsServer(status))) return;
    const keyHash = getStoredSpawnKeyHash();
    if (!keyHash) return;
    recordOwnIdentity(keyHash, await serverPersonHash(status.port, status.scheme ?? 'http'));
}

// AbortSignal.timeout() cannot be cancelled after a request settles. With the
// Tauri HTTP plugin, its later abort event attempts to close an already-freed
// Rust resource and surfaces as an unhandled "resource id ... is invalid"
// rejection. Own the timer so successful probes clear it immediately.
// one shared import for the probe fan-outs (serverStatus, orphan sweep)
let httpModule: Promise<typeof import('@tauri-apps/plugin-http')> | null = null;
async function tauriFetchWithTimeout(url: string, timeoutMs: number) {
    const { fetch: tauriFetch } = await (httpModule ??= import('@tauri-apps/plugin-http'));
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await tauriFetch(url, { signal: controller.signal });
    } finally {
        window.clearTimeout(timer);
    }
}

export interface StartResult extends SidecarResult {
    port: number;
    attached: boolean; // an existing shioaji server was reused
    portChanged: boolean; // the app's API base moved — caller should reload
    /** the reused server was started by another program (checked, #285) */
    attachedExternal?: boolean;
    /** another program's server was found and NOT used (#285) */
    foreign?: { port: number; simulation: boolean | undefined; text: string };
    /** how a failed start ended (set only when ok is false) */
    stage?: StartFailureStage;
    /** why a failed start failed, for a specific message (ok false only) */
    error?: ServerStartError;
    /** the sidecar start log of a failed spawn */
    logPath?: string;
    /** a failed start's own output, without the explanatory notes appended
     * to `output` (an HTTP-fallback TLS note must not read as the cause) */
    failureOutput?: string;
}

type StartOptions = {
    // boot already probed the servers a moment ago: reuse that result
    // instead of a second identical round of probes (cold start)
    knownStatus?: ServerStatus | null;
    credentialRevision: string | null;
    production: boolean;
    caPath?: string;
    httpsEnabled?: boolean;
    agentHarnessEnabled?: boolean;
};

export async function serverStart(opts: StartOptions): Promise<StartResult> {
    const res = await startServerOnce(opts);
    if (res.ok) return res;
    const spawned = res.stage !== undefined && res.stage !== 'precheck';
    const error = classifyServerStart({ output: res.failureOutput ?? res.output, stage: res.stage, port: res.port });
    if (error.kind === 'login_limited') startLoginWait();
    return {
        ...res,
        error,
        ...(spawned ? { logPath: await serverLogPath(res.port).catch(() => undefined) } : {}),
    };
}

async function startServerOnce(opts: StartOptions): Promise<StartResult> {
    if (!opts.credentialRevision) {
        return { ok: false, output: '請先完成帳號設定並選擇使用中的帳號', port: getApiPort(), attached: false, portChanged: false, stage: 'precheck' };
    }
    // when production+CA is requested, a daemon is only good enough to reuse
    // if its CA is actually active — otherwise orders 400 (issue #1)
    const needsCa = !!opts.production && !!opts.caPath;
    // 本機 HTTPS is only honored when the mkcert certificate is in place —
    // otherwise fall back to plaintext with a warning instead of a dead TLS
    // listener the webview can't trust
    const tlsReady = !!opts.httpsEnabled && (await localTlsCertExists());
    const wantScheme: ApiScheme = tlsReady ? 'https' : 'http';

    // a shioaji server already answering (ours from a previous run, or the
    // user's own CLI daemon on :8080)? Attach only if it can actually trade
    // in the requested mode — a CA-less daemon here is exactly why
    // "加了 CA 還是 400" on the installed app.
    let st: ServerStatus | null;
    if (opts.knownStatus !== undefined) {
        st = opts.knownStatus;
    } else {
        markStage('probe');
        st = await serverStatus();
    }
    // a child we spawned may still be inside its login window: the 1.7.2
    // server binds its listener only AFTER login (~5-8s blind spot). Any
    // reload landing in that window used to see "not running", then the
    // pre-spawn reclaim killed the warming child by remembered pid — the
    // restart loop. Wait for the remembered spawn to surface instead.
    if (!st?.running && getServerPid() && getSpawnPort() && (!getDevServerPort() || getSpawnPort() === getDevServerPort())) {
        const spawnPort = getSpawnPort()!;
        const rememberedPid = getServerPid()!;
        // returns as soon as the warming spawn answers, or at once when the
        // remembered process no longer exists (App relaunch); up to 20 s
        markStage('wait-warming', `port=${spawnPort}`);
        const warm = await waitForRememberedSpawn({
            probe: () => probeInfoEither(spawnPort),
            alive: () => processAlive(rememberedPid),
        });
        const hit = warm.kind === 'answered' ? warm.hit : null;
        if (warm.kind === 'dead') {
            // nothing of ours is warming: drop the stale record so the
            // reclaim below never targets that (possibly recycled) pid
            setServerPid(null);
        }
        if (hit) {
            st = {
                running: true,
                port: spawnPort,
                healthy: await probeHealthy(spawnPort, hit.scheme),
                simulation: hit.info.simulation,
                version: hit.info.version,
                scheme: hit.scheme,
                agentHarnessEnabled: hit.info.agentHarnessEnabled,
                pid: getServerPid() ?? undefined,
            };
        }
        markStage('probe', `warming ${warm.kind} after ${warm.attempts} polls`);
    }
    if (!st?.running && !getDevServerPort()) {
        // an orphan of ours can sit on a fallback port with its record lost
        // (cleared web storage) — sweep the find_free_port windows (current
        // default + the pre-21322 legacy one) before piling yet another
        // server on top of it
        const win = [
            ...Array.from({ length: 9 }, (_, i) => DEFAULT_PORT + 1 + i),
            ...Array.from({ length: 5 }, (_, i) => LEGACY_PORT + 1 + i),
        ];
        // HTTP-probe only the ports something is actually bound to (was:
        // two probes on each of 14 ports, ~0.9 s natively on every start)
        markStage('sweep-orphans');
        const bound = await boundPorts(win, findFreePort);
        const toProbe = bound ?? win;
        const hits = await Promise.all(toProbe.map((p) => probeInfoEither(p)));
        const hit = toProbe.findIndex((_, i) => hits[i]);
        if (hit >= 0) {
            const port = toProbe[hit] as number;
            const found = hits[hit]!;
            st = {
                running: true,
                port,
                healthy: await probeHealthy(port, found.scheme),
                simulation: found.info.simulation,
                // without this the versionMismatch check below sees
                // undefined and adopts an old-version orphan
                version: found.info.version,
                scheme: found.scheme,
                agentHarnessEnabled: found.info.agentHarnessEnabled,
                pid: getServerPid() ?? undefined,
            };
        }
    }
    // another program's server that is not used (#285): never stopped,
    // never reclaimed — this App starts its own on a free port instead
    let foreign: StartResult['foreign'];
    if (st?.running && st.port) {
        const stScheme: ApiScheme = st.scheme ?? 'http';
        const modeMismatch =
            st.simulation !== undefined &&
            st.simulation === opts.production;
        // the listener speaks either plaintext or TLS — attaching across a
        // 本機 HTTPS toggle needs a restart to apply the new listener.
        // A running https listener while HTTPS is enabled is always right
        // (it serving TLS proves the cert exists — never re-check the cert
        // file for a live server, transient fs failures caused kill loops);
        // http while enabled only mismatches when the cert is ready to
        // switch to.
        const schemeMismatch = opts.httpsEnabled
            ? stScheme === 'http' && tlsReady
            : stScheme !== 'http';
        // version handshake: only attach to a server matching the bundled
        // sidecar version — API/UI 版本必須一致
        const versionMismatch =
            EXPECTED_SERVER_VERSION !== '' &&
            st.version !== undefined &&
            !sameServerVersion(st.version, EXPECTED_SERVER_VERSION);
        const nativeHarnessOwned = await nativeOwnsHarnessSidecar(st.port);
        const harnessMismatch = !harnessOwnershipCompatible(
            opts.agentHarnessEnabled === true,
            nativeHarnessOwned,
        );
        const external = getSpawnPort() !== st.port || harnessMismatch;
        // Harness authority belongs to one native App process and one
        // sidecar generation. Never adopt a healthy daemon from a previous
        // App instance: it verifies a different signing key.
        // 金鑰 hash 領養檢查 (issue #16): our OWN spawn may still be logged
        // into the credentials it was STARTED with — after a re-login with a
        // different API key, adopting it shows the old account's data. Only
        // our own server is checked (external servers are never ours to
        // judge), and shouldForceRespawn is deliberately one-sided: a missing
        // hash (upgrade user, cleared storage, no crypto.subtle) reads as
        // compatible so adoption proceeds exactly as before — never a new
        // restart loop. A forced respawn lands the new hash below, so the
        // check converges after a single restart.
        const currentKeyHash = opts.credentialRevision;
        const keyMismatch =
            !external &&
            shouldForceRespawn(getStoredSpawnKeyHash(), currentKeyHash);
        const caOk = !needsCa || (await caActive(st.port, stScheme));
        // not started by this App: the environment and the account must
        // match before it is used at all (#285)
        const ownRecord = await ownsServer(st);
        const foreignVerdict = ownRecord ? null : await foreignServerCheck(st, opts);
        if (
            st.healthy &&
            !modeMismatch &&
            !schemeMismatch &&
            caOk &&
            !versionMismatch &&
            !harnessMismatch &&
            !keyMismatch &&
            !foreignVerdict
        ) {
            // healthy, right mode, right version, CA live — just use it
            markStage('attach', `port=${st.port}`);
            if (foreignServerPortBlocked() === st.port) blockForeignServerPort(null);
            const schemeChanged = setApiScheme(stScheme);
            return {
                ok: true,
                output: ownRecord
                    ? `伺服器已在運行（port ${st.port}）`
                    : `已連上另一個程式啟動的${st.simulation ? '模擬' : '正式'}伺服器（port ${st.port}）`,
                port: st.port,
                attached: true,
                attachedExternal: !ownRecord,
                portChanged: setApiPort(st.port) || schemeChanged,
            };
        }
        if (!ownRecord || (versionMismatch && external)) {
            // 不是本 App 啟動的 server（另一個 App 的正式伺服器、使用者的
            // CLI、版本不符的舊 server…）——絕不停止它，也不接上；往下走，
            // 在別的 port 起本 App 自己的 server（#285）
            const why = foreignVerdict?.text ?? `:${st.port} 上另一個程式啟動的伺服器（${
                schemeMismatch ? `連線協定不符（server ${stScheme}，需 ${wantScheme}）`
                    : versionMismatch ? `版本不符（server ${st.version}，需 ${EXPECTED_SERVER_VERSION}）`
                    : !caOk ? 'CA 未啟用，正式環境無法下單'
                    : harnessMismatch ? '已開啟 Agent Harness，本 App 只使用自己啟動的伺服器'
                    : '狀態不健康'}），未連上，也不會停止它`;
            if (!ownRecord) {
                foreign = { port: st.port, simulation: st.simulation, text: why };
                markStage('attach', `foreign server not used, port=${st.port}`);
            }
        } else {
            // unhealthy, wrong mode/version, or CA not active — stop it and
            // start fresh with the requested settings instead of attaching
            // to a daemon that can't serve this build (v0.1.13
            // stuck-at-連線中 + the CA-less attach bug). serverStop kills
            // our remembered pid, so this also works for the foreground
            // servers the CLI daemon registry never sees.
            const stopped = await serverStop();
            if (!stopped.ok && (await probeInfo(st.port))) {
                // still answering — an external server we can't kill; tell
                // the user instead of piling a second server onto another
                // port
                const why = modeMismatch
                    ? '模式與設定不符'
                    : schemeMismatch
                      ? `連線協定不符（server ${stScheme}，需 ${wantScheme}）`
                      : harnessMismatch
                        ? 'Agent Harness 金鑰不屬於此 App instance'
                      : versionMismatch
                        ? `版本不符（server ${st.version}，需 ${EXPECTED_SERVER_VERSION}）`
                        : keyMismatch
                          ? 'API 金鑰已更換，需要重新登入'
                          : !caOk
                            ? 'CA 未啟用，正式環境無法下單'
                            : '狀態不健康';
                return {
                    ok: false,
                    output:
                        `:${st.port} 已有一個 shioaji server（${why}），且無法自動停止。\n` +
                        `${stopped.output}\n停止後再用本 App 啟動以套用設定。`.trim(),
                    port: st.port,
                    attached: false,
                    portChanged: false,
                    stage: 'precheck',
                };
            }
        }
    }

    // preferred port occupied by something else → first free port after it
    const preferredPort = getDevServerPort() ?? DEFAULT_PORT;
    let port = preferredPort;
    markStage('reclaim-port');
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        // nothing usable is answering, so any listener still bound on our
        // ports is a zombie orphan (SIGKILLed app → dead pipe → HTTP dead) —
        // reclaim our own before picking a port; foreign listeners refuse
        // the ownership check and find_free_port dodges them below
        for (const p of new Set(getDevServerPort() ? [preferredPort] : [getApiPort(), DEFAULT_PORT])) {
            if (foreign && p === foreign.port) continue; // another program's server
            // only a port this App spawned on is ever reclaimed: another
            // App's sidecar that is merely slow to answer is not a zombie
            // of ours (#285) — find_free_port below dodges it instead
            if (!getDevServerPort() && getSpawnPort() !== p) continue;
            // a server that answers is never a zombie: it is someone's (#285)
            if (await probeInfoEither(p)) continue;
            await invoke('kill_shioaji', {
                port: p,
                // our remembered pid only for the port it was spawned on
                pid: getSpawnPort() === p ? getServerPid() : null,
            }).catch(() => undefined);
        }
        setServerPid(null);
        // just after our own stop, give the old listener's port up to
        // 2.5 s to free up (checked at once, so usually no wait at all);
        // otherwise a single check as before
        const recentlyStopped = Date.now() - lastOwnStopAt < RECENT_STOP_MS;
        const picked = await freePortAfterStop(
            preferredPort,
            findFreePort,
            recentlyStopped ? 2500 : 0,
        );
        const free = picked.port;
        if (picked.attempts > 1) {
            markStage('reclaim-port', `port freed after ${picked.elapsedMs} ms`);
        }
        if (getDevServerPort() && free !== preferredPort) {
            return { ok: false, output: '隔離測試連接埠已被占用；不切換至其他伺服器', port: preferredPort, attached: false, portChanged: false, stage: 'precheck', ...(foreign ? { foreign } : {}) };
        }
        if (free > 0) port = free;
    } catch {
        // command unavailable — try the default and let the server error
        // surface
    }

    const env: Record<string, string> = {
        SJ_HTTP_ADDR: `127.0.0.1:${port}`,
        // per-request logs are unbounded (the spawn log file would grow
        // ~100MB/day). SJ_HTTP_LOG=false and its documented fallbacks are
        // all ineffective in 1.7.2 (upstream bug) — RUST_LOG=warn is what
        // actually silences salvo request logging while keeping WARN+
        // (e.g. CA activation failures) for error surfacing.
        SJ_HTTP_LOG: 'false',
        RUST_LOG: 'warn',
    };
    // 本機 HTTPS：static TLS turns the listener into https + HTTP/2
    if (tlsReady) {
        const tls = await tlsPaths();
        env.SJ_HTTP_TLS_CERT = tls.cert;
        env.SJ_HTTP_TLS_KEY = tls.key;
    }
    const args = ['server', 'start', '--no-open'];
    if (opts.production) args.push('--production');
    // spawn (don't await to completion) — the start runs in foreground
    const res = await spawnServer(
        args,
        env,
        port,
        wantScheme,
        opts.agentHarnessEnabled,
        opts.credentialRevision,
    );
    const schemeChanged = res.ok ? setApiScheme(wantScheme) : false;
    const portChanged = (res.ok ? setApiPort(port) : false) || schemeChanged;
    // this App's own server now answers here: nothing of it is blocked
    if (res.ok && foreignServerPortBlocked() === port) blockForeignServerPort(null);
    // the server starts even when CA activation fails (login still works) —
    // catch that warning from the log so the user knows production orders
    // will 400 (e.g. expired certificate) instead of finding out at order time
    const caFail = /Failed to activate CA[^\n]*/i.exec(res.output);
    let note =
        res.ok && port !== DEFAULT_PORT
            ? `\n⚠ ${DEFAULT_PORT} 被占用，伺服器改用 port ${port}`
            : '';
    if (opts.httpsEnabled && !tlsReady) {
        note +=
            '\n⚠ 找不到本機 TLS 憑證，已改以 HTTP 啟動 — 請在伺服器管理重新啟用本機 HTTPS';
    }
    if (res.ok && tlsReady) {
        note += `\n🔒 本機 HTTPS 已啟用 — https://localhost:${port}`;
    }
    if (res.ok && opts.production && caFail) {
        const reason = /expired/i.test(caFail[0])
            ? '憑證已過期，請至 API 管理頁重新下載 Sinopac.pfx'
            : caFail[0].replace(/.*Failed to activate CA certificate:\s*/i, '');
        note += `\n⚠ CA 未啟用（${reason}）— 正式環境下單會被拒`;
    }
    if (foreign) note = `\n${foreign.text}；本 App 的伺服器改在 port ${port}${note}`;
    return {
        ...res,
        output: `${res.output}${note}`,
        ...(res.ok ? {} : { failureOutput: res.output }),
        port,
        attached: false,
        portChanged,
        ...(foreign ? { foreign } : {}),
    };
}

// Explicit user server changes also end idle provider processes. A completed
// conversation can still own a running native runtime and trading authority.
// Native stop drains pending effects, revokes grants and emits runtime_stopped.
export async function stopAgentsForServerChange(): Promise<void> {
    if (!isTauri) return;
    const { invoke } = await import('@tauri-apps/api/core');
    type Runtime = { runtimeId: string; status: string };
    const runtimes = await invoke<Runtime[]>('agent_runtime_list');
    for (const runtime of runtimes) {
        if (runtime.status === 'running') {
            await invoke<boolean>('agent_runtime_stop', { runtimeId: runtime.runtimeId, reason: 'server_change' });
        }
    }
    const remaining = await invoke<Runtime[]>('agent_runtime_list');
    if (remaining.some(runtime => runtime.status === 'running')) {
        throw new Error('Agent 尚未停止，伺服器未變更。請停止正在執行的 Agent 後再試。');
    }
}

// Stop only an App-owned server through the native ownership/lifecycle guard.
// Never retry a native refusal through the CLI: that bypasses the lifecycle
// lock and could stop an external server after a new Agent has started.
export async function serverStop(opts?: {
    stopAgents?: boolean; // explicit UI action only; automatic recovery must not stop agents
    ownedOnly?: boolean; // account changes may continue alongside an external server
}): Promise<SidecarResult> {
    if (!isTauri) return { ok: false, output: '' };
    if (opts?.stopAgents) {
        markStage('stop-agents');
        try { await stopAgentsForServerChange(); }
        catch (e) { return { ok: false, output: `無法停止 Agent：${String(e)}` }; }
    }
    const st = await serverStatus();
    // #285: never stop a server this App did not start — another App's
    // (same binary included: the native check would call it ours) or the
    // user's own CLI daemon
    if (st?.running && st.port && !(await ownsServer(st))) {
        return {
            ok: !!opts?.ownedOnly,
            output: `:${st.port} 上的伺服器不是本 App 啟動的，本 App 不會停止它；請在啟動它的程式中停止`,
        };
    }
    let killNote = '';
    const pid = getServerPid();
    // resolve the victim by port (survives lost pid records from older app
    // versions); the remembered pid is only a fallback for a server that is
    // up but not listening yet. Nothing running and no pid → nothing to kill.
    const port = (st?.running && st.port) || getApiPort();
    if (st?.running || pid) {
        markStage('kill', `port=${port}`);
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const killed = await invoke<boolean>('kill_shioaji', {
                port,
                pid,
            });
            setServerPid(null);
            setSpawnPort(null);
            if (killed) {
                lastOwnStopAt = Date.now();
                killNote = `已終止伺服器（:${port}）`;
            }
        } catch (e) {
            // Preserve ownership records and the native explanation on refusal.
            return { ok: false, output: String(e) };
        }
    }
    if (st?.running && st.port) {
        // returns the moment the listener stops answering (checked at once,
        // then 100 ms → 500 ms); up to 5 s for a server that lingers
        const stopPort = st.port;
        markStage('wait-exit');
        const gone = await pollUntil(
            async () => ((await probeInfo(stopPort)) ? undefined : true),
            { timeoutMs: 5000, schedule: STOP_SCHEDULE },
        );
        if (gone.value) {
            lastOwnStopAt = Date.now();
            markStage('stopped', `polls=${gone.attempts}`);
            return {
                ok: true,
                output: killNote || `伺服器已停止（:${st.port}）`,
            };
        }
        return {
            ok: false,
            output: [
                killNote,
                `:${st.port} 上的伺服器仍在運行`,
            ]
                .filter(Boolean)
                .join('\n'),
        };
    }
    return { ok: true, output: killNote || '伺服器未在運行' };
}

export interface SetAgentHarnessResult {
    // ownership recovery respawned the sidecar (adopted orphan → owned)
    restarted: boolean;
    // the API base moved with the respawn — caller should reload the page
    portChanged: boolean;
}

export async function setAgentHarnessEnabled(
    enabled: boolean,
): Promise<SetAgentHarnessResult> {
    if (!isTauri) throw new Error('Agent Harness 只能由 Desktop native host 切換');
    // Enabling against an ADOPTED sidecar (crash/force-quit orphan) used to
    // dead-end on the native ownership check with no way out of the settings
    // dialog — recover by respawning natively first. Disable is left as-is:
    // an unowned sidecar cannot be signed for either way, and the existing
    // error already points at the server restart.
    const recovered = enabled ? await ensureHarnessOwnedServer({ deferReload: true }) : null;
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('agent_harness_set_enabled', {
            origin: new URL(getApiBase()).origin,
            enabled,
        });
        const settings = await loadDesktopSettings();
        await saveDesktopSettings({ ...settings, agentHarnessEnabled: enabled });
    } catch (error) {
        if (recovered) void reloadIfConfiguredServerHealthy();
        throw error;
    }
    if (recovered) void reloadWhenHealthy(90_000, reloadIfConfiguredServerHealthy);
    return {
        restarted: recovered !== null,
        portChanged: recovered?.portChanged ?? false,
    };
}

// native file picker for the Sinopac.pfx certificate
export async function pickCaFile(): Promise<string | null> {
    if (!isTauri) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const file = await open({
        multiple: false,
        directory: false,
        title: '選擇 Sinopac.pfx 憑證',
        filters: [{ name: '憑證', extensions: ['pfx', 'p12'] }],
    });
    return typeof file === 'string' ? file : null;
}

export type EnvSelection = { directory: string; candidates: string[] };
export type EnvImportResult =
    | { kind: 'imported'; fileName: string; settings: DesktopSettings; profileId: string }
    | { kind: 'choose'; selection: EnvSelection }
    | { kind: 'error'; error: string };

const envFileName = (name: string) => name.endsWith('.env') || name.startsWith('.env.');
const fileNameFromPath = (path: string) =>
    path.split(path.startsWith('/') ? '/' : /[/\\]/).pop() ?? path;
const joinEnvPath = (directory: string, name: string) => {
    const posix = directory.startsWith('/');
    const trailingSeparator = posix ? directory.endsWith('/') : /[/\\]$/.test(directory);
    const separator = posix ? '/' : directory.includes('\\') ? '\\' : '/';
    return `${directory}${trailingSeparator ? '' : separator}${name}`;
};
const checkedFiles = (names: string[]) =>
    `已檢查檔案：${names.length ? names.slice(0, 8).join('、') + (names.length > 8 ? ` 等 ${names.length} 個` : '') : '無'}`;

export function envCandidates(names: string[]): string[] {
    return names.filter(envFileName).sort((a, b) =>
        a === '.env' ? -1 : b === '.env' ? 1 : a.localeCompare(b),
    );
}

async function readEnvKeys(path: string, fileName: string, environment: CredentialEnvironment): Promise<EnvImportResult> {
    try {
        const settings = await importCredentialEnv(path, fileName, environment);
        const profileId = settings.profiles.at(-1)?.id;
        if (!profileId) return { kind: 'error', error: '匯入後找不到帳號設定。' };
        return { kind: 'imported', fileName, settings, profileId };
    } catch (error) {
        // Native credentials_import_env returns fixed, secret-free strings.
        if (typeof error === 'string') return { kind: 'error', error };
        return { kind: 'error', error: '無法匯入 .env；請確認金鑰格式與系統憑證庫。' };
    }
}

// File dialogs can hide ".env" on some platforms; selecting its folder and
// listing entries also lets the user import that hidden file.
export async function pickEnvFile(mode: 'file' | 'directory', environment: CredentialEnvironment = 'simulation'): Promise<EnvImportResult | null> {
    if (!isTauri) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
        multiple: false,
        directory: mode === 'directory',
        title: mode === 'file' ? '選擇 .env 檔案' : '選擇包含 .env 檔案的資料夾',
    });
    if (typeof selected !== 'string') return null;
    if (mode === 'file') {
        const fileName = fileNameFromPath(selected);
        return envFileName(fileName)
            ? readEnvKeys(selected, fileName, environment)
            : { kind: 'error', error: `${fileName} 不是 .env 檔案。${checkedFiles([fileName])}` };
    }
    const { readDir } = await import('@tauri-apps/plugin-fs');
    let names: string[];
    try {
        names = (await readDir(selected)).filter(entry => entry.isFile).map(entry => entry.name);
    } catch {
        return { kind: 'error', error: `無法讀取資料夾。${checkedFiles([])}` };
    }
    const candidates = envCandidates(names);
    if (!candidates.length) {
        return { kind: 'error', error: `資料夾裡沒有 .env 檔案。${checkedFiles(names.sort())}` };
    }
    if (candidates.length === 1) return readEnvKeys(joinEnvPath(selected, candidates[0]!), candidates[0]!, environment);
    return { kind: 'choose', selection: { directory: selected, candidates } };
}

export async function importEnvCandidate(selection: EnvSelection, fileName: string, environment: CredentialEnvironment = 'simulation'): Promise<EnvImportResult> {
    if (!selection.candidates.includes(fileName)) {
        return { kind: 'error', error: `檔案不在候選清單中。${checkedFiles(selection.candidates)}` };
    }
    return readEnvKeys(joinEnvPath(selection.directory, fileName), fileName, environment);
}

// ---- popout windows ----

let popoutCounter = 0;

// 五檔已送過帶價的通知，不可再用無價通知蓋掉。一般重開也先等鎖定再拉到前景。
async function prepareFlashReuse(code: string | null, extra: Record<string, string>) {
    if (!code || !extra.win || extra.price !== undefined) return true;
    const { reopenFlash } = await import('./flash-focus');
    return reopenFlash(extra.win, code);
}

export async function openPopout(
    type: string,
    code: string | null,
    // 面板設定帶進彈出視窗當初始值（例：session = 圖表時段選擇）
    extra: Record<string, string> = {},
    onCreated?: () => void,
    // false：視窗已開時不拉到最前面（五檔點價沒收到閃電下單面板的鎖定 ack 時，lib/flash-focus.ts）
    raiseExisting = true,
) {
    const qs = new URLSearchParams({ popout: type, code: code ?? '', ...extra });
    if (!isTauri) {
        const name = `sj-popout-${type}-${code ?? 'x'}${extra.win ? `-${extra.win}` : ''}`;
        if (!onCreated && !(type === 'flash' && extra.win)) {
            window.open(`${window.location.pathname}?${qs}`, name, 'width=900,height=620,menubar=no,toolbar=no');
            return;
        }
        const opened = window.open(
            '',
            // a flash popout carries its own window id (#139) — name the
            // browser window by it so a second popout of the same code opens
            // beside the first instead of replacing it
            name,
            'width=900,height=620,menubar=no,toolbar=no',
        );
        if (opened?.location.href === 'about:blank') {
            onCreated?.();
            opened.location.replace(`${window.location.pathname}?${qs}`);
        } else if (opened && raiseExisting && (type !== 'flash' || await prepareFlashReuse(code, extra))) {
            opened.focus();
        }
        return;
    }
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    // 視窗標題用面板名稱，不用內部代號（例：chips → 信用與交易資格）
    const { BLOCK_META } = await import('./workspace');
    const title = (BLOCK_META as Record<string, { label: string } | undefined>)[type]?.label ?? type;
    const label = type === 'flash' && extra.win
        ? `popout-flash-${extra.win}`
        : `popout-${type}-${++popoutCounter}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
        if (!raiseExisting) return;
        if (type === 'flash' && !await prepareFlashReuse(code, extra)) return;
        await existing.show();
        await existing.setFocus();
        return;
    }
    onCreated?.();
    new WebviewWindow(label, {
        url: `index.html?${qs}`,
        // Tauri's drag-drop interception eats in-page HTML5 drag on
        // WKWebView (watchlist reorder) — no file-drop feature needs it
        dragDropEnabled: false,
        title: `Shioaji Pro — ${title}${code ? ` · ${code}` : ''}`,
        width: 900,
        height: 620,
        minWidth: 420,
        minHeight: 300,
    });
}

// 閃電全開: pop a flash-order window per code, arranged by the chosen
// layout — full-screen grids, a right-side column, or a bottom row.
// The caller supplies each tile's window id and pinned account. A tile source
// can reuse its id so reopening it keeps that window's own selection (#139).
export interface FlashTileLayout {
    cols: number;
    rows: number;
    region: 'full' | 'right' | 'bottom';
}

export const flashTileTitle = (code: string) => `⚡ ${code}`;

export async function openFlashTiles(
    codes: string[],
    layout: FlashTileLayout = { cols: 3, rows: 3, region: 'full' },
    // per-tile extra URL params (the pinned-account window id, #139)
    tileParams: (code: string) => Record<string, string> = () => ({ win: newPopoutWindowId() }),
    onTileCreated?: (code: string, params: Record<string, string>) => void,
) {
    const count = Math.min(codes.length, layout.cols * layout.rows);
    if (count === 0) return;
    const use = codes.slice(0, count);
    const availW = window.screen.availWidth;
    const availH = window.screen.availHeight;
    let originX = 0;
    let originY = 0;
    let gridW = availW;
    let gridH = availH;
    if (layout.region === 'right') {
        gridW = Math.max(360, Math.floor(availW / 4));
        originX = availW - gridW;
    } else if (layout.region === 'bottom') {
        gridH = Math.max(320, Math.floor(availH / 3));
        originY = availH - gridH;
    }
    const w = Math.floor(gridW / layout.cols);
    const h = Math.floor(gridH / layout.rows);
    const posOf = (i: number) => ({
        x: originX + (i % layout.cols) * w,
        y: originY + Math.floor(i / layout.cols) * h,
    });
    if (!isTauri) {
        await Promise.all(use.map(async (code, i) => {
            const { x, y } = posOf(i);
            const extra = tileParams(code);
            const qs = new URLSearchParams({ popout: 'flash', code, ...extra });
            const opened = window.open(
                '',
                `sj-flash-tile-${code}`,
                `left=${x},top=${y},width=${w},height=${h},menubar=no,toolbar=no`,
            );
            if (opened?.location.href === 'about:blank') {
                onTileCreated?.(code, extra);
                opened.location.replace(`${window.location.pathname}?${qs}`);
            } else if (opened && await prepareFlashReuse(code, extra)) {
                opened.focus();
            }
        }));
        return;
    }
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    for (const [i, code] of use.entries()) {
        const { x, y } = posOf(i);
        const extra = tileParams(code);
        const qs = new URLSearchParams({ popout: 'flash', code, ...extra });
        const label = extra.win ? `popout-flashtile-${extra.win}` : `popout-flashtile-${++popoutCounter}`;
        const existing = await WebviewWindow.getByLabel(label);
        if (existing) {
            if (!await prepareFlashReuse(code, extra)) continue;
            await existing.show();
            await existing.setFocus();
            continue;
        }
        onTileCreated?.(code, extra);
        new WebviewWindow(label, {
            url: `index.html?${qs}`,
            dragDropEnabled: false,
            title: flashTileTitle(code),
            x,
            y,
            width: w,
            height: h,
            // 8 strips on a 1920px screen are 240px each — keep the
            // minimum below the strip width so tiles never overlap
            minWidth: 210,
            minHeight: 280,
        });
    }
}

// ---- app version (for support: shown in the server panel & debug) ----

export async function appVersion(): Promise<string> {
    // Only the public release tag defines a published App version. Native
    // getVersion() also returns the schema placeholder in local/debug builds.
    return typeof __SHIOAJI_BUILD_VERSION__ === 'string'
        ? __SHIOAJI_BUILD_VERSION__
        : 'dev · unknown';
}

// ---- auto-update ----

export type AppUpdatePhase =
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'installing'
    | 'external'
    | 'error';

export interface AppUpdateState {
    phase: AppUpdatePhase;
    version?: string;
    downloadedBytes?: number;
    totalBytes?: number;
    error?: string;
}

const APP_RELEASE_URL =
    'https://github.com/Sinotrade/shioaji-pro-app/releases/latest';

let appUpdateState: AppUpdateState = { phase: 'idle' };
const appUpdateListeners = new Set<() => void>();
// The App downloads and installs updates itself, so it can stop the local
// server and Agents before the installer runs. Only the version is kept here.
let pendingUpdate: string | null = null;
let updateInFlight = false;

export function getAppUpdateState(): AppUpdateState {
    return appUpdateState;
}

export function subscribeAppUpdateState(listener: () => void): () => void {
    appUpdateListeners.add(listener);
    return () => {
        appUpdateListeners.delete(listener);
    };
}

function setAppUpdateState(state: AppUpdateState) {
    appUpdateState = state;
    appUpdateListeners.forEach((listener) => listener());
}

function updateDownloadProgress(event: DownloadEvent) {
    if (appUpdateState.phase !== 'downloading') return;
    if (event.event === 'Started') {
        setAppUpdateState({
            ...appUpdateState,
            downloadedBytes: 0,
            totalBytes: event.data.contentLength,
        });
        return;
    }
    if (event.event === 'Progress') {
        setAppUpdateState({
            ...appUpdateState,
            downloadedBytes:
                (appUpdateState.downloadedBytes ?? 0) +
                event.data.chunkLength,
        });
    }
}

export async function checkForUpdates(silent: boolean) {
    if (!isTauri || updateInFlight) return;
    // dev build（vite dev）與 QA bundle（vite build --mode qa）不檢查更新 —
    // 否則會下載正式版並在重啟時把 dev／QA app 換掉
    if (import.meta.env.DEV || import.meta.env.MODE === 'qa') {
        if (!silent) {
            notify({
                kind: 'info',
                title: 'Dev build 不檢查更新',
                body: '開發模式跳過自動更新，避免被正式版取代',
            });
        }
        return;
    }
    if (appUpdateState.phase === 'ready') {
        if (!silent) {
            notify({
                kind: 'info',
                title: `更新 v${appUpdateState.version} 已下載`,
                body: '請按「重新啟動並更新」完成安裝',
            });
        }
        return;
    }
    if (appUpdateState.phase === 'external') {
        if (!silent) {
            notify({
                kind: 'info',
                title: `有新版 v${appUpdateState.version}`,
                body: 'RPM／DEB 安裝版請從下載頁或系統套件管理器更新',
            });
        }
        return;
    }
    updateInFlight = true;
    setAppUpdateState({ phase: 'checking' });
    try {
        const { check } = await import('@tauri-apps/plugin-updater');
        const update = await check();
        if (!update) {
            setAppUpdateState({ phase: 'idle' });
            if (!silent) {
                notify({
                    kind: 'info',
                    title: '已是最新版本',
                    body: '目前沒有可用更新',
                });
            }
            return;
        }
        setAppUpdateState({ phase: 'available', version: update.version });
        const { Channel, invoke } = await import('@tauri-apps/api/core');
        const canInstall = await invoke<boolean>(
            'supports_in_app_update',
        ).catch(() => !/Linux/i.test(navigator.userAgent));
        if (!canInstall) {
            await update.close().catch(() => undefined);
            setAppUpdateState({
                phase: 'external',
                version: update.version,
            });
            notify({
                kind: 'info',
                title: `有新版 v${update.version}`,
                body: 'RPM／DEB 安裝版請從下載頁或系統套件管理器更新',
            });
            return;
        }
        await update.close().catch(() => undefined);
        setAppUpdateState({
            phase: 'downloading',
            version: update.version,
            downloadedBytes: 0,
        });
        const onEvent = new Channel<DownloadEvent>();
        onEvent.onmessage = updateDownloadProgress;
        const version = await invoke<string | null>('app_update_download', {
            onEvent,
        });
        if (!version) {
            setAppUpdateState({ phase: 'idle' });
            return;
        }
        pendingUpdate = version;
        setAppUpdateState({ phase: 'ready', version });
        notify({
            kind: 'info',
            title: `更新 v${version} 已下載`,
            body: '可在方便時重新啟動並完成更新',
        });
    } catch (e) {
        pendingUpdate = null;
        const message = e instanceof Error ? e.message : String(e);
        setAppUpdateState({ phase: 'error', error: message });
        if (!silent) {
            notify({
                kind: 'err',
                title: '更新檢查失敗',
                body: message,
            });
        }
    } finally {
        updateInFlight = false;
    }
}

export async function restartAndInstallUpdate() {
    if (
        !isTauri ||
        updateInFlight ||
        appUpdateState.phase !== 'ready' ||
        !pendingUpdate
    ) {
        return;
    }
    updateInFlight = true;
    const version = pendingUpdate;
    setAppUpdateState({ phase: 'installing', version });
    try {
        // On Windows the App stops the local server and Agents first and
        // refuses to install if they do not stop; on success it does not
        // return (the installer takes over and restarts the App).
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('app_update_install');
        pendingUpdate = null;
        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
    } catch (e) {
        const failure = updateInstallFailure(e);
        if (failure.keepDownload) {
            // nothing was installed and the download is still there
            setAppUpdateState({ phase: 'ready', version });
            notify({
                kind: 'err',
                title: '無法開始更新',
                body: failure.message,
            });
            return;
        }
        pendingUpdate = null;
        const message = failure.message;
        setAppUpdateState({
            phase: 'error',
            version,
            error: message,
        });
        notify({
            kind: 'err',
            title: '更新安裝失敗',
            body: message,
        });
    } finally {
        updateInFlight = false;
    }
}

function updateInstallFailure(e: unknown): {
    keepDownload: boolean;
    message: string;
} {
    if (e && typeof e === 'object' && 'kind' in e && 'message' in e) {
        const { kind, message } = e as { kind: unknown; message: unknown };
        return {
            keepDownload: kind === 'stopFailed',
            message: String(message),
        };
    }
    return {
        keepDownload: false,
        message: e instanceof Error ? e.message : String(e),
    };
}

// 以系統預設瀏覽器開啟外部網址（WebView 內不導航）。
/** 用系統瀏覽器開啟網址；失敗時丟出錯誤，由呼叫端決定怎麼顯示。 */
export async function openExternalUrlOrThrow(url: string) {
    const { open } = await import('@tauri-apps/plugin-shell');
    await open(url);
}

export async function openExternalUrl(url: string, failTitle = '無法開啟連結') {
    try {
        await openExternalUrlOrThrow(url);
    } catch (e) {
        notify({
            kind: 'err',
            title: failTitle,
            body: e instanceof Error ? e.message : String(e),
        });
    }
}

export async function openLatestRelease() {
    await openExternalUrl(APP_RELEASE_URL, '無法開啟下載頁');
}

// ---- tray events ----

export async function listenTrayEvents(onOpenServerManager: () => void) {
    if (!isTauri) return () => undefined;
    const { listen } = await import('@tauri-apps/api/event');
    const un1 = await listen('open-server-manager', onOpenServerManager);
    const un2 = await listen('check-updates', () => checkForUpdates(false));
    return () => {
        un1();
        un2();
    };
}
