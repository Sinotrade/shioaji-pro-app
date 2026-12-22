import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
    };
    return {
        tauri: { value: false },
        open: vi.fn(async () => undefined),
        profiles: [] as { environment: 'simulation' | 'production' }[],
        accounts: [
            { account_type: 'S', broker_id: '9A95', account_id: '1234567', signed: true, person_id: '', username: '測試甲' },
            { account_type: 'F', broker_id: 'F002000', account_id: '7654321', signed: false, person_id: '', username: '測試乙' },
        ],
    };
});

vi.mock('../lib/account-store', () => ({
    useAccounts: () => ({ accounts: fixture.accounts, selectedStock: fixture.accounts[0], selectedFutures: null, loaded: true }),
    ensureAccounts: () => undefined,
    refreshAccounts: async () => undefined,
    selectAccount: vi.fn(),
}));
vi.mock('../lib/runtime', async (orig) => ({
    ...(await orig<typeof import('../lib/runtime')>()),
    get isTauri() { return fixture.tauri.value; },
}));
vi.mock('../lib/desktop-credentials', async (orig) => ({
    ...(await orig<typeof import('../lib/desktop-credentials')>()),
    loadDesktopSettings: async () => ({ profiles: fixture.profiles }),
}));
vi.mock('../lib/risk', () => ({ getDailyPnl: () => 0, setRiskSettings: vi.fn(), useRiskSettings: () => ({}) }));
vi.mock('../lib/tauri', () => ({
    openExternalUrl: fixture.open,
    isAgentHarnessEnabled: () => false,
    setAgentHarnessEnabled: vi.fn(),
}));

import { setPrivacyMode } from '../lib/privacy';
import { getBranchNames, setBranchNames } from '../lib/broker-branch';
import { Switch } from '../ui';
import { AccountsSection, ProductionKeyShortcut } from './settings-dialog';
import { onApplyGuideRequest } from '../lib/apply-guide-reentry';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';
import { getApiBase } from '../lib/runtime';

let view: ReactTestRenderer | undefined;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); forgetServerInfo(getApiBase()); });
afterEach(async () => {
    await act(async () => view?.unmount());
    view = undefined;
    setPrivacyMode(false);
    fixture.tauri.value = false;
    fixture.profiles = [];
    fixture.open.mockClear();
});

const text = () => JSON.stringify(view!.toJSON());
const render = async () => { await act(async () => { view = create(createElement(AccountsSection)); }); };

it('labels signed=false as 未簽署或未測試 with a consistent tooltip', async () => {
    await render();
    expect(text()).toContain('未簽署或未測試（無法下單）');
    expect(text()).not.toMatch(/未簽署（無法下單）|未簽署 API 約定書/);
    const unsigned = view!.root.findAll((n) => n.type === 'button' && n.props.disabled === true);
    expect(unsigned).toHaveLength(1);
    expect(unsigned[0]!.props.title).toBe('尚未完成 API 約定書簽署或模擬測試，無法下單');
});
it('enables unsigned accounts and updates signing copy when simulation info arrives (#228)', async () => {
    await render();
    const unsignedButton = () => view!.root.findAllByType('button').find(n => n.props.title?.includes('模擬測試'))!;
    expect(unsignedButton().props.disabled).toBe(true);
    await act(async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
    });
    const label = '模擬可下單；正式交易需完成簽署與模擬測試';
    expect(unsignedButton().props.disabled).toBe(false);
    expect(unsignedButton().props.title).toBe(label);
    expect(text()).toContain(label);
    expect(text()).not.toContain('無法下單');
    expect(text()).not.toContain('無法選為下單帳戶');
    expect(fixture.accounts[1]!.signed).toBe(false);
    await act(async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as import('../lib/shioaji').ServerInfo);
    });
    expect(unsignedButton().props.disabled).toBe(true);
    expect(text()).toContain('未簽署或未測試（無法下單）');
});

