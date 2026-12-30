// 自選列的鍵盤選取、漲跌幅參考價、成交閃爍、價格小數位，以及依漲跌幅排序的順序
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
});
const quotes: Record<string, any> = {};
const quoted: (string | null)[] = [];
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (quoted.push(code), code ? quotes[code] : undefined) }));
vi.mock('../lib/stream', () => ({ getQuote: (code: string) => quotes[code] }));
vi.mock('./sparkline', () => ({ Sparkline: () => 'SPARK' }));
vi.mock('../lib/limit-style-prefs', () => ({ useLimitStyle: () => 'block' }));
vi.mock('../hooks/use-product-search', () => ({
    useProductSearch: () => ({
        suggestions: [], staleSuggestions: [], searching: false, searchError: false, activeIdentity: null, setActiveIdentity: () => undefined,
        renderedVersion: 0, currentVersion: () => 0, isCurrent: () => true, isComposing: () => false, isStale: () => false,
        cancel: () => undefined, clear: () => undefined, change: () => undefined, retry: () => undefined,
        startComposition: () => undefined, endComposition: () => undefined,
    }),
}));

import { expiredMembers, failedLookups, waitingMembers } from '../lib/watchlist-expired';
import { Sparkline } from './sparkline';
vi.mock('../lib/risk', () => ({ getRiskSettings: () => ({}) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../ui', () => import('../ui/test-double'));
import { Watchlist } from './watchlist';
import { watchQuote } from './watchlist-quotes';
import { HOLDINGS_ID } from '../lib/watchlist-holdings';
import { defaultConfig, saveView, writeWatchPrefs } from '../lib/watchlist-prefs';
import * as styles from './watchlist.css';

function item(code: string, over: Record<string, unknown> = {}, snapshot?: Record<string, unknown>) {
    return {
        contract: {
            exchange: 'TSE', code, security_type: 'STK', target_code: null, name: `商品${code}`, currency: 'TWD',
            limit_up: 110, limit_down: 90, reference: 100, day_trade: 'Yes', update_date: '', category: '',
            margin_trading_balance: 0, short_selling_balance: 0, ...over,
        },
        snapshot,
    } as any;
}

function tick(code: string, close: number, chg: number, state: Record<string, unknown> = {}) {
    quotes[code] = { tick: { code, close: String(close), price_chg: String(chg), volume: 1, total_volume: 1 }, lastDir: 0, flashSeq: 0, ...state };
}

let r: ReactTestRenderer | null = null;
// 清單容器的假節點：react-test-renderer 沒有 DOM，游標是否在清單上由測試決定
let hovered = false;
let focused = false;
// 舊 WKWebView（Safari 15.4 前）不認得 :focus-visible，選擇器一放進去就丟 SyntaxError
const listNode = { matches: (selector: string) => {
    if (selector !== ':hover, :focus-within') throw new SyntaxError('The string did not match the expected pattern.');
    return hovered || focused;
} };
afterEach(() => {
    act(() => r?.unmount());
    r = null;
    hovered = false;
    focused = false;
    for (const k of Object.keys(quotes)) delete quotes[k];
    quoted.length = 0;
    store.clear();
    vi.useRealTimers();
});

function render(items: any[], props: Record<string, unknown> = {}) {
    const handlers = { onSelect: vi.fn(), onRemove: vi.fn(), onReorder: vi.fn() };
    act(() => {
        r = create(createElement(Watchlist, {
            items,
            selectedCode: null,
            onAdd: async () => {},
            serverLists: [{ id: 'w', name: 'W', contracts: [] } as any],
            activeListId: 'w',
            onSelectList: () => {},
            onCreateList: async () => {},
            onRenameList: async () => true,
            onDeleteList: async () => {},
            loading: false,
            structureBusy: false,
            loadError: false,
            onRetryLoad: () => {},
            ...handlers,
            ...props,
        }), { createNodeMock: (el) => ((el.props as any).className === styles.list ? listNode : null) });
    });
    return handlers;
}

const rowOf = (code: string) => r!.root.find((n) => n.type === 'div' && n.props['data-code'] === code);
const codes = () => r!.root.findAll((n) => n.type === 'div' && typeof n.props['data-code'] === 'string').map((n) => n.props['data-code']);
const text = (node: any): string => node.findAll(() => true)
    .flatMap((n: any) => (n.children ?? []).filter((c: unknown) => typeof c === 'string')).join('|');
const button = (title: string) => r!.root.find((n) => n.type === 'button' && (n.props['aria-label'] === title || n.children.join('') === title));
const listDiv = () => r!.root.find((n) => n.type === 'div' && n.props.className === styles.list);
// 在清單上動一下（游標移動、按鍵、焦點移入）後再到下一輪：暫停只認 10 秒內的動作
const tickWhileActive = (handler: 'onPointerMove' | 'onKeyDown' | 'onFocus') => {
    act(() => { vi.advanceTimersByTime(5000); });
    act(() => listDiv().props[handler]());
    act(() => { vi.advanceTimersByTime(5000); });
};
const overlays = (code: string) => rowOf(code).findAll((n) => n.type === 'span' && String(n.props.className ?? '').includes('flashOverlay'));
// 同一批商品換新物件重畫（WatchRow 是 memo，行情由 mock 的 useQuote 提供）
const rerender = (items: any[]) => act(() => r!.update(createElement(Watchlist, { ...(r!.root.props as any), items })));

it('列可用鍵盤選取：Tab 可停、Enter／空白鍵選取，列內按鈕的按鍵不會變成選取', () => {
    const first = item('2330');
    const { onSelect } = render([first, item('2317')], { selectedCode: '2330' });
    const row = rowOf('2330');
    expect(row.props.tabIndex).toBe(0);
    expect(row.props['aria-current']).toBe(true);
    expect(rowOf('2317').props['aria-current']).toBeUndefined();
    const press = (key: string, target: unknown = row) => {
        const preventDefault = vi.fn();
        act(() => row.props.onKeyDown({ key, target, currentTarget: row, preventDefault }));
        return preventDefault;
    };
    expect(press('Enter')).toHaveBeenCalled();
    expect(press(' ')).toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith(first.contract);
    expect(row.findAllByType('button')).toHaveLength(0);
    expect(press('Enter', {})).not.toHaveBeenCalled();
    expect(press('ArrowDown')).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledTimes(2);
});

it('調整順序時列不進 Tab 順序、按鍵不選取', () => {
    const { onSelect } = render([item('2330')]);
    act(() => button('編輯清單').props.onClick());
    const row = rowOf('2330');
    expect(row.props.tabIndex).toBeUndefined();
    act(() => row.props.onKeyDown({ key: 'Enter', target: row, currentTarget: row, preventDefault: () => undefined }));
    expect(onSelect).not.toHaveBeenCalled();
});

it('已到期或下市的替代列：點擊、按鍵都不選成目前商品，可用鍵盤移除', () => {
    const gone = item('TXF202001', { name: '已到期或下市' });
    expiredMembers.add(gone.contract);
    const { onSelect, onRemove } = render([gone, item('2330')]);
    const row = rowOf('TXF202001');
    expect(row.props.tabIndex).toBe(0);
    act(() => row.props.onClick());
    act(() => row.props.onKeyDown({ key: 'Enter', target: row, currentTarget: row, preventDefault: () => undefined }));
    expect(onSelect).not.toHaveBeenCalled();
    act(() => row.props.onKeyDown({ key: 'Delete', target: row, currentTarget: row, preventDefault: vi.fn() }));
    expect(onRemove).not.toHaveBeenCalled();
    act(() => button('確認移除 1 檔').props.onClick());
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ code: 'TXF202001' }));
    // 一般列照常可選
    act(() => rowOf('2330').props.onClick());
    expect(onSelect).toHaveBeenCalledTimes(1);
});

