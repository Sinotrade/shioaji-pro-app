// @vitest-environment happy-dom
// 組合單的兩腳來源（手動輸入、連動 T 字、組合商品列表、策略快建）互相切換時：
// 策略按鈕、型別、確認文字和送出內容要一致，較早的查詢不能蓋掉較晚的輸入。
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { ServerInfo } from '../lib/shioaji';

vi.mock('../ui', () => import('../ui/test-double'));
const m = vi.hoisted(() => ({
    place: vi.fn(), build: vi.fn(), notify: vi.fn(), accounts: vi.fn(), options: vi.fn(),
    lookup: vi.fn(), snapshot: vi.fn(), quotes: {} as Record<string, unknown>,
    onCommit: undefined as undefined | (() => void),
    combo: null as unknown, option: null as unknown, listeners: new Set<() => void>(),
}));
// 真的模組會記住上一次點的，跨測試殘留；這裡每個測試重來
const pickStore = vi.hoisted(() => async (key: 'combo' | 'option') => {
    const { useSyncExternalStore } = await import('react');
    return (onPick?: (pick: unknown) => void) => useSyncExternalStore(l => {
        let seen = m[key];
        // 和真的模組一樣，點選的當下先通知，再更新畫面
        const listener = () => { if (m[key] !== seen) { seen = m[key]; onPick?.(seen); } l(); };
        m.listeners.add(listener);
        return () => m.listeners.delete(listener);
    }, () => m[key]);
});
vi.mock('../lib/combo-pick', async () => ({ useComboPick: await pickStore('combo') }));
vi.mock('../lib/option-pick', async () => ({ useOptionLegPick: await pickStore('option') }));
vi.mock('../lib/shioaji', () => ({
    fetchAccounts: m.accounts, fetchInfo: vi.fn().mockRejectedValue(new Error('down')), placeComboOrder: m.place, buildComboContract: m.build, cancelComboOrder: vi.fn(),
    comboLegReq: (c: ContractInfo) => ({ code: c.code }), fetchComboSnapshot: m.snapshot, fetchComboTrades: vi.fn(), isUsContract: () => false,
    fetchOptionRoots: async () => [{ root: 'TXO', name: '臺指選擇權' }, { root: 'TX4', name: '週選擇權' }], fetchOptions: m.options,
}));
vi.mock('../lib/stream', () => ({ getStreamStatus: () => 'live' }));
vi.mock('../lib/trade', () => ({ notify: m.notify, assertTradingLive: () => undefined, cancelAllOrders: vi.fn() }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: m.lookup, primeContract: vi.fn() }));
vi.mock('../lib/quote-ownership', () => ({ retainContractQuotes: () => () => undefined }));
vi.mock('../hooks/use-query', () => ({ useQuery: () => ({ data: [], loading: false, error: null, refresh: vi.fn() }) }));
vi.mock('../hooks/use-stream', () => ({ useQuote: (code: string | null) => (code ? m.quotes[code] : undefined), useTradingLive: () => true }));
vi.mock('../hooks/use-display-book', () => ({ useDisplayBook: () => ({ quote: undefined, snapshot: undefined, book: undefined }) }));
vi.mock('./depth-ladder', () => ({ DepthLadder: () => null }));
// 組合單每次畫面更新完、effect 還沒跑的那一刻呼叫 onCommit
vi.mock('./refresh-button', async () => {
    const { useLayoutEffect } = await import('react');
    return { RefreshButton: () => { useLayoutEffect(() => { m.onCommit?.(); }); return null; } };
});

import { refreshAccounts, selectAccount } from '../lib/account-store';
import { getApiBase } from '../lib/runtime';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from '../lib/server-info-store';
import { fetchInfo } from '../lib/shioaji';
import { ComboTicket } from './combo-ticket';
import * as styles from './order-ticket.css';

const contract = (code: string, more: object) => ({ code, name: code, exchange: 'TAIFEX', reference: 0, limit_up: 0, limit_down: 0, ...more }) as unknown as ContractInfo;
const option = (root: string, strike: number, right: 'C' | 'P', month: '202610' | '202611') => {
    const letter = { '202610C': 'J', '202610P': 'V', '202611C': 'K', '202611P': 'W' }[`${month}${right}`];
    return contract(`${root}${strike}${letter}6`, { security_type: 'OPT', strike_price: strike, option_right: right, delivery_month: month, delivery_date: `${month.slice(0, 4)}/${month.slice(4)}/21` });
};
const future = (code: string, month: string) => contract(code, { security_type: 'FUT', delivery_month: month, delivery_date: `${month.slice(0, 4)}/${month.slice(4)}/21` });
const chain = (root: string) => (['202610', '202611'] as const).flatMap(month => [17000, 17100, 17200].flatMap(k => (['C', 'P'] as const).map(r => option(root, k, r, month))));
const contracts: Record<string, ContractInfo> = Object.fromEntries(
    [...chain('TXO'), ...chain('TX4'), future('TXFJ6', '202610'), future('TXFK6', '202611'), future('TXFL6', '202612'), future('TX1J6', '202610')].map(c => [c.code, c]));
const bidask = (bid: number, ask: number) => ({ bidask: { bid_price: [bid], ask_price: [ask], bid_volume: [5], ask_volume: [5] } });
// 預設履約價（中位數）的跨式／轉逆兩腳
const [C, P] = ['TXO17100J6', 'TXO17100V6'];
const account = { account_type: 'F', broker_id: 'BR', account_id: '1111111', signed: true, person_id: '', username: '' } as unknown as Account;

let seq = 0;
const picked = (key: 'combo' | 'option', value: object) => { m[key] = { ...value, seq: ++seq }; m.listeners.forEach(l => l()); };
const pickCombo = (combo: object) => picked('combo', { combo });
const pickOptionLeg = (code: string) => picked('option', { code });

let root: Root | undefined;
/** 還沒回覆的查詢：以代碼指定，回覆或失敗由測試決定 */
const slow = new Map<string, { answer: () => void; fail: () => void }>();
const slowly = (code: string) => {
    let answer!: () => void, fail!: () => void;
    const reply = new Promise<void>((resolve, reject) => { answer = resolve; fail = () => reject(new Error('404')); });
    reply.catch(() => undefined);
    slow.set(code, { answer, fail });
    const lookup = m.lookup.getMockImplementation()!;
    m.lookup.mockImplementation(async (c: string) => { if (c === code) await reply; return lookup(c); });
};
const answer = (code: string) => act(async () => slow.get(code)!.answer());

