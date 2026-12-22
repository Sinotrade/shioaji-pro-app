// 頂列環境徽章：同一位址的伺服器換成另一個模式時要跟著換，未知時不沿用舊的模式
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ simulation: true as boolean | null }));
vi.mock('../lib/risk', () => ({ setRiskSettings: vi.fn(), useRiskSettings: () => ({ locked: false }) }));
vi.mock('../lib/flash-account', () => ({ flashPopoutParams: vi.fn(), reseedPopoutFlashAccounts: vi.fn() }));
vi.mock('../lib/order-account', () => ({ mainFlashSelection: vi.fn() }));
vi.mock('../lib/tauri', () => ({ appVersion: async () => '', checkForUpdates: vi.fn(), listenTrayEvents: async () => () => undefined, openFlashTiles: vi.fn() }));
vi.mock('./market-bar', () => ({ MarketBar: () => null }));
vi.mock('./layout-library', () => ({ LayoutLibrary: () => null }));
vi.mock('./server-manager', () => ({ ServerManager: () => null }));
vi.mock('./settings-dialog', () => ({ SettingsDialog: () => null }));
vi.mock('./foreign-server-chip', () => ({ ForeignServerChip: () => null }));
vi.mock('./server-env-notice', () => ({ WebServerHint: () => null }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live' }));

import { HudHeader } from './hud-header';
import { setServerAttachment } from '../lib/server-adoption';
import { fetchInfo } from '../lib/shioaji';
import { forgetServerInfo } from '../lib/server-info-store';
import { getApiBase } from '../lib/runtime';

let view: ReactTestRenderer | undefined;
const text = () => JSON.stringify(view!.toJSON());
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); });
const open = async () => {
    const noop = () => undefined;
    const props = { visiblePanels: [], hiddenPanels: [], profiles: [], currentWorkspace: { layout: [] } } as unknown as Parameters<typeof HudHeader>[0];
    await act(async () => { view = create(createElement(HudHeader, { ...props, onLoadPreset: noop })); });
    await settle();
};
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(async () => {
        if (m.simulation === null) throw new Error('offline');
        return new Response(JSON.stringify({ version: '1.8.0', simulation: m.simulation }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    m.simulation = true;
    forgetServerInfo(getApiBase());
    setServerAttachment({ kind: 'unknown' });
});
afterEach(async () => { await act(async () => view?.unmount()); view = undefined; vi.unstubAllGlobals(); });

it('同一位址由模擬換成正式：斷線時顯示未確認，得知後顯示正式', async () => {
    await open();
    expect(text()).toContain('模擬環境');
    await act(async () => { forgetServerInfo(getApiBase()); }); // the stream went down
    expect(text()).not.toContain('模擬環境');
    expect(text()).toContain('環境未確認');
    m.simulation = false;
    await act(async () => { await fetchInfo(); });
    expect(text()).toContain('正式環境');
    expect(text()).not.toContain('模擬環境');
    expect(text()).not.toContain('環境未確認');
});

it('伺服器還沒回應時寫未確認，不留空白', async () => {
    m.simulation = null;
    await open();
    expect(text()).toContain('環境未確認');
});

it('外部伺服器的說明也用目前的模式，不用採用當時的', async () => {
    await open();
    await act(async () => { setServerAttachment({ kind: 'external', port: 8123, simulation: true }); });
    expect(text()).toContain('另一個程式啟動的模擬伺服器');
    m.simulation = false;
    await act(async () => { await fetchInfo(); });
    expect(text()).toContain('另一個程式啟動的正式伺服器');
    expect(text()).not.toContain('模擬伺服器');
    await act(async () => { forgetServerInfo(getApiBase()); });
    expect(text()).toContain('另一個程式啟動的伺服器');
});
