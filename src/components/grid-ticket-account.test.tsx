import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
import { operationNotice } from '../test/operation-notice';
// issue #139 — grid lay-out and dynamic-follow use the account captured
// before confirmation / when follow starts, never a later selection
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { Trade } from '../lib/types/order';
import type { ContractInfo } from '../lib/types/contract';
const m = vi.hoisted(() => ({ selected: 'A', dropped: false, confirm: vi.fn(), future: vi.fn(), cancel: vi.fn(), info: vi.fn(), notify: vi.fn(), blocked: null as string | null, confirmOn: true }));
const h = vi.hoisted(() => ({ accounts: ['A', 'B'].map(id => ({ account_type: 'F', broker_id: 'BR', account_id: id, signed: true, person_id: '', username: '' })) }));
const accounts = h.accounts as Account[];
vi.mock('../lib/account-store', () => ({ getAccountState: () => ({ accounts: m.dropped ? h.accounts.filter(a => a.account_id !== 'A') : h.accounts, selectedStock: null, selectedFutures: h.accounts.find(a => a.account_id === m.selected) ?? null, loaded: true }), useAccounts: () => ({}) }));
vi.mock('../lib/order-confirm', () => ({ requestOrderConfirm: m.confirm, accountConfirmLabel: (a: Account) => `${a.broker_id}-${a.account_id}` }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => m.blocked, getRiskSettings: () => ({ confirmManualOrders: m.confirmOn }) }));
vi.mock('../lib/shioaji', () => ({ cancelOrder: m.cancel, cancelOrders: (ids: string[]) => Promise.allSettled(ids.map(id => m.cancel(id))), placeFuturesOrder: m.future, placeStockOrder: vi.fn(), fetchInfo: m.info }));
vi.mock('../lib/trade', () => ({ notify: m.notify, isFuturesContract: () => true }));
vi.mock('../lib/stream', () => ({ getAliasFor: () => undefined, getStreamStatus: () => 'live' }));
vi.mock('../hooks/use-stream', () => ({ useQuote: () => ({ tick: { close: '100' } }), useTradingLive: () => true }));
vi.mock('../lib/utils/ticksize', () => ({ stepPrice: (_c: unknown, p: number, step: number) => p + step }));
import { GridTicket } from './grid-ticket';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';

const contract = { code: 'TMF', security_type: 'FUT', exchange: 'TAIFEX', reference: 100, limit_up: 0, limit_down: 0 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
let view!: ReactTestRenderer;
const btn = (label: string) => view.root.findAllByType('button').find(b => text(b).includes(label))!;
const gridTrade = (account: Account, price: number, id: string) => ({ account, contract: { code: 'TMF' }, order: { id, account, action: 'Buy', price, custom_field: 'sjgrid' }, status: { status: 'Submitted' } }) as unknown as Trade;

const learn = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as import('../lib/shioaji').ServerInfo);

