// @vitest-environment happy-dom
// 開了「雙擊 Esc 全部刪單」時，下單面板的帳戶選單與亮起的確認鈕：按 Esc 先關閉或取消確認，
// 這一下不算進連按兩下（UX-KEY-1）。用真的 DOM 與真的 use-hotkeys；沒有東西可關時，連按兩下照常全部刪單。
import { act } from 'react';
import '../test/server-mode-confirmed';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';

const m = vi.hoisted(() => ({
    notify: vi.fn(), cancelAll: vi.fn(async () => {}), future: vi.fn(), stock: vi.fn(), place: vi.fn(), confirm: vi.fn(),
    // 原本選的期貨帳戶還在不在名單裡（#763：不在時不自動換，顯示「請選擇帳戶」）
    futuresPicked: true,
    accounts: [
        { account_type: 'F', broker_id: 'BR', account_id: '0000001', signed: true, person_id: '', username: '測試一號' },
        { account_type: 'F', broker_id: 'BR', account_id: '0000002', signed: true, person_id: '', username: '測試二號' },
        { account_type: 'H', broker_id: 'BR', account_id: '0000003', signed: true, person_id: '', username: '測試三號' },
    ],
}));
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: m.accounts, selectedStock: null, selectedFutures: m.futuresPicked ? m.accounts[0] : null, selectedIntl: m.accounts[2], loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/account-tradable', () => ({ canTrade: (a: { signed: boolean }) => a.signed }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: { broker_id: string; account_id: string }) => `${a.broker_id}-${a.account_id}` }));
vi.mock('../lib/risk', () => ({
    checkOrderAllowed: () => null,
    checkUsOrderAllowed: () => null,
    getRiskSettings: () => ({ confirmManualOrders: false, escCancelAll: true }),
}));
vi.mock('../lib/shioaji', () => ({
    isUsContract: (c: { region?: string } | null | undefined) => c?.region === 'US',
    fetchInfo: () => new Promise(() => undefined),
    placeFuturesOrder: m.future,
    placeStockOrder: m.stock,
}));
vi.mock('../lib/us/us-api', () => ({ placeUsOrder: m.place, usErrorText: String }));
vi.mock('../lib/us/us-trading-state', () => ({ observeUsTrade: vi.fn() }));
// 美股面板會訂閱並輪詢停牌：測試不對外連線
vi.mock('../lib/us/us-halts', () => ({ useUsHalt: () => null, usHaltLabel: () => '' }));
vi.mock('../hooks/use-us-snapshot', async importOriginal => ({ ...(await importOriginal<object>()), useUsSnapshot: () => null }));
vi.mock('../lib/trade', () => ({ notify: m.notify, cancelAllOrders: m.cancelAll }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({
    useTradingLive: () => true,
    // 美股沒有成交價時用參考價；台股帶入現價
    useQuote: (key: string | null) => (key?.startsWith('US:') ? undefined : { tick: { close: '100' } }),
}));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
vi.mock('../lib/allocation', () => ({ allocateByRatio: (t: number, w: number[]) => w.map(() => t), loadAllocPresets: () => [], saveAllocPreset: () => [], deleteAllocPreset: () => [] }));
import { useHotkeys } from '../hooks/use-hotkeys';
import { resetEscCancelArm } from '../lib/esc-cancel-arm';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';
import { OrderTicket } from './order-ticket';

const fut = { code: 'TMF', name: 'TMF', security_type: 'FUT', exchange: 'TAIFEX', reference: 100 } as unknown as ContractInfo;
const aapl = {
    region: 'US', exchange: 'NASDAQ', code: 'AAPL', security_type: 'STK', target_code: null, name: 'Apple Inc.',
    currency: 'USD', limit_up: 0, limit_down: 0, reference: 230.1, day_trade: '', update_date: '', category: '',
    margin_trading_balance: 0, short_selling_balance: 0, us_reference: '230.1', reference_date: '2026-11-17',
} as unknown as ContractInfo;

const noop = () => {};
function Screen({ contract }: { contract: ContractInfo }) {
    useHotkeys({ onOpenPalette: noop, onAfterCancelAll: noop });
    return (
        <>
            <OrderTicket contract={contract} onPlaced={noop} />
            <button>別的面板</button>
        </>
    );
}

let root: Root;
// 兩下 Esc 的間隔由測試決定，電腦忙碌時不會超過 0.6 秒的判斷
let now: number;

beforeEach(() => {
    vi.clearAllMocks();
    m.futuresPicked = true;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    resetEscCancelArm();
    now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const render = (contract: ContractInfo = fut) => act(async () => root.render(<Screen contract={contract} />));
const button = (re: RegExp) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => re.test(b.textContent ?? ''));
const exec = () => button(/^(買進下單|確認買進)/)!;
const chip = () => document.querySelector<HTMLButtonElement>('button[title^="下單帳號"]')!;
const menuItems = () => [...document.querySelectorAll('button')].filter(b => /測試.號/.test(b.textContent ?? ''));
// 真的點選：pointerdown、mousedown，可取得焦點的按鈕拿到焦點，再觸發 click
const click = (node: HTMLElement, { focus = true } = {}) => act(async () => {
    node.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    if (focus) node.focus();
    node.click();
});
const esc = async (gapMs = 100, init: KeyboardEventInit = {}) => {
    now += gapMs;
    await act(async () => {
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }));
    });
};
const hints = () => m.notify.mock.calls.filter(c => c[0]?.title === '再按一次 Esc 全部刪單').length;
// 沒有東西可關之後：第一下跳提示，第二下全部刪單
async function expectPlainDoubleEsc() {
    const before = hints();
    await esc();
    expect(hints()).toBe(before + 1);
    expect(m.cancelAll).not.toHaveBeenCalled();
    await esc();
    expect(m.cancelAll).toHaveBeenCalledOnce();
}

