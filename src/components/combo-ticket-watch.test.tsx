// @vitest-environment happy-dom
// 組合單到價監控：只送按下「啟動監控」時的那一份內容，內容變更時停止監控。
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { ServerInfo } from '../lib/shioaji';

vi.mock('../ui', () => import('../ui/test-double'));
const m = vi.hoisted(() => ({
    accounts: vi.fn(), info: vi.fn(), place: vi.fn(), build: vi.fn(), notify: vi.fn(),
    quotes: {} as Record<string, unknown>, slow: {} as Record<string, Promise<void>>,
    onCommit: undefined as undefined | (() => void),
    strategy: undefined as undefined | ((plan: { codes: [string, string]; intended: null }, byUser: boolean, delayMs: number) => void),
}));
vi.mock('../lib/shioaji', () => ({
    fetchAccounts: m.accounts, fetchInfo: m.info, placeComboOrder: m.place, buildComboContract: m.build, cancelComboOrder: vi.fn(),
    comboLegReq: (c: ContractInfo) => ({ code: c.code }), fetchComboSnapshot: async () => null, fetchComboTrades: vi.fn(), isUsContract: () => false,
}));
vi.mock('../lib/stream', () => ({ getStreamStatus: () => 'live' }));
vi.mock('../lib/trade', () => ({ notify: m.notify, assertTradingLive: () => undefined, cancelAllOrders: vi.fn() }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async (code: string) => { await m.slow[code]; return contracts[code]; }, primeContract: vi.fn() }));
vi.mock('../lib/quote-ownership', () => ({ retainContractQuotes: () => () => undefined }));
vi.mock('../hooks/use-query', () => ({ useQuery: () => ({ data: [], loading: false, error: null, refresh: vi.fn() }) }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code ? m.quotes[code] : undefined), useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: undefined, snapshot: undefined, book: undefined }) }));
vi.mock('./depth-ladder', () => ({ DepthLadder: () => null }));
vi.mock('./combo-strategy', () => ({ OptionStrategyBuilder: ({ onBuild }: { onBuild: typeof m.strategy }) => { m.strategy = onBuild; return null; } }));
// 每次畫面更新完、effect 還沒跑的那一刻呼叫 onCommit
vi.mock('./refresh-button', async () => {
    const { useLayoutEffect } = await import('react');
    return { RefreshButton: () => { useLayoutEffect(() => m.onCommit?.()); return null; } };
});
import { ComboTicket } from './combo-ticket';
import { useHotkeys } from '../hooks/use-hotkeys';
import { refreshAccounts, selectAccount } from '../lib/account-store';
import { pickCombo } from '../lib/combo-pick';
import { pickOptionLeg } from '../lib/option-pick';
import { setPickedPrice } from '../lib/price-sync';
import { getApiBase } from '../lib/runtime';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';

const contract = (code: string, more: object) => ({ code, name: code, exchange: 'TAIFEX', reference: 0, limit_up: 0, limit_down: 0, ...more }) as unknown as ContractInfo;
const option = (strike: number, right: 'C' | 'P' = 'C') => contract(`TXO${strike}${right === 'C' ? 'J' : 'V'}6`, { security_type: 'OPT', strike_price: strike, option_right: right, delivery_month: '202610', delivery_date: '2026/10/21' });
const future = (code: string, month: string) => contract(code, { security_type: 'FUT', delivery_month: month, delivery_date: `${month.slice(0, 4)}/${month.slice(4)}/21` });
const contracts: Record<string, ContractInfo> = Object.fromEntries(
    [option(17000), option(17100), option(17200), option(17050), option(17000, 'P'), future('TXFJ6', '202610'), future('TXFK6', '202611'), future('TXFL6', '202612')].map(c => [c.code, c]));
const bidask = (bid: number, ask: number) => ({ bidask: { bid_price: [bid], ask_price: [ask], bid_volume: [5], ask_volume: [5] } });
const [accountA, accountB] = ['1111111', '2222222'].map(account_id => ({ account_type: 'F', broker_id: 'BR', account_id, signed: true, person_id: '', username: '' }) as unknown as Account) as [Account, Account];
const setMode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);

let root: Root | undefined;
let rerender!: () => void;
const noop = () => undefined;
function Host() {
    const [, set] = useState(0);
    rerender = () => set(n => n + 1);
    useHotkeys({ onOpenPalette: noop, onAfterCancelAll: noop });
    return <ComboTicket />;
}

