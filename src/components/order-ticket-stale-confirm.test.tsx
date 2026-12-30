// @vitest-environment happy-dom
// 第一下進入確認後，商品、帳戶或環境剛好換掉：畫面已經是新的、確認還沒解除的空窗裡按第二下不能送出。
// act 會把 effect 一起做完，看不到這段空窗；這裡用真的 DOM 與 React 自己的排程，一次走一個 macrotask。
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { ServerInfo } from '../lib/shioaji';

const m = vi.hoisted(() => ({ accounts: vi.fn(), info: vi.fn(), stock: vi.fn(), futures: vi.fn(), bracketHost: vi.fn(), bracket: vi.fn() }));
vi.mock('../lib/shioaji', () => ({ fetchAccounts: m.accounts, fetchInfo: m.info, placeStockOrder: m.stock, placeFuturesOrder: m.futures, isUsContract: () => false }));
vi.mock('../lib/risk', () => ({ checkOrderAllowed: () => null, getRiskSettings: () => ({ confirmManualOrders: false }) }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/bracket', async original => ({ ...(await original<object>()), ensureBracketHost: m.bracketHost, registerBracket: m.bracket }));
vi.mock('./bracket-status', () => ({ BracketStatusList: () => null }));
vi.mock('./conditional-panel', () => ({ ConditionalBracketCards: () => null }));
const close = vi.hoisted((): Record<string, string> => ({}));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code ? { tick: { close: close[code] } } : undefined), useTradingLive: () => true }));
import { OrderTicket } from './order-ticket';
import { TICKET_ACTION_EVENT } from '../hooks/use-hotkeys';
import { refreshAccounts, selectAccount } from '../lib/account-store';
import { saveAllocPreset } from '../lib/allocation';
import { ORDER_INPUT_CHANGED_MESSAGE } from '../lib/order-account';
import { setPickedPrice } from '../lib/price-sync';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';

const stock = (code: string) => ({ code, name: code, security_type: 'STK', exchange: 'TSE', reference: 100, day_trade: 'Yes' }) as unknown as ContractInfo;
const [first, second] = [stock('2330'), stock('2317')];
const futures = { code: 'TXFR1', name: '臺股期貨近月', security_type: 'FUT', exchange: 'TAIFEX', reference: 20000 } as unknown as ContractInfo;
const pair = (account_type: string) => ['1111111', '2222222'].map(account_id => ({ account_type, broker_id: 'BR', account_id, signed: true, person_id: '', username: '' }) as unknown as Account) as [Account, Account];
const [accountA, accountB] = pair('S');
const setMode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);

let root: Root;
let show!: (contract: ContractInfo) => void;
let opened: ContractInfo;
function Host() {
    const [contract, setContract] = useState(opened);
    show = setContract;
    return <><OrderTicket contract={contract} onPlaced={() => undefined} /><output>{contract.code}</output></>;
}

const turn = () => new Promise<void>(resolve => { setImmediate(resolve); });
const settle = async () => { for (let i = 0; i < 30; i += 1) await turn(); };
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i += 1) await turn(); };
const page = () => document.body.textContent ?? '';
const shown = () => document.querySelector('output')!.textContent;
const button = (label: RegExp) => [...document.querySelectorAll('button')].find(b => label.test(b.textContent ?? ''))!;
const submit = () => button(/^(買進下單|確認買進|分倉買進|分倉賣出|確認分倉)/);
const sent = () => m.stock.mock.calls.map(([c, o, a]) => `${c.code} ${o.quantity} 張 @ ${o.price}，帳戶 ${a.account_id}`);

const mount = () => { root = createRoot(document.body.appendChild(document.createElement('div'))); };
const unmount = async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await act(async () => root.unmount());
    document.body.innerHTML = '';
};
const remount = async () => { await unmount(); mount(); };
/** 畫面掛好、按過第一下，之後交給 React 自己排程 */
const armed = async (ticket: string, fill: (() => void)[] = []) => {
    await act(async () => { root.render(<Host />); });
    if (ticket === '分倉') await act(async () => { button(/多帳戶分倉/).click(); });
    for (const step of fill) await act(async () => step());
    await act(async () => { submit().click(); });
    expect(submit().textContent).toMatch(/^確認/);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
};

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    localStorage.clear();
    opened = first;
    Object.assign(close, { 2330: '100', 2317: '200', TXFR1: '20000' });
    m.accounts.mockResolvedValue([accountA, accountB, ...pair('F')]);
    m.info.mockResolvedValue(undefined);
    for (const place of [m.stock, m.futures]) place.mockResolvedValue({ status: { status: 'Submitted' }, order: { id: '', seqno: '1' } });
    setMode(true);
    await refreshAccounts();
    selectAccount(accountA);
    mount();
});
afterEach(async () => {
    await unmount();
    vi.unstubAllGlobals();
});