// 送出的委託有編號，更新後列在委託裡
let rows: Trade[] = [];
const place = async (_c: unknown, o: { price: number }) => { const t = gridTrade(accounts[0]!, o.price, `new${rows.length + 1}`); rows.push(t); return t; };
const relist = () => act(async () => { view.update(createElement(GridTicket, { contract, trades: [...rows] })); });

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00')); // 開盤前跟隨不送單
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    forgetServerInfo('');
    h.accounts.forEach(a => { a.signed = true; });
    m.selected = 'A'; m.dropped = false; m.blocked = null; m.confirmOn = true;
    m.confirm.mockResolvedValue(true);
    rows = [];
    m.future.mockImplementation(place);
    m.cancel.mockResolvedValue({});
    m.info.mockRejectedValue(new Error('down'));
});
afterEach(async () => { await act(async () => view?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

const render = async (trades: Trade[] = []) => {
    await act(async () => { view = create(createElement(GridTicket, { contract, trades })); });
    await act(async () => { btn('解鎖鋪單').props.onClick(); });
};

it('lay-out sends with the account captured before confirmation and shows it', async () => {
    await render();
    await act(async () => { await btn('鋪 ').props.onClick(); });
    expect(m.confirm.mock.calls[0]![0]).toMatchObject({ accountLabel: 'BR-A' });
    expect(m.future).toHaveBeenCalledTimes(5);
    expect(m.future.mock.calls.every(c => c[2] === accounts[0])).toBe(true);
});
it.each([true, false, undefined])('grid accepts an unsigned account only when simulation=%s (#228)', async simulation => {
    learn(simulation ?? false);
    if (simulation === undefined) forgetServerInfo(''); // temporary loss after /info, independent of test order
    h.accounts[0]!.signed = false;
    await render();
    const submit = simulation === true ? btn('鋪 ') : btn('請選擇帳戶');
    expect(submit.props.disabled).toBe(simulation !== true);
    await act(async () => { await submit.props.onClick(); });
    if (simulation === true) {
        expect(m.future).toHaveBeenCalledTimes(5);
        expect(m.future.mock.calls.every(c => c[2] === accounts[0])).toBe(true);
        expect(accounts[0]!.signed).toBe(false);
    } else expect(m.future).not.toHaveBeenCalled();
});

it('lay-out aborts when the selection changes during confirmation', async () => {
    m.confirm.mockImplementation(async () => { m.selected = 'B'; return true; });
    await render();
    await act(async () => { await btn('鋪 ').props.onClick(); });
    expect(m.future).not.toHaveBeenCalled();
    expect(operationNotice(m.notify, '鋪單未送出')).toMatchObject({ title: '鋪單未送出' });
});

it('stops the batch when simulation becomes production after the first order', async () => {
    h.accounts[0]!.signed = false;
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
    m.future.mockImplementationOnce(async () => {
        observeServerInfo(beginServerInfoRequest(), { simulation: false } as import('../lib/shioaji').ServerInfo);
        return {};
    });
    await render();
    await act(async () => { await btn('鋪 ').props.onClick(); });
    expect(m.future).toHaveBeenCalledOnce();
    expect(m.notify.mock.calls.some(c => c[0].kind === 'err' && c[0].body.includes('帳戶'))).toBe(true);
});

it('follow refills only look at the captured account; a later selection change stops follow', async () => {
    // account B already has grid orders at 99/98 — they must not count for A,
    // and B's stray order at 90 must not be cancelled by A's follow loop
    await render([gridTrade(accounts[1]!, 99, 'b99'), gridTrade(accounts[1]!, 98, 'b98'), gridTrade(accounts[1]!, 90, 'b90')]);
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(m.cancel).not.toHaveBeenCalled();
    expect(m.future.mock.calls.map(c => [c[1].price, c[2]])).toEqual([[99, accounts[0]], [98, accounts[0]], [97, accounts[0]], [96, accounts[0]]]);
    m.future.mockClear();
    m.selected = 'B';
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(m.future).not.toHaveBeenCalled();
    expect(text(btn('動態跟隨'))).toBe('動態跟隨現價');
});

it('follow stops and notifies when its account becomes unusable', async () => {
    await render();
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    m.dropped = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(m.future).not.toHaveBeenCalled();
    expect(operationNotice(m.notify, '鋪單跟隨已停止')).toMatchObject({ title: '鋪單跟隨已停止' });
    expect(text(btn('動態跟隨'))).toBe('動態跟隨現價');
});

// 不重送結果不明的單（sessionStart）以 08:45、15:00 換時段，跟隨不能跑得比它久：日盤較長的商品也照這兩個時刻停（#703）
it.each([
    ['黃金 15:00', { code: 'TGFL6', category: 'TGF', underlying_kind: 'C' }, '2026-12-22T14:59:53', true],
    ['東證 08:45', { code: 'TJFL6', category: 'TJF', underlying_kind: 'I' }, '2026-12-22T08:44:53', true],
    ['東證 08:00', { code: 'TJFL6', category: 'TJF', underlying_kind: 'I' }, '2026-12-22T07:59:53', false],
])('follow stops where every futures contract does: %s', async (_, product, start, stops) => {
    vi.setSystemTime(new Date(`${start}+08:00`));
    await act(async () => { view = create(createElement(GridTicket, { contract: { ...contract, ...product } as ContractInfo, trades: [] })); });
    await act(async () => { btn('解鎖鋪單').props.onClick(); });
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_500); });
    expect(text(btn('動態跟隨'))).toContain('動態跟隨中');
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    if (!stops) { expect(text(btn('動態跟隨'))).toContain('動態跟隨中'); return; }
    expect(text(btn('動態跟隨'))).toBe('動態跟隨現價');
    expect(operationNotice(m.notify, '鋪單跟隨已停止')).toMatchObject({ body: expect.stringContaining('交易時段已經換了') });
});