describe('台股下單面板', () => {
    it('沒有東西可關：連按兩下 Esc 照常全部刪單，第一下跳提示', async () => {
        await render();
        await expectPlainDoubleEsc();
    });

    it('兩下 Esc 超過 0.6 秒：不刪單', async () => {
        await render();
        await esc();
        await esc(700);
        expect(m.cancelAll).not.toHaveBeenCalled();
        expect(hints()).toBe(2);
    });

    it('帳戶選單開著：Esc 關選單，不跳提示；接著連按兩下才全部刪單', async () => {
        await render();
        await click(chip());
        expect(menuItems()).toHaveLength(2);
        await esc();
        expect(menuItems()).toHaveLength(0);
        expect(hints()).toBe(0);
        expect(m.cancelAll).not.toHaveBeenCalled();
        await expectPlainDoubleEsc();
    });

    it('確認鈕亮著：Esc 取消確認，不跳提示、不刪單、不送單；接著連按兩下才全部刪單', async () => {
        await render();
        await click(exec());
        expect(exec().textContent).toContain('確認買進');
        await esc();
        expect(exec().textContent).toBe('買進下單');
        expect(hints()).toBe(0);
        expect(m.cancelAll).not.toHaveBeenCalled();
        expect(m.future).not.toHaveBeenCalled();
        await expectPlainDoubleEsc();
    });

    it('確認鈕亮著時按住 Esc 不放：第一下取消確認，連發的不算進雙擊 Esc，不跳提示、不刪單', async () => {
        await render();
        await click(exec());
        await esc();
        for (let i = 0; i < 3; i++) await esc(30, { repeat: true });
        expect(exec().textContent).toBe('買進下單');
        expect(hints()).toBe(0);
        expect(m.cancelAll).not.toHaveBeenCalled();
        expect(m.future).not.toHaveBeenCalled();
    });

    it('分倉的確認鈕亮著：Esc 取消確認，不跳提示', async () => {
        await render();
        await click(button(/多帳戶分倉/)!);
        await click(button(/^分倉買進/)!);
        expect(button(/^確認分倉買進/)).toBeDefined();
        await esc();
        expect(button(/^確認分倉買進/)).toBeUndefined();
        expect(button(/^分倉買進/)).toBeDefined();
        expect(hints()).toBe(0);
        expect(m.future).not.toHaveBeenCalled();
    });

    it('確認鈕亮著時又打開帳戶選單：一下 Esc 只關選單，再一下才取消確認', async () => {
        await render();
        await click(exec());
        await click(chip());
        expect(menuItems()).toHaveLength(2);
        await esc();
        expect(menuItems()).toHaveLength(0);
        expect(exec().textContent).toContain('確認買進');
        await esc();
        expect(exec().textContent).toBe('買進下單');
        expect(hints()).toBe(0);
        expect(m.cancelAll).not.toHaveBeenCalled();
    });

    it('焦點在面板的輸入框：Esc 一樣取消確認', async () => {
        await render();
        await click(exec());
        await click(document.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!);
        expect(exec().textContent).toContain('確認買進');
        await esc();
        expect(exec().textContent).toBe('買進下單');
        expect(hints()).toBe(0);
    });

    it('焦點在 <body>、最後一次點選在確認鈕（macOS 的 WKWebView 點按鈕不給焦點）：Esc 取消確認', async () => {
        await render();
        await click(exec(), { focus: false });
        expect(document.activeElement).toBe(document.body);
        expect(exec().textContent).toContain('確認買進');
        await esc();
        expect(exec().textContent).toBe('買進下單');
        expect(hints()).toBe(0);
    });

    it('確認鈕亮著、最後一次點選在別的面板：Esc 不取消確認，連按兩下照常全部刪單', async () => {
        await render();
        await click(exec());
        await click(button(/^別的面板$/)!);
        await expectPlainDoubleEsc();
        expect(exec().textContent).toContain('確認買進');
        expect(m.future).not.toHaveBeenCalled();
    });

    it('確認鈕亮著、之後點了別的面板不能取得焦點的地方（例：K 線圖），焦點回到 <body>：連按兩下 Esc 照常全部刪單，確認鈕仍亮著', async () => {
        await render();
        await click(exec());
        await act(async () => {
            button(/^別的面板$/)!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            (document.activeElement as HTMLElement).blur();
        });
        expect(document.activeElement).toBe(document.body);
        await expectPlainDoubleEsc();
        expect(exec().textContent).toContain('確認買進');
        expect(m.future).not.toHaveBeenCalled();
    });
});

