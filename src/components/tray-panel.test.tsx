// 托盤自選清單：美股列用連動 key（US:CODE）取報價與點選，價格、漲跌幅取美股快照
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ items: [] as unknown[], loading: false, retryLoad: vi.fn(), useQuote: vi.fn(), emit: vi.fn(), refreshMovers: vi.fn(), movers: { updatedAt: 1 as number | null, error: null as string | null } }));
vi.mock('../hooks/use-watchlist', () => ({
    useWatchlist: () => ({ items: m.items, loading: m.loading, loadError: null, retryLoad: m.retryLoad }),
}));
vi.mock('../hooks/use-stream', () => ({ useQuote: m.useQuote }));
vi.mock('../hooks/use-query', () => ({ useQuery: () => ({ data: [], loading: false, ...m.movers, refresh: m.refreshMovers }) }));
vi.mock('../lib/trading-state', () => ({
    useTradingState: () => ({ positions: [], queries: { positions: { updatedAt: 1, error: null, needsReconcile: false, reasons: [] } } }),
}));
vi.mock('../lib/runtime', async original => ({ ...await original<object>(), isTauri: true }));
vi.mock('@tauri-apps/api/event', () => ({ emit: m.emit }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: { getByLabel: async () => null } }));
vi.mock('./sparkline', () => ({ Sparkline: () => 'SPARK' }));
vi.mock('./symbol-logo', () => ({ SymbolLogo: () => null }));
import { expiredMembers, failedLookups } from '../lib/watchlist-expired';
import { Sparkline } from './sparkline';
import { SymbolLogo } from './symbol-logo';
import { TrayPanel } from './tray-panel';

const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view: ReactTestRenderer | undefined;
const row = (code: string) => view!.root.findAllByType('button').find(b => text(b).startsWith(code))!;
const render = async () => { await act(async () => { view = create(createElement(TrayPanel)); }); };

const tw = { contract: { code: '2330', name: '台積電', reference: 1000 }, snapshot: { close: 1010, change_rate: 1 } };
const usContract = { code: 'AAPL', name: 'Apple', region: 'US', us_reference: '188.19', reference_date: '2026-12-02' };
const usSnapshot = {
    code: 'AAPL', exchange: 'NASDAQ', ts: 1, tradeDate: '2026-12-03', open: 189, high: 191, low: 188, close: 190.5,
    reference: 188.19, changePrice: 2.31, changeRate: 1.23, totalVolume: 1, buyPrice: null, sellPrice: null,
    buyVolume: null, sellVolume: null, session: 'Regular', lastPrice: 190.5,
};

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    m.loading = false;
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
    m.useQuote.mockReturnValue(undefined);
});
afterEach(async () => { await act(async () => view?.unmount()); view = undefined; vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('reads a US row by its link key and shows the US snapshot price and change', async () => {
    m.items = [tw, { contract: usContract, usSnapshot }];
    await render();
    const quoted = m.useQuote.mock.calls.map(c => c[0]);
    expect(quoted).toContain('US:AAPL');
    expect(quoted).not.toContain('AAPL');
    expect(quoted).toContain('2330');
    expect(text(row('AAPL'))).toBe('AAPLAppleSPARK190.50+1.23%');
    // 小線圖：價格與基準線都取一般盤那一行
    const line = row('AAPL').findByType(Sparkline).props;
    expect(line.last).toBe(190.5);
    expect(line.reference).toBeCloseTo(188.19);
    // 台股列照舊：裸代碼、有小線圖
    expect(text(row('2330'))).toBe('2330台積電SPARK1,010+1.00%');
});

it('shows — instead of a made-up 0.00% when a US row has no price yet', async () => {
    m.items = [{ contract: usContract }];
    await render();
    expect(text(row('AAPL'))).toBe('AAPLAppleSPARK——');
});

// 只有主視窗會建立預設清單，托盤又不輪詢：沒有任何列時，每次顯示就重讀一次
it('reads the watchlist again when the tray is shown with no rows', async () => {
    m.items = [];
    await render();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(m.retryLoad).toHaveBeenCalledTimes(1);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(m.retryLoad).toHaveBeenCalledTimes(2);
});

// 商品查詢全部失敗時清單仍有列（標「資料讀取失敗」）：顯示時也要重讀，否則托盤不會恢復
it('reads the watchlist again when the tray is shown with rows whose lookup failed', async () => {
    const failed = { code: '2330', name: '資料讀取失敗', reference: 0 };
    expiredMembers.add(failed as never);
    failedLookups.add(failed as never);
    m.items = [{ contract: failed }];
    await render();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(m.retryLoad).toHaveBeenCalledTimes(1);
});

it('does not re-read on show while rows are on screen, while loading, or while hidden', async () => {
    m.items = [tw];
    await render();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => view?.unmount());
    m.items = [];
    m.loading = true;
    await render();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => view?.unmount());
    m.loading = false;
    (document as unknown as { visibilityState: string }).visibilityState = 'hidden';
    await render();
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(m.retryLoad).not.toHaveBeenCalled();
});

it('an expired or delisted placeholder row cannot be picked into the main window', async () => {
    const gone = { code: 'TXF202001', name: '已到期或下市', reference: 0 };
    expiredMembers.add(gone as never);
    m.items = [{ contract: gone }, tw];
    await render();
    expect(row('TXF202001').props.disabled).toBe(true);
    expect(row('2330').props.disabled).toBe(false);
    // 不訂閱、不抓走勢圖（每次掛載都會再送必失敗的查詢），但留著線圖欄位
    expect(m.useQuote.mock.calls.map(c => c[0])).not.toContain('TXF202001');
    expect(text(row('TXF202001'))).not.toContain('SPARK');
    expect(text(row('TXF202001'))).not.toContain('0.00%');
    expect(row('TXF202001').findAllByType('span')).toHaveLength(5);
});