const button = (label: RegExp) => [...document.querySelectorAll('button')].find(b => label.test(b.textContent ?? ''))!;
const watching = () => !!button(/^\s*監控(暫停)?中/);
const field = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const leg = (i: number) => document.querySelectorAll<HTMLInputElement>('input[placeholder^="代碼"]')[i]!;
const type = (input: Element, value: string) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
};
const setLeg = async (i: number, code: string) => {
    await act(async () => type(leg(i), code));
    await act(async () => { leg(i).dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
};
const click = async (label: RegExp) => { await act(async () => button(label).click()); };
const quote = async (quotes: Record<string, unknown>) => { await act(async () => { Object.assign(m.quotes, quotes); rerender(); }); };
const unmount = async () => { await act(async () => root?.unmount()); root = undefined; };

/** 實際通過送出前檢查、會送到伺服器的內容 */
const sent: string[] = [];
const stops = () => m.notify.mock.calls.map(([n]) => n).filter(n => n.title.includes('到價監控停止')).map(n => n.body as string);

const CALLS: [string, string] = ['TXO17100J6', 'TXO17000J6'];
const mount = async (legs: [string, string] = CALLS) => {
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => { root!.render(<Host />); });
    for (const [i, code] of legs.entries()) await setLeg(i, code);
};
const start = async (target: number) => {
    await act(async () => type(field('input[placeholder="目標淨價"]'), String(target)));
    await click(/^啟動監控$/);
    expect(watching()).toBe(true);
    expect(sent).toEqual([]);
};

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.clearAllMocks();
    localStorage.clear();
    sent.length = 0;
    m.onCommit = undefined;
    m.slow = {};
    // 17100/17000 合成 買 48／賣 52；17200/17000 合成 買 78／賣 82；17050/17000 合成 買 28／賣 32
    m.quotes = {
        TXO17100J6: bidask(50, 52), TXO17000J6: bidask(100, 102), TXO17200J6: bidask(20, 22), TXO17050J6: bidask(70, 72), TXO17000V6: bidask(60, 62),
        'TXFJ6/TXFK6': bidask(29, 31), 'TXFJ6/TXFL6': bidask(9, 11),
    };
    m.build.mockImplementation(async (legs: { code: string }[]) => ({ code: legs.map(l => l.code).join('/'), combo_type: 'TimeSpread', legs }));
    m.accounts.mockResolvedValue([accountA, accountB]);
    m.info.mockRejectedValue(new Error('down'));
    m.place.mockImplementation(async (combo, order, account, { beforeDispatch }) => {
        beforeDispatch();
        sent.push(`${order.action} ${combo.legs.map((l: { code: string }) => l.code).join('+')} ${order.quantity} @ ${order.price} ${order.order_type} ${account.account_id}`);
        return { order: { id: 'c', seqno: '1' }, status: { status: 'Submitted' } };
    });
    setMode(true);
    await refreshAccounts();
    selectAccount(accountA);
});
afterEach(async () => {
    await unmount();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const ORIGINAL = 'Buy TXO17100J6+TXO17000J6 1 @ 40 IOC 1111111';
/** 賣價到 40（原本的內容到價），買賣兩邊、換腳後的組合也都到價 */
const reach = () => quote({ TXO17100J6: bidask(62, 64), TXO17200J6: bidask(62, 64) });
const press = (key: string) => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); };

type Case = { apply: () => void | Promise<void>; reason: string };
const changes: Record<string, Case> = {
    '按 S 改方向': { apply: () => act(async () => press('s')), reason: '買賣方向' },
    '點賣出組合': { apply: () => click(/^賣出組合$/), reason: '買賣方向' },
    換掉一腳: { apply: () => setLeg(0, 'TXO17200J6'), reason: '兩腳合約' },
    '連動 T 字換腳': { apply: async () => { await click(/連動 T 字/); await act(async () => pickOptionLeg('TXO17200J6')); }, reason: '兩腳合約' },
    組合商品列表帶入: { apply: () => act(async () => pickCombo({ code: 'TXFJ6/TXFK6', combo_type: 'TimeSpread', legs: [{ code: 'TXFJ6' }, { code: 'TXFK6' }] } as never)), reason: '兩腳合約' },
    策略快建帶入: { apply: async () => { await click(/策略快建/); await act(async () => m.strategy!({ codes: ['TXO17200J6', 'TXO17000J6'], intended: null }, true, 0)); }, reason: '兩腳合約' },
    口數增加: { apply: () => act(async () => type(field('input[inputmode="numeric"]'), '3')), reason: '數量' },
    目標價: { apply: () => act(async () => type(field('input[placeholder="目標淨價"]'), '60')), reason: '目標淨價' },
    模擬換成正式: { apply: () => act(async () => setMode(false)), reason: '模式' },
    '連線中斷後換成正式': { apply: async () => { await act(async () => forgetServerInfo(getApiBase())); await act(async () => setMode(false)); }, reason: '模式' },
};

