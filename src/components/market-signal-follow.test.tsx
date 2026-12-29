// 即時訊號的「自動跟隨」預設關閉：新訊號不會換掉正在填的下單面板；自己打開才跟著換，點訊號照樣換。
// 訊號走真的入口（彙總串流的 scanner 事件 → market-pulse）；換商品照 App.tsx：面板的 onPick 換主選擇，沒鎖定的面板跟著換。
import { createElement, useState } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';

const m = vi.hoisted(() => ({
    stock: vi.fn(), scanner: new Set<(raw: string) => void>(),
    account: { account_type: 'S', broker_id: 'BR', account_id: 'DEMOS1', signed: true, person_id: '', username: '' },
    close: { 2330: '2025', 3661: '3205', 2317: '250' } as Record<string, string>,
}));
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/stream', async orig => ({ ...(await orig<object>()), ensureStream: vi.fn(),
    onStreamEvent: (type: string, listener: (raw: string) => void) => {
        if (type === 'scanner') m.scanner.add(listener);
        return () => { m.scanner.delete(listener); };
    } }));
vi.mock('../lib/shioaji', () => ({ isUsContract: () => false, fetchInfo: () => new Promise(() => undefined), placeFuturesOrder: vi.fn(), placeStockOrder: m.stock,
    subscribeMarketSignal: vi.fn(async () => undefined), unsubscribeMarketSignal: vi.fn(async () => undefined) }));
vi.mock('../lib/account-store', () => {
    const state = () => ({ accounts: [m.account], selectedStock: m.account, selectedFutures: null, loaded: true });
    return { useAccounts: state, getAccountState: state, selectAccount: vi.fn(), subscribeAccounts: () => () => {} };
});
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: vi.fn(), accountConfirmLabel: () => '' }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', () => ({ ensureBracketHost: vi.fn(), registerBracket: vi.fn(), registrationFailureText: String, validateBracketRequest: () => null }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => 'sim' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code && m.close[code] ? { tick: { close: m.close[code] } } : undefined), useTradingLive: () => true }));
vi.mock('../lib/price-sync', () => ({ usePickedPrice: () => null }));
import { Tooltip } from '../ui';
import { MarketSignalPanel } from './market-pulse-panel';
import { OrderTicket } from './order-ticket';

const contractOf = (code: string) => ({ code, name: '示範', security_type: 'STK', exchange: 'TSE', reference: 100, day_trade: 'Yes' }) as unknown as ContractInfo;
function Screen() {
    const [code, setCode] = useState('2330');
    return createElement('main', null,
        createElement(MarketSignalPanel, { onPick: setCode }),
        createElement(OrderTicket, { contract: contractOf(code), onPlaced: vi.fn() }));
}

let view!: ReactTestRenderer;
let second = 0;
const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
const buttons = () => view.root.findAllByType('button');
const follow = () => buttons().find(b => text(b).includes('自動跟隨'))!;
const row = (code: string) => buttons().find(b => text(b).includes(`TSE${code}`))!;
const exec = () => buttons().find(b => /買進下單|確認買進/.test(text(b)))!;
const qty = () => view.root.findAll(n => n.type === 'input' && String(n.props['aria-label'] ?? '').startsWith('數量'))[0]!;
const click = async (b: ReactTestInstance) => { await act(async () => { await b.props.onClick(); }); };
const mount = async () => { await act(async () => { view = create(createElement(Screen)); }); };
const signal = async (code: string) => {
    const time = `09:00:${String(++second).padStart(2, '0')}.000000`;
    const raw = JSON.stringify({ scanner: 'trade_price_surge', region: 'TW', security_type: 'STK', exchange: 'TSE',
        quote: { code, date: '2026-12-29', time, close: m.close[code] }, extra: { change_percent: '1.25' } });
    await act(async () => { m.scanner.forEach(listener => listener(raw)); });
};

beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    m.stock.mockResolvedValue({ status: { status: 'Submitted' }, order: { id: 'o1', seqno: '1' } });
    await mount();
    await act(async () => { qty().props.onChange({ target: { value: '5' } }); });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it('預設關閉：下單面板按到一半來了新訊號，商品、數量、確認都不變，送出的還是原本那一檔', async () => {
    expect(follow().props['aria-pressed']).toBe(false);
    await click(exec());
    expect(text(exec())).toBe('確認買進 2330 5張 @ 2,025');
    await signal('3661');
    expect(row('3661')).toBeTruthy();
    expect(text(exec())).toBe('確認買進 2330 5張 @ 2,025');
    await click(exec());
    expect(m.stock).toHaveBeenCalledTimes(1);
    expect(m.stock.mock.calls[0]![0]).toMatchObject({ code: '2330' });
    expect(m.stock.mock.calls[0]![1]).toMatchObject({ quantity: 5, price: 2025 });
});

it('關閉時點訊號那一列照樣換商品', async () => {
    await signal('3661');
    await click(row('3661'));
    await click(exec());
    expect(text(exec())).toBe('確認買進 3661 5張 @ 3,205');
});

it('自己打開之後，下一則新訊號才換商品：數量照舊保留、確認解除，再按一次看得到換成哪一檔；關掉就停', async () => {
    await signal('2317');
    await click(exec());
    await click(follow());
    expect(follow().props['aria-pressed']).toBe(true);
    expect(text(exec()), '打開的當下不會跳到清單裡已有的訊號').toBe('確認買進 2330 5張 @ 2,025');
    await signal('3661');
    expect(text(exec())).toBe('買進下單');
    expect(qty().props.value).toBe(5);
    await click(exec());
    expect(text(exec())).toBe('確認買進 3661 5張 @ 3,205');
    await click(follow());
    await signal('2317');
    expect(text(exec())).toBe('確認買進 3661 5張 @ 3,205');
});

it('重開面板時清單裡已經有訊號：不換商品，開關回到關閉', async () => {
    await click(follow());
    await signal('3661');
    await act(async () => view.unmount());
    await mount();
    expect(row('3661')).toBeTruthy();
    expect(follow().props['aria-pressed']).toBe(false);
    await click(exec());
    expect(text(exec())).toBe('確認買進 2330 1張 @ 2,025');
});

it('提示寫出會換到哪些面板，包含下單面板與閃電下單', () => {
    const [hint] = view.root.findAllByType(Tooltip).filter(t => t.findAll(n => n === follow()).length > 0);
    expect(hint!.props.label).toContain('連動');
    expect(hint!.props.label).toContain('下單面板');
    expect(hint!.props.label).toContain('閃電下單');
    expect(follow().props.title).toBeUndefined();
});