it.each(['list', 'compact', 'expanded', 'big', 'table', 'chart', 'grid'] as const)('還在查的權證在 %s 呈現方式只有代碼與「—」，清單下方標載入中，不標無法載入（#792）', (mode) => {
    saveView('w', mode, defaultConfig);
    const waiting = item('043693', { name: '043693', reference: 0 });
    expiredMembers.add(waiting.contract);
    waitingMembers.add(waiting.contract);
    const { onSelect } = render([item('2330'), waiting]);
    const row = r!.root.find((n) => (n.type === 'div' || n.type === 'tr') && n.props['data-code'] === '043693');
    expect(text(row).split('|')).toEqual(expect.arrayContaining(['043693', '—']));
    expect(text(row)).not.toMatch(/無法載入|下市|0\.00/);
    expect(text(r!.root)).toContain('載入其餘商品…');
    act(() => row.props.onClick());
    expect(onSelect).not.toHaveBeenCalled();
});

it.each(['list', 'compact', 'expanded', 'big', 'table', 'chart', 'grid'] as const)('查不到商品資料的成員在 %s 呈現方式都看得到代碼、「無法載入」與原因，可移除、可移動', (mode) => {
    saveView('w', mode, defaultConfig);
    const gone = item('TXFL6', { name: '沒有查詢權限', security_type: 'FUT', reference: 0 });
    expiredMembers.add(gone.contract);
    const { onSelect, onRemove, onReorder } = render([item('2330'), gone, item('2317')]);
    const row = r!.root.find((n) => (n.type === 'div' || n.type === 'tr') && n.props['data-code'] === 'TXFL6');
    expect(row.props['data-mode']).toBe(mode);
    const shown = text(row).split('|');
    expect(shown).toEqual(expect.arrayContaining(['TXFL6', '無法載入', '沒有查詢權限']));
    expect(text(row)).not.toMatch(/—|0\.00/);
    act(() => row.props.onClick());
    expect(onSelect).not.toHaveBeenCalled();
    expect(row.props.draggable).toBe(true);
    act(() => row.props.onKeyDown({ key: 'ArrowUp', altKey: true, target: row, currentTarget: row, preventDefault: vi.fn() }));
    expect(onReorder).toHaveBeenLastCalledWith(gone.contract, expect.objectContaining({ code: '2330' }));
    act(() => row.props.onKeyDown({ key: 'Delete', target: row, currentTarget: row, preventDefault: vi.fn() }));
    act(() => button('確認移除 1 檔').props.onClick());
    expect(onRemove).toHaveBeenCalledWith(gone.contract);
});