describe('監控中內容變更', () => {
    it.each(Object.keys(changes))('%s：停止監控並通知一次，到價也不送單', async what => {
        const { apply, reason } = changes[what]!;
        await mount();
        await start(40);
        await apply();
        expect(sent).toEqual([]);
        expect(watching()).toBe(false);
        expect(stops()).toEqual([expect.stringMatching(new RegExp(`${reason}.*已變更，沒有再送單`))]);
        await reach();
        expect(m.place).not.toHaveBeenCalled();
        expect(stops()).toHaveLength(1);
    });

    it('口數減少也停止', async () => {
        await mount();
        await act(async () => type(field('input[inputmode="numeric"]'), '3'));
        await start(40);
        await act(async () => type(field('input[inputmode="numeric"]'), '1'));
        await reach();
        expect(sent).toEqual([]);
        expect(stops()).toEqual([expect.stringContaining('數量')]);
    });

    it('正式換成模擬也停止', async () => {
        setMode(false);
        await mount();
        await start(40);
        await act(async () => setMode(true));
        await reach();
        expect(sent).toEqual([]);
        expect(watching()).toBe(false);
    });

    it('期貨組合換腳，新的組合已經到價也不送', async () => {
        await mount(['TXFJ6', 'TXFK6']);
        await start(20); // 賣價 31；換成 TXFL6 後賣價 11
        await setLeg(1, 'TXFL6');
        expect(sent).toEqual([]);
        expect(watching()).toBe(false);
        expect(stops()).toEqual([expect.stringContaining('兩腳合約')]);
    });

    it.each([['選擇權', CALLS, 40, 'TXO17050J6'], ['期貨', ['TXFJ6', 'TXFK6'], 20, 'TXFL6']] as const)('%s：連動 T 字換成已經到價的組合', async (_kind, legs, target, picked) => {
        await mount();
        await click(/連動 T 字/);
        for (const [i, code] of legs.entries()) await setLeg(i, code);
        await start(target);
        await quote({ TXFJ6: bidask(100, 101), TXFL6: bidask(105, 106), TXFK6: bidask(130, 131) });
        await act(async () => pickOptionLeg(picked));
        expect(m.place).not.toHaveBeenCalled();
        expect(watching()).toBe(false);
        expect(stops()).toEqual([expect.stringContaining('兩腳合約')]);
    });

    it('同履約價的組合換型別', async () => {
        await mount(['TXO17000J6', 'TXO17000V6']);
        const types = [...document.querySelectorAll('span')].find(s => s.textContent === '型別')!.parentElement!.querySelectorAll('button');
        await act(async () => types[0]!.click());
        await start(-900);
        await act(async () => types[1]!.click());
        await quote({ TXO17000J6: bidask(1, 2), TXO17000V6: bidask(2000, 2001) });
        await quote({ TXO17000J6: bidask(2000, 2001), TXO17000V6: bidask(1, 2) });
        expect(sent).toEqual([]);
        expect(watching()).toBe(false);
        expect(stops()).toEqual([expect.stringContaining('組合型別')]);
    });

    it.each([
        ['方向', () => press('s'), () => press('b')],
        ['環境', () => setMode(false), () => setMode(true)],
    ])('%s換走又換回也算變更', async (_what, away, back) => {
        await mount();
        await start(40);
        await act(async () => away());
        await act(async () => back());
        await reach();
        expect(sent).toEqual([]);
        expect(watching()).toBe(false);
    });

    it('模式未知時改了內容，模式確認後也不送', async () => {
        await mount();
        await start(40);
        await act(async () => forgetServerInfo(getApiBase()));
        await reach();
        await act(async () => press('s'));
        await act(async () => setMode(true));
        expect(sent).toEqual([]);
        expect(stops()).toEqual([expect.stringContaining('買賣方向')]);
    });

    it('面板關掉後到價不送，重開後監控是關的', async () => {
        await mount();
        await start(40);
        await unmount();
        Object.assign(m.quotes, { TXO17100J6: bidask(62, 64) });
        await mount();
        expect(watching()).toBe(false);
        expect(sent).toEqual([]);
    });

    it('停止後重新啟動，照新的內容送', async () => {
        await mount();
        await start(40);
        await click(/^賣出組合$/);
        await act(async () => type(field('input[inputmode="numeric"]'), '2'));
        await start(60);
        await quote({ TXO17100J6: bidask(30, 32) }); // 買價 68
        expect(sent).toEqual(['Sell TXO17100J6+TXO17000J6 2 @ 60 IOC 1111111']);
    });
});