const buttons = () => [...document.querySelectorAll('button')];
const button = (label: RegExp) => buttons().find(b => label.test(b.textContent ?? ''))!;
const click = (label: RegExp) => act(async () => button(label).click());
const leg = (i: number) => document.querySelectorAll<HTMLInputElement>('input[placeholder^="代碼"]')[i]!;
const legs = () => [leg(0).value, leg(1).value];
const field = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const price = () => field('input[inputmode="decimal"]:not([placeholder])');
const typeIn = (input: Element, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
});
const enter = (i: number) => act(async () => { leg(i).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
const blur = (i: number) => act(async () => { leg(i).dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
const setLeg = async (i: number, code: string) => { await typeIn(leg(i), code); await blur(i); };
/** 等過策略快建的 300ms */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
const strike = () => document.querySelector<HTMLSelectElement>('select[aria-label="履約價"]')!;
const setStrike = (value: number) => act(async () => { strike().value = String(value); strike().dispatchEvent(new Event('change', { bubbles: true })); });

// 「跨式」在策略與型別兩列都有，分開看
const row = (label: string) => [...[...document.querySelectorAll('span')].find(s => s.textContent === label)?.parentElement?.querySelectorAll('button') ?? []];
const lit = (label: string) => row(label).filter(b => b.className === styles.seg.on).map(b => b.textContent).join();
const strategy = () => lit('策略');
const typeButton = (i: 0 | 1) => row('型別')[i]!;
const pickedType = () => ({ 跨式: 'Straddle', '轉換／逆轉': 'ConversionReversal' })[lit('型別')] ?? '';
const exec = () => buttons().find(b => /組合下單$|^確認|^先/.test(b.textContent ?? ''))!;
const watching = () => !!button(/^\s*監控中/);
const stops = () => m.notify.mock.calls.map(([n]) => n).filter(n => n.title.includes('到價監控停止')).map(n => n.body as string);
const sent = () => m.place.mock.calls.map(([combo]) => [combo.combo_type, ...combo.legs.map((l: { code: string }) => l.code)]);

const mount = async () => {
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root!.render(<ComboTicket />));
};
const quote = (quotes: Record<string, unknown>) => act(async () => { Object.assign(m.quotes, quotes); root!.render(<ComboTicket />); });
/** 只有賣方掛單，算不出合成報價 */
const ASK_ONLY = { bidask: { bid_price: [0], ask_price: [102], bid_volume: [0], ask_volume: [5] } };
const open = async (label: RegExp) => {
    await mount();
    await click(/策略快建/);
    await settle();
    await click(label);
    await settle();
};
const send = async () => {
    await act(async () => exec().click());
    const confirm = exec().textContent;
    await act(async () => exec().click());
    return confirm;
};
const watch = async (target: string) => {
    await typeIn(field('input[placeholder="目標淨價"]'), target);
    await click(/^啟動監控$/);
    expect(watching()).toBe(true);
};
const FUTURES = { code: 'TXFJ6/TXFK6', combo_type: 'TimeSpread', legs: [{ code: 'TXFJ6' }, { code: 'TXFK6' }] };

let rootSeq = 0;
/** 換到沒載入過的商品（合約清單會留在模組裡，每個測試用不同的代碼） */
const chooseFreshRoot = () => act(async () => {
    const select = document.querySelector('select')!;
    const value = `NEW${rootSeq}`;
    select.append(Object.assign(document.createElement('option'), { value }));
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
});
beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.clearAllMocks();
    slow.clear();
    m.combo = m.option = null;
    m.onCommit = undefined;
    localStorage.clear();
    m.quotes = Object.fromEntries(Object.keys(contracts).map(c => [c, bidask(/[VW]6$/.test(c) ? 60 : 100, /[VW]6$/.test(c) ? 62 : 102)]));
    m.lookup.mockImplementation(async (code: string) => { if (!contracts[code]) throw new Error('404'); return contracts[code]; });
    m.options.mockImplementation(async (r: string) => chain(r));
    m.snapshot.mockImplementation(async () => null);
    m.build.mockImplementation(async (l: { code: string }[]) => ({ code: l.map(x => x.code).join('/'), combo_type: 'TimeSpread', legs: l }));
    m.place.mockResolvedValue({ order: { id: 'c', seqno: '1' }, status: { status: 'Submitted' } });
    m.accounts.mockResolvedValue([account]);
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
    await refreshAccounts();
    selectAccount(account);
    rootSeq++;
});
afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('策略快建：按鈕、型別、確認文字、送出內容一致', () => {
    it.each([
        ['跨式', '轉逆', 'ConversionReversal', `賣${C}／買${P}`],
        ['轉逆', '跨式', 'Straddle', `買${C}／買${P}`],
    ])('%s改按%s', async (from, to, type, dirs) => {
        await open(new RegExp(`^${from}$`));
        await click(new RegExp(`^${to}$`));
        await settle();
        expect([strategy(), pickedType(), legs()]).toEqual([to, type, [C, P]]);
        expect(await send()).toContain(dirs);
        expect(sent()).toEqual([[type, C, P]]);
    });

    it('按完策略馬上下單，不會送出前一個策略', async () => {
        await open(/^跨式$/);
        await click(/^轉逆$/);
        expect(strategy()).toBe('轉逆');
        expect(pickedType()).not.toBe('Straddle');
        await send();
        expect(sent()).not.toContainEqual(['Straddle', C, P]);
    });

    it('換成兩腳不同的策略後馬上下單，不會送出前一組', async () => {
        await open(/^跨式$/);
        await click(/^價差$/);
        await send();
        expect(m.place).not.toHaveBeenCalled();
        await settle();
        expect([strategy(), legs()]).toEqual(['價差', ['TXO17200J6', C]]);
    });

    it('按第一下後換成兩腳不同的策略，要重新確認', async () => {
        await open(/^跨式$/);
        await act(async () => exec().click());
        await click(/^價差$/);
        await settle();
        expect([exec().textContent, legs()]).toEqual(['買進組合下單', ['TXO17200J6', C]]);
        await act(async () => exec().click());
        expect(m.place).not.toHaveBeenCalled();
    });

    it.each(['策略按鈕', '型別按鈕'])('按第一下後用%s改成轉逆，要重新確認', async how => {
        await open(/^跨式$/);
        await act(async () => exec().click());
        expect(exec().textContent).toMatch(/^確認/);
        await act(async () => (how === '策略按鈕' ? button(/^轉逆$/) : typeButton(1)).click());
        expect(exec().textContent).toBe('買進組合下單');
        await act(async () => exec().click());
        expect(m.place).not.toHaveBeenCalled();
        expect(exec().textContent).toContain(`賣${C}／買${P}`);
    });

    it('連續切換只留最後一個', async () => {
        await open(/^跨式$/);
        for (const label of [/^轉逆$/, /^價差$/, /^跨式$/, /^轉逆$/]) await click(label);
        await settle();
        expect([strategy(), pickedType(), legs()]).toEqual(['轉逆', 'ConversionReversal', [C, P]]);
    });

    it('手動改型別：策略按鈕跟著改，履約價不動；再換履約價仍是手動選的型別', async () => {
        await open(/^跨式$/);
        await setStrike(17200);
        await settle();
        await act(async () => typeButton(1).click());
        await settle();
        expect([strategy(), pickedType(), strike().value, legs()]).toEqual(['轉逆', 'ConversionReversal', '17200', ['TXO17200J6', 'TXO17200V6']]);
        await setStrike(17000);
        await settle();
        expect([strategy(), pickedType(), legs()]).toEqual(['轉逆', 'ConversionReversal', ['TXO17000J6', 'TXO17000V6']]);
        await click(/^跨式$/);
        await settle();
        expect([strategy(), pickedType()]).toEqual(['跨式', 'Straddle']);
    });

    it('重複按同一個策略：履約價、手動淨價、確認狀態都不變', async () => {
        await open(/^跨式$/);
        await setStrike(17200);
        await settle();
        await typeIn(price(), '123');
        await act(async () => exec().click());
        await click(/^跨式$/);
        await settle();
        expect([strike().value, price().value, legs()]).toEqual(['17200', '123', ['TXO17200J6', 'TXO17200V6']]);
        expect(exec().textContent).toMatch(/^確認/);
    });

    describe.each(['策略按鈕', '型別按鈕'])('用%s從跨式改成轉逆', how => {
        const change = (to: 0 | 1) => act(async () => (how === '策略按鈕' ? button([/^跨式$/, /^轉逆$/][to]!) : typeButton(to)).click());

        it.each(['自動帶入', '手動輸入'])('%s的淨價換成新型別的', async source => {
            await open(/^跨式$/);
            expect(price().value).toBe('162.0');
            if (source === '手動輸入') await typeIn(price(), '170');
            await change(1);
            expect(price().value).toBe('-40.0');
        });

        it.each(['自動帶入', '手動輸入'])('單邊報價時%s的淨價清成空白，不能送出；報價齊了才帶入', async source => {
            await open(/^跨式$/);
            if (source === '手動輸入') await typeIn(price(), '170');
            await quote({ [C]: ASK_ONLY });
            expect(price().value).toBe(source === '手動輸入' ? '170' : '162.0');
            await change(1);
            expect([pickedType(), price().value]).toEqual(['ConversionReversal', '']);
            await send();
            expect(m.place).not.toHaveBeenCalled();
            await quote({ [C]: bidask(100, 102) });
            expect(price().value).toBe('-40.0');
        });

        it.each(['自動帶入', '手動輸入'])('單邊報價時重按同一個，%s的淨價不變', async source => {
            await open(/^跨式$/);
            if (source === '手動輸入') await typeIn(price(), '170');
            await quote({ [C]: ASK_ONLY });
            await change(0);
            expect([pickedType(), price().value]).toEqual(['Straddle', source === '手動輸入' ? '170' : '162.0']);
        });
    });

    describe('自動帶入的淨價只對算出它的兩腳與型別有效', () => {
        /** 連動 T 字換掉第一個沒鎖的腳：直接換成新的合約，中間沒有空白 */
        const swapLeg = async (from: [string, string], to: string) => {
            await mount();
            for (const [i, code] of from.entries()) await setLeg(i, code);
            await click(/連動 T 字/);
            await act(async () => pickOptionLeg(to));
        };

        it.each<[string, [string, string], string, 0 | 1, string, string, string]>([
            ['勒式換成同履約後選轉換／逆轉', ['TXO17200J6', P], C, 1, 'ConversionReversal', '82.0', '-40.0'],
            ['價差換成同履約後選跨式', ['TXO17000V6', P], C, 0, 'Straddle', '30.0', '162.0'],
        ])('%s：沒有新的合成報價就留白，不能送出', async (_name, from, to, pick, type, before, after) => {
            m.quotes = { ...m.quotes, TXO17200J6: bidask(20, 22), TXO17000V6: bidask(30, 32) }; // 每個合約報價不同，換腳才看得出來
            await mount();
            for (const [i, code] of from.entries()) await setLeg(i, code);
            expect(price().value).toBe(before);
            await click(/連動 T 字/);
            await act(async () => pickOptionLeg(to));
            expect([legs(), pickedType(), price().value]).toEqual([[C, P], '', '']);
            await quote({ [C]: ASK_ONLY });
            await act(async () => typeButton(pick).click());
            expect([pickedType(), price().value]).toEqual([type, '']);
            await send();
            expect(m.place).not.toHaveBeenCalled();
            await quote({ [C]: bidask(100, 102) });
            expect(price().value).toBe(after);
        });

        it('只換腳、型別不變（選擇權價差），新的一腳是單邊報價：留白，不能送出', async () => {
            m.quotes = { ...m.quotes, TXO17200J6: bidask(20, 22), TXO17000J6: ASK_ONLY };
            await swapLeg(['TXO17200J6', C], 'TXO17000J6');
            expect(price().value).toBe('');
            await send();
            expect(m.place).not.toHaveBeenCalled();
        });

        it('只換腳、型別不變（期貨跨月），新的組合沒有報價：不留前一個組合的淨價', async () => {
            m.quotes = { 'TXFJ6/TXFK6': bidask(29, 31) };
            await mount();
            await setLeg(0, 'TXFJ6');
            await setLeg(1, 'TXFK6');
            expect(price().value).toBe('30');
            await click(/連動 T 字/);
            await act(async () => pickOptionLeg('TXFL6')); // 換掉第一腳
            expect([legs(), exec().textContent, price().value]).toEqual([['TXFK6', 'TXFL6'], '買進組合下單', '']);
            await send();
            expect(m.place).not.toHaveBeenCalled();
            await quote({ 'TXFK6/TXFL6': bidask(9, 11) });
            expect(price().value).toBe('10');
        });

        it('只換腳、型別不變（期貨跨月），新的組合沒有快照：不留前一個組合的快照價', async () => {
            m.quotes = {};
            m.snapshot.mockImplementation(async (combo: { code: string }) => combo.code === 'TXFJ6/TXFK6' ? { buy_price: 29, sell_price: 31, buy_volume: 5, sell_volume: 5, total_volume: 0, datetime: '' } : null);
            await mount();
            await setLeg(0, 'TXFJ6');
            await setLeg(1, 'TXFK6');
            expect(price().value).toBe('30');
            await click(/連動 T 字/);
            await act(async () => buttons().find(b => b.title === '鎖定此腳')!.click()); // 換第二腳
            let build!: () => void;
            const reply = m.build.getMockImplementation()!;
            m.build.mockImplementationOnce(async (l: unknown) => { await new Promise<void>(resolve => { build = resolve; }); return reply(l); });
            await act(async () => pickOptionLeg('TXFL6'));
            expect(price().value).toBe(''); // 伺服器還在驗證新的組合
            await act(async () => build());
            expect([legs(), price().value]).toEqual([['TXFJ6', 'TXFL6'], '']);
        });

        it('兩種型別算出的買賣價剛好相同：換型別後照樣帶入', async () => {
            m.quotes = { ...m.quotes, [C]: bidask(0, 0) };
            await open(/^跨式$/);
            expect(price().value).toBe('61.0');
            await act(async () => typeButton(1).click());
            expect([pickedType(), price().value]).toEqual(['ConversionReversal', '61.0']);
        });

        it('只換腳、型別不變，新的兩腳報價和前一組剛好相同：照樣帶入', async () => {
            await swapLeg([C, 'TXO17000J6'], 'TXO17200J6');
            expect([legs(), price().value]).toEqual([['TXO17200J6', 'TXO17000J6'], '0.0']);
        });

        it('換走又換回，都是單邊報價：不拿之前帶入的淨價', async () => {
            await open(/^跨式$/);
            await quote({ [C]: ASK_ONLY });
            await act(async () => typeButton(1).click());
            await act(async () => typeButton(0).click());
            expect([pickedType(), price().value]).toEqual(['Straddle', '']);
        });

        it('兩腳與型別都沒變，報價變成單邊：保留原本帶入的淨價', async () => {
            await open(/^跨式$/);
            await quote({ [C]: ASK_ONLY });
            expect(price().value).toBe('162.0');
        });

        it('手動打的淨價在換腳後清掉，新的兩腳沒有報價就留白', async () => {
            m.quotes = { ...m.quotes, TXO17000J6: ASK_ONLY };
            await mount();
            await setLeg(0, 'TXO17200J6');
            await setLeg(1, C);
            await typeIn(price(), '5');
            await click(/連動 T 字/);
            await act(async () => pickOptionLeg('TXO17000J6'));
            expect(price().value).toBe('');
        });

        it('換腳不影響監控的目標淨價', async () => {
            await open(/^跨式$/);
            await watch('10');
            await act(async () => typeButton(1).click());
            await setLeg(0, 'TXO17200J6');
            expect(field('input[placeholder="目標淨價"]').value).toBe('10');
        });
    });

    it('還沒選型別時打的淨價，第一次選型別保留', async () => {
        await mount();
        await setLeg(0, C);
        await setLeg(1, P);
        await typeIn(price(), '170');
        await act(async () => typeButton(0).click());
        expect([pickedType(), price().value]).toEqual(['Straddle', '170']);
    });

    it('選過的型別只對那一組腳有效：換成別組、再換回來都要重選', async () => {
        await mount();
        await setLeg(0, C);
        await setLeg(1, P);
        await act(async () => typeButton(0).click());
        const other = ['TXO17200J6', 'TXO17200V6'];
        const seen: string[] = [];
        m.onCommit = () => { if (legs().join() === other.join()) seen.push(`${exec().textContent}${pickedType()}`); };
        // 合約都查過時，兩腳一次換完，中間沒有空白
        await act(async () => pickCombo({ legs: other.map(code => ({ code })) }));
        expect([legs(), pickedType(), exec().textContent]).toEqual([other, '', '先選擇組合型別']);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.filter(x => /組合下單|Straddle/.test(x))).toEqual([]);
        await setLeg(0, C);
        await setLeg(1, P);
        expect([legs(), pickedType(), exec().textContent]).toEqual([[C, P], '', '先選擇組合型別']);
    });

    it.each<[string, () => Promise<void>, string[]]>([
        ['手動輸入', () => setLeg(1, 'TXO17200J6'), ['TXO17200J6', C]],
        ['連動 T 字', async () => { await click(/連動 T 字/); await act(async () => pickOptionLeg('TXO17200V6')); }, ['TXO17200V6', P]],
        ['組合商品列表', () => act(async () => pickCombo(FUTURES)), ['TXFJ6', 'TXFK6']],
    ])('%s換掉兩腳後，策略不再亮；再按一次同一個策略就重新帶入', async (_how, change, expected) => {
        await open(/^轉逆$/);
        await change();
        expect([strategy(), [...legs()].sort()]).toEqual(['', [...expected].sort()]);
        await click(/^轉逆$/);
        await settle();
        expect([strategy(), pickedType(), legs()]).toEqual(['轉逆', 'ConversionReversal', [C, P]]);
    });

    it('換商品、新的合約還沒載入時，不留著舊商品的兩腳', async () => {
        await open(/^跨式$/);
        m.options.mockImplementation(() => new Promise(() => undefined));
        const select = document.querySelector('select')!;
        await act(async () => { select.value = `TX4`; select.dispatchEvent(new Event('change', { bubbles: true })); });
        await settle();
        expect(legs()).toEqual(['', '']);
        await send();
        expect(m.place).not.toHaveBeenCalled();
    });

    it('兩腳手動換掉後換商品：舊商品的策略兩腳不會又出現', async () => {
        await open(/^跨式$/);
        await setLeg(1, 'TXO17200J6');
        const seen: string[] = [];
        m.onCommit = () => seen.push(legs().join());
        m.options.mockImplementation(async () => chain('TX4'));
        await chooseFreshRoot();
        await settle();
        expect(seen).not.toContain([C, P].join());
        expect(legs()).toEqual(['TX417100J6', 'TX417100V6']);
    });

    it('按完策略馬上收起快建，兩腳照樣帶入', async () => {
        await open(/^跨式$/);
        await click(/^價差$/);
        await click(/策略快建/);
        await settle();
        expect(legs()).toEqual(['TXO17200J6', C]);
        expect(exec().textContent).toBe('買進組合下單');
    });

    describe('到價監控', () => {
        it.each(['策略按鈕', '型別按鈕'])('監控中用%s改型別：停止並通知一次', async how => {
            await open(/^跨式$/);
            await watch('10');
            await act(async () => (how === '策略按鈕' ? button(/^轉逆$/) : typeButton(1)).click());
            await settle();
            expect(watching()).toBe(false);
            expect(stops()).toEqual([expect.stringContaining('組合型別')]);
            expect(m.place).not.toHaveBeenCalled();
        });

        it('監控中換策略而兩腳不同：停止並通知一次', async () => {
            await open(/^跨式$/);
            await watch('10');
            await click(/^價差$/);
            await settle();
            expect(watching()).toBe(false);
            expect(stops()).toEqual([expect.stringContaining('兩腳合約')]);
        });

        it('監控中重複按同一個策略：繼續監控', async () => {
            await open(/^跨式$/);
            await watch('10');
            await click(/^跨式$/);
            await settle();
            expect(watching()).toBe(true);
            expect(stops()).toEqual([]);
        });
    });
});

