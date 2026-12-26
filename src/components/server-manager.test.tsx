import { createElement, type ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ load: vi.fn(), reread: vi.fn(), save: vi.fn(), profile: vi.fn(), select: vi.fn(), remove: vi.fn(), logout: vi.fn(), start: vi.fn(), stop: vi.fn(), status: vi.fn(), env: vi.fn(), envCandidate: vi.fn(), ca: vi.fn(), notify: vi.fn(), info: vi.fn(), prepare: vi.fn(), reload: vi.fn(), guideOpen: vi.fn(), guideClose: vi.fn(), health: vi.fn(), guideHandlers: [] as ((event: { kind: string }) => void)[] }));
vi.mock('../lib/tauri', async () => ({
    ...await import('../lib/desktop-credentials'),
    isTauri: true, appVersion: async () => 'dev · test',
    loadDesktopSettings: mocks.load, reloadDesktopSettings: mocks.reread, saveDesktopSettings: mocks.save,
    saveCredentialProfile: mocks.profile, selectCredentialProfile: mocks.select,
    deleteCredentialProfile: mocks.remove, logoutCredentialProfile: mocks.logout,
    stopAgentsForServerChange: mocks.prepare,
    serverStart: mocks.start, serverStop: mocks.stop, serverStatus: mocks.status,
    pickEnvFile: mocks.env, importEnvCandidate: mocks.envCandidate, pickCaFile: mocks.ca,
    subscribeAgentHarnessEnabled: () => () => {}, subscribeAppUpdateState: () => () => {},
    getAppUpdateState: () => updateState, checkForUpdates: vi.fn(), ensureLocalTlsCert: vi.fn(),
    openLatestRelease: vi.fn(), reloadWhenHealthy: vi.fn(), reloadIfConfiguredServerHealthy: vi.fn(), restartAndInstallUpdate: vi.fn(),
}));
vi.mock('../lib/apply-guide-native', () => ({
    openApplyWindow: mocks.guideOpen, closeApplyWindow: mocks.guideClose, clearApplySiteData: vi.fn(), setApplySaveEnv: vi.fn(),
    setApplySaveCa: vi.fn(), setApplyImportEnvironment: vi.fn(async () => undefined), setApplyCaTarget: vi.fn(async () => null),
    showApplyApiPage: vi.fn(), showApplySignPage: vi.fn(), focusApplyTarget: vi.fn(), setApplyGuideCard: vi.fn(),
    listenApplyGuide: async (handler: (event: { kind: string }) => void) => {
        mocks.guideHandlers.push(handler);
        return () => { mocks.guideHandlers.splice(mocks.guideHandlers.indexOf(handler), 1); };
    },
}));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live' }));
vi.mock('../lib/shioaji', () => ({ fetchHealth: (...args: unknown[]) => mocks.health(...args), fetchInfo: mocks.info, fetchAccounts: async () => [], fetchCaExpire: vi.fn() }));
vi.mock('../lib/trade', () => ({ notify: mocks.notify }));
import { EMPTY_DESKTOP_SETTINGS, type DesktopSettings } from '../lib/desktop-credentials';
import { startLoginWait } from '../lib/login-wait';
import { ServerManager } from './server-manager';
import { ServerSettingsDialog } from './server-settings-dialog';
import { ServerEnvNotice } from './server-env-notice';
import { reloadWhenHealthy } from '../lib/tauri';
import { endTiming } from '../lib/startup-timing';
import { CredentialProfiles } from './credential-profiles';
import { ApplyGuidePanel } from './apply-guide-panel';
import { requestApplyGuide } from '../lib/apply-guide-reentry';
import { getStoredSpawnKeyHash, setStoredSpawnKeyHash } from '../lib/spawn-keys';
import { recordAgentRuntimeFailure } from '../lib/agent-diagnostics';
import { noteContractRefreshFailure } from '../lib/contract-refresh-log';
const updateState = { phase: 'idle' };
const one = { id: 'one', name: '主帳號', environment: 'simulation' as const, caPath: '', hasCA: false, apiKeyMasked: '••••1234', createdAt: '2026-10-20', secretState: 'stored' as const, credentialBackend: 'system' as const, revision: 'one-rev' };
const two = { ...one, id: 'two', name: '備用帳號', environment: 'production' as const, hasCA: true, hasCaPassword: true, caPath: '/fixture/ca.pfx', revision: 'two-rev' };
const initial: DesktopSettings = { ...EMPTY_DESKTOP_SETTINGS, profiles: [one, two], activeProfileId: 'one', credentialRevision: 'one-rev', configured: true };
describe('credential profiles in server settings', () => {
    let view: ReactTestRenderer;
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { reload: mocks.reload } }));
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        const storage = new Map<string, string>();
        vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
        vi.clearAllMocks();
        mocks.load.mockResolvedValue(structuredClone(initial)); mocks.reread.mockImplementation(() => mocks.load()); mocks.save.mockResolvedValue(initial); mocks.profile.mockResolvedValue(initial);
        mocks.select.mockResolvedValue({ ...initial, activeProfileId: 'two', production: true, credentialRevision: 'two-rev', caPath: two.caPath, hasCaPassword: true });
        mocks.remove.mockResolvedValue({ ...initial, profiles: [two], activeProfileId: null, configured: false });
        mocks.logout.mockResolvedValue({ ...initial, activeProfileId: null, configured: false });
        mocks.status.mockResolvedValue({ running: true, healthy: true, simulation: true, scheme: 'http', port: 12345 });
        mocks.start.mockResolvedValue({ ok: true, output: '', port: 12345, attached: true });
        mocks.stop.mockResolvedValue({ ok: true, output: '' }); mocks.info.mockResolvedValue({ simulation: true });
        mocks.health.mockReset().mockResolvedValue(null);
    });
    afterEach(async () => { if (view) await act(async () => view.unmount()); endTiming('abandoned', 'test ended'); vi.unstubAllGlobals(); });
    const text = () => JSON.stringify(view.toJSON());
    const button = (label: string) => view.root.findAllByType('button').find(node => (node.props['aria-label'] ?? node.children.filter(x => typeof x === 'string').join('')).includes(label))!;
    const click = async (label: string) => { await act(async () => button(label).props.onClick()); };
    const open = async () => { await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); }); await click('完整設定'); };
    const field = (index: number) => view.root.findByType(CredentialProfiles).findAllByType('input')[index]!;
    const change = async (index: number, value: string) => { await act(async () => field(index).props.onChange({ target: { value } })); };
    const layerRows = () => view.root.findAll(node => node.type === 'div' && node.props['data-layer'] !== undefined);
    const rowText = (row: ReturnType<typeof layerRows>[number]) => JSON.stringify(row.children.map(c => typeof c === 'string' ? c : c.children));
    const trigger = () => view.root.findAllByType('button').find(node => node.props['data-tone'] !== undefined)!;
    it('頂欄只有一個指示點：按鈕說出兩層狀態，浮層分開列出伺服器與行情串流', async () => {
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        expect(trigger().props['data-tone']).toBe('ok');
        expect(trigger().props['aria-label']).toBe('伺服器：伺服器運行中，行情串流即時');
        const rows = layerRows();
        expect(rows.map(r => [r.props['data-layer'], r.props['data-tone']])).toEqual([['server', 'ok'], ['stream', 'ok']]);
        expect(rowText(rows[0]!)).toContain('運行中');
        expect(rowText(rows[1]!)).toContain('即時');
        expect(rowText(rows[1]!)).toContain('LIVE');
    });
    it('券商要求等一分鐘：寫明原因，啟動鈕鎖住並倒數，時間到才能再按', async () => {
        vi.useFakeTimers();
        try {
            mocks.status.mockResolvedValue({ running: false });
            const output = 'Authentication failed: 503 操作異常，請1分鐘後再重新登入';
            mocks.start.mockImplementationOnce(async () => { startLoginWait(); return { ok: false, output, port: 12345, attached: false, error: { kind: 'login_limited', lastLines: [] } }; });
            await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); await vi.advanceTimersByTimeAsync(0); });
            await click('啟動');
            expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '請稍候再登入', body: expect.stringContaining('請等 60 秒再啟動') }));
            expect(button('啟動（60 秒後）').props.disabled).toBe(true);
            expect(text()).toContain('要自己按「啟動」；啟動前條件單不會觸發');
            vi.setSystemTime(Date.now() - 3600_000); // 電腦時間被往回調
            await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
            expect(button('啟動（40 秒後）').props.disabled).toBe(true);
            await act(async () => { await vi.advanceTimersByTimeAsync(41_000); });
            expect(text()).not.toContain('秒後');
            expect(text()).not.toContain('請等 60 秒');
            expect(text()).toContain('現在可以再試。伺服器目前沒有運行');
            // 從別的視窗啟動了：不再說沒有運行
            mocks.status.mockResolvedValue({ running: true, healthy: true, simulation: true, scheme: 'http', port: 12345 });
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(text()).not.toContain('伺服器目前沒有運行');
            expect(mocks.start).toHaveBeenCalledTimes(1);
        } finally { vi.useRealTimers(); }
    });
    it('重啟時登入被拒絕：說明伺服器已經停了，要自己啟動', async () => {
        vi.useFakeTimers();
        try {
            await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); await vi.advanceTimersByTimeAsync(0); });
            mocks.start.mockImplementationOnce(async () => { startLoginWait(); mocks.status.mockResolvedValue({ running: false }); return { ok: false, output: '操作異常，請1分鐘後再重新登入', port: 12345, attached: false, error: { kind: 'login_limited', lastLines: [] } }; });
            await click('重啟');
            expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('伺服器目前沒有運行，要自己按「啟動」') }));
            await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
            expect(button('啟動').props.disabled).toBe(false);
            expect(mocks.start).toHaveBeenCalledTimes(1);
        } finally { vi.useRealTimers(); }
    });
    it('伺服器狀態未確認但串流有資料：黃點、伺服器那一列是「連線中」，不是紅的「未運行」', async () => {
        mocks.status.mockResolvedValue({ running: false });
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        expect(trigger().props['data-tone']).toBe('warn');
        const rows = layerRows();
        expect(rows.map(r => r.props['data-tone'])).toEqual(['warn', 'ok']);
        expect(rowText(rows[0]!)).toContain('連線中');
        expect(rowText(rows[0]!)).not.toContain('未運行');
    });
    it('lists names, masked keys, environments and CA state without preloading secrets', async () => {
        await open(); expect(text()).toContain('主帳號'); expect(text()).toContain('備用帳號'); expect(text()).toContain('••••1234');
        expect(text()).toContain('模擬'); expect(text()).toContain('正式'); expect(text()).toContain('已設定憑證');
        // 列表模式不渲染任何輸入欄位；點編輯才展開表單
        expect(view.root.findByType(CredentialProfiles).findAllByType('input')).toHaveLength(0);
        // 伺服器設定有自己的啟動控制，帳號列表不重複顯示啟動鈕
        expect(view.root.findByType(CredentialProfiles).findAllByType('button').some(b => b.children.includes('啟動'))).toBe(false);
        await click('編輯 主帳號');
        expect(field(1).props.value).toBe(''); expect(field(2).props.value).toBe('');
        await change(1, 'draft-canary'); await click('關閉伺服器設定');
        expect(mocks.profile).not.toHaveBeenCalled(); expect(mocks.stop).not.toHaveBeenCalled();
        await click('完整設定'); expect(text()).not.toContain('draft-canary');
        await click('編輯 主帳號'); expect(field(1).props.value).toBe('');
    });
    it('requires a second confirmation to add and clears secrets before save finishes', async () => {
        await open(); await click('新增帳號'); await change(0, '新帳號'); await change(1, 'Abc123'); await change(2, 'Xyz789');
        let finish!: (value: DesktopSettings) => void;
        mocks.profile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await click('僅儲存'); expect(mocks.profile).not.toHaveBeenCalled();
        await click('確認新增帳號'); expect(mocks.profile).toHaveBeenCalledOnce();
        expect(field(1).props.value).toBe(''); expect(field(2).props.value).toBe('');
        await act(async () => finish({ ...initial, profiles: [...initial.profiles, { ...one, id: 'three', name: '新帳號' }] }));
        expect(mocks.stop).not.toHaveBeenCalled(); expect(text()).toContain('帳號已儲存');
    });
    it('saves a profile separately from preferences without restarting', async () => {
        await open(); await click('編輯 主帳號'); await change(0, '更名'); await click('僅儲存');
        expect(mocks.profile).toHaveBeenCalledWith({ id: 'one', name: '更名', environment: 'simulation', caPath: '' });
        expect(mocks.save).not.toHaveBeenCalled(); expect(mocks.stop).not.toHaveBeenCalled(); expect(mocks.start).not.toHaveBeenCalled();
    });
    it('saves first but does not restart when native Agent shutdown fails', async () => {
        await open(); await click('編輯 主帳號'); mocks.prepare.mockRejectedValueOnce(new Error('unavailable'));
        await click('儲存並重啟'); expect(mocks.profile).toHaveBeenCalledOnce(); expect(mocks.start).not.toHaveBeenCalled(); expect(text()).toContain('unavailable');
    });
    it.each([new Error('API Key 格式錯誤'), '憑證資料超過 Windows 儲存上限'])('shows the actual native validation error without stopping (%s)', async error => {
        await open(); await click('編輯 主帳號'); mocks.profile.mockRejectedValueOnce(error);
        await click('儲存並重啟');
        expect(text()).toContain(error instanceof Error ? error.message : error);
        expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.stop).not.toHaveBeenCalled(); expect(mocks.select).not.toHaveBeenCalled();
    });
    it('validates the newly saved production profile before stopping or switching', async () => {
        await open(); await click('新增帳號'); await change(0, '正式無CA'); await change(1, 'Abc123'); await change(2, 'Xyz789'); await click('正式環境');
        mocks.profile.mockResolvedValueOnce({ ...initial, profiles: [...initial.profiles, { ...two, id: 'three', caPath: '', hasCaPassword: false }] });
        await click('儲存並重啟'); await click('確認新增並啟動');
        expect(text()).toContain('正式環境下單需要');
        expect(mocks.prepare).not.toHaveBeenCalled(); expect(mocks.stop).not.toHaveBeenCalled(); expect(mocks.select).not.toHaveBeenCalled();
    });
    it('shows the actual running environment and scheme independently of the selected profile', async () => {
        mocks.status.mockResolvedValueOnce({ running: true, simulation: false, scheme: 'https', healthy: true });
        await open(); expect(text()).toContain('伺服器運行中 · 正式環境 · https');
    });
    it('switches only after confirmation, stopping the old server and then restarting on the new profile (#370)', async () => {
        setStoredSpawnKeyHash('old-spawn-revision');
        await open(); await click('切換使用'); expect(mocks.select).not.toHaveBeenCalled();
        expect(text()).toContain('再自動以這個帳號重新啟動'); expect(text()).toContain('正式環境的委託會動用真實資金');
        // 切到正式的二次確認維持原樣：第一次只展開確認列
        expect(mocks.stop).not.toHaveBeenCalled(); expect(mocks.start).not.toHaveBeenCalled();
        await click('確認切換到正式');
        expect(mocks.stop).toHaveBeenCalledWith({ stopAgents: true, ownedOnly: true }); expect(mocks.select).toHaveBeenCalledWith('two');
        expect(mocks.stop.mock.invocationCallOrder[0]).toBeLessThan(mocks.select.mock.invocationCallOrder[0]!);
        expect(mocks.select.mock.invocationCallOrder[0]).toBeLessThan(mocks.start.mock.invocationCallOrder[0]!);
        expect(mocks.start).toHaveBeenCalledOnce();
        expect(mocks.start.mock.calls[0]![0]).toMatchObject({ production: true, activeProfileId: 'two', credentialRevision: 'two-rev' });
        expect(getStoredSpawnKeyHash()).toBe('old-spawn-revision');
        expect(text()).toContain('正在等待伺服器連線');
    });
    it('shows the switch on the main screen and keeps profiles locked until the page reloads (#370)', async () => {
        mocks.start.mockResolvedValue({ ok: true, output: '', port: 12345, attached: false });
        await open(); await click('切換使用'); await click('確認切換到正式');
        // spawn 已送出、busy 結束：健康等待期間仍是切換中，不能再切一次
        expect(reloadWhenHealthy).toHaveBeenCalledOnce();
        expect(text()).toContain('正在切換到正式環境');
        expect(view.root.findByType(ServerEnvNotice).props.notice.tone).toBe('progress');
        expect(view.root.findByType(CredentialProfiles).props.busy).toBe(true);
        expect(button('編輯 主帳號').props.disabled).toBe(true);
        await click('關閉伺服器設定'); expect(text()).toContain('正在切換到正式環境');
        expect(button('重啟').props.disabled).toBe(true);
        // 逃生口：可以停止，切換提示也隨之結束
        await click('停止'); expect(view.root.findAllByType(ServerEnvNotice)).toHaveLength(0);
    });
    it('reports a failed start through the existing error path and keeps it visible on the main screen (#370)', async () => {
        mocks.start.mockResolvedValue({ ok: false, output: 'boom', port: 12345, attached: false, error: { kind: 'auth_failed', hint: null, lastLines: [] } });
        await open(); await click('切換使用'); await click('確認切換到正式');
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'err' }));
        expect(text()).toContain('帳號已切換，但伺服器未能啟動');
        expect(text()).toContain('切換到正式環境未完成');
        expect(view.root.findByType(ServerEnvNotice).props.notice.tone).toBe('action');
        expect(button('編輯 主帳號').props.disabled).toBe(false);
    });
    it('retires a failed switch notice when a later switch waits for the user (#370)', async () => {
        mocks.load.mockResolvedValue({ ...structuredClone(initial), autoStart: false });
        mocks.select.mockResolvedValueOnce({ ...initial, autoStart: false, activeProfileId: 'two', production: true, credentialRevision: 'two-rev', caPath: two.caPath, hasCaPassword: true });
        mocks.start.mockResolvedValue({ ok: false, output: 'boom', port: 12345, attached: false });
        await open();
        vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
        try {
            await click('切換使用'); await click('確認切換到正式');
            expect(text()).toContain('切換到正式環境未完成');
            mocks.status.mockResolvedValue({ running: false });
            await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
            mocks.select.mockResolvedValueOnce({ ...initial, autoStart: false });
            await click('切換使用'); await click('確認切換');
            expect(mocks.start).toHaveBeenCalledOnce();
            expect(text()).not.toContain('未完成'); expect(text()).toContain('設定已儲存，請按「啟動」套用');
        } finally { vi.useRealTimers(); }
    });
    it('starts a stopped server on switch while 自動啟動 is on (#370)', async () => {
        mocks.status.mockResolvedValue({ running: false });
        await open(); await click('切換使用'); await click('確認切換到正式');
        expect(mocks.start).toHaveBeenCalledOnce();
    });
    it('leaves a stopped server to the user when 自動啟動 is off, and says so on the main screen (#370)', async () => {
        mocks.status.mockResolvedValue({ running: false });
        mocks.load.mockResolvedValue({ ...structuredClone(initial), autoStart: false });
        mocks.select.mockResolvedValue({ ...initial, autoStart: false, activeProfileId: 'two', production: true, credentialRevision: 'two-rev', caPath: two.caPath, hasCaPassword: true });
        await open(); await click('切換使用');
        expect(text()).toContain('再按「啟動」套用');
        await click('確認切換到正式');
        expect(mocks.select).toHaveBeenCalledWith('two'); expect(mocks.start).not.toHaveBeenCalled();
        expect(text()).toContain('按「啟動」即可套用'); expect(text()).toContain('設定已儲存，請按「啟動」套用');
    });
    it('refuses a production profile that cannot start before stopping anything (#370)', async () => {
        mocks.load.mockResolvedValue({ ...structuredClone(initial), profiles: [one, { ...two, hasCaPassword: false }] });
        await open(); await click('切換使用'); await click('確認切換到正式');
        expect(text()).toContain('憑證'); expect(mocks.prepare).not.toHaveBeenCalled();
        expect(mocks.stop).not.toHaveBeenCalled(); expect(mocks.select).not.toHaveBeenCalled(); expect(mocks.start).not.toHaveBeenCalled();
        expect(view.root.findAllByType(ServerEnvNotice)).toHaveLength(0);
    });
    it('refuses a production profile without a certificate file before stopping anything (#370)', async () => {
        mocks.load.mockResolvedValue({ ...structuredClone(initial), profiles: [one, { ...two, caPath: '', hasCA: false, hasCaPassword: false }] });
        await open(); await click('切換使用'); await click('確認切換到正式');
        expect(text()).toContain('憑證檔'); expect(mocks.prepare).not.toHaveBeenCalled();
        expect(mocks.stop).not.toHaveBeenCalled(); expect(mocks.select).not.toHaveBeenCalled(); expect(mocks.start).not.toHaveBeenCalled();
    });
    it('restarts for another account in the same environment, and does not claim an environment change (#370)', async () => {
        const sibling = { ...one, id: 'sibling', name: '模擬備用', revision: 'sibling-rev' };
        mocks.load.mockResolvedValue({ ...structuredClone(initial), profiles: [one, sibling] });
        mocks.select.mockResolvedValue({ ...initial, profiles: [one, sibling], activeProfileId: 'sibling', credentialRevision: 'sibling-rev' });
        mocks.start.mockResolvedValue({ ok: true, output: '', port: 12345, attached: false });
        await open(); await click('切換使用');
        expect(text()).toContain('再自動以這個帳號重新啟動'); expect(text()).not.toContain('真實資金');
        await click('確認切換');
        expect(mocks.stop).toHaveBeenCalledWith({ stopAgents: true, ownedOnly: true }); expect(mocks.select).toHaveBeenCalledWith('sibling');
        expect(mocks.start).toHaveBeenCalledOnce();
        expect(mocks.start.mock.calls[0]![0]).toMatchObject({ production: false, activeProfileId: 'sibling', credentialRevision: 'sibling-rev' });
        expect(text()).toContain('正在切換帳號'); expect(text()).not.toContain('環境…');
    });
    it('switches a different profile through 儲存並重啟 on the same path (#370)', async () => {
        await open(); await click('編輯 備用帳號'); await click('儲存並重啟');
        expect(mocks.stop).toHaveBeenCalledOnce(); expect(mocks.select).toHaveBeenCalledWith('two'); expect(mocks.start).toHaveBeenCalledOnce();
        expect(text()).toContain('正在切換到正式環境');
    });
    it('names the environment when saving a changed environment with 儲存並重啟 (#370)', async () => {
        mocks.profile.mockResolvedValueOnce({ ...initial, production: true, caPath: '/fixture/ca.pfx', hasCaPassword: true, profiles: [{ ...one, environment: 'production', caPath: '/fixture/ca.pfx', hasCA: true, hasCaPassword: true }, two] });
        await open(); await click('編輯 主帳號'); await click('儲存並重啟');
        expect(mocks.select).not.toHaveBeenCalled(); expect(mocks.stop).toHaveBeenCalledOnce(); expect(mocks.start).toHaveBeenCalledOnce();
        expect(text()).toContain('正在切換到正式環境');
    });
    it('retires a failed switch notice when the settings are saved afterwards (#370)', async () => {
        const back = { ...two, environment: 'simulation' as const, caPath: '', hasCA: false, hasCaPassword: false };
        mocks.select.mockResolvedValueOnce({ ...initial, activeProfileId: 'two', production: true, credentialRevision: 'two-rev', caPath: two.caPath, hasCaPassword: true });
        mocks.start.mockResolvedValue({ ok: false, output: 'boom', port: 12345, attached: false });
        await open();
        vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
        try {
            await click('切換使用'); await click('確認切換到正式');
            expect(text()).toContain('切換到正式環境未完成');
            mocks.status.mockResolvedValue({ running: false });
            await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
            mocks.profile.mockResolvedValueOnce({ ...initial, profiles: [one, back], activeProfileId: 'two', production: false, credentialRevision: 'two-rev' });
            await click('編輯 備用帳號'); await click('僅儲存');
            expect(mocks.start).toHaveBeenCalledOnce();
            expect(text()).not.toContain('未完成'); expect(text()).toContain('設定已儲存，請按「啟動」套用');
        } finally { vi.useRealTimers(); }
    });
    it('tracks applying an environment change that was saved earlier, against the running server (#370)', async () => {
        const saved = { ...initial, production: true, caPath: '/fixture/ca.pfx', hasCaPassword: true, profiles: [{ ...one, environment: 'production' as const, caPath: '/fixture/ca.pfx', hasCA: true, hasCaPassword: true }, two] };
        mocks.load.mockResolvedValue(structuredClone(saved)); mocks.profile.mockResolvedValueOnce(saved);
        mocks.start.mockResolvedValue({ ok: true, output: '', port: 12345, attached: false });
        await open(); await click('編輯 主帳號'); await click('儲存並重啟');
        expect(mocks.start).toHaveBeenCalledOnce();
        expect(text()).toContain('正在切換到正式環境');
        expect(view.root.findByType(CredentialProfiles).props.busy).toBe(true);
    });
    it('keeps tracking a corrected retry of a failed switch through the health wait (#370)', async () => {
        const selected = { ...initial, activeProfileId: 'two', production: true, credentialRevision: 'two-rev', caPath: two.caPath, hasCaPassword: true };
        mocks.select.mockResolvedValueOnce(selected);
        mocks.start.mockResolvedValueOnce({ ok: false, output: 'boom', port: 12345, attached: false });
        await open();
        vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] });
        try {
            await click('切換使用'); await click('確認切換到正式');
            expect(text()).toContain('切換到正式環境未完成');
            mocks.status.mockResolvedValue({ running: false });
            await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
            mocks.profile.mockResolvedValueOnce(selected);
            mocks.start.mockResolvedValueOnce({ ok: true, output: '', port: 12345, attached: false });
            await click('編輯 備用帳號'); await click('儲存並啟動');
            expect(mocks.start).toHaveBeenCalledTimes(2);
            expect(text()).toContain('正在切換到正式環境'); expect(text()).not.toContain('未完成');
            expect(view.root.findByType(CredentialProfiles).props.busy).toBe(true);
        } finally { vi.useRealTimers(); }
    });
    it('keeps 僅儲存 from restarting but says on the main screen that the change is pending (#370)', async () => {
        mocks.profile.mockResolvedValueOnce({ ...initial, production: true, caPath: '/fixture/ca.pfx', hasCaPassword: true, profiles: [{ ...one, environment: 'production', caPath: '/fixture/ca.pfx', hasCA: true, hasCaPassword: true }, two] });
        await open(); await click('編輯 主帳號'); await click('僅儲存');
        expect(mocks.stop).not.toHaveBeenCalled(); expect(mocks.start).not.toHaveBeenCalled();
        expect(text()).toContain('環境設定已變更，請按「重啟」套用');
    });
    it('does not switch or delete when stopping fails', async () => {
        await open(); mocks.stop.mockResolvedValue({ ok: false, output: 'busy' });
        await click('切換使用'); await click('確認切換到正式');
        expect(mocks.select).not.toHaveBeenCalled(); expect(mocks.remove).not.toHaveBeenCalled();
        expect(mocks.start).not.toHaveBeenCalled(); expect(text()).toContain('無法停止伺服器，尚未變更帳號');
        expect(view.root.findAllByType(ServerEnvNotice)).toHaveLength(0);
    });
    it('requires confirmation and a stop before deleting the active profile', async () => {
        await open(); await click('刪除 主帳號'); expect(mocks.remove).not.toHaveBeenCalled();
        await click('確認刪除'); expect(mocks.remove).toHaveBeenCalledWith('one');
        expect(mocks.stop.mock.invocationCallOrder[0]).toBeLessThan(mocks.remove.mock.invocationCallOrder[0]!);
        expect(mocks.reload).toHaveBeenCalledOnce();
    });
    it('imports only after confirmation and receives no plaintext form values', async () => {
        await open(); mocks.env.mockResolvedValue({ kind: 'imported', fileName: 'fixture.env', settings: initial, profileId: 'two' });
        await click('新增帳號'); await click('從 .env 匯入'); expect(mocks.env).not.toHaveBeenCalled();
        await click('確認匯入'); expect(mocks.env).toHaveBeenCalledWith('file', 'simulation');
        // 匯入成功回到列表，畫面上不再有任何輸入欄位
        expect(view.root.findByType(CredentialProfiles).findAllByType('input')).toHaveLength(0); expect(text()).toContain('匯入並儲存帳號');
    });
    it('keeps keyboard focus when switching between the list, the editor and confirmations', async () => {
        // 按鈕被卸載時焦點會掉到 body，Escape 就送不到 dialog；確認焦點每次都移到對應位置
        const focused: string[] = [];
        const nodeMock = (element: ReactElement) => {
            const p = element.props as Record<string, unknown>;
            return { focus: () => { focused.push(String(p['aria-label'] ?? p.placeholder ?? [p.children].flat().filter(x => typeof x === 'string').join(''))); } };
        };
        const props = { settings: initial, busy: false, running: false, onSave: vi.fn(async () => initial), onAction: vi.fn(async () => initial), onImported: vi.fn() };
        await act(async () => { view = create(createElement(CredentialProfiles, props), { createNodeMock: nodeMock }); });
        await click('編輯 備用帳號'); expect(focused.at(-1)).toBe('例如：主帳號、模擬測試');
        await click('返回帳號列表'); expect(focused.at(-1)).toBe('編輯 備用帳號');
        await click('新增帳號'); expect(focused.at(-1)).toBe('例如：主帳號、模擬測試');
        await click('取消'); expect(focused.at(-1)).toBe('新增帳號');
        await click('刪除 備用帳號'); expect(focused.at(-1)).toBe('取消刪除');
        await click('取消刪除'); expect(focused.at(-1)).toBe('刪除 備用帳號');
        await click('切換使用'); expect(focused.at(-1)).toBe('取消切換');
        await click('確認切換'); expect(props.onAction).toHaveBeenCalledWith('select', 'two'); expect(focused.at(-1)).toBe('編輯 備用帳號');
    });
    it('shows migration and Linux fallback warnings without secrets', async () => {
        mocks.load.mockResolvedValue({ ...initial, credentialBackend: 'plaintext-fallback', fallbackPath: '/fixture/credentials.json', migrationError: '遷移未完成；明文設定已保留' });
        await open(); expect(text()).toContain('0600'); expect(text()).toContain('/fixture/credentials.json'); expect(text()).toContain('遷移未完成'); expect(text()).toContain('含 Agent');
    });
    it('logout stops then clears all active secrets through one native command and reloads', async () => {
        await open(); await click('登出並清除金鑰'); expect(mocks.logout).not.toHaveBeenCalled();
        await click('確認登出並清除金鑰');
        expect(mocks.logout).toHaveBeenCalledOnce(); expect(mocks.save).not.toHaveBeenCalled();
        expect(mocks.stop.mock.invocationCallOrder[0]).toBeLessThan(mocks.logout.mock.invocationCallOrder[0]!);
        expect(mocks.reload).toHaveBeenCalledOnce();
    });
    it('locks duplicate logout and profile operations while the stop is pending', async () => {
        await open(); let finish!: (value: { ok: boolean; output: string }) => void;
        mocks.stop.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await click('登出並清除金鑰'); await click('確認登出並清除金鑰');
        expect(view.root.findByType(ServerSettingsDialog).props.busy).toBe(true);
        await expect(view.root.findByType(ServerSettingsDialog).props.onSave({ name: 'test', environment: 'simulation', caPath: '' }, false)).rejects.toThrow('正在登出');
        await click('登出並清除金鑰'); expect(mocks.stop).toHaveBeenCalledTimes(1);
        await act(async () => finish({ ok: false, output: 'failed' })); expect(mocks.logout).not.toHaveBeenCalled();
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '登出未完成' }));
    });
    it('does not call an unknown server environment production during diagnostics', async () => {
        await open(); mocks.info.mockRejectedValue(new Error('offline')); await click('檢查目前帳戶');
        expect(text()).toContain('環境：未知'); expect(text()).not.toContain('環境：⚠ 正式');
    });
    // SDK 1.8.1：token 被撤銷／封鎖（401）後 /health 回 503 unhealthy 且不自癒
    it('names a disconnected session instead of waiting on 連線中… forever', async () => {
        mocks.status.mockResolvedValue({ running: true, healthy: false, simulation: true, scheme: 'http', port: 12345 });
        mocks.health.mockResolvedValue({ status: 'unhealthy', version: '1.8.1', timestamp: '', session_recovering: false, session_recovery_attempts: 0 });
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        await act(async () => { await vi.waitFor(() => expect(text()).toContain('連線中斷')); });
        expect(text()).toContain('不會自動恢復；請重新啟動伺服器重新登入');
        expect(text()).not.toContain('已啟動，等待行情連線');
        expect(text()).not.toContain('伺服器不健康');
    });

    it('masks the server log before keeping the tail for copied diagnostics', async () => {
        const copy = vi.fn(async (_text: string) => undefined);
        vi.stubGlobal('navigator', { platform: 'test', clipboard: { writeText: copy } });
        mocks.stop.mockResolvedValue({ ok: true, output: 'PYAPI/A123456789/10.0.0.1/_ code: 403' + '.'.repeat(572) });
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        await click('停止');
        await click('複製診斷');
        await vi.waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining('code: 403')));
        expect(copy.mock.calls[0]![0]).not.toMatch(/456789|10\.0\.0\.1/);
    });

    it('includes the Agent runtime exit cause in copied server diagnostics', async () => {
        const copy = vi.fn(async (_text: string) => undefined);
        vi.stubGlobal('navigator', { platform: 'test', clipboard: { writeText: copy } });
        noteContractRefreshFailure('type=FUT status=500 error=Error');
        recordAgentRuntimeFailure('Claude 連線失敗', 'exit code: 3\nInvalid settings\nAuthorization: Bearer hidden-token');
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        await click('複製診斷');
        await act(async () => {
            await vi.waitFor(() => expect(copy).toHaveBeenCalledWith(expect.stringContaining('exit code: 3\nInvalid settings')));
        });
        expect(copy.mock.calls[0]![0]).not.toContain('hidden-token');
        expect(copy.mock.calls[0]![0]).toMatch(/Contract refresh failures \(last 1\) ---\n\S+Z window=\S+ type=FUT status=500 error=Error/);
    });
    it('opens the in-app apply guide from 伺服器設定 › 帳號 and returns to the account editor for the CA password', async () => {
        mocks.guideOpen.mockResolvedValue('overlay');
        await open();
        expect(view.root.findAllByType(ApplyGuidePanel)).toHaveLength(0);
        await click('申請／下載憑證導覽');
        // 設定對話框讓位給導覽面板；開始頁先選要做的事，還沒打開官網
        expect(view.root.findAllByType(ServerSettingsDialog)).toHaveLength(0);
        expect(view.root.findByType(ApplyGuidePanel).props.request.task).toBeNull();
        expect(text()).toContain('要在官網上做什麼？');
        expect(mocks.guideOpen).not.toHaveBeenCalled();
        // 導覽要求到帳號設定輸入憑證密碼：直接打開那個帳號的編輯畫面
        const reads = mocks.reread.mock.calls.length;
        await act(async () => view.root.findByType(ApplyGuidePanel).props.onOpenAccount('two'));
        // 先重新讀帳號資料（剛設定的憑證路徑）再打開編輯畫面
        expect(mocks.reread.mock.calls.length).toBeGreaterThan(reads);
        expect(view.root.findByType(ServerSettingsDialog).props.initialEditId).toBe('two');
        expect(view.root.findByType(CredentialProfiles).findAllByType('input').length).toBeGreaterThan(0);
        expect(view.root.findByType(ApplyGuidePanel)).toBeDefined();
        // 讀不到最新帳號資料：不打開編輯畫面（避免帶著舊的憑證路徑存回去）
        await click('關閉伺服器設定');
        mocks.load.mockRejectedValueOnce(new Error('無法讀取'));
        await act(async () => view.root.findByType(ApplyGuidePanel).props.onOpenAccount('two'));
        expect(view.root.findAllByType(ServerSettingsDialog)).toHaveLength(0);
        expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '帳號資料讀取失敗' }));
        await act(async () => view.root.findByType(ApplyGuidePanel).props.onClose());
        expect(view.root.findAllByType(ApplyGuidePanel)).toHaveLength(0);
    });
    it('reloads the profiles when the apply window saves a key or certificate, even with the panel closed', async () => {
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        expect(view.root.findAllByType(ApplyGuidePanel)).toHaveLength(0);
        const reads = mocks.reread.mock.calls.length;
        await act(async () => { for (const handler of [...mocks.guideHandlers]) handler({ kind: 'ca-attached' }); });
        // 一定重新讀一次（不沿用存檔前就開始的讀取）
        expect(mocks.reread.mock.calls.length).toBeGreaterThan(reads);
    });
    it('saves the certificate attached in the background, not the path the open editor started with', async () => {
        await open(); await click('編輯 備用帳號');
        // 編輯畫面開著時，申請視窗替這個帳號收下新憑證（原生端已刪掉舊檔）
        const attached = { ...two, caPath: '/fixture/ca/two/Sinopac-0123456789abcdef.pfx', hasCaPassword: false, revision: 'two-rev-2' };
        mocks.load.mockResolvedValue({ ...initial, profiles: [one, attached] });
        await act(async () => { for (const handler of [...mocks.guideHandlers]) handler({ kind: 'ca-attached' }); });
        expect(text()).toContain('Sinopac-0123456789abcdef.pfx');
        await change(3, 'fixture-ca-password'); await click('僅儲存');
        // 送出的密碼在存檔後就從物件清掉，這裡只看路徑
        expect(mocks.profile).toHaveBeenCalledWith({ id: 'two', name: '備用帳號', environment: 'production', caPath: attached.caPath });
    });
    it('keeps a certificate file the user picked in the editor over one attached in the background', async () => {
        mocks.ca.mockResolvedValue('/fixture/picked.pfx');
        await open(); await click('編輯 備用帳號'); await click('更換');
        mocks.load.mockResolvedValue({ ...initial, profiles: [one, { ...two, caPath: '/fixture/ca/two/Sinopac-0123456789abcdef.pfx', revision: 'two-rev-2' }] });
        await act(async () => { for (const handler of [...mocks.guideHandlers]) handler({ kind: 'ca-attached' }); });
        expect(text()).toContain('picked.pfx');
        await click('僅儲存');
        expect(mocks.profile).toHaveBeenCalledWith({ id: 'two', name: '備用帳號', environment: 'production', caPath: '/fixture/picked.pfx' });
    });
    it('keeps the newest profiles when an older refresh finishes last', async () => {
        await open(); await click('編輯 備用帳號');
        const withCa = (name: string) => ({ ...initial, profiles: [one, { ...two, caPath: `/fixture/ca/two/${name}.pfx` }] });
        let finishOld!: (value: DesktopSettings) => void;
        mocks.reread.mockImplementationOnce(() => new Promise<DesktopSettings>(resolve => { finishOld = resolve; }));
        mocks.reread.mockImplementationOnce(async () => withCa('Sinopac-second'));
        const attach = async () => act(async () => { for (const handler of [...mocks.guideHandlers]) handler({ kind: 'ca-attached' }); });
        await attach(); await attach();
        expect(text()).toContain('Sinopac-second.pfx');
        await act(async () => finishOld(withCa('Sinopac-first')));
        expect(text()).toContain('Sinopac-second.pfx');
    });
    it('opens the account editor only after the newest profile refresh has arrived', async () => {
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        await act(async () => { requestApplyGuide(null); });
        const withCa = (name: string) => ({ ...initial, profiles: [one, { ...two, caPath: `/fixture/ca/two/${name}.pfx` }] });
        let finishOld!: (value: DesktopSettings) => void; let finishNew!: (value: DesktopSettings) => void;
        mocks.reread.mockImplementationOnce(() => new Promise<DesktopSettings>(resolve => { finishOld = resolve; }));
        // 憑證事件會讓伺服器設定和導覽面板各要求一次重新讀取：都還沒回來
        const pending = new Promise<DesktopSettings>(resolve => { finishNew = resolve; });
        mocks.reread.mockImplementation(() => pending);
        await act(async () => view.root.findByType(ApplyGuidePanel).props.onOpenAccount('two'));
        await act(async () => { for (const handler of [...mocks.guideHandlers]) handler({ kind: 'ca-attached' }); });
        await act(async () => finishOld(withCa('Sinopac-first')));
        expect(view.root.findAllByType(ServerSettingsDialog)).toHaveLength(0);
        await act(async () => finishNew(withCa('Sinopac-second')));
        expect(view.root.findByType(ServerSettingsDialog).props.initialEditId).toBe('two');
        expect(text()).toContain('Sinopac-second.pfx');
    });
    it('starts the production key task directly from the shortcut request', async () => {
        mocks.guideOpen.mockResolvedValue('overlay');
        await act(async () => { view = create(createElement(ServerManager, { open: true, onToggle: vi.fn() })); });
        await act(async () => { expect(requestApplyGuide('production')).toBe(true); });
        expect(view.root.findByType(ApplyGuidePanel).props.request.task).toBe('production');
        expect(mocks.guideOpen).toHaveBeenCalledOnce();
        expect(text()).toContain('登入永豐金證券網站');
    });
    it('shows the guide entry only where the caller wires it', async () => {
        const props = { settings: initial, busy: false, running: false, onSave: vi.fn(), onAction: vi.fn(), onImported: vi.fn() };
        await act(async () => { view = create(createElement(CredentialProfiles, props)); });
        expect(text()).not.toContain('申請／下載憑證導覽');
        const onOpenGuide = vi.fn();
        await act(async () => { view.update(createElement(CredentialProfiles, { ...props, onOpenGuide })); });
        await click('申請／下載憑證導覽');
        expect(onOpenGuide).toHaveBeenCalledOnce();
    });
});