describe('到價後、送出前的最後比對', () => {
    const late: Record<string, () => void> = {
        方向: () => press('s'),
        換腳: () => type(leg(0), 'TXO17200J6'),
        口數: () => type(field('input[inputmode="numeric"]'), '3'),
        目標價: () => type(field('input[placeholder="目標淨價"]'), '41'),
        環境: () => setMode(false),
        按停止: () => button(/監控中/).click(),
        關掉面板: () => { root!.unmount(); root = undefined; },
    };
    it.each(Object.keys(late))('%s：這筆不送出', async what => {
        let go!: () => void;
        const send = m.place.getMockImplementation()!;
        m.place.mockImplementation(async (...args) => { await new Promise<void>(resolve => { go = resolve; }); return send(...args); });
        await mount();
        await start(40);
        await reach();
        expect(m.place).toHaveBeenCalledTimes(1);
        await act(async () => late[what]!());
        await act(async () => go());
        expect(sent).toEqual([]);
        if (root) expect(watching()).toBe(false);
        // 停止原因只通知一次；使用者自己停的不通知
        expect(m.notify).toHaveBeenCalledTimes(['按停止', '關掉面板'].includes(what) ? 0 : 1);
        vi.setSystemTime(Date.now() + 6_000);
        if (root) await quote({ TXO17100J6: bidask(63, 65) });
        expect(m.place).toHaveBeenCalledTimes(1);
    });

});