it('部分商品資料讀取失敗時提供重試，清單照樣能編輯；沒有權限的不要求重試', () => {
    const failed = item('2330');
    const onReload = vi.fn();
    render([failed, item('2317')], { onReload });
    expect(text(r!.root)).not.toContain('部分商品資料讀取失敗');
    failedLookups.add(failed.contract);
    rerender([failed, item('2317')]);
    expect(text(r!.root)).toContain('部分商品資料讀取失敗');
    act(() => button('重試').props.onClick());
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(button('編輯清單').props.disabled).toBeFalsy();
    expect(button('新增清單').props.disabled).toBeFalsy();
});

it('已到期或下市的替代列不訂閱報價、不抓走勢圖，但留著走勢圖欄位', () => {
    store.set('sj-pro-watchlist-spark', '1');
    const gone = item('TXF202001', { name: '已到期或下市' });
    expiredMembers.add(gone.contract);
    render([gone, item('2330')]);
    expect(quoted).not.toContain('TXF202001');
    expect(quoted).toContain(null);
    expect(text(rowOf('TXF202001'))).not.toContain('SPARK');
    const cells = rowOf('TXF202001').findAll((n) => n.type === 'span' && n.props.className === styles.sparkCell);
    expect(cells).toHaveLength(1);
    expect(text(cells[0])).toBe(''); // 沒有走勢的列一律留空，不和查不到資料的列混用「—」
    expect(text(rowOf('2330'))).toContain('SPARK');
});

it('試撮價不進走勢圖：列上照常顯示，線圖只收真成交', () => {
    store.set('sj-pro-watchlist-spark', '1');
    tick('2330', 105, 5);
    quotes['2330'].tick.simtrade = true;
    tick('2317', 102, 2);
    render([item('2330'), item('2317')]);
    expect(rowOf('2330').findByType(Sparkline).props.last).toBeUndefined();
    expect(text(rowOf('2330')).split('|')).toContain('105.00');
    expect(rowOf('2317').findByType(Sparkline).props.last).toBe(102);
});