const changes: Record<string, { apply: () => void; back: () => void; visible: () => boolean }> = {
    商品: { apply: () => show(second), back: () => show(first), visible: () => shown() === second.code },
    帳戶: { apply: () => selectAccount(accountB), back: () => selectAccount(accountA), visible: () => button(/^\[證\]/).textContent!.includes(accountB.account_id) },
    環境: { apply: () => setMode(false), back: () => setMode(true), visible: () => page().includes('正式') },
};

it.each(['一般', '分倉'].flatMap(ticket => Object.keys(changes).map(what => [ticket, what] as const)))(
    '%s下單：%s已換、確認還沒解除時按第二下，不送出並解除確認', async (ticket, what) => {
        await armed(ticket);
        changes[what]!.apply();
        await until(changes[what]!.visible);
        expect(submit().textContent).toMatch(/^確認/); // 真的落在空窗裡
        submit().click();
        await settle();
        expect(sent()).toEqual([]);
        expect(page()).toContain(ORDER_INPUT_CHANGED_MESSAGE);
        expect(submit().textContent).not.toMatch(/^確認/);
        // 重新按兩下就照新的送
        submit().click();
        await settle();
        expect(sent()).toEqual([]);
        submit().click();
        await settle();
        expect(m.stock).toHaveBeenCalledTimes(1);
    },
);

it.each(Object.keys(changes))('%s換走又換回也算換過：之後不論隔多久按第二下都不送出', async what => {
    for (let turns = 0; turns < 6; turns += 1) {
        await armed('一般');
        changes[what]!.apply();
        await until(changes[what]!.visible);
        changes[what]!.back();
        for (let i = 0; i < turns; i += 1) await turn();
        submit().click();
        await settle();
        expect(sent(), `換回後隔 ${turns} 個 macrotask`).toEqual([]);
        await remount();
    }
});

it('都沒換時照送：確認期間現價更新、同一檔的合約資料更新，送出畫面上的現價', async () => {
    await armed('一般');
    close[2330] = '101';
    show({ ...first });
    await settle();
    expect(submit().textContent).toMatch(/^確認買進.* @ 101\.00$/);
    submit().click();
    await settle();
    expect(sent()).toEqual(['2330 1 張 @ 101，帳戶 1111111']);
});

it('都沒換時照送：兩下都還不知道環境，按下後才得知', async () => {
    forgetServerInfo('');
    await armed('一般');
    expect(page()).toContain('環境未確認');
    m.info.mockImplementation(async () => { setMode(true); });
    submit().click();
    await settle();
    expect(page()).not.toContain('環境未確認');
    expect(sent()).toEqual(['2330 1 張 @ 100，帳戶 1111111']);
});