describe('連動 T 字點了別的代碼，合約還沒查到', () => {
    const NEW = 'TXO17200J6';
    const CHANGED = '監控中兩腳合約已變更，沒有再送單；確認後請重新啟動';
    let found!: () => void, failed!: () => void;
    const slowly = (code: string) => { m.slow[code] = new Promise<void>((resolve, reject) => { found = resolve; failed = () => reject(new Error('404')); }); m.slow[code].catch(noop); };
    const pick = (code: string) => act(async () => pickOptionLeg(code));
    // 打開連動會帶入最近點過的代碼，所以兩腳在打開之後才填
    const linked = async () => { await mount(); await click(/連動 T 字/); for (const [i, code] of CALLS.entries()) await setLeg(i, code); };
    const again = async () => { vi.setSystemTime(Date.now() + 6_000); await quote({ TXO17100J6: bidask(65, 67) }); };

    const ends: Record<string, () => Promise<void>> = {
        一直沒回: async () => undefined,
        查詢失敗: () => act(async () => failed()),
        查到了: () => act(async () => found()),
    };
    it.each(Object.keys(ends))('%s：還沒觸發過的監控當下停止並通知一次，到價也不送', async how => {
        await linked();
        await start(40);
        slowly(NEW);
        await pick(NEW);
        expect([watching(), stops()]).toEqual([false, [CHANGED]]);
        await reach();
        await ends[how]!();
        await again();
        expect(m.place).not.toHaveBeenCalled();
        expect(stops()).toEqual([CHANGED]);
    });

    it.each(Object.keys(ends))('%s：觸發過一次的監控，冷卻後到價也不再送', async how => {
        await linked();
        await start(40);
        await reach();
        expect(sent).toEqual([ORIGINAL]);
        slowly(NEW);
        await pick(NEW);
        await again();
        await ends[how]!();
        await again();
        expect(sent).toEqual([ORIGINAL]);
        expect([watching(), stops()]).toEqual([false, [CHANGED]]);
    });

    it('到價後、送出前才點，畫面還沒更新：這筆不送出', async () => {
        let go!: () => void;
        const send = m.place.getMockImplementation()!;
        m.place.mockImplementation(async (...args) => { await new Promise<void>(resolve => { go = resolve; }); return send(...args); });
        await linked();
        await start(40);
        await reach();
        expect(m.place).toHaveBeenCalledTimes(1);
        slowly(NEW);
        let atPick = true;
        await act(async () => {
            pickOptionLeg(NEW);
            atPick = !!stops().length;
            go();
            for (let i = 0; i < 5; i += 1) await Promise.resolve();
        });
        expect(atPick).toBe(true);
        expect(sent).toEqual([]);
        expect(stops()).toEqual([CHANGED]);
    });

    it('查到之前不能啟動監控；查到後照新的兩腳啟動', async () => {
        await linked();
        slowly(NEW);
        await pick(NEW);
        await act(async () => type(field('input[placeholder="目標淨價"]'), '40'));
        await click(/^啟動監控$/);
        expect(watching()).toBe(false);
        expect(m.notify.mock.calls.map(([n]) => n)).toEqual([{ kind: 'err', title: '到價監控未啟動', body: '兩腳合約還在查詢；查到後請再啟動' }]);
        await act(async () => found());
        await start(40);
        await quote({ [NEW]: bidask(62, 64) });
        expect(sent).toEqual([ORIGINAL.replace('TXO17100J6', NEW)]);
    });

    const keeps: Record<string, () => Promise<void>> = {
        點同一個代碼: async () => { slowly('TXO17100J6'); await pick('TXO17100J6'); },
        '點同一個代碼，查到了': () => pick('TXO17100J6'),
        '點同一個代碼，重查失敗': async () => { slowly('TXO17100J6'); await pick('TXO17100J6'); await act(async () => failed()); },
        兩腳都鎖住: async () => {
            for (let i = 0; i < 2; i += 1) await act(async () => document.querySelector<HTMLButtonElement>('button[title="鎖定此腳"]')!.click());
            await pick(NEW);
        },
        沒有開連動: async () => { await click(/連動 T 字/); await pick(NEW); },
        只換帳戶: () => act(async () => selectAccount(accountB)),
    };
    it.each(Object.keys(keeps))('%s：繼續監控，到價照送', async what => {
        await linked();
        await start(40);
        await keeps[what]!();
        expect([watching(), stops()]).toEqual([true, []]);
        await reach();
        expect(sent).toEqual([ORIGINAL]);
    });
});

const CHECK = '請到「持倉」按「更新持倉」核對口數，無法確認時先不要重送；口數沒變或「在途組合單」查不到，都不代表沒送出';
// 組合單的通知都不叫人看「委託」分頁，也不說會自動更新委託
const ORDERS_TAB = /「委託」分頁|自動更新委託|查詢委託/;
afterEach(() => { for (const [n] of m.notify.mock.calls) expect(n.body).not.toMatch(ORDERS_TAB); });

describe('組合單自己的核對說明', () => {
    // api.ts 逾時的共用說明
    const timedOut = () => Object.assign(new Error('連線忙碌，委託送出結果未確認；請求可能已送達，請先查詢委託，勿直接重送'), { mutationOutcomeUnknown: true, requestTimedOut: true });
    const manual = async () => {
        await mount();
        await click(/組合下單$/);
        await click(/^確認/);
        expect(m.place).toHaveBeenCalledTimes(1);
    };

    it.each([['伺服器回覆不確定', () => Object.assign(new Error('委託結果不確定（HTTP 409）：x'), { mutationOutcomeUnknown: true }), '委託結果不確定（HTTP 409）：x'],
        ['逾時', timedOut, '連線逾時，沒有收到回覆']])('手動送單：%s', async (_name, error, detail) => {
        m.place.mockRejectedValue(error());
        await manual();
        expect(m.notify.mock.calls.map(([n]) => [n.title, n.body])).toEqual([['組合單結果不確定', `委託可能已經成立。${CHECK}。（${detail}）`]]);
    });

    it('手動送單被拒絕：照原本顯示原因', async () => {
        m.place.mockRejectedValue(new Error('400 價格超過漲跌停'));
        await manual();
        expect(m.notify.mock.calls.map(([n]) => [n.title, n.body])).toEqual([['組合單失敗', '400 價格超過漲跌停']]);
    });

    it('監控中逾時：停止監控，不自動重送', async () => {
        m.place.mockRejectedValue(timedOut());
        await mount();
        await start(40);
        await reach();
        expect(watching()).toBe(false);
        expect(m.place).toHaveBeenCalledTimes(1);
        expect(m.notify.mock.calls.map(([n]) => [n.title, n.body])).toEqual([
            ['組合單到價下單結果不確定', `到價監控已停止，委託可能已經成立。${CHECK}。（連線逾時，沒有收到回覆）`]]);
    });

    it('到價送出成功', async () => {
        await mount();
        await start(40);
        await reach();
        const [n] = m.notify.mock.calls.at(-1)!;
        expect(n.title).toBe('🎯 到價觸發第 1 次');
        expect(n.body.endsWith(`。${CHECK}`)).toBe(true);
    });
});

