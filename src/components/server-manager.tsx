// src/components/server-manager.tsx — desktop-only shioaji server控制台:
// status, start/stop/restart, API-key settings, simulation/production mode.

import {
    Clipboard,
    Download,
    ExternalLink,
    Lock,
    LogOut,
    Play,
    RefreshCw,
    RotateCcw,
    Settings,
    ShieldCheck,
    Square,
} from 'lucide-react';
import {
    useCallback,
    useEffect,
    useRef,
    useState,
    useSyncExternalStore,
} from 'react';
import { useHeaderPopoverFit } from '../hooks/use-header-popover-fit';
import { usePoll } from '../hooks/use-poll';
import { useStreamStatus } from '../hooks/use-stream';
import { unsignedAccountLabel } from '../lib/account-signing';
import { canTrade } from '../lib/account-tradable';
import { plainText, secretAccount } from '../lib/privacy';
import { useRevealText } from '../lib/privacy-text';
import { EXPECTED_SERVER_VERSION, sameServerVersion } from '../lib/runtime';
import { diagnoseOutput, errorLines, LOGIN_LIMITED_RE, LOGIN_LIMITED_TEXT, validateDesktopSettings, validateProfileSettings } from '../lib/server-diagnostics';
import { describeServerEnvNotice, type ServerSwitchTarget } from '../lib/server-env-notice';
import { loginWaitLabel, useLoginWait } from '../lib/login-wait';
import { redactLogLine, serverStartErrorCopy } from '../lib/server-start-error';
import { clearStoredSpawnKeyHash } from '../lib/spawn-keys';
import { contractRefreshDiagnostics } from '../lib/contract-refresh-log';
import { orderTraceDiagnostics } from '../lib/order-trace';
import {
    STALE_RUN_MS,
    applyScenario,
    describeActiveStage,
    getActiveTiming,
    peekActiveTiming,
    subscribeTiming,
    timingDiagnostics,
    type TimingScenario,
} from '../lib/startup-timing';
import {
    timedRestart,
    timedStart,
    timedStop,
    timedSwitch,
    type ServerActionDeps,
} from '../lib/server-actions';
import { freshDiagnostics } from '../lib/diagnostics-snapshot';
import { agentRuntimeDiagnostics } from '../lib/agent-diagnostics';
import {
    fetchAccounts,
    fetchCaExpire,
    fetchHealth,
    fetchInfo,
} from '../lib/shioaji';
import {
    appVersion,
    checkForUpdates,
    ensureLocalTlsCert,
    getAppUpdateState,
    isTauri,
    loadDesktopSettings,
    reloadDesktopSettings,
    openLatestRelease,
    reloadIfConfiguredServerHealthy,
    reloadWhenHealthy,
    restartAndInstallUpdate,
    saveDesktopSettings,
    saveCredentialProfile,
    selectCredentialProfile,
    deleteCredentialProfile,
    logoutCredentialProfile,
    EMPTY_DESKTOP_SETTINGS,
    subscribeAgentHarnessEnabled,
    serverStart,
    serverStatus,
    serverStop,
    stopAgentsForServerChange,
    subscribeAppUpdateState,
    type DesktopSettings,
    type ServerStatus,
} from '../lib/tauri';
import { notify } from '../lib/trade';
import { Orb } from './orb';
import { ServerEnvNotice } from './server-env-notice';
import { ServerSettingsDialog, type ServerConnectionSettings } from './server-settings-dialog';
import { ApplyGuidePanel } from './apply-guide-panel';
import { onApplyGuideRequest, requestApplyGuide } from '../lib/apply-guide-reentry';
import { listenApplyGuide } from '../lib/apply-guide-native';
import type { InAppGuideTask } from '../lib/apply-guide-config';
import * as dialogStyles from './server-settings-dialog.css';
import { vars } from '../theme.css';
import type { Health } from '../lib/types/health';
import { SERVER_DISCONNECTED_TEXT, serverHealthIssue } from '../lib/server-health';
import {
    type IndicatorTone,
    indicatorLabel,
    indicatorTone,
    SERVER_LAYER_LABEL,
    serverLayer,
    serverLayerTone,
    STREAM_CODE,
    STREAM_LABEL,
} from '../lib/connection-indicator';
import { setServerIdentityVerified } from '../lib/server-identity';
import * as styles from './hud-header.css';

const serverActionDeps: ServerActionDeps = {
    serverStart,
    serverStop,
    reloadWhenHealthy: () => reloadWhenHealthy(90_000, reloadIfConfiguredServerHealthy),
    reloadAfterFailedStop: () => {
        // A refused stop may leave the old listener healthy or warming.
        // Reboot the page; boot verifies identity and keeps watching if it
        // is not yet healthy. The mutation gate stays closed meanwhile.
        setTimeout(() => globalThis.window?.location?.reload?.(), 0);
    },
    scheduleReload: (ms) => {
        setTimeout(() => globalThis.window?.location?.reload?.(), ms);
    },
};

// "9h" reads fine but "0h" while the token auto-renews in minutes is
// misleading — show minutes below two hours
function fmtTokenRemaining(seconds: unknown): string {
    if (typeof seconds !== 'number') return '—';
    if (seconds >= 7200) return `${Math.round(seconds / 3600)}h`;
    return `${Math.max(1, Math.round(seconds / 60))}m`;
}

// 指示點：綠（ok）、黃閃（warn）、紅閃（down）；三種都是同一個點，只換顏色
const LED_OF_TONE: Record<IndicatorTone, 'live' | 'connecting' | 'down'> = { ok: 'live', warn: 'connecting', down: 'down' };

/** 啟動或重啟時登入被拒絕：舊的伺服器已經停了，不會自己再啟動 */
const LOGIN_REFUSED_STOPPED_TEXT = '伺服器目前沒有運行，要自己按「啟動」；啟動前條件單不會觸發';