it('follow refills respect the risk kill switch', async () => {
    await render();
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    m.blocked = '風控鎖啟動中 — 所有下單已封鎖';
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(m.future).not.toHaveBeenCalled();
    expect(operationNotice(m.notify, '鋪單跟隨已停止')).toMatchObject({ title: '鋪單跟隨已停止', body: expect.stringContaining('風控鎖') });
});

it('shows the pinned follow account, masked in privacy mode', async () => {
    const { setPrivacyMode } = await import('../lib/privacy');
    await render();
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    const shown = () => view.root.findAll(n => n.type === 'span').map(text).find(t => t.startsWith('跟隨帳戶'));
    expect(shown()).toBe('跟隨帳戶 BR-A');
    await act(async () => { setPrivacyMode(true); });
    expect(shown()).toBe('跟隨帳戶 BR-•');
    await act(async () => { setPrivacyMode(false); btn('動態跟隨中').props.onClick(); });
    expect(shown()).toBeUndefined();
});

it('stops the batch (signed account) when the server mode changes between grid orders', async () => {
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as import('../lib/shioaji').ServerInfo);
    let sent = 0;
    m.future.mockImplementation(async (_c: unknown, _o: unknown, _a: unknown, opts?: { beforeDispatch?: () => void }) => {
        opts?.beforeDispatch?.();
        sent += 1;
        if (sent === 1) observeServerInfo(beginServerInfoRequest(), { simulation: false } as import('../lib/shioaji').ServerInfo);
        return {};
    });
    await render();
    await act(async () => { await btn('鋪 ').props.onClick(); });
    expect(sent).toBe(1);
    expect(m.notify.mock.calls.some(c => c[0].kind === 'err' && c[0].body.includes('伺服器或模式'))).toBe(true);
});

// 金鑰沒有交易權限（HTTP 403）：其餘價位、之後每輪都會被擋 → 鋪單停在第一筆、跟隨停止並說明
const forbidden = () => Object.assign(new Error('403 Forbidden'), { status: 403 });
it('lay-out stops after the first 403 and explains the missing trade permission', async () => {
    m.future.mockRejectedValue(forbidden());
    await render();
    await act(async () => { await btn('鋪 ').props.onClick(); });
    expect(m.future).toHaveBeenCalledTimes(1);
    const failed = m.notify.mock.calls.map(c => c[0]).filter(n => /^鋪單 @/.test(n.title));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ title: expect.stringContaining('失敗：此金鑰沒有交易權限'), body: expect.stringContaining('API 管理頁') });
});

it('follow stops with the permission explanation when a refill is rejected with 403', async () => {
    m.future.mockRejectedValue(forbidden());
    await render();
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(m.future).toHaveBeenCalledTimes(1);
    expect(operationNotice(m.notify, '鋪單跟隨已停止')).toMatchObject({ body: expect.stringContaining('此金鑰沒有交易權限') });
    expect(text(btn('動態跟隨'))).toBe('動態跟隨現價');
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(m.future).toHaveBeenCalledTimes(1);
});

it.each([false, true])('follow stops with the permission explanation when a cancel is rejected with 403 (preflight=%s)', async preflight => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    const { recordGridOwner } = await import('./grid-ticket');
    // 本面板擁有的 90 不在跟隨區間（99–96）→ 跟隨會撤它
    learn(true); // 送出時已確認的環境；不知道的不會自動刪
    recordGridOwner(accounts[0]!, 'a90', 'grid:p1');
    m.cancel.mockRejectedValue(preflight ? Object.assign(forbidden(), { mutationNotStarted: true }) : forbidden());
    await act(async () => { view = create(createElement(GridTicket, { contract, trades: [gridTrade(accounts[0]!, 90, 'a90')], panelId: 'p1' })); });
    await act(async () => { btn('解鎖鋪單').props.onClick(); });
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(m.cancel).toHaveBeenCalledTimes(1);
    expect(m.future).not.toHaveBeenCalled();
    expect(m.notify.mock.calls.some(c => c[0].title === '鋪單跟隨：刪單未確認')).toBe(false);
    expect(operationNotice(m.notify, '鋪單跟隨已停止')).toMatchObject({ body: expect.stringContaining('此金鑰沒有交易權限') });
    expect(text(btn('動態跟隨'))).toBe('動態跟隨現價');
});