it('美股列也有走勢圖：價格取一般盤，基準線是列上漲跌所對的參考價；標「昨收」時基準就是昨收', () => {
    store.set('sj-pro-watchlist-spark', '1');
    const snap = { tradeDate: '2026-12-18', ts: 1000, close: 102, reference: 100, changePrice: 2, changeRate: 2, session: 'Regular', totalVolume: 1 };
    const us = (code: string, over: object = {}) => ({ ...item(code, { region: 'US', exchange: 'NASDAQ' }), usSnapshot: { ...snap, code, ...over } }) as any;
    render([us('AAPL'), us('MSFT', { reference: 102, changePrice: 0, changeRate: 0, session: 'PreMarket', extClose: 105 })]);
    expect(rowOf('AAPL').findByType(Sparkline).props).toMatchObject({ last: 102, reference: 100 });
    expect(rowOf('MSFT').findByType(Sparkline).props).toMatchObject({ last: 102, reference: 102 });
});

it('權證（合約參考價 0）的漲跌幅跟著即時成交算，不停在載入時的快照值', () => {
    tick('03011T', 1.15, 0.15);
    render([item('03011T', { security_type: 'WRT', reference: 0, limit_up: 0, limit_down: 0 }, { close: 1.02, change_price: 0.02, change_rate: 2 })]);
    const row = text(rowOf('03011T'));
    expect(row).toContain('+15.00%');
    expect(row).not.toContain('+2.00%');
});

it('跨夜留下的前一日成交：漲跌幅用成交自己的參考價，排序和顯示一致', () => {
    // 合約已換成今天的參考價 110，store 裡還是昨天收 110、漲 10 的 tick
    tick('2002', 110, 10);
    tick('2003', 105, 5);
    render([item('2003'), item('2002', { reference: 110, limit_up: 121, limit_down: 99 })]);
    expect(text(rowOf('2002'))).toContain('+10.00%');
    act(() => button('依漲跌幅排序').props.onClick());
    expect(codes()).toEqual(['2002', '2003']);
});

it('只有快照時漲跌幅用快照自己的參考價', () => {
    render([item('2330', { reference: 110 }, { close: 110, change_price: 10, change_rate: 10 })]);
    expect(text(rowOf('2330'))).toContain('+10.00|');
    expect(text(rowOf('2330'))).toContain('+10.00%');
});

it('今天還沒成交的快照（收盤 0）當成沒有價格：不顯示 -100% 或 0%、兩種排序都排最後，也不進走勢圖', () => {
    store.set('sj-pro-watchlist-spark', '1');
    tick('A', 99, -1);
    render([item('B', { reference: 35.5 }, { close: 0, change_price: 0, change_rate: 0 }), item('A')]);
    expect(rowOf('B').findByType(Sparkline).props.last).toBeUndefined();
    expect(rowOf('B').findByType(Sparkline).props.reference).toBe(35.5);
    expect(text(rowOf('B'))).not.toContain('0.00%');
    act(() => button('依漲跌幅排序').props.onClick());
    expect(codes()).toEqual(['A', 'B']);
    act(() => button('漲跌幅，高到低').props.onClick());
    expect(codes()).toEqual(['A', 'B']);
});

it('台股列只在掛載後的新成交閃爍，方向未定的成交不閃', () => {
    tick('2330', 99, -1, { lastDir: -1, flashSeq: 3 });
    render([item('2330')]);
    expect(overlays('2330')).toHaveLength(0); // 掛載時已有的成交
    tick('2330', 98, -2, { lastDir: -1, flashSeq: 4 });
    rerender([item('2330')]);
    expect(overlays('2330')).toHaveLength(1);
    expect(String(overlays('2330')[0]!.props.className)).toContain('down');
    tick('2330', 98, -2, { lastDir: 0, flashSeq: 5 });
    rerender([item('2330')]);
    expect(overlays('2330')).toHaveLength(0);
});