it('keeps a 試撮 (simtrade) price out of the sparkline but still shows it in the row', async () => {
    m.items = [tw];
    m.useQuote.mockReturnValue({ tick: { close: '1020', simtrade: true } });
    await render();
    expect(row('2330').findByType(Sparkline).props.last).toBeUndefined();
    expect(text(row('2330'))).toContain('1,020');
});

it('shows no price and no %, not -100% or 0%, for a TW snapshot that has not traded today (close 0)', async () => {
    m.items = [{ contract: { code: '2330', name: '台積電', reference: 35.5 }, snapshot: { close: 0, change_price: 0, change_rate: 0 } }];
    await render();
    expect(row('2330').findByType(Sparkline).props.last).toBeUndefined();
    expect(text(row('2330'))).not.toContain('0.00%');
});

it('clicking a US row sends its link key to the main window', async () => {
    m.items = [{ contract: usContract, usSnapshot }];
    await render();
    await act(async () => { row('AAPL').props.onClick(); });
    await vi.waitFor(() => expect(m.emit).toHaveBeenCalledWith('tray-pick-code', 'US:AAPL'));
});

it('formats a US row price as a US price, not a TW one', async () => {
    m.items = [{ contract: usContract, usSnapshot: { ...usSnapshot, close: 520.5, lastPrice: 520.5 } }];
    await render();
    expect(text(row('AAPL'))).toContain('520.50');
});

// 台股 T 與美股 T 同在清單：列 key 用連動 key，不撞名
it('keys a TW T row and a US T row apart (no duplicate React key)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m.items = [{ contract: { code: 'T', name: '台測', reference: 100 } }, { contract: { code: 'T', name: 'AT&T', region: 'US' } }];
    await render();
    expect(view!.root.findAllByType('button').filter(b => text(b).startsWith('T'))).toHaveLength(2);
    expect(err.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    err.mockRestore();
});

it('an option at night: the change follows the quote, never the day reference (#659)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T20:00:00+08:00'));
    try {
        const contract = { code: 'TXO1', name: 'O', security_type: 'OPT', reference: 500, update_date: '2026-12-22' };
        m.items = [{ contract, snapshot: { close: 330, change_price: 30, change_rate: 10 } }];
        await render();
        expect(text(row('TXO1'))).toContain('+10.00%');
        await act(async () => view?.unmount());
        m.items = [{ contract }];
        m.useQuote.mockReturnValue({ tick: { close: '330' } }); // 報價沒帶漲跌：不知道
        await render();
        expect(text(row('TXO1'))).toBe('TXO1OSPARK330.00—');
    } finally { vi.useRealTimers(); }
});

it('puts the product logo in front of each watchlist row, following the logo switch of the list', async () => {
    m.items = [tw, { contract: { code: 'TXFR1', name: '臺股期貨 近月', region: 'TW', exchange: 'TAIFEX', security_type: 'FUT', root: 'TXF', reference: 1 } }];
    await render();
    expect(row('TXFR1').findByType(SymbolLogo).props).toMatchObject({ code: 'TXFR1', type: 'FUT', root: 'TXF', exchange: 'TAIFEX', size: 'small' });
    await act(async () => view!.unmount());
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'sj-pro-symbol-logo' ? 'off' : null, setItem: () => undefined });
    await render();
    expect(view!.root.findAllByType(SymbolLogo)).toHaveLength(0);
    expect(text(row('2330'))).toBe('2330台積電SPARK1,010+1.00%');
});

// 排行：打開小視窗時名次舊了才重查；沒打開、剛查過、流量用完都不查
it.each([
    ['盤中超過 60 秒', '10:00:00', '10:02:00', null, 'visible', 1],
    ['盤中 60 秒內', '10:00:00', '10:00:30', null, 'visible', 0],
    ['沒有打開', '10:00:00', '10:02:00', null, 'hidden', 0],
    ['流量用完', '10:00:00', '10:02:00', '今日 API 查詢流量已用完', 'visible', 0],
    ['收盤後第一次打開，資料是盤中的', '10:00:00', '15:00:00', null, 'visible', 1],
    ['收盤後已經查過', '14:00:00', '15:00:00', null, 'visible', 0],
    ['上次沒查到', null, '10:02:00', '排行尚未取得', 'visible', 1],
] as const)('refreshes the ranking when the tray is shown: %s', async (_name, at, now, error, visibilityState, times) => {
    const taipei = (time: string) => new Date(`2026-12-21T${time}+08:00`).getTime();
    vi.useFakeTimers({ toFake: ['Date'], now: taipei(now) });
    m.items = [tw];
    // 排行預設不顯示，要在小視窗的設定打開
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'sj-pro-tray-sections' ? '["movers"]' : null, setItem: () => undefined });
    m.movers = { updatedAt: at && taipei(at), error };
    try {
        await render();
        (document as unknown as { visibilityState: string }).visibilityState = visibilityState;
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(m.refreshMovers).toHaveBeenCalledTimes(times);
    } finally { m.movers = { updatedAt: 1, error: null }; vi.useRealTimers(); }
});