describe('前一筆已送出、還沒回覆', () => {
    let answer!: (error?: Error) => void;
    /** 到價，請求已送出，伺服器還沒回覆 */
    const inFlight = async () => {
        const send = m.place.getMockImplementation()!;
        m.place.mockImplementationOnce(async (...args) => {
            const trade = await send(...args);
            await new Promise<void>((resolve, reject) => { answer = e => (e ? reject(e) : resolve()); });
            return trade;
        });
        await mount();
        await start(40);
        await reach();
        expect(sent).toEqual([ORIGINAL]);
    };
    const cases: Record<string, [() => void | Promise<void>, string]> = {
        改口數: [() => act(async () => type(field('input[inputmode="numeric"]'), '3')), `監控中數量已變更，已停止監控；前一筆可能已送出。${CHECK}`],
        改方向: [() => act(async () => press('s')), `監控中買賣方向已變更，已停止監控；前一筆可能已送出。${CHECK}`],
        換腳: [() => setLeg(0, 'TXO17200J6'), `監控中兩腳合約已變更，已停止監控；前一筆可能已送出。${CHECK}`],
        換環境: [() => act(async () => setMode(false)), `伺服器或模擬／正式模式已變更，已停止監控；前一筆可能已在原本的環境送出。${CHECK.replace('請', '請在原本的環境')}`],
        按停止: [() => click(/監控中/), `已停止監控；前一筆可能已送出。${CHECK}`],
    };
    it.each(Object.keys(cases))('%s：停止通知說明前一筆可能已送出', async what => {
        const [apply, body] = cases[what]!;
        await inFlight();
        await apply();
        expect(watching()).toBe(false);
        expect(stops()).toEqual([body]);
        await act(async () => answer());
        expect(stops()).toHaveLength(1);
    });

    it('回覆之後才改內容，用原本的文字', async () => {
        await inFlight();
        await act(async () => answer());
        await act(async () => press('s'));
        expect(stops()).toEqual(['監控中買賣方向已變更，沒有再送單；確認後請重新啟動']);
    });

    it('重新啟動後前一筆結果不明：停止新的監控，通知寫出監控已停止', async () => {
        await inFlight();
        await act(async () => type(field('input[inputmode="numeric"]'), '3'));
        await click(/^啟動監控$/);
        expect(watching()).toBe(true);
        m.notify.mockClear();
        await act(async () => answer(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true })));
        expect(watching()).toBe(false);
        expect(m.notify.mock.calls.map(([n]) => [n.title, n.body])).toEqual([
            ['組合單到價下單結果不確定', `到價監控已停止，委託可能已經成立。${CHECK}。（timeout）`]]);
        vi.setSystemTime(Date.now() + 6_000);
        await quote({ TXO17100J6: bidask(63, 65) });
        expect(sent).toEqual([ORIGINAL]);
    });

    it('監控已經停了才得知結果不明，不寫監控停止', async () => {
        await inFlight();
        await click(/監控中/);
        await act(async () => answer(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true })));
        expect(m.notify.mock.calls.at(-1)![0].title).toBe('組合單到價下單結果不確定');
        expect(m.notify.mock.calls.at(-1)![0].body).toBe(`委託可能已經成立。${CHECK}。（timeout）`);
    });
});