it('鎖漲跌停期間的成交不留閃動：打開漲停時只閃新成交的方向，重新開啟閃動設定也不重播舊成交', () => {
    const at = (close: number, dir: number, flashSeq: number) => {
        tick('2330', close, close - 100, { lastDir: dir, flashSeq });
        rerender([item('2330')]);
    };
    vi.useFakeTimers();
    store.set('sj-pro-watchlist-flash', 'price');
    tick('2330', 109, 9, { lastDir: 1, flashSeq: 1 });
    render([item('2330')]);
    at(109.5, 1, 2);
    expect(overlays('2330')).toHaveLength(1);
    // 0.5 秒內鎖上漲停又打開：舊的上漲閃動不重播
    at(110, 1, 3);
    at(109.5, -1, 4);
    expect(overlays('2330').map(n => String(n.props.className)).filter(c => c.includes('up'))).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    at(109, -1, 5);
    expect(overlays('2330')).toHaveLength(1);
    act(() => writeWatchPrefs({ flash: 'none' }));
    act(() => writeWatchPrefs({ flash: 'price' }));
    expect(overlays('2330')).toHaveLength(0);
});

it('漲停時第一檔是市價委託（價格 0）：買進顯示第一個有價格的檔位，沒有就留白', () => {
    const contract = item('2330');
    const book = (bid_price: string[], bid_volume: number[]) => watchQuote(contract, {
        bidask: { bid_price, bid_volume, ask_price: ['0', '0'], ask_volume: [0, 0] },
    } as any, {} as any).values;
    expect(book(['0', '134.5', '134'], [1172, 1369, 4])).toMatchObject({ bid: 134.5, ask: undefined });
    expect(book([], [])).toMatchObject({ bid: undefined });
    expect(watchQuote(item('2330', {}, { close: 110, change_price: 10, buy_price: 110, sell_price: 0 }), undefined, {} as any).values)
        .toMatchObject({ bid: 110, ask: undefined });
});

it('五檔還沒到：開清單的快照之後沒有成交才用它的買賣價，累計量變了就留空', () => {
    const clock = { today: '2026-12-21' } as any;
    const row = item('2890', {}, { close: 35, change_price: 0.5, buy_price: 35, sell_price: 35.05, total_volume: 500, datetime: '2026-12-21T09:30:00.123000' });
    const at = (time: string, total_volume: number, over: object = {}) => ({ tick: { date: '2026/12/21', time, close: '34.6', price_chg: '0.1', volume: 1, total_volume, ...over } }) as any;
    const book = (quote?: any, of = row) => { const { bid, ask } = watchQuote(of, quote, clock).values; return [bid, ask]; };
    const kept = [35, 35.05], blank = [undefined, undefined];
    expect(book()).toEqual(kept);
    expect(book(at('09:30:00.123', 500))).toEqual(kept); // 同一筆，時間精度不同
    expect(book(at('09:41:12.000000', 501))).toEqual(blank);
    expect(book(at('09:41:12.000000', 500, { simtrade: true }))).toEqual(kept);
    expect(book(at('09:41:12.000000', 500, { volume: 0 }))).toEqual(kept);
    expect(book(at('09:41:12.000000', 501, { volume: 0 }))).toEqual(blank); // 成交後接零量，舊快照不再出現
    expect(book(at('09:20:00.000000', 400))).toEqual(kept); // 上次訂閱留下的舊成交
    expect(book(at('09:00:00.000000', 3, { date: '2026/12/22' }))).toEqual(blank); // 換日後累計量重算
    expect(book({ ...at('09:41:12.000000', 501), bidask: { bid_price: ['34.55'], bid_volume: [1], ask_price: ['34.6'], ask_volume: [1] } })).toEqual([34.55, 34.6]);
    const us = { ...item('AAPL', { region: 'US', exchange: 'NASDAQ' }), usSnapshot: { ts: 1000, tradeDate: '2026-12-18', close: 100, buyPrice: 99, sellPrice: 101, totalVolume: 500 } } as any;
    const ustick = (ts: number, total: number) => at('10:00:00', total, { us: { session: 'Regular', ts, tradeDate: '2026-12-18', regular: '100' } });
    expect(book(ustick(2000, 500), us)).toEqual([99, 101]);
    expect(book(ustick(2000, 501), us)).toEqual(blank);
});

