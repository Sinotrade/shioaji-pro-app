// src/components/pending-triggers.test.tsx — #144 待確認 panel actions.

import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TriggerOrder } from '../lib/trigger-engine';

const SIM = 'http://sim.invalid|simulation';
const m = vi.hoisted(() => ({
    triggers: [] as unknown[],
    prices: {} as Record<string, number>,
    sending: [] as string[],
    env: 'http://sim.invalid|simulation' as string | null,
    resolve: vi.fn(),
    request: vi.fn(),
    dismiss: vi.fn(),
    focus: vi.fn(),
    priv: false,
    contracts: {} as Record<string, { name: string; delivery_month?: string }>,
    refusals: {} as Record<string, { at: number; reason: string }>,
    position: null as 'gone' | 'gone-cash' | 'unknown' | null,
}));

vi.mock('../lib/trigger-engine', () => ({
    useTriggers: () => m.triggers,
    usePendingPrices: () => m.prices,
    useSendingTriggers: () => m.sending,
    useSendRefusals: () => m.refusals,
    usePendingPosition: () => m.position,
    resolvePendingTrigger: m.resolve,
    requestPendingPrices: m.request,
    isPendingUnpast: (t: TriggerOrder, price: number) => t.condition === 'below' ? price > t.price : price < t.price,
    priceKeyOf: (t: TriggerOrder) => (t.kind !== 'alert' && t.orderLot === 'IntradayOdd' ? `${t.code}#odd` : t.code),
    RESTORE_REASON_TEXT: { restart: 'R-restart', disconnect: 'R-disconnect', env: 'R-env' },
}));
vi.mock('../lib/window-role', () => ({ focusMainWindow: m.focus }));
vi.mock('../lib/bracket', () => ({ dismissBracket: m.dismiss }));
vi.mock('../lib/privacy', async (orig) => ({
    ...(await orig<typeof import('../lib/privacy')>()),
    usePrivacyMode: () => m.priv,
    maskAccountId: (id: string, priv: boolean) => priv ? `••${id.slice(-2)}` : id,
}));
vi.mock('../lib/contracts-cache', () => ({
    getCachedContract: () => undefined,
    useContract: (code: string) => m.contracts[code],
    ensureContract: async () => undefined,
}));
vi.mock('../lib/server-info-store', () => ({ useServerInfo: () => null }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ accounts: [], selectedStock: null, selectedFutures: null, loaded: true, loadError: false }) }));
vi.mock('../lib/protection-env', () => ({
    currentProtectionEnv: () => m.env,
    protectionEnvLabel: (env: string) => env.endsWith('|simulation') ? '模擬' : '正式',
}));

const { PendingTriggers } = await import('./pending-triggers');

const stop = (over: Partial<TriggerOrder> = {}): TriggerOrder => ({
    id: 'tg-1', code: 'TXFR1', condition: 'below', price: 48000, action: 'Sell', quantity: 1, kind: 'stop',
    env: SIM, account: { account_type: 'F', broker_id: 'b', account_id: 'a1' }, orderCode: 'TXFJ6',
    pending: { price: 47900, at: Date.now() }, ...over,
});

function render(props: { compact?: boolean } = {}) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let r!: ReactTestRenderer;
    act(() => { r = create(createElement(PendingTriggers, props)); });
    return r;
}
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const buttons = (r: ReactTestRenderer) => r.root.findAllByType('button');
const button = (r: ReactTestRenderer, label: string) => buttons(r).find(b => text(b).includes(label))!;
/** A deliberate click: a moment after the previous one. `quick` = a double-click. */
const click = async (b: ReactTestInstance, quick = false) => {
    if (!quick) vi.advanceTimersByTime(500);
    await act(async () => { b.props.onClick(); });
};

afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
    vi.useFakeTimers();
    m.triggers = [stop()];
    m.prices = { TXFR1: 47900 };
    m.sending = [];
    m.env = SIM;
    m.priv = false;
    m.refusals = {};
    m.position = null;
    m.contracts = { TXFR1: { name: '臺股期貨', delivery_month: '202610' } };
    for (const f of [m.resolve, m.request, m.dismiss, m.focus]) { f.mockReset(); f.mockResolvedValue(true); }
});

it('renders nothing without pending triggers', () => {
    m.triggers = [stop({ pending: undefined })];
    expect(render().toJSON()).toBeNull();
});