it.each(['全撤', '動態跟隨現價'])('#563 鋪單%s 不刪共用 id，說明原因', async action => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    const { recordGridOwner } = await import('./grid-ticket');
    learn(true); // 送出時已確認的環境；不知道的不會自動刪
    recordGridOwner(accounts[0]!, 'shared', 'grid:p1', { code: 'TMF', action: 'Buy', ordno: 'A0001' });
    const t = gridTrade(accounts[0]!, 90, 'shared');
    t.order.seqno = '000000';
    t.order.ordno = 'A0001';
    await act(async () => { view = create(createElement(GridTicket, { contract, trades: [t], panelId: 'p1' })); });
    await act(async () => { btn('解鎖鋪單').props.onClick(); });
    await act(async () => { learn(true); btn(action).props.onClick(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(m.cancel).not.toHaveBeenCalled();
    expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('原下單通路') }));
});

// 模式未知時整輪暫停：不撤也不補；同一模式回來自己繼續，換了就停止
it.each([true, false])('follow pauses while the server mode is unknown and goes on by itself in the same mode (simulation=%s)', async simulation => {
    await render();
    await act(async () => { learn(simulation); btn('動態跟隨現價').props.onClick(); });
    await act(async () => { forgetServerInfo(''); });
    expect(text(btn('動態跟隨'))).toContain('動態跟隨暫停中');
    expect(text(view.root)).toContain('還無法確認伺服器是模擬還是正式環境');
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(m.future).not.toHaveBeenCalled();
    expect(m.cancel).not.toHaveBeenCalled();
    expect(m.info).toHaveBeenCalled();
    expect(m.notify).not.toHaveBeenCalled(); // 帳戶沒有被誤判成不可用
    m.info.mockImplementation(async () => { learn(simulation); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_600); });
    await relist();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(m.future).toHaveBeenCalledTimes(5);
    expect(text(btn('動態跟隨'))).toContain('動態跟隨中');
    expect(text(view.root)).not.toContain('還無法確認伺服器');
});

it('follow stops when the other mode comes back, also if the first one returns at once', async () => {
    await render();
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    await act(async () => { forgetServerInfo(''); learn(false); learn(true); });
    expect(operationNotice(m.notify, '鋪單跟隨已停止')).toMatchObject({ body: expect.stringContaining('模式已變更') });
    expect(text(btn('動態跟隨'))).toBe('動態跟隨現價');
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(m.future).not.toHaveBeenCalled();
});

it('follow sends nothing more when the mode is lost during a cycle, and lays the missing levels after it is back', async () => {
    const sent: number[] = [];
    m.future.mockImplementation(async (_c: unknown, o: { price: number }, _a: unknown, opts: { beforeDispatch: () => void }) => {
        if (sent.length === 1) forgetServerInfo('');
        opts.beforeDispatch();
        sent.push(o.price);
        return place(_c, o);
    });
    await render();
    await act(async () => { learn(true); btn('動態跟隨現價').props.onClick(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_600); });
    expect(sent).toEqual([99]);
    m.future.mockImplementation(async (_c: unknown, o: { price: number }) => { sent.push(o.price); return place(_c, o); });
    await act(async () => { learn(true); });
    await relist();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_600); });
    expect(sent).toEqual([99, 98, 97, 96, 95]);
});

it('disables grid orders and starting follow without a selection (#762)', async () => {
    learn(false);
    m.selected = 'gone';
    await render();
    expect(btn('動態跟隨現價').props.disabled).toBe(true);
    expect(btn('請選擇帳戶').props.disabled).toBe(true);
});
