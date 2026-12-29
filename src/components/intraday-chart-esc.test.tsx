// @vitest-environment happy-dom
// 開了「雙擊 Esc 全部刪單」時，當日走勢的顯示設定（樣式／Y 軸／量能／線寬）與時段選單：按 Esc 先關閉浮層，
// 這一下不算進連按兩下（UX-KEY-1）。用真的 DOM 與真的 use-hotkeys；沒有東西可關時，連按兩下照常全部刪單。
// 浮層點別的面板不會關：最後一次操作在別的面板時不收這下 Esc，連按兩下仍是兩下。
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ notify: vi.fn(), cancelAll: vi.fn(async () => {}) }));
vi.mock('lightweight-charts', async () => (await import('./chart-session.test-harness')).lwMock());
vi.mock('../lib/stream', async (orig) => (await import('./chart-session.test-harness')).streamMock(await orig<object>()));
// 歷史資料直接回空的：真的 chart-history 拿到空結果會再查一次流量，測試不對外連線
vi.mock('../lib/chart-history', () => ({
    fetchChartHistory: async () => ({ datetime: [], Open: [], High: [], Low: [], Close: [], Volume: [], Amount: [] }),
    nextChartHistoryRevision: () => 1,
}));
vi.mock('../lib/shioaji', () => ({}));
vi.mock('../hooks/use-us-snapshot', () => ({ useUsSnapshot: () => undefined }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => undefined }));
vi.mock('../lib/trade', () => ({ notify: m.notify, cancelAllOrders: m.cancelAll }));
vi.mock('../lib/risk', () => ({ getRiskSettings: () => ({ escCancelAll: true }) }));
import { useHotkeys } from '../hooks/use-hotkeys';
import { resetEscCancelArm } from '../lib/esc-cancel-arm';
import { layerOpen } from '../lib/shortcuts/guards';
import { IntradayChart } from './intraday-chart';

const stock = { exchange: 'TSE', code: '2330', security_type: 'STK', target_code: '', name: '台積電', limit_up: 1100, limit_down: 900, reference: 1000, day_trade: 'Yes' };
// 有夜盤的商品才有時段選單
const future = { exchange: 'TAIFEX', code: 'TXFR1', security_type: 'FUT', target_code: 'TXFJ6', name: '臺指期', limit_up: 25000, limit_down: 18000, reference: 20000, day_trade: 'Yes' };

const noop = () => {};
function Screen({ contract = stock }: { contract?: object }) {
    useHotkeys({ onOpenPalette: noop, onAfterCancelAll: noop });
    return (
        <>
            <IntradayChart contract={contract as never} />
            <button>別的面板</button>
        </>
    );
}

let root: Root;
// 兩下 Esc 的間隔由測試決定，電腦忙碌時不會超過 0.6 秒的判斷
let now: number;

beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    localStorage.clear();
    resetEscCancelArm();
    now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(<Screen />));
});
afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === label);
const settings = () => document.querySelector<HTMLButtonElement>('button[title^="顯示設定"]')!;
const sessionChip = () => document.querySelector<HTMLButtonElement>('button[title^="時段："]')!;
const sessionMenu = () => document.querySelector('[role="menu"]');
// 真的點選會先送 pointerdown；可取得焦點的按鈕再拿到焦點
const click = (node: HTMLElement, { focus = true } = {}) => act(async () => {
    node.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    if (focus) node.focus();
    node.click();
});
const esc = async (init: KeyboardEventInit = {}) => {
    now += 100;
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

it('顯示設定沒開：連按兩下 Esc 照常全部刪單，第一下跳提示', async () => {
    await expectPlainDoubleEsc();
});

it('顯示設定開著：Esc 關閉浮層，不跳提示；接著連按兩下才全部刪單', async () => {
    await click(settings());
    expect(button('美國線')).toBeDefined();
    await esc();
    expect(button('美國線')).toBeUndefined();
    expect(hints()).toBe(0);
    expect(m.cancelAll).not.toHaveBeenCalled();
    await expectPlainDoubleEsc();
});

it('焦點在浮層裡的按鈕：Esc 一樣只關閉浮層', async () => {
    await click(settings());
    await click(button('美國線')!);
    await esc();
    expect(button('美國線')).toBeUndefined();
    expect(hints()).toBe(0);
    expect(m.cancelAll).not.toHaveBeenCalled();
});

it('時段選單開著：Esc 關閉選單，不跳提示；接著連按兩下才全部刪單', async () => {
    await act(async () => root.render(<Screen contract={future} />));
    await click(sessionChip());
    expect(sessionMenu()).not.toBeNull();
    await esc();
    expect(sessionMenu()).toBeNull();
    expect(hints()).toBe(0);
    expect(m.cancelAll).not.toHaveBeenCalled();
    await expectPlainDoubleEsc();
});

// 浮層點別的面板不會關（背景層只蓋住走勢圖那一格）。留著的浮層不能用掉別的面板的 Esc：
// 第一下就跳提示，表示這一下沒有被 preventDefault，閃電下單的 Esc 解除（看 defaultPrevented）也照常
it('顯示設定開著、最後一次點選在別的面板：浮層留著，連按兩下 Esc 照常全部刪單，快捷鍵不被擋', async () => {
    await click(settings());
    await click(button('別的面板')!);
    expect.soft(layerOpen()).toBe(false);
    await expectPlainDoubleEsc();
    expect(button('美國線')).toBeDefined();
});

it('時段選單開著、最後一次點選在別的面板：選單留著，連按兩下 Esc 照常全部刪單，快捷鍵不被擋', async () => {
    await act(async () => root.render(<Screen contract={future} />));
    await click(sessionChip());
    await click(button('別的面板')!);
    expect.soft(layerOpen()).toBe(false);
    await expectPlainDoubleEsc();
    expect(sessionMenu()).not.toBeNull();
});

it('焦點在 <body>、最後一次點選在顯示設定鈕（macOS 的 WKWebView 點按鈕不給焦點）：Esc 一樣只關閉浮層', async () => {
    await click(settings(), { focus: false });
    expect(document.activeElement).toBe(document.body);
    expect(button('美國線')).toBeDefined();
    await esc();
    expect(button('美國線')).toBeUndefined();
    expect(hints()).toBe(0);
    expect(m.cancelAll).not.toHaveBeenCalled();
});

it('顯示設定開著時按住 Esc 不放：只關閉浮層，連發的不算進雙擊 Esc，不跳提示、不刪單', async () => {
    await click(settings());
    await esc();
    for (let i = 0; i < 3; i++) await esc({ repeat: true });
    expect(button('美國線')).toBeUndefined();
    expect(hints()).toBe(0);
    expect(m.cancelAll).not.toHaveBeenCalled();
});