it('send needs two clicks; the armed label follows the latest price', async () => {
    const r = render();
    await click(button(r, '送出'));
    expect(m.resolve).not.toHaveBeenCalled();
    expect(m.request).toHaveBeenCalledTimes(1); // executor publishes the latest price now
    expect(text(button(r, '再按一次'))).toContain('目前 47,900');
    m.prices = { TXFR1: 47850 };
    act(() => { r.update(createElement(PendingTriggers)); });
    expect(text(button(r, '再按一次'))).toContain('目前 47,850'); // still armed
    await click(button(r, '再按一次'));
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false });
});

it('cancel needs two clicks; keep is a single click', async () => {
    const r = render();
    await click(button(r, '取消'));
    expect(m.resolve).not.toHaveBeenCalled();
    await click(button(r, '再按一次：取消'));
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'cancel');
    await click(button(r, '保留'));
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'keep', { allowUnpast: false });
});

it('a bracket exit is removed with its whole bracket, never one side', async () => {
    m.triggers = [stop({ bracketId: 'plan-1', group: 'bracket:g' })];
    const r = render();
    await click(button(r, '移除括號單'));
    await click(button(r, '再按一次：移除括號單保護'));
    expect(m.dismiss).toHaveBeenCalledWith('plan-1');
    expect(m.resolve).not.toHaveBeenCalled();
});

it('another environment: labelled, no current price, send disabled; old detections show the date', () => {
    m.triggers = [stop({ env: 'http://sim.invalid|production', pending: { price: 47900, at: new Date(2026, 0, 2, 9, 5).getTime() } })];
    const r = render();
    const all = text(r.root);
    expect(all).toContain('正式環境');
    expect(all).toContain('目前價格未知');
    expect(all).toContain('2026-01-02');
    expect(button(r, '送出').props.disabled).toBe(true);
});

it('losing the current price disarms a pending 送出 (never shows "目前 undefined")', async () => {
    const r = render();
    await click(button(r, '送出'));
    expect(button(r, '再按一次')).toBeTruthy();
    m.prices = {};
    act(() => { r.update(createElement(PendingTriggers)); });
    expect(text(r.root)).not.toContain('undefined');
    expect(buttons(r).some(b => text(b).includes('再按一次'))).toBe(false);
    expect(button(r, '送出').props.disabled).toBe(true);
    m.prices = { TXFR1: 47800 };
    act(() => { r.update(createElement(PendingTriggers)); });
    await click(button(r, '送出')); // first click again, not a send
    expect(m.resolve).not.toHaveBeenCalled();
});

it('shows 送出處理中 while the main window is still processing a send', () => {
    m.sending = ['tg-1'];
    const r = render();
    expect(text(r.root)).toContain('送出處理中');
    expect(button(r, '送出處理中').props.disabled).toBe(true);
});

it('a double-click never passes the two-step confirmation (送出, 取消, 移除括號單)', async () => {
    const r = render();
    await click(button(r, '送出'));
    await click(button(r, '再按一次'), true); // second click of a double-click
    expect(m.resolve).not.toHaveBeenCalled();
    await click(button(r, '取消'));
    await click(button(r, '再按一次：取消'), true);
    expect(m.resolve).not.toHaveBeenCalled();
    m.triggers = [stop({ bracketId: 'plan-1' })];
    const b = render();
    await click(button(b, '移除括號單'));
    await click(button(b, '再按一次：移除括號單保護'), true);
    expect(m.dismiss).not.toHaveBeenCalled();
    await click(button(b, '再按一次：移除括號單保護')); // a deliberate second click works
    expect(m.dismiss).toHaveBeenCalledWith('plan-1');
});

it('a quick second press on another button is ignored too: 立即送出 then 取消／保留 never cancels or keeps', async () => {
    const r = render();
    await click(button(r, '立即送出'));
    await click(button(r, '取消這筆'), true);
    await click(button(r, '保留'), true);
    expect(text(button(r, '取消這筆'))).toBe('取消這筆'); // not armed
    expect(m.resolve).not.toHaveBeenCalled();
    await click(button(r, '再按一次確認'));
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false });
});

it('a decided row leaving the list: a quick press on the row that takes its place is ignored', async () => {
    m.triggers = [stop(), stop({ id: 'tg-2' })];
    const r = render();
    vi.advanceTimersByTime(1000);
    m.triggers = [stop({ id: 'tg-2' })];
    act(() => { r.update(createElement(PendingTriggers)); });
    await click(button(r, '保留'), true);
    expect(m.resolve).not.toHaveBeenCalled();
    await click(button(r, '保留'));
    expect(m.resolve).toHaveBeenCalledWith('tg-2', 'keep', { allowUnpast: false });
});