describe('較早的查詢不蓋掉較晚的輸入', () => {
    const [OLD, NEW] = ['TXO17000J6', 'TXO17200J6'];

    describe.each([0, 1])('第 %i 腳', i => {
        beforeEach(async () => {
            slowly(OLD);
            await mount();
            await typeIn(leg(i), OLD);
            await enter(i);
        });

        it('查詢中改打新代碼：留下新代碼，離開欄位後查新的', async () => {
            await typeIn(leg(i), NEW);
            await answer(OLD);
            expect(leg(i).value).toBe(NEW);
            await blur(i);
            expect(leg(i).value).toBe(NEW);
            expect(document.body.textContent).toContain(NEW);
            expect(document.body.textContent).not.toContain(OLD);
        });

        it('查詢中清空：保持清空', async () => {
            await typeIn(leg(i), '');
            await answer(OLD);
            expect(leg(i).value).toBe('');
        });

        it('舊查詢失敗：不把新代碼標成錯誤', async () => {
            await typeIn(leg(i), NEW);
            await act(async () => slow.get(OLD)!.fail());
            expect([leg(i).value, leg(i).style.borderColor]).toEqual([NEW, '']);
        });

        it('組合商品列表帶入後舊查詢才回來', async () => {
            await act(async () => pickCombo(FUTURES));
            await answer(OLD);
            expect(legs()).toEqual(['TXFJ6', 'TXFK6']);
        });

        it('策略快建帶入後舊查詢才回來', async () => {
            await click(/策略快建/);
            await settle();
            await click(/^跨式$/);
            await answer(OLD); // 還在等 300ms
            await settle();
            expect(legs()).toEqual([C, P]);
        });

        it('連動 T 字帶入同一腳後舊查詢才回來', async () => {
            await click(/連動 T 字/);
            if (i === 1) await act(async () => buttons().find(b => b.title === '鎖定此腳')!.click());
            await act(async () => pickOptionLeg(NEW));
            await answer(OLD);
            expect(leg(i).value).toBe(NEW);
        });
    });

    it('T 字帶入還在查時手動輸入：留下手動輸入的', async () => {
        slowly(OLD);
        await mount();
        await click(/連動 T 字/);
        await act(async () => pickOptionLeg(OLD));
        await typeIn(leg(0), NEW);
        await answer(OLD);
        expect(leg(0).value).toBe(NEW);
    });

    it('T 字帶入還在查時，沒改內容的欄位失去焦點：照樣換成 T 字選的', async () => {
        slowly(NEW);
        await mount();
        await setLeg(0, C);
        await setLeg(1, 'TXO17000J6');
        await click(/連動 T 字/);
        await act(async () => pickOptionLeg(NEW));
        await blur(0);
        await answer(NEW);
        expect(legs()).toContain(NEW);
    });

    it('T 字帶入還在查時兩腳自動換序：換掉的仍是原本那一腳', async () => {
        await mount();
        let reject!: (e: Error) => void;
        m.build.mockImplementationOnce(() => new Promise((_, r) => { reject = r; }));
        // 同一天到期，順序只有伺服器知道
        await act(async () => pickCombo({ legs: [{ code: 'TXFJ6' }, { code: 'TX1J6' }] }));
        await click(/連動 T 字/);
        slowly('TXFL6');
        await act(async () => pickOptionLeg('TXFL6')); // 換第一腳 TXFJ6
        await act(async () => reject(new Error('legs reversed')));
        expect(legs()).toEqual(['TX1J6', 'TXFJ6']);
        await answer('TXFL6');
        expect(legs()).toEqual(['TX1J6', 'TXFL6']);
    });

    it.each<[string, () => Promise<void>, string[]]>([
        ['手動輸入', () => setLeg(0, C), [C, '']],
        ['連動 T 字', async () => { await click(/連動 T 字/); await act(async () => pickOptionLeg(C)); }, [C, '']],
        ['組合商品列表', () => act(async () => pickCombo(FUTURES)), ['TXFJ6', 'TXFK6']],
    ])('策略快建的合約清單還在載入時已用%s帶入：載入後不蓋掉', async (_how, change, expected) => {
        let load!: () => void;
        await mount();
        await click(/策略快建/);
        await settle();
        m.options.mockImplementation(async (r: string) => { await new Promise<void>(resolve => { load = resolve; }); return chain(r); });
        await chooseFreshRoot();
        await change();
        await act(async () => load());
        await settle();
        expect(legs()).toEqual(expected);
    });

    describe('查詢一直沒有回覆', () => {
        /** 這個代碼的每一次查詢，回覆或失敗由測試決定 */
        const calls: { answer: () => void; fail: () => void }[] = [];
        const hang = (code: string) => {
            calls.length = 0;
            m.lookup.mockImplementation((c: string) => c !== code ? Promise.resolve(contracts[c]) : new Promise((resolve, reject) => {
                calls.push({ answer: () => resolve(contracts[c]), fail: () => reject(new Error('timeout')) });
            }));
        };
        const reply = (i: number, how: 'answer' | 'fail') => act(async () => calls[i]![how]());

        const retries: Record<string, () => Promise<void>> = {
            再按同一個策略: async () => { await click(/^價差$/); await settle(); },
            離開欄位: () => blur(0),
        };
        const stuck = async (retry: string) => {
            await open(/^跨式$/);
            hang(NEW);
            await click(/^價差$/);
            await settle();
            expect(calls).toHaveLength(1);
            await retries[retry]!();
            expect(calls).toHaveLength(2);
        };

        it.each(Object.keys(retries))('%s會重查，查到就能下單；較早那次晚回也不影響', async retry => {
            await stuck(retry);
            await reply(1, 'answer');
            expect([legs(), exec().textContent]).toEqual([[NEW, C], '買進組合下單']);
            await reply(0, 'fail');
            expect([legs(), exec().textContent, leg(0).style.borderColor]).toEqual([[NEW, C], '買進組合下單', '']);
        });

        it.each(Object.keys(retries))('%s重查後較早那次先失敗：等重查的結果，不標成錯誤', async retry => {
            await stuck(retry);
            await reply(0, 'fail');
            expect(leg(0).style.borderColor).toBe('');
            await reply(1, 'answer');
            expect(exec().textContent).toBe('買進組合下單');
        });

        it.each(Object.keys(retries))('%s重查後較早那次先查到：直接採用', async retry => {
            await stuck(retry);
            await reply(0, 'answer');
            expect([legs(), exec().textContent]).toEqual([[NEW, C], '買進組合下單']);
        });

        it.each(Object.keys(retries))('%s重查後又改打別的代碼：兩次結果都不蓋掉', async retry => {
            await stuck(retry);
            await typeIn(leg(0), OLD);
            await reply(0, 'answer');
            await reply(1, 'answer');
            expect(leg(0).value).toBe(OLD);
        });

        it('查到之後又改打別的代碼：較早那次晚回也不蓋掉', async () => {
            await stuck('離開欄位');
            await reply(1, 'answer');
            await typeIn(leg(0), OLD);
            await reply(0, 'answer');
            expect(leg(0).value).toBe(OLD);
        });

        it('T 字帶入一直沒回，離開那一腳的欄位：重查 T 字選的，不是欄位裡的舊代碼', async () => {
            await mount();
            await setLeg(0, C);
            await setLeg(1, OLD);
            await click(/連動 T 字/);
            hang(NEW);
            await act(async () => pickOptionLeg(NEW));
            const at = legs().indexOf(C) === 0 ? 0 : 1; // 第一個沒鎖的腳
            await blur(at);
            expect(calls).toHaveLength(2);
            await reply(1, 'answer');
            expect(legs()).toContain(NEW);
        });
    });
});