it('links the API management page and only the signing page for the unsigned account type', async () => {
    await render();
    expect(text()).toContain('尚未完成 API');
    const links = view!.root.findAllByType('a');
    expect(links.map((a) => a.props.href)).toEqual([
        'https://www.sinotrade.com.tw/newweb/PythonAPIKey/',
        'https://www.sinotrade.com.tw/newweb/signCenter/F_openApi/',
    ]);
    for (const a of links) {
        expect(a.props.target).toBe('_blank');
        expect(a.props.rel).toContain('noopener');
    }
    // browser build: default navigation (new tab), no shell call
    const ev = { preventDefault: vi.fn() };
    links[0]!.props.onClick(ev);
    expect(ev.preventDefault).not.toHaveBeenCalled();
    expect(fixture.open).not.toHaveBeenCalled();
});

it('opens links in the system browser on desktop', async () => {
    fixture.tauri.value = true;
    await render();
    const link = view!.root.findAllByType('a')[1]!;
    const ev = { preventDefault: vi.fn() };
    link.props.onClick(ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(fixture.open).toHaveBeenCalledWith('https://www.sinotrade.com.tw/newweb/signCenter/F_openApi/');
});

it('hides the link block when every account is usable', async () => {
    fixture.accounts[1]!.signed = true;
    try {
        await render();
        expect(view!.root.findAllByType('a')).toHaveLength(0);
        expect(text()).not.toContain('未簽署或未測試');
    } finally {
        fixture.accounts[1]!.signed = false;
    }
});

it('masks account ids and holder names in privacy mode', async () => {
    await render();
    expect(text()).toContain('1234567');
    expect(text()).toContain('測試甲');
    await act(async () => { setPrivacyMode(true); });
    expect(text()).not.toContain('1234567');
    expect(text()).not.toContain('7654321');
    expect(text()).not.toContain('測試甲');
    expect(text()).not.toContain('測試乙');
    expect(text()).toContain('•••••67');
    expect(text()).toContain('•••');
});

it('shows branch names by default and branch codes when the 分公司顯示中文名稱 switch is off', async () => {
    const flat = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : flat(c)).join('');
    const toggle = () => view!.root.find(n => n.type === Switch && n.props.label === '分公司顯示中文名稱');
    await render();
    expect(flat(view!.root)).toContain('永豐期貨-7654321');
    expect(flat(view!.root)).toContain('9A95-1234567'); // 對照表沒有的代號維持代號
    expect(toggle().props.checked).toBe(true);
    try {
        await act(async () => toggle().props.onChange(false));
        expect(getBranchNames()).toBe(false);
        expect(toggle().props.checked).toBe(false);
        expect(flat(view!.root)).toContain('F002000-7654321');
        expect(flat(view!.root)).not.toContain('永豐期貨');
    } finally {
        setBranchNames(true);
    }
});

it('offers 申請正式 API Key in the account selector only in the desktop app without a production profile', async () => {
    const requests: unknown[] = [];
    const off = onApplyGuideRequest((task) => requests.push(task));
    try {
        await act(async () => { view = create(createElement(ProductionKeyShortcut)); });
        expect(view!.toJSON()).toBeNull(); // 網頁版：沒有導覽
        await act(async () => view!.unmount());
        fixture.tauri.value = true;
        fixture.profiles = [{ environment: 'simulation' }];
        await act(async () => { view = create(createElement(ProductionKeyShortcut)); });
        expect(text()).toContain('目前只有模擬帳號');
        await act(async () => view!.root.findByType('button').props.onClick());
        expect(requests).toEqual(['production']);
        await act(async () => view!.unmount());
        fixture.profiles = [{ environment: 'simulation' }, { environment: 'production' }];
        await act(async () => { view = create(createElement(ProductionKeyShortcut)); });
        expect(view!.toJSON()).toBeNull();
        // 帳號選擇區塊裡也有這個捷徑
        await act(async () => view!.unmount());
        fixture.profiles = [{ environment: 'simulation' }];
        await render();
        expect(view!.root.findAllByType(ProductionKeyShortcut)).toHaveLength(1);
    } finally { off(); }
});