export function ServerManager({
    open,
    onToggle,
}: {
    open: boolean;
    onToggle: (open: boolean) => void;
}) {
    const [settings, setSettings] = useState<DesktopSettings>(EMPTY_DESKTOP_SETTINGS);
    const [busy, setBusy] = useState(false);
    const popoverWrapRef = useRef<HTMLDivElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);
    const popoverFit = useHeaderPopoverFit(open, popoverWrapRef, popoverRef);
    const [lastOutput, setLastOutput] = useState('');
    const [ver, setVer] = useState('');
    const [checking, setChecking] = useState(false);
    const [readyLines, setReadyLines] = useState<string[]>([]);
    // 就緒檢查與啟動 log 保留產生當下的字串：渲染時依目前隱私模式遮帳號（#268）
    const reveal = useRevealText();
    const [confirmLogout, setConfirmLogout] = useState(false);
    const logoutInFlight = useRef(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const settingsButton = useRef<HTMLButtonElement>(null);
    // App 裡的「申請／下載憑證導覽」面板：undefined＝關著；null＝先選要做的事
    // 每次要求都是新的一次（同一件事再按一次也要切過去）；undefined：面板關著
    const [guideRequest, setGuideRequest] = useState<{ task: InAppGuideTask | null; seq: number } | undefined>(undefined);
    // 從導覽「到帳號設定」：打開伺服器設定並直接編輯這個帳號
    const [editProfileId, setEditProfileId] = useState<string | undefined>(undefined);
    const toggleRef = useRef(onToggle);
    toggleRef.current = onToggle;
    // 申請視窗存好金鑰或憑證：不管導覽面板還開著沒，都重新讀帳號資料
    // （面板關掉後原生端才存完時，設定畫面也不會拿舊的資料）
    // 重新讀取可能重疊（連續存兩次）：只有最後發出的那一次能更新畫面，較舊的結果晚到也不蓋掉
    // 被後來的讀取取代的那一次改等最新的：回來時畫面上一定已經是最新的帳號資料
    const settingsRead = useRef<Promise<void> | null>(null);
    const refreshSettings = useCallback(async (): Promise<void> => {
        const read: Promise<void> = reloadDesktopSettings().then(fresh => { if (settingsRead.current === read) setSettings(fresh); });
        settingsRead.current = read;
        for (let current = read; ;) {
            await current;
            const latest: Promise<void> = settingsRead.current ?? current;
            if (latest === current) return;
            current = latest;
        }
    }, []);
    useEffect(() => {
        let active = true;
        let off: (() => void) | undefined;
        void listenApplyGuide(event => {
            if (event.kind === 'imported' || event.kind === 'ca-attached') {
                void refreshSettings().catch(() => undefined);
            }
        }).then(unlisten => { if (active) off = unlisten; else unlisten(); });
        return () => { active = false; off?.(); };
    }, []);
    useEffect(() => onApplyGuideRequest(task => {
        setSettingsOpen(false); toggleRef.current(false);
        setGuideRequest(current => ({ task, seq: (current?.seq ?? 0) + 1 }));
    }), []);
    const [settingsLoaded, setSettingsLoaded] = useState(false);
    const [settingsLoadError, setSettingsLoadError] = useState('');
    const [savedForRestart, setSavedForRestart] = useState(false);
    // explicit environment/account switch: set until the page reloads onto the
    // new server, or the user takes over with 啟動／重啟／停止 after a failure
    const [switchTarget, setSwitchTarget] = useState<ServerSwitchTarget | null>(null);
    const restartError = useRef('');
    const loginWait = useLoginWait();
    // in-flight start/restart/stop/switch run (issue #142) + a 1 s tick so
    // the elapsed seconds move while it lasts
    const timingRun = useSyncExternalStore(
        subscribeTiming,
        peekActiveTiming,
        peekActiveTiming,
    );
    const [, setTimingTick] = useState(0);
    useEffect(() => {
        if (!timingRun) return;
        const t = setInterval(() => {
            if (Date.now() - timingRun.startedAt > STALE_RUN_MS) {
                // nobody closed it: retire it (re-renders with no run)
                clearInterval(t);
                getActiveTiming();
                return;
            }
            setTimingTick((v) => v + 1);
        }, 1000);
        return () => clearInterval(t);
    }, [timingRun]);
    const updateState = useSyncExternalStore(
        subscribeAppUpdateState,
        getAppUpdateState,
        getAppUpdateState,
    );

    // human-readable CA activation failure pulled from the latest start log
    // (the server starts even when CA fails, so this is how the user learns
    // why production orders will 400)
    const caError = (() => {
        const m =
            /Failed to activate CA certificate:\s*([^\n]+)/i.exec(lastOutput) ||
            /CA 未啟用（([^）]+)）/.exec(lastOutput);
        if (!m || !m[1]) return '';
        const raw = m[1].trim();
        if (/expired/i.test(raw))
            return 'CA 憑證已過期 — 請至 API 管理頁重新下載 Sinopac.pfx';
        if (/password/i.test(raw))
            return 'CA 憑證密碼錯誤 — 請確認下載憑證時設定的密碼';
        return `CA 未啟用：${raw}`;
    })();

    // diagnose why production orders 400: which accounts are signed + CA
    // validity (issue #1 support — "加了 CA 還是 400")
    const runReadyCheck = async () => {
        setChecking(true);
        setReadyLines([]);
        const out: string[] = [];
        try {
            const info = await fetchInfo().catch(() => null);
            out.push(
                !info ? '環境：未知（無法讀取伺服器資訊）' : info.simulation
                    ? '環境：模擬（下單不需 CA）'
                    : '環境：⚠ 正式（下單需 CA＋已簽署帳戶）',
            );
            const accounts = await fetchAccounts();
            for (const a of accounts) {
                const kind =
                    a.account_type === 'S'
                        ? '證券'
                        : a.account_type === 'F'
                          ? '期貨'
                          : a.account_type;
                out.push(
                    `${canTrade(a) ? '✓' : '✗'} ${kind} ${a.broker_id}-${secretAccount(a.account_id)}` +
                        `${a.signed ? ' 已簽署' : ` ${unsignedAccountLabel(info?.simulation === true)}`}`,
                );
            }
            const pid = accounts[0]?.person_id;
            if (pid && info && !info.simulation) {
                try {
                    const ca = await fetchCaExpire(pid);
                    const exp = new Date(ca.expire_time);
                    const ok = exp.getTime() > Date.now();
                    out.push(
                        `${ok ? '✓' : '✗'} CA 憑證${ok ? '有效' : '已過期'}，到期 ${ca.expire_time.slice(0, 10)}`,
                    );
                } catch (e) {
                    out.push(
                        `✗ CA 未啟用或查詢失敗：${e instanceof Error ? e.message : String(e)}`,
                    );
                }
            }
            out.push('— 下單若仍 400，請把以上內容回報 —');
        } catch (e) {
            out.push(`✗ 檢查失敗：${e instanceof Error ? e.message : String(e)}`);
        }
        setReadyLines(out);
        setChecking(false);
    };

    useEffect(() => {
        appVersion().then(setVer);
    }, []);

    // safety net: never let a stuck sidecar promise pin 啟動中 / disable the
    // buttons forever — auto-clear busy after 75s (a production login + CA +
    // contract load is well under that)
    useEffect(() => {
        if (!busy || logoutInFlight.current) return;
        const t = setTimeout(() => setBusy(false), 75_000);
        return () => clearTimeout(t);
    }, [busy]);

    const stream = useStreamStatus();
    const { data: status, refresh } = usePoll<ServerStatus | null>(
        useCallback(() => serverStatus(), []),
        8000,
    );
    const polledStatus = status;
    const { data: health } = usePoll<Health | null>(
        useCallback(() => fetchHealth().catch(() => null), []),
        15000,
    );
    const polledHealth = health ?? undefined;

    useEffect(() => {
        loadDesktopSettings().then(value => { setSettings(value); setSettingsLoaded(true); }).catch(() => setSettingsLoadError('無法讀取本機設定，請重新開啟 App 後重試。'));
    }, []);

    useEffect(
        () =>
            subscribeAgentHarnessEnabled((agentHarnessEnabled) =>
                setSettings((current) => ({
                    ...current,
                    agentHarnessEnabled,
                })),
            ),
        [],
    );

    const persist = (next: Partial<DesktopSettings>) => {
        const merged = { ...settings, ...next };
        setSettings(merged);
        void saveDesktopSettings(merged);
    };

    const copyDiagnostics = async () => {
        // the webview's navigator.platform lies ("MacIntel" on Apple
        // Silicon) — ask the Rust side for the real OS/arch
        let host: string = navigator.platform;
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            host = await invoke<string>('host_info');
        } catch {
            // older shell without the command
        }
        // #287: read now — the polled values can still be the busy boot
        // window's (healthy=false, health: —) right after a restart
        const fresh = await freshDiagnostics(
            () => serverStatus(),
            signal => fetchHealth({ signal }),
            { status: polledStatus, health: polledHealth },
        );
        const status = fresh.status;
        const health = fresh.health ?? null;
        const lines = [
            `Shioaji Pro ${ver || '?'} · ${host}`,
            status?.running
                ? `server: running v${status.version ?? '?'} (expected v${
                      EXPECTED_SERVER_VERSION || '—'
                  }) · pid=${status.pid ?? '?'} · ${status.scheme ?? 'http'}://127.0.0.1:${status.port} · ${
                      status.simulation ? 'sim' : 'prod'
                  } · healthy=${status.healthy}`
                : 'server: not running',
            health
                ? `health: token ${fmtTokenRemaining(
                      health.token_expires_in_seconds,
                  )}${health.token_stale ? ' (stale)' : ''}${
                      typeof health.ca_expires_in_days === 'number'
                          ? ` · ca ${
                                health.ca_expired
                                    ? 'EXPIRED'
                                    : `expires in ${health.ca_expires_in_days}d`
                            }`
                          : ''
                  }${
                      health.session_recovering
                          ? ` · session RECOVERING (attempt ${
                                health.session_recovery_attempts ?? '?'
                            })`
                          : ''
                  }`
                : 'health: —',
            `stream: ${stream} · mode setting: ${
                settings.production ? 'prod' : 'sim'
            } · ca: ${settings.caPath ? 'set' : 'none'} · https: ${
                settings.httpsEnabled ? 'on' : 'off'
            } · autostart: ${settings.autoStart ? 'on' : 'off'}`,
            lastOutput ? `--- log ---\n${lastOutput}` : '',
            timingDiagnostics(),
            orderTraceDiagnostics(),
            contractRefreshDiagnostics(),
            agentRuntimeDiagnostics(),
        ].filter(Boolean);
        try {
            // 複製出去的文字不帶 #268 隱私標記字元
            await navigator.clipboard.writeText(redactLogLine(plainText(lines.join('\n'))));
            notify({
                kind: 'ok',
                title: '已複製診斷資訊',
                body: '回報問題時直接貼上即可',
            });
        } catch {
            notify({
                kind: 'err',
                title: '複製失敗',
                body: '請手動截圖面板內容',
            });
        }
    };

    // clears the saved API Key/Secret so the app falls back to the first-run
    // onboarding screen on next reload — the only way back to it today
    // (two-click confirm mirrors watchlist.tsx's delete-list pattern).
    // Logout also STOPS our own server (issue #16): leaving it running means
    // the next login adopts a server still logged into the OLD credentials.
    // Native ownership checks keep external daemons outside App stop actions.
    const doLogout = () => {
        if (busy || logoutInFlight.current) return;
        if (!confirmLogout) {
            setConfirmLogout(true);
            return;
        }
        logoutInFlight.current = true;
        setBusy(true);
        setConfirmLogout(false);
        void (async () => {
            try {
                setServerIdentityVerified(false);
                const stopped = await serverStop({ stopAgents: true, ownedOnly: true });
                if (!stopped.ok) {
                    serverActionDeps.reloadAfterFailedStop();
                    throw new Error(stopped.output || '無法停止本機伺服器');
                }
                await logoutCredentialProfile();
                clearStoredSpawnKeyHash();
                window.location.reload();
            } catch (e) {
                notify({ kind: 'err', title: '登出未完成', body: e instanceof Error ? e.message : String(e) });
            } finally {
                logoutInFlight.current = false;
                setBusy(false);
            }
        })();
    };

    // after a (re)start the upstream subscriptions are gone — reload the UI
    // once the server reports healthy so every panel bootstraps cleanly
    // (issue #2: charts/watchlist froze after restart until manual reload)
    // cfg override lets 啟用/停用 HTTPS restart with the just-persisted
    // settings instead of the stale closure state
    const doStart = async (
        cfg: DesktopSettings = settings,
        scenario: TimingScenario = 'start',
        nested = false, // called by doRestart, which owns the timing run
    ) => {
        const err = validateDesktopSettings(cfg);
        if (err) {
            notify({ kind: 'err', ...err });
            return false;
        }
        setBusy(true);
        try {
            // also hands the run to the health wait / reload
            // (reload once healthy, or right away when the port moved)
            const res = await timedStart(cfg, scenario, serverActionDeps, nested);
            // keep the tail — start failures put the ERROR line last
            setLastOutput(redactLogLine(res.output).slice(-600));
            notify({
                kind: res.ok ? 'ok' : 'err',
                title: res.ok
                    ? res.attached
                        ? res.attachedExternal
                            ? '🔗 已連上另一個程式啟動的伺服器'
                            : '🔗 已連接既有伺服器'
                        : '🟢 伺服器啟動指令已送出'
                    : res.error ? serverStartErrorCopy(res.error).title : '伺服器啟動失敗',
                body: res.ok
                    ? `port ${res.port} · 模式：${cfg.production ? '⚠ 正式環境' : '模擬環境'}${
                        res.foreign ? `（${res.foreign.text}，未使用）` : ''}`
                    : res.error?.kind === 'sidecar_missing' || res.error?.kind === 'port_in_use'
                      ? serverStartErrorCopy(res.error).body + (res.error.kind === 'sidecar_missing' ? `\n${res.error.path}` : '')
                      : res.error?.kind === 'login_limited'
                      ? `${LOGIN_LIMITED_TEXT}。${LOGIN_REFUSED_STOPPED_TEXT}`
                      : diagnoseOutput(res.output) ||
                      errorLines(res.output) ||
                      res.output.slice(-120),
            });
            if (res.ok) setSavedForRestart(false);
            return res.ok;
        } catch (e) {
            notify({ kind: 'err', title: '伺服器啟動失敗', body: e instanceof Error ? e.message : String(e) });
            return false;
        } finally {
            setBusy(false);
            setTimeout(refresh, 1500);
        }
    };

    const doStop = async () => {
        setBusy(true);
        try {
            const res = await timedStop(serverActionDeps);
            setLastOutput(redactLogLine(res.output).slice(-600));
            notify({
                kind: res.ok ? 'ok' : 'err',
                title: res.ok ? '🔴 伺服器已停止' : '停止失敗',
                body: res.ok ? '' : res.output.slice(0, 120),
            });
        } finally {
            setBusy(false);
            setTimeout(refresh, 1000);
        }
    };

    const doRestart = async (
        cfg: DesktopSettings = settings,
        scenario: TimingScenario = 'restart',
    ) => {
        restartError.current = '';
        const error = validateDesktopSettings(cfg);
        if (error) { notify({ kind: 'err', ...error }); return false; }
        setBusy(true);
        try {
            const { stopped, started } = await timedRestart(scenario, serverActionDeps, () => doStart(cfg, scenario, true));
            if (!stopped.ok) {
                restartError.current = stopped.output;
                notify({ kind: 'err', title: '未能停止伺服器，已取消重啟', body: stopped.output.slice(-200) });
                return false;
            }
            return started;
        } catch (e) {
            restartError.current = e instanceof Error ? e.message : String(e);
            notify({ kind: 'err', title: '重啟失敗', body: e instanceof Error ? e.message : String(e) });
            return false;
        } finally { setBusy(false); }
    };

    const switchTargetFor = (id: string, from: DesktopSettings, profiles = from.profiles): ServerSwitchTarget => {
        const environment = profiles.find(profile => profile.id === id)?.environment ?? 'simulation';
        return { environment, accountOnly: (environment === 'production') === from.production };
    };

    // #370: the old server has to stop before the native side accepts another
    // profile. Without a start right after, the app sits on 未運行／LOST until
    // the user finds the start button. Failures before the selection leave
    // everything as it was; a failed start stays reported by doStart.
    const switchProfile = async (id: string, base: DesktopSettings, willStart: boolean, stopError: string) => {
        const target = switchTargetFor(id, settings, base.profiles);
        const scenario = applyScenario(!!status?.running, status?.simulation, target.environment === 'production');
        // a later manual switch also retires the notice of an earlier failed one
        setSwitchTarget(willStart ? target : null);
        try {
            return await timedSwitch(scenario, {
                stop: async () => {
                    const stopped = await serverStop({ stopAgents: true, ownedOnly: true });
                    if (!stopped.ok) throw new Error(stopError);
                },
                select: async () => {
                    const next = await selectCredentialProfile(id);
                    setSettings(next); setSavedForRestart(true);
                    return next;
                },
                start: next => willStart ? doStart(next, scenario, true) : Promise.resolve(null),
            });
        } catch (e) {
            setSwitchTarget(null);
            throw e;
        }
    };

    // A switch restarts what was running. With nothing running it starts only
    // if the user left 自動啟動 on: turning that off means starting by hand.
    const applyOnSwitch = !!status?.running || settings.autoStart;

    const saveConnectionSettings = async (draft: ServerConnectionSettings, apply: boolean): Promise<DesktopSettings> => {
        if (logoutInFlight.current) throw new Error('正在登出，請等待完成。');
        restartError.current = '';
        let next = await saveCredentialProfile(draft);
        setSettings(next);
        setSavedForRestart(true);
        // the saved settings replace whatever an earlier failed switch aimed at
        setSwitchTarget(null);
        if (apply) {
            const id = draft.id ?? next.profiles.at(-1)?.id;
            const invalid = validateProfileSettings(next, id);
            if (invalid) throw new Error(invalid.body);
            await stopAgentsForServerChange();
            if (id && id !== next.activeProfileId) {
                const { selected, started } = await switchProfile(id, next, true, '未能停止伺服器；帳號已儲存，尚未切換。');
                if (!started) throw new Error('帳號已儲存，但伺服器未能套用。');
                return selected;
            }
            const scenario = applyScenario(!!status?.running, status?.simulation, next.production);
            // against what runs, not the last save: 僅儲存 may have stored it earlier.
            // Nothing running: a retry of a failed switch still is that switch.
            const environmentChanged = status?.running
                ? status.simulation === next.production
                : next.production !== settings.production;
            if (environmentChanged || switchTarget) {
                setSwitchTarget({
                    environment: next.production ? 'production' : 'simulation',
                    accountOnly: !environmentChanged && !!switchTarget?.accountOnly,
                });
            }
            const ok = status?.running ? await doRestart(next, scenario) : await doStart(next, scenario);
            if (!ok) throw new Error('帳號已儲存，但伺服器未能套用。');
        }
        return next;
    };

    const profileAction = async (action: 'select' | 'delete', id: string): Promise<DesktopSettings> => {
        if (logoutInFlight.current) throw new Error('正在登出，請等待完成。');
        if (action === 'select' && applyOnSwitch) {
            const invalid = validateProfileSettings(settings, id);
            if (invalid) throw new Error(invalid.body);
        }
        setBusy(true);
        try {
            if (action === 'select') {
                // Selecting another account always stops the old generation.
                const { selected, started } = await switchProfile(id, settings, applyOnSwitch, '無法停止伺服器，尚未變更帳號。');
                if (started === false) throw new Error('帳號已切換，但伺服器未能啟動；請修正後按「啟動」重試。');
                return selected;
            }
            // Deleting the selected account follows the same logout stop path.
            if (id === settings.activeProfileId) {
                setServerIdentityVerified(false);
                const stopped = await serverStop({ stopAgents: true, ownedOnly: true });
                if (!stopped.ok) throw new Error('無法停止伺服器，尚未變更帳號。');
            }
            const next = await deleteCredentialProfile(id);
            setSettings(next); setSavedForRestart(true);
            if (!next.activeProfileId) window.location.reload();
            return next;
        } finally { setBusy(false); }
    };

    // ---- 本機 HTTPS ----
    const [httpsBusy, setHttpsBusy] = useState(false);
    const [httpsMsg, setHttpsMsg] = useState('');

    const enableHttps = async () => {
        setHttpsBusy(true);
        setHttpsMsg('');
        try {
            const res = await ensureLocalTlsCert();
            if (!res.ok) {
                setHttpsMsg(
                    res.output === 'TRUST_DECLINED'
                        ? '未完成憑證信任 — 系統的信任視窗被取消或驗證未通過，再按一次「啟用」可重試。'
                        : res.output === 'LINUX_MANUAL_TRUST'
                          ? 'Linux 需手動信任本機憑證：請在終端機安裝 mkcert 並執行「mkcert -install」後，再按一次「啟用」。'
                          : res.output.startsWith('MKCERT_SIDECAR_MISSING')
                            ? `找不到可執行的內建 mkcert 元件（開發環境請先執行 scripts/fetch-mkcert.sh）：${res.output.replace(/^MKCERT_SIDECAR_MISSING:\s*/, '').slice(0, 300)}`
                            : `憑證產生失敗：${res.output.slice(-300)}`,
                );
                return;
            }
            setHttpsMsg('');
            const merged = { ...settings, httpsEnabled: true };
            persist({ httpsEnabled: true });
            notify({
                kind: 'ok',
                title: '🔒 本機 HTTPS 憑證就緒',
                body: '重啟伺服器套用中…',
            });
            await doRestart(merged);
        } finally {
            setHttpsBusy(false);
        }
    };

    const disableHttps = async () => {
        setHttpsMsg('');
        const merged = { ...settings, httpsEnabled: false };
        persist({ httpsEnabled: false });
        await doRestart(merged);
    };

    if (!isTauri) return null;

    const running = status?.running && status.healthy;
    // 1.7.3+：後端 Solace session 斷線自癒中 — SSE 可能還掛著（甚至
    // 還在收最後的行情）但資料端點全 500，指示燈不能是綠的（#28）
    const sessionRecovering = !!status?.running && !!health?.session_recovering;
    // SDK 1.8.1+：401（token 被撤銷／封鎖）斷線後 /health 回 503 unhealthy、
    // 沒有自癒，不會自己回來 — 不能一直顯示「連線中…」，要請使用者重啟
    const sessionDisconnected = !!status?.running && !busy
        && serverHealthIssue(health) === 'disconnected';
    // explicit lifecycle so starting/connecting never looks stuck. A LIVE
    // quote stream means the server is up and serving — that must beat a
    // still-pending `busy` (the sidecar `server start` can stay awaited well
    // after the daemon is live), otherwise it sticks on 啟動中 forever.
    const phase: 'starting' | 'connecting' | 'recovering' | 'disconnected' | 'ok' | 'down' =
        sessionRecovering
            ? 'recovering'
            : sessionDisconnected
            ? 'disconnected'
            : running && stream === 'live'
              ? 'ok'
              : stream === 'live'
                ? 'connecting' // data flowing, health not confirmed yet
                : busy
                  ? 'starting'
                  : status?.running || stream === 'connecting'
                    ? 'connecting'
                    : 'down';
    // current start/restart/stop/switch stage, when one is being timed
    const stageText = describeActiveStage(timingRun);
    // 頂欄只留一個指示點：伺服器與行情串流取最差的那一層（src/lib/connection-indicator.ts）
    const tone = indicatorTone(phase, stream);
    const layer = serverLayer(phase, !!status?.running, status?.healthy);
    const layerTone = serverLayerTone(layer);
    // 頂欄已沒有 LIVE 標籤：異常時按鈕上的字要說出狀態，不能只靠點的顏色
    const phaseLabel =
        phase === 'starting'
            ? '啟動中…'
            : phase === 'connecting'
              ? stream === 'down' ? '行情中斷' : '連線中…'
              : phase === 'recovering'
                ? '行情恢復中…'
                : phase === 'disconnected'
                  ? '連線中斷'
                  : phase === 'down'
                    ? '伺服器未運行'
                    : '伺服器';
    const updatePercent =
        updateState.totalBytes && updateState.downloadedBytes !== undefined
            ? Math.min(
                  100,
                  Math.round(
                      (updateState.downloadedBytes /
                          updateState.totalBytes) *
                          100,
                  ),
              )
            : undefined;
    const updateNeedsAttention =
        updateState.phase === 'downloading' ||
        updateState.phase === 'ready' ||
        updateState.phase === 'installing' ||
        updateState.phase === 'external';
    const serverVersion = status?.version ?? health?.version;
    const serverVersionMismatch =
        !!serverVersion &&
        !!EXPECTED_SERVER_VERSION &&
        !sameServerVersion(serverVersion, EXPECTED_SERVER_VERSION);
    // busy ends when the spawn is sent; the health wait's run lasts to the reload
    const switching = !!switchTarget && (busy || !!timingRun);
    const envNotice = describeServerEnvNotice({
        target: switchTarget, switching, running: !!status?.running, savedForRestart,
        environmentMismatch: !!status?.running && status.simulation === settings.production,
    });
    const updateHeaderLabel =
        updateState.phase === 'downloading'
            ? `下載更新${updatePercent === undefined ? '' : ` ${updatePercent}%`}`
            : updateState.phase === 'ready'
              ? `更新 v${updateState.version}`
              : updateState.phase === 'installing'
                ? '正在更新…'
                : updateState.phase === 'external'
                  ? `新版 v${updateState.version}`
                  : phaseLabel;
    const buttonLabel = indicatorLabel(updateNeedsAttention ? updateHeaderLabel : phaseLabel, layer, stream);
    const updateBusy =
        updateState.phase === 'checking' ||
        updateState.phase === 'available' ||
        updateState.phase === 'downloading' ||
        updateState.phase === 'installing';
    const runUpdateAction = () => {
        if (updateState.phase === 'ready') {
            void restartAndInstallUpdate();
        } else if (updateState.phase === 'external') {
            void openLatestRelease();
        } else {
            void checkForUpdates(false);
        }
    };

    return (
        <div ref={popoverWrapRef} className={styles.settingsWrap}>
            {envNotice && <ServerEnvNotice notice={envNotice} onOpen={() => onToggle(true)} />}
            <button
                className={styles.resetBtn}
                style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                }}
                onClick={() => onToggle(!open)}
                aria-label={buttonLabel}
                title={buttonLabel}
                data-tone={tone}
            >
                {/* 連線指示點一直都在（頂欄已沒有另外的 LIVE 標籤），更新中時圖示接在後面 */}
                <span className={styles.led[LED_OF_TONE[tone]]} />
                {updateState.phase === 'downloading' ||
                updateState.phase === 'installing' ? (
                    <Orb size={12} variant='sweep' style={{ color: vars.color.warning }} />
                ) : updateState.phase === 'ready' ? (
                    <Download size={11} />
                ) : updateState.phase === 'external' ? (
                    <ExternalLink size={11} />
                ) : null}
                {updateNeedsAttention ? updateHeaderLabel : phaseLabel}
            </button>
            {open && (
                <>
                    <div
                        className={styles.popoverBackdrop}
                        onClick={() => onToggle(false)}
                    />
                    <div ref={popoverRef} className={styles.popover} style={{ width: '19rem', display: settingsOpen ? 'none' : undefined, ...popoverFit }}>
                        <span
                            className={styles.settingLabel}
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'baseline',
                                // 塞不下時讓版本「整塊」掉到下一行，而不是
                                // 兩邊各自在字中間斷行（狀/態 被拆開的排版災難)
                                flexWrap: 'wrap',
                                columnGap: '0.5rem',
                            }}
                        >
                            <span style={{ whiteSpace: 'nowrap' }}>
                                Shioaji Server 狀態
                            </span>
                            {(serverVersion || ver) && (
                                <span
                                    style={{
                                        fontFamily: 'var(--font-mono, monospace)',
                                        opacity: 0.75,
                                        fontWeight: 400,
                                        whiteSpace: 'nowrap',
                                        marginLeft: 'auto',
                                    }}
                                >
                                    {serverVersion
                                        ? `Server v${serverVersion}`
                                        : 'Server —'}
                                    {ver && ` · App ${ver}`}
                                </span>
                            )}
                        </span>
                        {serverVersionMismatch && (
                            <span
                                className={styles.emptyHint}
                                style={{ color: vars.color.warning }}
                            >
                                ⚠ Server v{serverVersion} 與本版要求 v
                                {EXPECTED_SERVER_VERSION} 不符
                            </span>
                        )}
                        {/* 兩層分開顯示：伺服器本身、行情串流（頂欄的點取兩層中較差的那一個） */}
                        <div className={styles.srvPhaseRow} data-layer='server' data-tone={layerTone}>
                            <span className={styles.led[LED_OF_TONE[layerTone]]} />
                            <span className={styles.srvLayerName}>伺服器</span>
                            <span>
                                {stageText && (layer === 'starting' || layer === 'warming' || layer === 'connecting' || layer === 'stopped')
                                    ? stageText
                                    : layer === 'disconnected'
                                    ? SERVER_DISCONNECTED_TEXT
                                    : layer === 'starting'
                                    ? '啟動中 — 登入與載入合約約需 10–30 秒'
                                    : layer === 'recovering'
                                      ? `行情連線中斷 — 自動恢復中${
                                            health?.session_recovery_attempts
                                                ? `（第 ${health.session_recovery_attempts} 次重試）`
                                                : '…'
                                        }`
                                      : layer === 'warming'
                                        ? '已啟動，暖機中'
                                        : SERVER_LAYER_LABEL[layer]}
                            </span>
                        </div>
                        <div className={styles.srvPhaseRow} data-layer='stream' data-tone={stream === 'live' ? 'ok' : stream === 'down' ? 'down' : 'warn'}>
                            <span className={styles.led[stream]} />
                            <span className={styles.srvLayerName}>行情串流</span>
                            <span>{STREAM_LABEL[stream]}</span>
                            <span className={styles.srvLayerCode}>{STREAM_CODE[stream]}</span>
                        </div>
                        {status?.running && (
                            <div className={styles.srvChipRow}>
                                {status.pid !== undefined && (
                                    <span className={styles.srvChip}>
                                        PID {status.pid}
                                    </span>
                                )}
                                <span className={styles.srvChip}>
                                    :{status.port}
                                </span>
                                <span
                                    className={styles.srvChip}
                                    style={
                                        status.simulation
                                            ? {
                                                  color: vars.color.warning,
                                              }
                                            : {
                                                  // 正式環境固定 danger 紅（theme token，不隨漲跌配色翻轉）
                                                  color: vars.color.danger,
                                                  fontWeight: 700,
                                              }
                                    }
                                >
                                    {status.simulation ? '模擬' : '⚠ 正式'}
                                </span>
                                {status.healthy === false && (
                                    <span
                                        className={styles.srvChip}
                                        style={{
                                            color: vars.color.danger,
                                        }}
                                    >
                                        不健康
                                    </span>
                                )}
                                {health &&
                                    typeof health.token_expires_in_seconds ===
                                        'number' && (
                                        <span className={styles.srvChip}>
                                            token{' '}
                                            {fmtTokenRemaining(
                                                health.token_expires_in_seconds,
                                            )}
                                        </span>
                                    )}
                                {health &&
                                    typeof health.ca_expires_in_days ===
                                        'number' && (
                                        <span
                                            className={styles.srvChip}
                                            style={
                                                health.ca_expired
                                                    ? {
                                                          color: vars.color.danger,
                                                      }
                                                    : undefined
                                            }
                                        >
                                            CA{' '}
                                            {health.ca_expired
                                                ? '已過期'
                                                : `${health.ca_expires_in_days}d`}
                                        </span>
                                    )}
                            </div>
                        )}
                        {(phase === 'starting' ||
                            phase === 'recovering' ||
                            (phase === 'connecting' && status?.running)) && (
                            <span className={styles.progressTrack}>
                                <span className={styles.progressGlider} />
                            </span>
                        )}
                        {status?.running &&
                            status.simulation === settings.production && (
                                <span
                                    className={styles.emptyHint}
                                    style={{
                                        color: vars.color.danger,
                                    }}
                                >
                                    ⚠ 伺服器目前為
                                    {status.simulation ? '模擬' : '正式'}
                                    環境，與設定（
                                    {settings.production ? '正式' : '模擬'}
                                    ）不符 — 按「重啟」套用
                                </span>
                            )}
                        {/* 斷線／自癒中已在狀態列說明原因，不再套用「憑證／金鑰」的泛用提示 */}
                        {status?.running && status.healthy === false && phase !== 'disconnected' && phase !== 'recovering' && (
                            <span
                                className={styles.emptyHint}
                                style={{ color: vars.color.danger }}
                            >
                                ⚠ 伺服器不健康：正式環境需要憑證與已簽署的
                                API 金鑰；或切回模擬後按「重啟」
                            </span>
                        )}
                        {savedForRestart && <p role='status' className={styles.emptyHint}>設定已儲存，下次啟動或重啟時套用。</p>}
                        {settingsLoadError && <p role='alert' className={styles.emptyHint}>{settingsLoadError}</p>}
                        <div className={styles.settingGroup}>
                            <button
                                className={styles.opt.off}
                                disabled={busy || switching || !settingsLoaded || !!status?.running || loginWait > 0}
                                onClick={() => { setSwitchTarget(null); void doStart(); }}
                            >
                                <Play size={11} style={{ verticalAlign: '-1px' }} />{' '}
                                {loginWaitLabel('啟動', loginWait)}
                            </button>
                            <button
                                className={styles.opt.off}
                                disabled={busy || switching || !settingsLoaded || !status?.running || loginWait > 0}
                                onClick={() => { setSwitchTarget(null); void doRestart(); }}
                            >
                                <RotateCcw size={11} style={{ verticalAlign: '-1px' }} />{' '}
                                {loginWaitLabel('重啟', loginWait)}
                            </button>
                            <button
                                className={styles.opt.off}
                                disabled={busy || !status?.running}
                                onClick={() => { setSwitchTarget(null); void doStop(); }}
                            >
                                <Square size={10} style={{ verticalAlign: '-1px' }} />{' '}
                                停止
                            </button>
                        </div>
                        <p className={styles.emptyHint}>重啟或停止會一併停止本 App 的 Agent；你選的 Auto 會保留，連線恢復後繼續。</p>

                        <div className={styles.switchRow}>
                            <span className={styles.switchLabel}>
                                <Lock size={12} />
                                本機 HTTPS
                                {settings.httpsEnabled &&
                                    status?.running &&
                                    status.scheme === 'http' && (
                                        <span
                                            style={{
                                                color: vars.color.warning,
                                            }}
                                        >
                                            （待重啟套用）
                                        </span>
                                    )}
                            </span>
                            <button
                                className={
                                    styles.switchTrack[
                                        settings.httpsEnabled ? 'on' : 'off'
                                    ]
                                }
                                role='switch'
                                aria-label='本機 HTTPS（切換後重啟伺服器）'
                                aria-checked={settings.httpsEnabled}
                                disabled={busy || httpsBusy || !settingsLoaded}
                                title={
                                    settings.httpsEnabled
                                        ? '停用並改回 HTTP'
                                        : '一鍵產生並信任本機憑證，以 HTTPS＋HTTP/2 連本機伺服器'
                                }
                                onClick={() =>
                                    void (settings.httpsEnabled
                                        ? disableHttps()
                                        : enableHttps())
                                }
                            />
                        </div>
                        {httpsBusy && (
                            <span className={styles.emptyHint}>
                                正在產生憑證…（系統若跳出信任視窗請允許）
                            </span>
                        )}
                        {settings.httpsEnabled && !httpsBusy && (
                            <span className={styles.emptyHint}>
                                🔒 瀏覽器可直接開 https://localhost:
                                {status?.port ?? 21322}
                            </span>
                        )}
                        {httpsMsg && (
                            <span
                                className={styles.emptyHint}
                                style={{ color: vars.color.danger }}
                            >
                                {httpsMsg}
                            </span>
                        )}
                        <div className={styles.switchRow}>
                            <span className={styles.switchLabel}>
                                App 啟動時自動啟動伺服器
                            </span>
                            <button
                                className={
                                    styles.switchTrack[
                                        settings.autoStart ? 'on' : 'off'
                                    ]
                                }
                                role='switch'
                                aria-label='App 啟動時自動啟動伺服器'
                                aria-checked={settings.autoStart}
                                disabled={!settingsLoaded || busy}
                                onClick={() =>
                                    persist({
                                        autoStart: !settings.autoStart,
                                    })
                                }
                            />
                        </div>
                        {!settings.configured && (
                            <span
                                className={styles.emptyHint}
                                style={{ color: vars.color.warning }}
                            >
                                尚未設定 API 金鑰 — 請開啟設定完成初始化
                            </span>
                        )}
                        {lastOutput && diagnoseOutput(lastOutput) && !(status?.running && LOGIN_LIMITED_RE.test(lastOutput)) && (
                            <span
                                className={styles.emptyHint}
                                style={{
                                    color: vars.color.danger,
                                    fontWeight: 600,
                                }}
                            >
                                ⚠ {!LOGIN_LIMITED_RE.test(lastOutput)
                                    ? reveal(diagnoseOutput(lastOutput) ?? '')
                                    : loginWait > 0
                                      ? `${LOGIN_LIMITED_TEXT}。${LOGIN_REFUSED_STOPPED_TEXT}`
                                      : `剛才券商暫時不接受登入，現在可以再試。${LOGIN_REFUSED_STOPPED_TEXT}`}
                            </span>
                        )}
                        {lastOutput && errorLines(lastOutput) && (
                            <span
                                className={styles.emptyHint}
                                style={{ color: vars.color.danger }}
                            >
                                {reveal(errorLines(lastOutput))}
                            </span>
                        )}
                        {lastOutput && (
                            <span className={styles.emptyHint}>
                                {reveal(lastOutput)}
                            </span>
                        )}
                        {updateNeedsAttention && (
                            <button
                                className={styles.updateBtn}
                                onClick={runUpdateAction}
                                disabled={updateBusy}
                            >
                                {updateState.phase === 'ready' ? (
                                    <RotateCcw size={13} />
                                ) : updateState.phase === 'external' ? (
                                    <ExternalLink size={13} />
                                ) : (
                                    <Download size={13} />
                                )}
                                {updateState.phase === 'ready'
                                    ? `重新啟動並更新 v${updateState.version}`
                                    : updateState.phase === 'external'
                                      ? `前往下載 v${updateState.version}`
                                      : updateState.phase === 'installing'
                                        ? '正在安裝更新…'
                                        : `下載中${
                                              updatePercent === undefined
                                                  ? '…'
                                                  : ` ${updatePercent}%`
                                          }`}
                            </button>
                        )}
                        <div className={styles.settingGroup}>
                            <button
                                className={styles.opt.off}
                                onClick={() => void copyDiagnostics()}
                            >
                                <Clipboard
                                    size={11}
                                    style={{ verticalAlign: '-1px' }}
                                />{' '}
                                複製診斷
                            </button>
                            <button
                                className={styles.opt.off}
                                disabled={updateBusy}
                                onClick={runUpdateAction}
                            >
                                {updateState.phase !== 'checking' && (
                                    <>
                                        <RefreshCw
                                            size={11}
                                            style={{
                                                verticalAlign: '-1px',
                                            }}
                                        />{' '}
                                    </>
                                )}
                                {updateState.phase === 'checking' ? (
                                    <>
                                        <Orb
                                            size={10}
                                            variant='ring'
                                            style={{
                                                marginRight: 5,
                                                verticalAlign: '-1px',
                                            }}
                                        />
                                        檢查中…
                                    </>
                                ) : (
                                    '檢查更新'
                                )}
                            </button>
                        </div>
                        <button
                            className={styles.updateBtn}
                            disabled={!settingsLoaded || busy}
                            ref={settingsButton}
                            onClick={() => { setReadyLines([]); setSettingsOpen(true); }}
                        >
                            <Settings size={13} />
                            完整設定…
                        </button>
                    </div>
                    {settingsOpen && <ServerSettingsDialog
                        settings={settings} status={status} busy={busy || httpsBusy}
                        initialEditId={editProfileId} onOpenGuide={() => requestApplyGuide(null)}
                        switching={switching ? envNotice?.text : undefined} applyOnSwitch={applyOnSwitch}
                        pendingApply={savedForRestart || (!!status?.running && status.simulation === settings.production)}
                        onSave={saveConnectionSettings} onProfileAction={profileAction} onImported={setSettings} onClose={() => {
                            setSettingsOpen(false); setEditProfileId(undefined);
                            // macOS does not necessarily focus a button on click.
                            // Restore explicitly after the popover becomes visible.
                            requestAnimationFrame(() => settingsButton.current?.focus());
                        }}
                    >
                        <details className={dialogStyles.details}>
                            <summary>目前連線診斷</summary>
                            <p className={dialogStyles.hint}>檢查正在運行的伺服器，表單中的未套用設定不會納入檢查。</p>
                            <button className={dialogStyles.button} onClick={runReadyCheck} disabled={checking || !status?.running}>
                                <ShieldCheck size={14} />{checking ? '檢查中…' : '檢查目前帳戶／CA'}
                            </button>
                            {caError && <p className={dialogStyles.warning}>{caError}</p>}
                            {readyLines.length > 0 && <div role='status' className={dialogStyles.notice}>{readyLines.map((line, i) => <div key={i}>{reveal(line)}</div>)}</div>}
                        </details>
                        <details className={dialogStyles.details}>
                            <summary>App 更新與問題回報</summary>
                            <div className={dialogStyles.row}>
                                <button className={dialogStyles.button} onClick={runUpdateAction} disabled={updateBusy}>
                                    <RefreshCw size={14} />{updateState.phase === 'ready' ? `重新啟動並更新 v${updateState.version}` : updateState.phase === 'external' ? `前往下載 v${updateState.version}` : updateBusy ? '正在檢查／下載更新…' : '檢查 App 更新'}
                                </button>
                                <button className={dialogStyles.button} onClick={() => void copyDiagnostics()}><Clipboard size={14} />複製診斷資訊</button>
                            </div>
                            {updateState.phase === 'ready' && <p className={dialogStyles.hint}>更新已下載，按上方按鈕才會安裝並重新啟動 App。</p>}
                            {updateState.phase === 'error' && <p className={dialogStyles.warning}>{updateState.error}</p>}
                        </details>
                        <details className={dialogStyles.details}>
                            <summary>登出這個 App</summary>
                            <p className={dialogStyles.hint}>停止此 App 的 Agent、清除使用中帳號的 API 金鑰與 CA 密碼，並停止此 App 管理的伺服器。其他帳號會保留，登出後回到首次設定。</p>
                            <button className={confirmLogout ? styles.killBtnOn : styles.killBtnOff} onClick={doLogout}><LogOut size={14} />{confirmLogout ? '確認登出並清除金鑰' : '登出並清除金鑰'}</button>
                            {confirmLogout && <button className={dialogStyles.button} onClick={() => setConfirmLogout(false)}>取消登出</button>}
                        </details>
                    </ServerSettingsDialog>}

                </>
            )}
            {guideRequest && <ApplyGuidePanel settings={settings} request={guideRequest}
                onClose={() => setGuideRequest(undefined)}
                onChanged={() => { void refreshSettings().catch(() => undefined); }}
                onOpenAccount={profileId => {
                    // 先讀最新的帳號資料（剛設定的憑證路徑），編輯畫面才不會帶著舊的路徑存回去；
                    // 讀不到就不打開，請使用者再按一次
                    void refreshSettings().then(() => {
                        setEditProfileId(profileId || undefined); setReadyLines([]);
                        toggleRef.current(true); setSettingsOpen(true);
                    }, (e: unknown) => {
                        notify({ kind: 'err', title: '帳號資料讀取失敗', body: `${e instanceof Error ? e.message : String(e)}。請再按一次打開帳號設定。` });
                    });
                }} />}
        </div>
    );
}