describe('美股下單面板', () => {
    it('確認鈕亮著：Esc 取消確認，不跳提示、不刪單、不送單；接著連按兩下才全部刪單', async () => {
        await render(aapl);
        await click(button(/^參考價$/)!);
        await click(exec());
        expect(exec().textContent).toContain('確認買進 AAPL');
        await esc();
        expect(exec().textContent).toBe('買進下單');
        expect(hints()).toBe(0);
        expect(m.cancelAll).not.toHaveBeenCalled();
        expect(m.place).not.toHaveBeenCalled();
        await expectPlainDoubleEsc();
    });

    it('確認鈕亮著、最後一次點選在別的面板：Esc 不取消確認，連按兩下照常全部刪單', async () => {
        await render(aapl);
        await click(button(/^參考價$/)!);
        await click(exec());
        await click(button(/^別的面板$/)!);
        await expectPlainDoubleEsc();
        expect(exec().textContent).toContain('確認買進 AAPL');
    });
});

// 放最後：這個案例會記下伺服器模式，不影響前面的案例
describe('原本的帳戶不在名單（#763，顯示「請選擇帳戶」）', () => {
    it('打開帳戶選單按 Esc：只關選單，不跳提示；接著連按兩下才全部刪單', async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: true } as never);
        m.futuresPicked = false;
        await render();
        const prompt = document.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
        expect(prompt.textContent).toContain('請選擇帳戶');
        expect(exec()).toBeUndefined();
        await click(prompt);
        expect(menuItems()).toHaveLength(2);
        await esc();
        expect(menuItems()).toHaveLength(0);
        expect(hints()).toBe(0);
        expect(m.cancelAll).not.toHaveBeenCalled();
        await expectPlainDoubleEsc();
    });
});
