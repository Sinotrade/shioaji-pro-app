// @vitest-environment happy-dom
// 組合單按第一下進入確認後，環境、腳或帳戶換掉了：第二下不能送出沒確認過的內容。
// act 會把 effect 一起做完，看不到「畫面已經是新的、確認還沒解除」的空窗；
// 這裡用真的 DOM 與 React 自己的排程，一次走一個 macrotask。
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { ServerInfo } from '../lib/shioaji';

vi.mock('../ui', () => import('../ui/test-double'));
const m = vi.hoisted(() => ({ accounts: vi.fn(), info: vi.fn(), place: vi.fn(), build: vi.fn(), ensure: vi.fn(), notify: vi.fn(), quotes: {} as Record<string, unknown> }));
vi.mock('../lib/shioaji', () => ({
    fetchAccounts: m.accounts, fetchInfo: m.info, placeComboOrder: m.place, buildComboContract: m.build, cancelComboOrder: vi.fn(),
    comboLegReq: (c: ContractInfo) => ({ code: c.code }), fetchComboSnapshot: async () => null, fetchComboTrades: vi.fn(), isUsContract: () => false,
}));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/trade', () => ({ notify: m.notify, assertTradingLive: () => undefined }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: m.ensure, primeContract: vi.fn() }));
vi.mock('../lib/quote-ownership', () => ({ retainContractQuotes: () => () => undefined }));
vi.mock('../hooks/use-query', () => ({ useQuery: () => ({ data: [], loading: false, error: null, refresh: vi.fn() }) }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code ? m.quotes[code] : undefined), useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: undefined, snapshot: undefined, book: undefined }) }));
vi.mock('./depth-ladder', () => ({ DepthLadder: () => null }));
vi.mock('./combo-strategy', () => ({ OptionStrategyBuilder: () => null }));
vi.mock('./refresh-button', () => ({ RefreshButton: () => null }));
import { ComboTicket } from './combo-ticket';
import { refreshAccounts, selectAccount, useAccounts } from '../lib/account-store';
import { pickOptionLeg } from '../lib/option-pick';
import { ORDER_INPUT_CHANGED_MESSAGE } from '../lib/order-account';
import { getApiBase } from '../lib/runtime';
import { beginServerInfoRequest, forgetServerInfo, knownServerInfo, observeServerInfo, useServerInfo } from '../lib/server-info-store';

const contract = (code: string, more: object) => ({ code, name: code, exchange: 'TAIFEX', reference: 0, limit_up: 0, limit_down: 0, ...more }) as unknown as ContractInfo;
const option = (strike: number) => contract(`TXO${strike}J6`, { security_type: 'OPT', strike_price: strike, option_right: 'C', delivery_month: '202610', delivery_date: '2026/10/21' });
const future = (code: string, month: string) => contract(code, { security_type: 'FUT', delivery_month: month, delivery_date: `${month.slice(0, 4)}/${month.slice(4)}/21` });
const contracts = Object.fromEntries([option(17000), option(17100), option(17200), future('TXFJ6', '202610'), future('TXFK6', '202611'), future('TXFL6', '202612')].map(c => [c.code, c]));
const bidask = (bid: number, ask: number) => ({ bidask: { bid_price: [bid], ask_price: [ask], bid_volume: [5], ask_volume: [5] } });
const [accountA, accountB] = ['1111111', '2222222'].map(account_id => ({ account_type: 'F', broker_id: 'BR', account_id, signed: true, person_id: '', username: '' }) as unknown as Account) as [Account, Account];
const setMode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);

let root: Root;
let rerender!: () => void;
function Host() {
    const [, set] = useState(0);
    rerender = () => set(n => n + 1);
    const { selectedFutures } = useAccounts();
    const simulation = useServerInfo()?.simulation;
    return <><ComboTicket /><output>{selectedFutures?.account_id} {simulation ? '模擬' : '正式'}</output></>;
}

const turn = () => new Promise<void>(resolve => { setImmediate(resolve); });
const settle = async () => { for (let i = 0; i < 40; i += 1) await turn(); };
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i += 1) await turn(); };
const shown = () => document.querySelector('output')!.textContent!;
const button = (label: RegExp) => [...document.querySelectorAll('button')].find(b => label.test(b.textContent ?? ''))!;
const submit = () => button(/^(買進組合下單|確認買進組合|先輸入兩腳)/);
const leg = (i: number) => document.querySelectorAll<HTMLInputElement>('input[placeholder^="代碼"]')[i]!;
const type = (field: Element, value: string) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
};
const leave = (field: Element) => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); };
/** 改一腳：打完代碼、離開欄位才查合約 */
const setLeg = async (i: number, code: string) => { type(leg(i), code); await settle(); leave(leg(i)); };
const sent: string[] = [];