describe('畫面已更新、effect 還沒跑的空檔', () => {
    it('內容已變更：這筆不送出', async () => {
        let dispatch!: () => void;
        const send = m.place.getMockImplementation()!;
        m.place.mockImplementationOnce((...args) => new Promise((resolve, reject) => { dispatch = () => { send(...args).then(resolve, reject); }; }));
        await mount();
        await start(40);
        await reach();
        expect(m.place).toHaveBeenCalledTimes(1);
        let inGap = false;
        m.onCommit = () => {
            m.onCommit = undefined;
            inGap = field('input[inputmode="numeric"]').value === '3';
            dispatch();
        };
        await act(async () => type(field('input[inputmode="numeric"]'), '3'));
        expect(inGap).toBe(true);
        expect(sent).toEqual([]);
        expect(stops()).toEqual(['監控中數量已變更，沒有再送單；確認後請重新啟動']);
    });

    it('自動停止後馬上重新啟動：新的監控照常運作', async () => {
        await mount();
        await start(60 - 100); // 不會到價
        let restarted = false;
        m.onCommit = () => {
            if (restarted || watching()) return;
            restarted = true;
            button(/^啟動監控$/).click();
        };
        await act(async () => press('s'));
        m.onCommit = undefined;
        expect(restarted).toBe(true);
        expect(watching()).toBe(true);
        expect(sent).toEqual(['Sell TXO17100J6+TXO17000J6 1 @ -40 IOC 1111111']);
        await act(async () => press('b'));
        expect(watching()).toBe(false);
        expect(stops()).toHaveLength(2);
    });
});

describe('目標淨價', () => {
    it.each([' ', '\u3000', 'abc', '-', '1,2'])('「%s」不能啟動監控', async value => {
        await mount();
        await act(async () => press('s')); // 買價 48：當成 0 就會到價
        await act(async () => type(field('input[placeholder="目標淨價"]'), value));
        await click(/^啟動監控$/);
        expect(watching()).toBe(false);
        expect(m.place).not.toHaveBeenCalled();
        expect(m.notify.mock.calls.map(([n]) => n)).toEqual([{ kind: 'err', title: '到價監控未啟動', body: '請輸入有效的目標淨價（可為 0 或負值）' }]);
    });

    it.each(['0', '-5'])('%s 是合法的淨價', async value => {
        await mount();
        await start(Number(value));
        await quote({ TXO17100J6: bidask(120, 122) }); // 賣價 -18
        expect(sent).toEqual([ORIGINAL.replace('@ 40', `@ ${value}`)]);
    });
});

describe('帳戶固定用啟動時的（#139）', () => {
    it('換帳戶後到價，仍用啟動時的帳戶送一次，面板照樣顯示那個帳戶', async () => {
        await mount();
        await start(40);
        const shown = () => document.querySelector('[title="監控啟動時固定的下單帳戶"]')!.textContent;
        const before = shown();
        await act(async () => selectAccount(accountB));
        expect(watching()).toBe(true);
        expect(shown()).toBe(before);
        await reach();
        expect(sent).toEqual([ORIGINAL]);
        expect(stops()).toEqual([]);
    });

    it('到價後、送出前才換帳戶，也用啟動時的帳戶送', async () => {
        const send = m.place.getMockImplementation()!;
        m.place.mockImplementation(async (...args) => { selectAccount(accountB); return send(...args); });
        await mount();
        await start(40);
        await reach();
        expect(sent).toEqual([ORIGINAL]);
    });

    it('啟動時的帳戶不可用：到價不送並停止，也不改用別的帳戶', async () => {
        await mount();
        await start(40);
        m.accounts.mockResolvedValue([accountB]);
        await act(async () => { await refreshAccounts(); selectAccount(accountB); });
        await reach();
        expect(m.place).not.toHaveBeenCalled();
        expect(watching()).toBe(false);
        expect(stops()).toEqual(['監控啟動時的帳戶已不可用，未送單']);
    });
});