it('every button keeps the size of its longest wording in every state', async () => {
    const r = render();
    const sizes = () => buttons(r).map(b => b.findAll(n => typeof n.type === 'string' && n.props['data-size'] !== undefined).map(n => n.props['data-size']));
    const before = sizes();
    expect(before.filter(s => s.length > 1)).toHaveLength(2); // 送出 and 取消
    await click(button(r, '立即送出'));
    expect(sizes()).toEqual(before);
    await click(button(r, '取消這筆'));
    expect(sizes()).toEqual(before);
});

it('an armed confirmation times out after 10 s', async () => {
    const r = render();
    await click(button(r, '送出'));
    act(() => { vi.advanceTimersByTime(10_100); });
    expect(buttons(r).some(b => text(b).includes('再按一次'))).toBe(false);
    await click(button(r, '送出'));
    expect(m.resolve).not.toHaveBeenCalled();
});

it('price back on the non-trigger side: 目前已未穿價 and one extra confirmation', async () => {
    m.prices = { TXFR1: 48100 }; // stop ≤ 48000 no longer crossed
    const r = render();
    expect(text(r.root)).toContain('目前已未穿價');
    await click(button(r, '送出'));
    await click(button(r, '再按一次'));
    expect(m.resolve).not.toHaveBeenCalled();
    expect(text(button(r, '目前已未穿價：再按一次'))).toContain('目前 48,100');
    await click(button(r, '目前已未穿價：再按一次'));
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: true });
});

it('the price crossing back moves nothing and swallows no press: an armed 送出 takes the next one at once', async () => {
    const r = render();
    await click(button(r, '送出'));
    vi.advanceTimersByTime(500);
    const shape = () => {
        const row = button(r, '保留').parent!.parent!;
        const at = row.children.indexOf(button(r, '保留').parent!);
        return { above: at, below: row.children.length - at, note: row.findAll(n => n.props['data-testid'] === 'pending-note')
            .flatMap(n => n.findAll(x => typeof x.type === 'string' && x.props['data-size'] !== undefined).map(x => x.props['data-size'])) };
    };
    const before = shape();
    expect(before.note.length).toBeGreaterThan(0); // its space is kept while it is empty
    m.prices = { TXFR1: 48100 };
    act(() => { r.update(createElement(PendingTriggers)); });
    expect(text(r.root)).toContain('目前已未穿價');
    expect(shape()).toEqual(before);
    await click(button(r, '再按一次'), true); // right after the price crossed
    expect(text(button(r, '目前已未穿價：再按一次'))).toContain('目前 48,100');
    expect(m.resolve).not.toHaveBeenCalled();
});

it('a row that just appeared ignores presses for 0.5 s', async () => {
    const r = render();
    vi.advanceTimersByTime(1000);
    m.triggers = [stop({ id: 'tg-0' }), stop()];
    act(() => { r.update(createElement(PendingTriggers)); });
    await click(button(r, '保留'), true);
    expect(m.resolve).not.toHaveBeenCalled();
    await click(button(r, '保留'));
    expect(m.resolve).toHaveBeenCalledWith('tg-0', 'keep', { allowUnpast: false });
});

it('shows the specific reason of each pending trigger', () => {
    m.triggers = [stop({ pending: { price: 47900, at: Date.now(), reason: 'disconnect' } })];
    expect(text(render().root)).toContain('R-disconnect');
});

it('collapsible in the main window; popouts show only a badge that focuses the main window', async () => {
    const r = render();
    await click(button(r, '收合'));
    expect(buttons(r).map(b => text(b))).toEqual(['展開']);
    const p = render({ compact: true });
    expect(buttons(p)).toHaveLength(1);
    expect(text(p.root)).toContain('觸價單待確認 1 筆');
    await click(buttons(p)[0]!);
    expect(m.focus).toHaveBeenCalled();
});

it('reads as plain language: product name, action, condition and distance; account masked in privacy mode', () => {
    m.priv = true;
    m.triggers = [stop({ condition: 'above', price: 48151, action: 'Buy', account: { account_type: 'F', broker_id: 'b', account_id: '9151121' } })];
    m.prices = { TXFR1: 48169 };
    const all = text(render().root);
    expect(all).toContain('臺股期貨 202610');
    expect(all).toContain('TXFR1');
    expect(all).toContain('停損');
    expect(all).toContain('買進 1 口');
    expect(all).toContain('漲到 48,151 以上');
    expect(all).toContain('48,169');
    expect(all).toContain('已超過 18 點');
    expect(all).toContain('期貨帳戶 ••21');
    expect(all).not.toContain('9151121');
});