const mount = () => { root = createRoot(document.body.appendChild(document.createElement('div'))); };
const unmount = async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await act(async () => root.unmount());
    document.body.innerHTML = '';
};
/** 兩腳填好、按過第一下，之後交給 React 自己排程 */
const armed = async (legs: [string, string] = ['TXO17100J6', 'TXO17000J6'], beforePress?: () => void) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    sent.length = 0;
    setMode(true);
    selectAccount(accountA);
    mount();
    await act(async () => { root.render(<Host />); });
    for (const [i, code] of legs.entries()) {
        await act(async () => type(leg(i), code));
        await act(async () => leave(leg(i)));
    }
    if (beforePress) await act(async () => beforePress());
    await act(async () => { submit().click(); });
    expect(submit().textContent).toMatch(/^確認買進組合/);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
};

beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    m.quotes = {
        TXO17100J6: bidask(50, 52), TXO17000J6: bidask(100, 102), TXO17200J6: bidask(20, 22),
        'TXFJ6/TXFK6': bidask(29, 31), 'TXFJ6/TXFL6': bidask(59, 61),
    };
    m.ensure.mockImplementation(async (code: string) => contracts[code]);
    m.build.mockImplementation(async (legs: { code: string }[]) => ({ code: legs.map(l => l.code).join('/'), combo_type: 'TimeSpread', legs }));
    m.accounts.mockResolvedValue([accountA, accountB]);
    m.info.mockResolvedValue(undefined);
    m.place.mockImplementation(async (combo, order, account, { beforeDispatch }) => {
        beforeDispatch();
        sent.push(`${combo.legs.map((l: { code: string }) => l.code).join('+')} ${order.quantity} 口 @ ${order.price}，${account.account_id} ${knownServerInfo()?.simulation ? '模擬' : '正式'}`);
        return { order: { id: 'c', seqno: '1' }, status: { status: 'Submitted' } };
    });
    setMode(true);
    await refreshAccounts();
});
afterEach(async () => {
    await unmount();
    vi.unstubAllGlobals();
});

const old = 'TXO17100J6+TXO17000J6 1 口 @ 50，1111111 模擬';
const changes: Record<string, { legs?: [string, string]; apply: () => void | Promise<void>; result: string }> = {
    模擬換成正式: { apply: () => setMode(false), result: 'TXO17100J6+TXO17000J6 1 口 @ 50，1111111 正式' },
    '斷線後連上，模擬已換成正式': { apply: async () => { forgetServerInfo(getApiBase()); await settle(); setMode(false); }, result: 'TXO17100J6+TXO17000J6 1 口 @ 50，1111111 正式' },
    換掉第一腳: { apply: () => setLeg(0, 'TXO17200J6'), result: 'TXO17200J6+TXO17000J6 1 口 @ 80，1111111 模擬' },
    換掉第二腳: { legs: ['TXO17200J6', 'TXO17000J6'], apply: () => setLeg(1, 'TXO17100J6'), result: 'TXO17200J6+TXO17100J6 1 口 @ 30，1111111 模擬' },
    期貨組合換掉第二腳: { legs: ['TXFJ6', 'TXFK6'], apply: () => setLeg(1, 'TXFL6'), result: 'TXFJ6+TXFL6 1 口 @ 60，1111111 模擬' },
    換帳戶: { apply: () => selectAccount(accountB), result: 'TXO17100J6+TXO17000J6 1 口 @ 50，2222222 模擬' },
};

it.each(Object.keys(changes))('%s：不論隔多久按第二下都不送出，重新按兩下才照新的送', async what => {
    const { legs, apply, result } = changes[what]!;
    for (const turns of [0, 1, 2, 3, 4, 5, 6, 40]) {
        await armed(legs);
        await apply();
        for (let i = 0; i < turns; i += 1) await turn();
        submit().click();
        await settle();
        expect(sent, `隔 ${turns} 個 macrotask`).toEqual([]);
        await unmount();
    }
    await armed(legs);
    await apply();
    await settle();
    expect(submit().textContent).toBe('買進組合下單');
    submit().click();
    await settle();
    expect(sent).toEqual([]);
    submit().click();
    await settle();
    expect(sent).toEqual([result]);
});