it('開清單前就在的五檔不算即時：先用快照，收到新的一筆才換', () => {
    const five = (bid: string, ask: string) => ({ bidask: { bid_price: [bid], bid_volume: [1], ask_price: [ask], ask_volume: [1] }, lastDir: 0, flashSeq: 0 });
    quotes.A = five('91', '92');
    const a = item('A', {}, { close: 100, change_price: 0, buy_price: 93, sell_price: 94, total_volume: 5, datetime: '2026-12-21T09:30:00' });
    render([a]);
    const props = () => { const { item: of, opened } = r!.root.find((n) => n.props.item?.contract?.code === 'A' && 'opened' in n.props).props as any; return watchQuote(of, quotes.A as any, {} as any, opened).values; };
    expect(props()).toMatchObject({ bid: 93, ask: 94 });
    quotes.A = five('95', '96');
    rerender([{ ...a }]);
    expect(props()).toMatchObject({ bid: 95, ask: 96 });
    rerender([{ ...a }, item('B')]);
    expect(props()).toMatchObject({ bid: 95, ask: 96 });
    // 直接換成另一份也有這一檔的清單：基準跟著重算
    act(() => r!.update(createElement(Watchlist, { ...(r!.root.props as any), items: [{ ...a }], activeListId: 'v' })));
    expect(props()).toMatchObject({ bid: 93, ask: 94 });
    // 離開再回來：這時留著的又是舊的
    rerender([item('B')]);
    rerender([a]);
    expect(props()).toMatchObject({ bid: 93, ask: 94 });
});

it('指數與小數跳動的期貨價格固定小數位，整數跳動的股票不變', () => {
    quotes['101'] = { index: { close: '23456.1', reference: '23000' }, lastDir: 0, flashSeq: 0 };
    tick('EXF', 2345.1, 5.1);
    tick('2330', 1100, 0);
    render([
        item('101', { security_type: 'IND' }),
        item('EXF', { security_type: 'FUT', exchange: 'TAIFEX', tick: 0.05, reference: 2340, limit_up: 2574, limit_down: 2106 }),
        item('2330', { reference: 1100, limit_up: 1210, limit_down: 990 }),
    ]);
    expect(text(rowOf('101'))).toContain('23,456.10');
    expect(text(rowOf('EXF'))).toContain('2,345.10');
    expect(text(rowOf('2330')).split('|')).toContain('1,100');
});

it('依漲跌幅排序：同漲跌幅維持自訂順序，沒有價格的列排最後', () => {
    tick('A', 100, 0);
    tick('B', 100, 0);
    tick('D', 98, -2);
    render([item('C'), item('X', { region: 'US', exchange: 'NASDAQ', currency: 'USD' }), item('A'), item('B'), item('D')]);
    act(() => button('依漲跌幅排序').props.onClick());
    expect(codes()).toEqual(['A', 'B', 'D', 'C', 'X']);
    act(() => button('漲跌幅，高到低').props.onClick());
    expect(codes()).toEqual(['D', 'A', 'B', 'C', 'X']);
});

it('依漲跌幅排序中，游標在清單上時不重排，移開後才更新', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    tick('A', 101, 1);
    tick('B', 103, 3);
    render([item('A'), item('B')]);
    act(() => button('依漲跌幅排序').props.onClick());
    expect(codes()).toEqual(['B', 'A']);
    tick('A', 105, 5);
    hovered = true;
    tickWhileActive('onPointerMove');
    expect(codes()).toEqual(['B', 'A']);
    hovered = false;
    // 鍵盤焦點停在列上同樣暫停
    focused = true;
    tickWhileActive('onKeyDown');
    expect(codes()).toEqual(['B', 'A']);
    // 從工具列按 Tab 進到列上：那下按鍵落在工具列，只有焦點移入算動作
    tickWhileActive('onFocus');
    expect(codes()).toEqual(['B', 'A']);
    focused = false;
    act(() => { vi.advanceTimersByTime(10000); });
    expect(codes()).toEqual(['A', 'B']);
});