const press = (label: RegExp) => () => button(label).click();
const type = (selector: string, value: string) => () => {
    const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const perAccount = 'input[placeholder="0"]';
const edits: Record<string, { on?: ContractInfo; fill?: (() => void)[]; change: () => void }> = {
    '方向（S 快捷鍵）': { change: () => { window.dispatchEvent(new CustomEvent(TICKET_ACTION_EVENT, { detail: { action: 'Sell' } })); } },
    '方向（點賣出）': { change: press(/^賣出 Sell$/) },
    數量: { change: type('input[aria-label^="數量"]', '3') },
    價別: { change: press(/^MKT$/) },
    效期: { change: press(/^IOC$/) },
    信用: { change: press(/^融資$/) },
    現沖賣: { fill: [press(/^賣出 Sell$/)], change: press(/^現股當沖先賣$/) },
    比例: { change: type('select', '全給第二戶') },
    固定數量: { fill: [press(/^固定$/), type(perAccount, '1')], change: type(perAccount, '3') },
    '模式（固定換成比例）': { fill: [press(/^固定$/), type(perAccount, '3')], change: press(/^比例$/) },
    期貨倉別: { on: futures, change: press(/^平倉$/) },
};

it.each(Object.keys(edits))('分倉下單：第一下之後改了%s，確認還沒解除時按第二下，不送出並解除確認', async what => {
    const { on = first, fill, change } = edits[what]!;
    saveAllocPreset({ name: '全給第二戶', ratios: { 'BR-2222222': 100 } });
    opened = on;
    await armed('分倉', fill);
    const before = document.body.innerHTML;
    change();
    await until(() => document.body.innerHTML !== before);
    expect(submit().textContent).toMatch(/^確認分倉/); // 真的落在空窗裡
    submit().click();
    await settle();
    expect([...m.stock.mock.calls, ...m.futures.mock.calls].map(([, order]) => order)).toEqual([]);
    expect(page()).toContain(ORDER_INPUT_CHANGED_MESSAGE);
    expect(submit().textContent).not.toMatch(/^確認/);
});

it.each([
    ['點了別的價格', [], () => setPickedPrice('2330', 90), { action: 'Buy', price: 90 }],
    ['勾了現沖賣', [press(/^賣出 Sell$/)], press(/^現股當沖先賣$/), { action: 'Sell', price: 100, daytrade_short: true }],
] as const)('分倉下單：第一下之後%s，不論隔多久按下去都不送出，重新按兩下才照新的送', async (_what, fill, change, order) => {
    for (const turns of [1, 2, 3, 4, 5, 30]) {
        await armed('分倉', [...fill]);
        change();
        for (let i = 0; i < turns; i += 1) await turn();
        submit().click();
        await settle();
        expect(sent(), `隔 ${turns} 個 macrotask`).toEqual([]);
        await remount();
    }
    await armed('分倉', [...fill]);
    change();
    await settle();
    expect(submit().textContent).not.toMatch(/^確認/);
    submit().click();
    await settle();
    expect(sent()).toEqual([]);
    submit().click();
    await settle();
    expect(m.stock).toHaveBeenCalledTimes(1);
    expect(m.stock.mock.lastCall![1]).toMatchObject(order);
});

it('分倉下單：換單位沒有空窗，畫面換成新單位時確認已經解除', async () => {
    await armed('分倉');
    const before = document.body.innerHTML;
    press(/^盤中零股$/)();
    await until(() => document.body.innerHTML !== before);
    expect(submit().textContent).toBe('分倉買進（1 戶）');
});

it('分倉下單：內容都沒變時照送，確認期間現價更新也不解除確認', async () => {
    await armed('分倉');
    close[2330] = '101';
    show({ ...first });
    await settle();
    expect(submit().textContent).toMatch(/^確認分倉買進.* 1張／1 戶$/);
    submit().click();
    await settle();
    expect(sent()).toEqual(['2330 1 張 @ 101，帳戶 1111111']);
});

const toggleBracket = press(/^(停損停利保護|✓ 成交後自動掛保護)$/);
const stopAt = (value: string) => type('input[placeholder="停損價"]', value);
const takeAt = (value: string) => type('input[placeholder="停利價"]', value);
const protections = () => m.bracket.mock.calls.map(([spec]) => ({ stop: spec.stopPrice, take: spec.takePrice }));

const bracketEdits: Record<string, { fill?: (() => void)[]; change: () => void; then?: (() => void)[]; sends: object[] }> = {
    打開括號單: { change: toggleBracket, then: [stopAt('95')], sends: [{ stop: 95, take: null }] },
    關掉括號單: { fill: [toggleBracket, stopAt('95')], change: toggleBracket, sends: [] },
    改停損價: { fill: [toggleBracket, stopAt('95')], change: stopAt('90'), sends: [{ stop: 90, take: null }] },
    清空停損價: { fill: [toggleBracket, stopAt('95'), takeAt('110')], change: stopAt(''), sends: [{ stop: null, take: 110 }] },
    改停利價: { fill: [toggleBracket, takeAt('110')], change: takeAt('130'), sends: [{ stop: null, take: 130 }] },
};

it.each(Object.keys(bracketEdits))('一般下單：第一下之後%s，不論隔多久按下去都不送出，重新按兩下才照新的送', async what => {
    const { fill, change, then = [], sends } = bracketEdits[what]!;
    for (const turns of [0, 1, 2, 3, 4, 5, 30]) {
        await armed('一般', fill);
        change();
        for (let i = 0; i < turns; i += 1) await turn();
        submit().click();
        await settle();
        expect([sent(), protections()], `隔 ${turns} 個 macrotask`).toEqual([[], []]);
        await remount();
    }
    await armed('一般', fill);
    change();
    await settle();
    expect(submit().textContent).toBe('買進下單');
    for (const step of then) { step(); await settle(); }
    submit().click();
    await settle();
    expect(sent()).toEqual([]);
    submit().click();
    await settle();
    expect(sent()).toEqual(['2330 1 張 @ 100，帳戶 1111111']);
    expect(protections()).toEqual(sends);
});

it('一般下單：括號單沒變時照送一次，確認期間現價更新也不解除確認', async () => {
    await armed('一般', [toggleBracket, stopAt('95'), takeAt('110')]);
    close[2330] = '101';
    show({ ...first });
    await settle();
    expect(submit().textContent).toMatch(/^確認買進.* 1張 @ 101\.00$/);
    submit().click();
    await settle();
    expect(sent()).toEqual(['2330 1 張 @ 101，帳戶 1111111']);
    expect(protections()).toEqual([{ stop: 95, take: 110 }]);
});

it.each(['一般', '括號單'])('%s下單：第一下之後改數量不解除確認，按鈕寫出新數量並照新數量送', async ticket => {
    await armed('一般', ticket === '括號單' ? [toggleBracket, stopAt('95')] : []);
    type('input[aria-label^="數量"]', '3')();
    await settle();
    expect(submit().textContent).toMatch(/^確認買進.* 3張 @ 100\.00$/);
    submit().click();
    await settle();
    expect(sent()).toEqual(['2330 3 張 @ 100，帳戶 1111111']);
    expect(m.bracket.mock.calls.map(([spec]) => spec.quantity)).toEqual(ticket === '括號單' ? [3] : []);
});