let found!: () => void;
/** 連動 T 字點了新履約價，合約還沒查到就按第一下 */
const pickStrike = () => {
    m.ensure.mockImplementationOnce((code: string) => new Promise(resolve => { found = () => resolve(contracts[code]); }));
    button(/連動 T 字/).click();
    pickOptionLeg('TXO17200J6');
};
const gaps: Record<string, { beforePress?: () => void; apply: () => void; visible: () => boolean }> = {
    帳戶: { apply: () => selectAccount(accountB), visible: () => shown().includes(accountB.account_id) },
    環境: { apply: () => setMode(false), visible: () => shown().includes('正式') },
    '腳（從 T 字帶入）': { beforePress: pickStrike, apply: () => found(), visible: () => submit().textContent!.includes('17200') },
};

it.each(Object.keys(gaps))('%s已換、確認還沒解除的空窗裡按第二下，不送出並解除確認', async what => {
    const { beforePress, apply, visible } = gaps[what]!;
    await armed(undefined, beforePress);
    apply();
    await until(visible);
    expect(submit().textContent).toMatch(/^確認買進組合/); // 真的落在空窗裡
    submit().click();
    await settle();
    expect(sent).toEqual([]);
    expect(m.notify.mock.calls.map(([notice]) => notice.body)).toEqual([expect.stringContaining(ORDER_INPUT_CHANGED_MESSAGE)]);
    expect(submit().textContent).toBe('買進組合下單');
});

it.each([
    ['帳戶', () => selectAccount(accountB), () => selectAccount(accountA), () => shown().includes(accountB.account_id)],
    ['環境', () => setMode(false), () => setMode(true), () => shown().includes('正式')],
] as const)('%s換走又換回也算換過，不論隔多久按第二下都不送出', async (_what, apply, back, visible) => {
    for (let turns = 0; turns < 6; turns += 1) {
        await armed();
        apply();
        await until(visible);
        back();
        for (let i = 0; i < turns; i += 1) await turn();
        submit().click();
        await settle();
        expect(sent, `換回後隔 ${turns} 個 macrotask`).toEqual([]);
        await unmount();
    }
    mount();
});

const keeps: Record<string, { apply: () => void | Promise<void>; label: string; result: string }> = {
    什麼都沒變: { apply: () => undefined, label: '確認買進組合 1 @ 50.0（賣TXO17100J6／買TXO17000J6）', result: old },
    現價自動帶入: { apply: () => { m.quotes = { ...m.quotes, TXO17000J6: bidask(110, 112) }; rerender(); }, label: '確認買進組合 1 @ 60.0（賣TXO17100J6／買TXO17000J6）', result: old.replace('@ 50', '@ 60') },
    點了腳的欄位但沒有改: { apply: () => leave(leg(0)), label: '確認買進組合 1 @ 50.0（賣TXO17100J6／買TXO17000J6）', result: old },
};

it.each(Object.keys(keeps))('%s：確認維持原樣，第二下照按鈕寫的送出一次', async what => {
    const { apply, label, result } = keeps[what]!;
    await armed();
    await apply();
    await settle();
    expect(submit().textContent).toBe(label);
    submit().click();
    await settle();
    expect(sent).toEqual([result]);
    expect(submit().textContent).toBe('買進組合下單');
});

it.each<[string, () => void]>([['帳戶', () => selectAccount(accountB)], ['環境', () => setMode(false)]])('%s換了、畫面還沒更新就按第二下：不送出', async (_what, change) => {
    await armed();
    change();
    expect(shown()).toContain('1111111 模擬');
    submit().click();
    await settle();
    expect(sent).toEqual([]);
});

it('改數量：解除確認，重新按兩下才照新的數量送出一次', async () => {
    await armed();
    type(document.querySelector('input[inputmode="numeric"]')!, '3');
    await settle();
    expect(submit().textContent).toBe('買進組合下單');
    submit().click();
    await settle();
    expect(sent).toEqual([]);
    expect(submit().textContent).toMatch(/^確認買進組合 3 @/);
    submit().click();
    await settle();
    expect(sent).toEqual([old.replace('1 口', '3 口')]);
});

it('兩下都還不知道環境、按下後才得知，照送一次', async () => {
    await armed(undefined, () => forgetServerInfo(getApiBase()));
    m.info.mockImplementation(async () => { setMode(true); });
    submit().click();
    await settle();
    expect(sent).toEqual([old]);
});