it('依漲跌幅排序中，游標或焦點停在清單上一輪沒動就照常重排', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    tick('A', 101, 1);
    tick('B', 103, 3);
    render([item('A'), item('B')]);
    act(() => button('依漲跌幅排序').props.onClick());
    act(() => listDiv().props.onPointerMove());
    hovered = true;
    tick('A', 107, 7);
    act(() => { vi.advanceTimersByTime(10000); });
    expect(codes()).toEqual(['A', 'B']);
    hovered = false;
    // 用 Enter 選了列、焦點留在列上
    act(() => listDiv().props.onFocus());
    focused = true;
    tick('B', 109, 9);
    act(() => { vi.advanceTimersByTime(10000); });
    expect(codes()).toEqual(['B', 'A']);
});

it('依漲跌幅排序中移除一列或補上快照：其他列不換位，新有價格的列自己就位', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    tick('A', 101, 1);
    tick('B', 103, 3);
    tick('C', 102, 2);
    const [a, b, c, d] = [item('A'), item('B'), item('C'), item('D')];
    render([a, b, c, d]);
    act(() => button('依漲跌幅排序').props.onClick());
    expect(codes()).toEqual(['B', 'C', 'A', 'D']);
    // 游標停在清單上，A 漲到最前面；此時移除 C
    tick('A', 105, 5);
    hovered = true;
    tickWhileActive('onPointerMove');
    rerender([a, b, d]);
    expect(codes()).toEqual(['B', 'A', 'D']);
    // D 的快照晚到：D 依自己的漲跌幅就位，A、B 不動
    rerender([a, b, item('D', {}, { close: 104, change_price: 4, change_rate: 4 })]);
    expect(codes()).toEqual(['D', 'B', 'A']);
    hovered = false;
    act(() => { vi.advanceTimersByTime(10000); });
    expect(codes()).toEqual(['A', 'D', 'B']);
});

it('表頭和列用同一組欄寬、同一種靠右樣式：一般清單、唯讀的庫存、編輯模式都一樣', () => {
    const headOf = () => r!.root.find((n) => n.type === 'div' && n.props.className === styles.header);
    // 列最外層的格線：第一個帶欄寬的 div
    const gridOf = () => rowOf('2330').find((n) => n.type === 'div' && !!n.props.style?.gridTemplateColumns);
    const check = () => {
        const { gridTemplateColumns, ...rest } = headOf().props.style;
        expect(rest).toEqual({});
        expect(gridTemplateColumns).toBe(gridOf().props.style.gridTemplateColumns);
        // 第一欄（商品）以外，每個欄名都帶靠右的 heading 樣式；唯讀清單的欄名不是按鈕，也不能例外
        const names = headOf().children.slice(1).filter((n: any) => n.children.length) as any[];
        expect(names.map((n) => n.children.at(-1))).toEqual(expect.arrayContaining(['成交', '漲跌幅']));
        for (const n of names) expect(n.props.className.split(' ')).toContain(styles.heading);
        return names[0].type;
    };
    const holdings = { keys: ['2330'], phase: 'ready', retained: false, reconcile: false, unread: 0, options: [], selected: '', read: vi.fn(), select: vi.fn(), retry: vi.fn() };
    render([item('2330')]);
    expect(check()).toBe('button');
    act(() => button('編輯清單').props.onClick());
    check();
    act(() => r!.unmount());
    render([item('2330')], { activeListId: HOLDINGS_ID, holdings });
    expect(check()).toBe('span');
});

it('面板有自己的預設：沒存過設定時不放走勢線，打開走勢線就照使用者的', () => {
    const defaults = { spark: false, columns: ['chg'] };
    render([item('2330')], { defaults });
    expect(text(rowOf('2330'))).not.toContain('SPARK');
    act(() => saveView('w', 'list', { spark: true }));
    expect(text(rowOf('2330'))).toContain('SPARK');
    act(() => r!.unmount());
    store.clear();
    render([item('2330')]);
    expect(text(rowOf('2330'))).toContain('SPARK');
});