describe('重新啟動監控，嘗試次數從 0 算起', () => {
    const count = () => button(/監控中/).textContent!.trim();
    const restarts: Record<string, { stop: () => void | Promise<void>; quotes: Record<string, unknown>; result: string }> = {
        按停止: { stop: () => click(/監控中/), quotes: { TXO17100J6: bidask(63, 65) }, result: ORIGINAL },
        換掉一腳: { stop: () => setLeg(0, 'TXO17200J6'), quotes: { TXO17200J6: bidask(63, 65) }, result: ORIGINAL.replace('TXO17100J6', 'TXO17200J6') },
    };
    it.each(Object.keys(restarts))('%s後重新啟動', async what => {
        const { stop, quotes, result } = restarts[what]!;
        await mount();
        await start(40);
        for (let i = 0; i < 2; i += 1) {
            await quote({ TXO17100J6: bidask(62 + i, 64 + i) });
            vi.setSystemTime(Date.now() + 6_000);
        }
        expect(count()).toBe('監控中 2/3');
        await stop();
        expect(watching()).toBe(false);
        sent.length = 0;
        await quote({ TXO17100J6: bidask(50, 52) });
        await start(40);
        expect(count()).toBe('監控中 0/3');
        // 重新算滿 3 次才停
        for (let i = 0; i < 3; i += 1) {
            await quote(quotes);
            expect(count()).toBe(`監控中 ${i + 1}/3`);
            vi.setSystemTime(Date.now() + 6_000);
            await quote({ TXO17100J6: bidask(50, 52), TXO17200J6: bidask(20, 22) });
        }
        await quote(quotes);
        expect(sent).toEqual([result, result, result]);
        expect(stops().at(-1)).toBe(`已達 3 次嘗試上限。${CHECK}`);
    });
});

describe('內容沒有變更', () => {
    it('到價照常送一次', async () => {
        await mount();
        await start(40);
        await reach();
        expect(sent).toEqual([ORIGINAL]);
        expect(watching()).toBe(true);
        expect(stops()).toEqual([]);
    });

    it('改手動下單才用的淨價與條件、點了腳的欄位但沒有改、同一個方向，不停止監控', async () => {
        await mount(['TXFJ6', 'TXFK6']);
        await start(20);
        await click(/^ROD$/);
        await act(async () => type([...document.querySelectorAll('input[inputmode="decimal"]')][0]!, '25'));
        await act(async () => setPickedPrice('TXFJ6/TXFK6', 26));
        await setLeg(0, 'TXFJ6');
        await act(async () => press('b'));
        expect(watching()).toBe(true);
        await quote({ 'TXFJ6/TXFK6': bidask(18, 20) });
        expect(sent).toEqual(['Buy TXFJ6+TXFK6 1 @ 20 IOC 1111111']);
    });

    it('連線中斷後以同一個環境連回來，繼續監控並送原本的內容', async () => {
        await mount();
        await start(40);
        await act(async () => forgetServerInfo(getApiBase()));
        await reach();
        expect(sent).toEqual([]);
        await act(async () => setMode(true));
        expect(sent).toEqual([ORIGINAL]);
        expect(stops()).toEqual([]);
    });

    it('快速連續報價不重複送：送出中、冷卻中都不送', async () => {
        let done!: () => void;
        const send = m.place.getMockImplementation()!;
        m.place.mockImplementation(async (...args) => { const t = await send(...args); await new Promise<void>(resolve => { done = resolve; }); return t; });
        await mount();
        await start(40);
        for (let i = 0; i < 10; i += 1) await quote({ TXO17100J6: bidask(62 + i, 64 + i) });
        vi.setSystemTime(Date.now() + 6_000); // 過了冷卻時間，但還在送
        await quote({ TXO17100J6: bidask(80, 82) });
        expect(sent).toEqual([ORIGINAL]);
        await act(async () => done());
        vi.setSystemTime(Date.now() - 3_000); // 送完，冷卻時間還沒到
        for (let i = 0; i < 10; i += 1) await quote({ TXO17100J6: bidask(62 + i, 64 + i) });
        expect(sent).toEqual([ORIGINAL]);
    });

    it('結果不明時停止，之後到價不再送', async () => {
        m.place.mockRejectedValue(Object.assign(new Error('timeout'), { mutationOutcomeUnknown: true }));
        await mount();
        await start(40);
        await reach();
        expect(m.notify.mock.calls.map(([n]) => n.title)).toEqual(['組合單到價下單結果不確定']);
        expect(watching()).toBe(false);
        vi.setSystemTime(Date.now() + 6_000);
        await quote({ TXO17100J6: bidask(63, 65) });
        expect(m.place).toHaveBeenCalledTimes(1);
    });
});