it('falls back to the code while the contract is not loaded', () => {
    m.contracts = {};
    const r = render();
    expect(r.root.findAll(n => n.type === 'span' && text(n) === 'TXFR1')).toHaveLength(1);
});

it('odd-lot exits are described as a limit at the price limit that waits for odd-lot matching, not a market order (#204)', () => {
    m.triggers = [stop({ code: '2330', orderCode: '2330', quantity: 300, orderLot: 'IntradayOdd',
        account: { account_type: 'S', broker_id: 'b', account_id: 'a1' } })];
    // odd-lot triggers price on the odd-lot feed (priceKeyOf)
    m.prices = { '2330#odd': 48100 };
    m.contracts = { '2330': { name: '台積電' } };
    const r = render();
    const t = text(r.root);
    expect(t).toContain('目前已未穿價');
    expect(t).toContain('零股限價 ROD，等下一次零股撮合');
    expect(t).not.toContain('立刻以市價成交');
    expect(String(button(r, '立即送出').props.title)).toContain('零股限價單');
    expect(String(button(r, '立即送出').props.title)).not.toContain('市價單');
});

it('whole-lot / futures exits keep the market-order wording', () => {
    m.prices = { TXFR1: 48100 };
    const r = render();
    expect(text(r.root)).toContain('立刻以市價成交');
    expect(String(button(r, '立即送出').props.title)).toContain('市價單');
});

const update = (r: ReactTestRenderer) => act(() => { r.update(createElement(PendingTriggers)); });

it('a refused 送出 says why and when on the card, and can be tried again', async () => {
    const r = render();
    m.refusals = { 'tg-1': { at: new Date(2026, 11, 23, 10, 1, 40).getTime(), reason: '可送出數量已變動，請重新確認' } };
    update(r);
    expect(text(r.root)).toContain('10:01:40 沒有送出：可送出數量已變動，請重新確認');
    expect(button(r, '立即送出').props.disabled).toBe(false);
    await click(button(r, '立即送出'), true); // the text may have moved the buttons
    expect(buttons(r).some(b => text(b).includes('再按一次'))).toBe(false);
    m.refusals = { other: { at: 1, reason: 'X' } };
    update(r);
    expect(text(r.root)).not.toContain('沒有送出：');
});

it('the position is gone: says so and how to remove the card, and 送出 still works', async () => {
    m.position = 'gone';
    m.refusals = { 'tg-1': { at: Date.now(), reason: '已無部位，未送出' } };
    const r = render();
    const said = () => r.root.findAll(n => n.props.role === 'status').map(text).join('|');
    expect(said()).toContain('這個部位已經沒有了，不需要送出。可以按「取消這筆」移除。');
    expect(said()).toContain('已無部位，未送出');
    m.position = 'gone-cash';
    update(r);
    expect(said()).toContain('現股部位已經沒有了');
    // it may be wrong: what goes out is decided when it is pressed
    expect(button(r, '立即送出').props.disabled).toBe(false);
    await click(button(r, '立即送出'));
    await click(button(r, '再按一次確認'));
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false });
});

it('the text about the position changing never disarms 送出 or swallows a press', async () => {
    m.position = 'unknown';
    const r = render();
    expect(button(r, '立即送出').props.disabled).toBe(false);
    await click(button(r, '立即送出'));
    vi.advanceTimersByTime(1000);
    m.position = 'gone';
    update(r);
    await click(button(r, '再按一次確認'), true);
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false });
});

it('a futures bracket whose position is not confirmed: says so, names its own button, and 送出 works', async () => {
    m.triggers = [stop({ bracketId: 'plan-1', group: 'bracket:g' })];
    m.position = 'unknown';
    const r = render();
    const said = r.root.findAll(n => n.props.role === 'status').map(text).join('|');
    expect(said).toContain('目前無法確認這個部位還在不在，請先更新持倉');
    m.position = 'gone';
    update(r);
    expect(r.root.findAll(n => n.props.role === 'status').map(text).join('|')).toContain('可以按「移除括號單」移除');
    expect(button(r, '立即送出').props.disabled).toBe(false);
    await click(button(r, '立即送出'));
    await click(button(r, '再按一次確認'));
    expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false });
});
