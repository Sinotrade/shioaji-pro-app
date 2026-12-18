import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    return { load: vi.fn(), ack: vi.fn(), toggle: vi.fn() };
});
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/risk', () => ({ getDailyPnl: () => 0, setRiskSettings: vi.fn(), useRiskSettings: () => ({}) }));
vi.mock('../lib/tauri', () => ({ openExternalUrl: vi.fn(), setAgentHarnessEnabled: mocks.toggle }));
vi.mock('../lib/desktop-credentials', () => ({
    loadDesktopSettings: mocks.load,
    ackAgentHarnessNotice: mocks.ack,
}));

import { AgentSection } from './settings-dialog';

const upgrade = '交易保護已在這一版重新開啟。舊版的關閉設定不再沿用；如要關閉，請在下方切換並於系統視窗確認。';
const session = '這次關閉只到 App 結束，下次開啟 App 會恢復交易保護：系統金鑰庫目前無法使用，或憑證存在備用檔案。';
let view: ReactTestRenderer;
const render = () => act(async () => { view = create(createElement(AgentSection)); });
const text = () => JSON.stringify(view.toJSON());
const protection = () => view.root.findByProps({ 'aria-label': '保護 Agent 下單操作' });
const toggle = () => act(async () => { await protection().props.onClick(); });

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    mocks.load.mockReset().mockResolvedValue({ agentHarnessEnabled: true });
    mocks.toggle.mockReset().mockResolvedValue({ restarted: false, portChanged: false });
    // Snapshot the committed tree at acknowledgement, not after act() flushes.
    mocks.ack.mockReset().mockImplementation(() => text());
});
afterEach(async () => {
    await act(async () => view.unmount());
});

it.each([
    ['reenabled_after_upgrade', true, upgrade],
    ['session_only', false, session],
] as const)('displays %s before acknowledging it on mount', async (notice, enabled, message) => {
    mocks.load.mockResolvedValueOnce({ agentHarnessEnabled: enabled, agentHarnessNotice: notice });
    await render();
    expect(protection().props['aria-checked']).toBe(enabled);
    expect(text()).toContain(message);
    expect(mocks.ack).toHaveBeenCalledExactlyOnceWith(notice);
    expect(mocks.ack.mock.results[0]?.value).toContain(message);
});

it('uses the committed value even if it differs from the requested value and skips absent or null notices', async () => {
    await render();
    mocks.load.mockResolvedValueOnce({ agentHarnessEnabled: true, agentHarnessNotice: null });
    await toggle();
    expect(mocks.toggle).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(protection().props['aria-checked']).toBe(true);
    expect(mocks.ack).not.toHaveBeenCalled();
});

it('shows the session warning after disabling protection and then acknowledges it', async () => {
    await render();
    expect(mocks.ack).not.toHaveBeenCalled();
    mocks.load.mockResolvedValueOnce({ agentHarnessEnabled: false, agentHarnessNotice: 'session_only' });
    await toggle();
    expect(protection().props['aria-checked']).toBe(false);
    expect(mocks.ack).toHaveBeenCalledExactlyOnceWith('session_only');
    expect(mocks.ack.mock.results[0]?.value).toContain(session);
});

it('refreshes on failure and keeps the error even if the state changed', async () => {
    await render();
    mocks.toggle.mockRejectedValueOnce(new Error('切換失敗'));
    mocks.load.mockResolvedValueOnce({ agentHarnessEnabled: false });
    await toggle();
    expect(protection().props['aria-checked']).toBe(false);
    expect(text()).toContain('切換失敗');
    expect(text()).not.toContain('伺服器已自動重啟');
});

it('does not present a stale switch or success when the refresh fails', async () => {
    await render();
    mocks.toggle.mockResolvedValueOnce({ restarted: true, portChanged: false });
    mocks.load.mockRejectedValueOnce(new Error('unavailable'));
    await toggle();
    expect(view.root.findAllByProps({ role: 'switch' })).toHaveLength(0);
    expect(text()).toContain('無法確認交易保護狀態');
    expect(text()).not.toContain('伺服器已自動重啟');
});

it('leaves a late notice pending when the user has left the page', async () => {
    let finish!: () => void;
    mocks.load.mockReturnValueOnce(new Promise(resolve => {
        finish = () => resolve({ agentHarnessEnabled: true, agentHarnessNotice: 'reenabled_after_upgrade' });
    }));
    await render();
    expect(text()).toContain('讀取交易保護設定');
    await act(async () => view.unmount());
    await act(async () => finish());
    expect(mocks.ack).not.toHaveBeenCalled();
});