describe('送出的內容就是最後要求、畫面顯示、按過第一下的那一組', () => {
    const [CALL_HIGH, CALL_LOW] = ['TXO17200J6', 'TXO17000J6'];
    const lockFirst = () => act(async () => buttons().find(b => b.title === '鎖定此腳')!.click());
    const pick = (code: string) => act(async () => pickOptionLeg(code));
    const arm = async () => { await act(async () => exec().click()); expect(exec().textContent).toMatch(/^確認/); };
    const press = () => act(async () => exec().click());
    const notices = () => m.notify.mock.calls.map(([n]) => n.body as string);
    /** 價差 17100C／17000C，已開連動 */
    const spread = async () => { await mount(); await setLeg(0, C); await setLeg(1, CALL_LOW); await click(/連動 T 字/); };
    /** 快建價差 17200C／17100C（淨價 80），T 字點 17200P 換第二腳、還沒查到 */
    const pendingPut = async () => {
        await open(/^價差$/);
        await quote({ TXO17200J6: bidask(20, 22), TXFR1: { tick: { close: 17200 } } });
        await click(/連動 T 字/);
        await lockFirst();
    };
    /** 到價後停在送出前，go 才做最後檢查；回傳通過檢查的筆數 */
    const holdDispatch = () => {
        const out = { go: undefined as undefined | (() => void), passed: 0 };
        m.place.mockImplementation(async (_combo, _order, _account, { beforeDispatch }) => {
            await new Promise<void>(resolve => { out.go = resolve; });
            beforeDispatch();
            out.passed += 1;
            return { order: { id: 'c', seqno: '1' }, status: { status: 'Submitted' } };
        });
        return out;
    };

    it('T 字點了別的代碼、還沒查到：兩下都按了也不送舊的兩腳', async () => {
        await spread();
        slowly(CALL_HIGH);
        await pick(CALL_HIGH);
        await send();
        expect(sent()).toEqual([]);
        expect(notices()).toEqual([expect.stringContaining('還在查詢')]);
        await answer(CALL_HIGH);
        await send();
        expect(sent()).toEqual([[null, CALL_HIGH, CALL_LOW]]);
    });

    it('T 字點的代碼查詢失敗：欄位留下那個代碼並標成錯誤，離開欄位不會把舊合約查回來', async () => {
        await spread();
        slowly(CALL_HIGH);
        await pick(CALL_HIGH);
        await act(async () => slow.get(CALL_HIGH)!.fail());
        expect([leg(0).value, leg(0).style.borderColor !== '', exec().disabled]).toEqual([CALL_HIGH, true, true]);
        await blur(0);
        await send();
        expect(legs()).toEqual([CALL_HIGH, CALL_LOW]);
        expect(sent()).toEqual([]);
    });

    describe('T 字換腳還在查時，快建改按「轉逆」，兩者合起來剛好是轉逆的兩腳', () => {
        it('舊價差當下就不能送；查到後是轉逆，要重新按兩下', async () => {
            await pendingPut();
            expect(price().value).toBe('80.0');
            slowly('TXO17200V6');
            await pick('TXO17200V6');
            await click(/^轉逆$/);
            await settle();
            expect([legs(), exec().disabled, price().value, strategy()]).toEqual([[CALL_HIGH, 'TXO17200V6'], true, '', '轉逆']);
            await send();
            expect(sent()).toEqual([]);
            await answer('TXO17200V6');
            expect([exec().textContent, pickedType(), price().value]).toEqual(['買進組合下單', 'ConversionReversal', '40.0']);
            await press();
            expect(sent()).toEqual([]);
            await press();
            expect(sent()).toEqual([['ConversionReversal', CALL_HIGH, 'TXO17200V6']]);
        });

        it('監控中：停止並通知一次，舊價差到價也不送', async () => {
            await pendingPut();
            await watch('70');
            slowly('TXO17200V6');
            await pick('TXO17200V6');
            await click(/^轉逆$/);
            await settle();
            await quote({ TXO17200J6: bidask(35, 37) });
            expect([sent(), watching(), stops()]).toEqual([[], false, [expect.stringContaining('兩腳合約')]]);
        });
    });

    it('T 字換腳還在查時按第一下，查到後要重新按第一下', async () => {
        await spread();
        slowly(CALL_HIGH);
        await pick(CALL_HIGH);
        await arm();
        await answer(CALL_HIGH);
        expect(exec().textContent).toBe('買進組合下單');
        await press();
        expect(sent()).toEqual([]);
    });

    it.each<[string, () => Promise<unknown>]>([
        ['換一腳', () => setLeg(0, CALL_LOW)],
        ['口數', () => typeIn(field('input[inputmode="numeric"]'), '5')],
        ['換一腳再改口數', async () => { await setLeg(0, CALL_LOW); await typeIn(field('input[inputmode="numeric"]'), '5'); }],
        ['淨價', () => typeIn(price(), '77')],
        ['方向', () => click(/^賣出組合$/)],
        ['條件', () => click(/^FOK$/)],
        ['組合商品列表', () => act(async () => pickCombo(FUTURES))],
    ])('按第一下後改了%s：要重新按第一下', async (_what, change) => {
        await mount();
        await setLeg(0, CALL_HIGH);
        await setLeg(1, C);
        await arm();
        await change();
        expect(exec().textContent).toMatch(/組合下單$/);
        await press();
        expect(sent()).toEqual([]);
        expect(exec().textContent).toMatch(/^確認/);
        await press();
        expect(sent()).toHaveLength(1);
    });

    it('畫面已是新的兩腳、淨價還是舊的那一刻按第二下：不送出', async () => {
        m.quotes = { ...m.quotes, TXO17200J6: bidask(20, 22) };
        await spread();
        expect(price().value).toBe('0.0');
        slowly(CALL_HIGH);
        await pick(CALL_HIGH);
        await arm();
        let inGap = '';
        m.onCommit = () => {
            if (!exec().textContent!.includes(CALL_HIGH)) return;
            m.onCommit = undefined;
            inGap = `${exec().textContent!.slice(0, 2)} ${price().value}`;
            exec().click();
        };
        await answer(CALL_HIGH);
        expect(inGap).toBe('確認 0.0');
        expect(sent()).toEqual([]);
        expect(notices()).toEqual([expect.stringContaining('已變更，這筆沒有送出')]);
        expect([legs(), price().value, exec().textContent]).toEqual([[CALL_HIGH, CALL_LOW], '80.0', '買進組合下單']);
    });

    it('畫面已是新的期貨兩腳、組合還是舊的那一刻啟動監控：不啟動，也不送舊組合', async () => {
        m.quotes = { 'TXFJ6/TXFK6': bidask(29, 31), 'TXFK6/TXFL6': bidask(9, 11) };
        await mount();
        await setLeg(0, 'TXFJ6');
        await setLeg(1, 'TXFK6');
        await click(/連動 T 字/);
        await typeIn(field('input[placeholder="目標淨價"]'), '100');
        let started = false;
        m.onCommit = () => {
            if (!legs().includes('TXFL6') || button(/^啟動監控$/).disabled) return;
            m.onCommit = undefined;
            started = true;
            button(/^啟動監控$/).click();
        };
        await pick('TXFL6');
        expect(started).toBe(true);
        expect([sent(), watching()]).toEqual([[], false]);
    });

    it.each<[string, () => unknown]>([
        ['T 字點了別的代碼', () => pickOptionLeg(CALL_HIGH)],
        ['組合商品列表點了別的組合', () => pickCombo(FUTURES)],
        ['改口數', () => { const q = field('input[inputmode="numeric"]'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(q), 'value')!.set!.call(q, '5'); q.dispatchEvent(new Event('input', { bubbles: true })); }],
    ])('按完第二下、送出前%s，畫面還沒更新：這筆不送出', async (_what, change) => {
        const held = holdDispatch();
        await spread();
        await send();
        expect(held.go).toBeDefined();
        slowly(CALL_HIGH);
        await act(async () => {
            change();
            held.go!();
            for (let i = 0; i < 5; i += 1) await Promise.resolve();
        });
        expect(held.passed).toBe(0);
        expect(notices()).toEqual([expect.stringContaining('已變更，這筆沒有送出')]);
    });

    const now = (input: HTMLInputElement, value: string) => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    it.each<[string, () => unknown]>([
        ['快建改按別的策略', () => button(/^價差$/).click()],
        ['改打一腳的代碼', () => now(leg(0), CALL_LOW)],
        ['改口數', () => now(field('input[inputmode="numeric"]'), '5')],
        ['按型別按鈕', () => typeButton(1).click()],
        ['T 字點了別的代碼', () => pickOptionLeg(CALL_HIGH)],
        ['組合商品列表點了別的組合', () => pickCombo(FUTURES)],
    ])('%s的同一刻做送出前檢查（不等任何畫面更新）：手動與監控都不送', async (_what, change) => {
        const checks: (() => void)[] = [];
        m.place.mockImplementation((_combo, _order, _account, { beforeDispatch }) => { checks.push(beforeDispatch); return new Promise(() => undefined); });
        await open(/^跨式$/);
        await click(/連動 T 字/);
        await send();
        await watch('1000'); // 已經到價，馬上觸發
        expect(checks).toHaveLength(2);
        const failed: boolean[] = [];
        await act(async () => {
            change();
            for (const check of checks) { try { check(); failed.push(false); } catch { failed.push(true); } }
        });
        expect(failed).toEqual([true, true]);
    });

    it('T 字換腳還在查時按第一下，再重按同一個策略撤回：要重新按第一下', async () => {
        await open(/^價差$/);
        await click(/連動 T 字/);
        slowly(CALL_LOW);
        await pick(CALL_LOW);
        await arm();
        await click(/^價差$/);
        expect(exec().textContent).toBe('買進組合下單');
    });

    it('快建重按同一個策略後，正常的兩下送得出去', async () => {
        await open(/^跨式$/);
        await click(/^跨式$/);
        await send();
        expect(sent()).toEqual([['Straddle', C, P]]);
    });

    it('重按同一個策略撤回還在查的 T 字換腳：兩腳與手動淨價都不變，晚到的查詢也不蓋掉', async () => {
        await open(/^價差$/);
        await typeIn(price(), '88');
        await watch('-10');
        await click(/連動 T 字/);
        slowly(CALL_LOW);
        await pick(CALL_LOW);
        // 點 T 字的當下就停止監控
        expect([watching(), stops()]).toEqual([false, [expect.stringContaining('兩腳合約')]]);
        await click(/^價差$/);
        await settle();
        await answer(CALL_LOW);
        await settle();
        expect([legs(), price().value, strategy(), stops().length]).toEqual([[CALL_HIGH, C], '88', '價差', 1]);
        await send();
        expect(m.place.mock.calls.map(([combo, order]) => [combo.legs.map((l: { code: string }) => l.code), order.price])).toEqual([[[CALL_HIGH, C], 88]]);
    });

    it('按第一下後自動淨價跟著報價更新：第二下照按鈕寫的淨價送出', async () => {
        await open(/^跨式$/);
        await arm();
        await quote({ [C]: bidask(110, 112) });
        expect(exec().textContent).toContain('1 @ 172.0');
        await press();
        expect(m.place.mock.calls.map(([, order]) => [order.quantity, order.price])).toEqual([[1, 172]]);
    });

    it('按第一下後點列表上同一個組合、或 T 字點同一個代碼：監控照常', async () => {
        await spread();
        await watch('-10');
        await pick(C);
        await act(async () => pickCombo({ legs: [{ code: C }, { code: CALL_LOW }] }));
        expect([watching(), stops()]).toEqual([true, []]);
        await quote({ [C]: bidask(115, 117) });
        expect(sent()).toEqual([[null, C, CALL_LOW]]);
    });

    describe('T 字換腳還在查，欄位沒改字', () => {
        /** 通過送出前檢查的兩腳 */
        const passed: string[][] = [];
        beforeEach(() => {
            passed.length = 0;
            m.place.mockImplementation(async (combo, _order, _account, { beforeDispatch }) => {
                beforeDispatch();
                passed.push(combo.legs.map((l: { code: string }) => l.code));
                return { order: { id: 'c', seqno: '1' }, status: { status: 'Submitted' } };
            });
        });
        const pending = async () => { await spread(); slowly(CALL_HIGH); await pick(CALL_HIGH); };

        describe.each<[string, (i: number) => Promise<void>]>([['按 Enter', enter], ['離開欄位', blur], ['按 Enter 再離開', async i => { await enter(i); await blur(i); }]])('%s', (_how, touch) => {
            it('先按過第一下：舊的兩腳不送；查到後是 T 字點的，重新按兩下才送', async () => {
                await pending();
                await press();
                await touch(0);
                await press();
                expect(passed).toEqual([]);
                await answer(CALL_HIGH);
                expect([legs(), exec().textContent, passed]).toEqual([[CALL_HIGH, CALL_LOW], '買進組合下單', []]);
                await send();
                expect(passed).toEqual([[CALL_HIGH, CALL_LOW]]);
            });

            it('不能用舊的兩腳重新啟動監控', async () => {
                await pending();
                await touch(0);
                await typeIn(field('input[placeholder="目標淨價"]'), '1000'); // 已經到價
                await click(/^啟動監控$/);
                expect([watching(), passed]).toEqual([false, []]);
            });

            it('查詢失敗：留下 T 字點的代碼並標成錯誤，再做一次也不會把舊的查回來', async () => {
                await pending();
                await touch(0);
                await act(async () => slow.get(CALL_HIGH)!.fail());
                await touch(0);
                expect([leg(0).value, leg(0).getAttribute('aria-invalid'), exec().disabled]).toEqual([CALL_HIGH, 'true', true]);
            });
        });

        it('真的改了字再按 Enter：用打的代碼，晚到的 T 字查詢不蓋掉', async () => {
            await pending();
            await typeIn(leg(0), 'TXO17200V6');
            await enter(0);
            await answer(CALL_HIGH);
            expect(legs()).toContain('TXO17200V6');
            expect(legs()).not.toContain(CALL_HIGH);
        });

        it('打開策略快建：預設的兩腳不蓋掉 T 字點的', async () => {
            await mount();
            await setLeg(0, CALL_HIGH);
            await setLeg(1, C); // 剛好是快建預設的價差
            await click(/連動 T 字/);
            slowly(CALL_LOW);
            await pick(CALL_LOW);
            await click(/策略快建/);
            await settle();
            await send();
            expect(passed).toEqual([]);
            await answer(CALL_LOW);
            expect([...legs()].sort()).toEqual([CALL_LOW, C].sort());
        });
    });

    it('查詢失敗後改字：錯誤標示當下清掉', async () => {
        await mount();
        await setLeg(0, 'NOPE');
        expect([leg(0).getAttribute('aria-invalid'), leg(0).style.borderColor !== '']).toEqual(['true', true]);
        await typeIn(leg(0), CALL_HIGH);
        expect([leg(0).getAttribute('aria-invalid'), leg(0).style.borderColor]).toEqual(['false', '']);
    });

    it('T 字點了現在的合約：快建照樣連動，手動改的型別在換履約價後保留', async () => {
        await open(/^跨式$/);
        await click(/連動 T 字/);
        await pick(C);
        expect(strategy()).toBe('跨式');
        await act(async () => typeButton(1).click());
        expect(strategy()).toBe('轉逆');
        await setStrike(17200);
        await settle();
        expect([strategy(), pickedType(), legs()]).toEqual(['轉逆', 'ConversionReversal', [CALL_HIGH, 'TXO17200V6']]);
    });

    it('重按同一個策略的同一刻監控正要送出：這一刻不送，不停止監控，接著照原本的內容送一次', async () => {
        const checks: (() => void)[] = [], rejects: ((e: unknown) => void)[] = [];
        m.place.mockImplementation((_combo, _order, _account, { beforeDispatch }) => { checks.push(beforeDispatch); return new Promise((_, reject) => { rejects.push(reject); }); });
        await open(/^跨式$/);
        await watch('1000');
        expect(checks).toHaveLength(1);
        let blocked = false;
        await act(async () => {
            button(/^跨式$/).click();
            try { checks[0]!(); } catch (e) { blocked = true; rejects[0]!(e); }
        });
        await settle();
        expect([blocked, watching(), stops()]).toEqual([true, true, []]);
        expect(checks).toHaveLength(2);
        expect(button(/監控中/).textContent).toContain('1/3');
        expect(() => checks[1]!()).not.toThrow();
    });

    describe('按第一下後帳戶或環境換了，畫面還沒更新就按第二下', () => {
        const other = { ...account, account_id: '2222222' } as Account;
        const mode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);
        beforeEach(async () => {
            m.accounts.mockResolvedValue([account, other]);
            // 帳戶依環境分開記；兩邊都選同一個，換環境時帳戶才不會跟著換
            for (const simulation of [false, true]) { mode(simulation); await refreshAccounts(); selectAccount(account); }
            m.notify.mockClear();
        });

        it.each<[string, () => void]>([['帳戶', () => selectAccount(other)], ['環境', () => mode(false)]])('%s：不送出，通知一次；重新按兩下才送', async (_what, change) => {
            await spread();
            await arm();
            await act(async () => { change(); exec().click(); });
            expect(sent()).toEqual([]);
            expect(m.notify.mock.calls.map(([n]) => [n.title, n.body])).toEqual([['組合單未送出', expect.stringContaining('已變更，這筆沒有送出')]]);
            expect(exec().textContent).toBe('買進組合下單');
            await send();
            expect(sent()).toHaveLength(1);
        });

        it('兩下都不知道環境，確認後和之前相同：照送', async () => {
            await spread();
            await act(async () => forgetServerInfo(getApiBase()));
            await arm();
            vi.mocked(fetchInfo).mockImplementationOnce(async () => { mode(true); return {} as ServerInfo; });
            await press();
            expect(sent()).toHaveLength(1);
        });
    });
});

