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
    lookup: vi.fn(), quotes: {} as Record<string, unknown>,
    combo: null as unknown, option: null as unknown, listeners: new Set<() => void>(),
}));
// 真的模組會記住上一次點的，跨測試殘留；這裡每個測試重來
const pickStore = vi.hoisted(() => async (key: 'combo' | 'option') => {
    const { useSyncExternalStore } = await import('react');
    return () => useSyncExternalStore(l => { m.listeners.add(l); return () => m.listeners.delete(l); }, () => m[key]);
});
vi.mock('../lib/combo-pick', async () => ({ useComboPick: await pickStore('combo') }));
vi.mock('../lib/option-pick', async () => ({ useOptionLegPick: await pickStore('option') }));
vi.mock('../lib/shioaji', () => ({
    fetchAccounts: m.accounts, fetchInfo: vi.fn().mockRejectedValue(new Error('down')), placeComboOrder: m.place, buildComboContract: m.build, cancelComboOrder: vi.fn(),
    comboLegReq: (c: ContractInfo) => ({ code: c.code }), fetchComboSnapshot: async () => null, fetchComboTrades: vi.fn(), isUsContract: () => false,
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
vi.mock('./refresh-button', () => ({ RefreshButton: () => null }));

import { refreshAccounts, selectAccount } from '../lib/account-store';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';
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
beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.clearAllMocks();
    slow.clear();
    m.combo = m.option = null;
    localStorage.clear();
    m.quotes = Object.fromEntries(Object.keys(contracts).map(c => [c, bidask(/[VW]6$/.test(c) ? 60 : 100, /[VW]6$/.test(c) ? 62 : 102)]));
    m.lookup.mockImplementation(async (code: string) => { if (!contracts[code]) throw new Error('404'); return contracts[code]; });
    m.options.mockImplementation(async (r: string) => chain(r));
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

    it('換策略後手動淨價回到自動帶入', async () => {
        await open(/^跨式$/);
        expect(price().value).toBe('162.0');
        await typeIn(price(), '170');
        await click(/^轉逆$/);
        await settle();
        expect(price().value).toBe('-40.0');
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

    it('策略快建的合約清單還在載入時已手動輸入：載入後不蓋掉', async () => {
        let load!: () => void;
        await mount();
        await click(/策略快建/);
        await settle();
        m.options.mockImplementation(async (r: string) => { await new Promise<void>(resolve => { load = resolve; }); return chain(r); });
        const select = document.querySelector('select')!;
        const fresh = `TXO${rootSeq}`; // 每次用沒載入過的商品
        select.append(Object.assign(document.createElement('option'), { value: fresh }));
        await act(async () => { select.value = fresh; select.dispatchEvent(new Event('change', { bubbles: true })); });
        await setLeg(0, C);
        await act(async () => load());
        await settle();
        expect(leg(0).value).toBe(C);
    });
});