describe('策略快建的預設計畫只填空的兩腳', () => {
    it.each(['T 字', '列表'])('清單載入中重選同一組，%s 應保留選取與監控', async source => {
        const isT = source === 'T 字'
        localStorage.setItem('sj-pro-combo-sb-root', `NEW${rootSeq}`)
        let release!: () => void
        m.options.mockImplementation(async (r: string) => {
            await new Promise<void>(resolve => { release = resolve })
            return chain(isT ? 'TXO' : 'TX4')
        })
        await mount()
        if (isT) {
            await setLeg(0, C)
            await setLeg(1, 'TXO17000J6')
            await click(/連動 T 字/)
        } else {
            await act(async () => pickCombo(FUTURES))
        }
        const before = legs()
        await click(/策略快建/)
        await act(async () => { if (isT) pickOptionLeg(C); else pickCombo(FUTURES) })
        await watch('-10')
        await act(async () => release())
        await settle()
        expect([legs(), watching(), stops()]).toEqual([before, true, []])
    })

    it('轉逆還在查，收合再打開不應讓預設價差取代它', async () => {
        await open(/^價差$/)
        slowly(P)
        await click(/^轉逆$/)
        await settle()
        expect(legs()).toEqual([C, P])
        await click(/策略快建/)
        await click(/策略快建/)
        await settle()
        await answer(P)
        await settle()
        expect([legs(), pickedType()]).toEqual([[C, P], 'ConversionReversal'])
    })

    it('T 字點選正在查的同碼，改型別後換履約價仍維持轉逆', async () => {
        await open(/^價差$/)
        await click(/連動 T 字/)
        slowly(C)
        await click(/^跨式$/)
        await settle()
        await act(async () => pickOptionLeg(C))
        await answer(C)
        await act(async () => typeButton(1).click())
        expect(pickedType()).toBe('ConversionReversal')
        await setStrike(17200)
        await settle()
        await send()
        expect(sent()).toEqual([['ConversionReversal', 'TXO17200J6', 'TXO17200V6']])
    })

    it('清單晚到：手動填了一腳、另一腳空白，預設計畫也不動', async () => {
        localStorage.setItem('sj-pro-combo-sb-root', `NEW${rootSeq}`);
        let release!: () => void;
        m.options.mockImplementation(async () => { await new Promise<void>(resolve => { release = resolve; }); return chain('TXO'); });
        await mount();
        await click(/策略快建/);
        await setLeg(0, 'TXFJ6');
        await act(async () => release());
        await settle();
        expect(legs()).toEqual(['TXFJ6', '']);
    });

    it('兩腳都查完後單純展開快建：不換掉兩腳與確認，按了策略才換', async () => {
        await mount();
        await setLeg(0, 'TXFJ6');
        await setLeg(1, 'TXFK6');
        await act(async () => exec().click());
        await click(/策略快建/);
        await settle();
        expect([legs(), strategy(), exec().textContent]).toEqual([['TXFJ6', 'TXFK6'], '', expect.stringMatching(/^確認/)]);
        await click(/^價差$/);
        await settle();
        expect([legs(), strategy()]).toEqual([['TXO17200J6', C], '價差']);
    });

    it('兩腳空白時展開快建：照樣帶入預設', async () => {
        await mount();
        await click(/策略快建/);
        await settle();
        expect([legs(), strategy()]).toEqual([['TXO17200J6', C], '價差']);
    });

    describe.each(['價差', '跨式', '勒式', '轉逆', '跨月'])('%s', name => {
        const months = ['202610', '202611', '202612'];
        // 每個月的履約價不同，換月份時履約價一定要跟著換
        const list = months.flatMap((month, n) => [17000, 17100, 17200, 18000].map(k => k + n * 100).flatMap(k => (['C', 'P'] as const).map(r =>
            contract(`M${month}${k}${r}`, { security_type: 'OPT', strike_price: k, option_right: r, delivery_month: month, delivery_date: `${month.slice(0, 4)}/${month.slice(4)}/21` }))));
        beforeEach(() => {
            m.options.mockImplementation(async () => list);
            m.lookup.mockImplementation(async (code: string) => list.find(c => c.code === code) ?? contracts[code]);
        });
        const shown = () => [document.querySelector<HTMLSelectElement>('select[aria-label="月份"]')!.value, strike().value];

        it('換商品後帶入的就是快建畫面上選的，換月份也是，一次到位', async () => {
            await open(new RegExp(`^${name}$`));
            await chooseFreshRoot();
            await settle();
            expect([strategy(), shown()]).toEqual([name, ['202610', '17200']]);
            expect(legs().every(c => c.startsWith('M'))).toBe(true);
            const month = document.querySelector<HTMLSelectElement>('select[aria-label="月份"]')!;
            await act(async () => { month.value = '202611'; month.dispatchEvent(new Event('change', { bubbles: true })); });
            await settle();
            expect([strategy(), shown()]).toEqual([name, ['202611', '17300']]);
            expect(legs()[0]).toMatch(/^M202611/);
        });
    });
});
