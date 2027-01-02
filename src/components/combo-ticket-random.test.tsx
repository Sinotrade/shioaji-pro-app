// @vitest-environment happy-dom
// 隨機混合使用者操作、查詢延遲或失敗、報價更新：每一筆真的送出的組合單，兩腳、型別、方向、口數、
// 淨價都要是同一組，而且是使用者最後要求、畫面顯示、按過第一下（或啟動監控）的那一組。
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { ServerInfo } from '../lib/shioaji';

vi.mock('../ui', () => import('../ui/test-double'));
const m = vi.hoisted(() => ({
    place: vi.fn(), notify: vi.fn(), accounts: vi.fn(), options: vi.fn(), lookup: vi.fn(),
    quotes: {} as Record<string, unknown>,
}));
vi.mock('../lib/shioaji', () => ({
    fetchAccounts: m.accounts, fetchInfo: vi.fn().mockRejectedValue(new Error('down')), placeComboOrder: m.place, cancelComboOrder: vi.fn(),
    buildComboContract: async (l: { code: string }[]) => ({ code: l.map(x => x.code).join('/'), combo_type: 'TimeSpread', legs: l }),
    comboLegReq: (c: ContractInfo) => ({ code: c.code }), fetchComboSnapshot: async () => null, fetchComboTrades: vi.fn(), isUsContract: () => false,
    fetchOptionRoots: async () => [{ root: 'TXO', name: '臺指選擇權' }], fetchOptions: m.options,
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

import { getAccountState, refreshAccounts, selectAccount } from '../lib/account-store';
import { pickCombo } from '../lib/combo-pick';
import { pickOptionLeg } from '../lib/option-pick';
import { beginServerInfoRequest, observeServerInfo } from '../lib/server-info-store';
import { ComboTicket } from './combo-ticket';

const contract = (code: string, more: object) => ({ code, name: code, exchange: 'TAIFEX', reference: 0, limit_up: 0, limit_down: 0, ...more }) as unknown as ContractInfo;
const option = (strike: number, right: 'C' | 'P') => contract(`TXO${strike}${right === 'C' ? 'J' : 'V'}6`, { security_type: 'OPT', strike_price: strike, option_right: right, delivery_month: '202610', delivery_date: '2026/10/21' });
const future = (code: string, month: string) => contract(code, { security_type: 'FUT', delivery_month: month, delivery_date: `${month.slice(0, 4)}/${month.slice(4)}/21` });
const OPTIONS = [17000, 17100, 17200].flatMap(k => (['C', 'P'] as const).map(r => option(k, r)));
const contracts = Object.fromEntries([...OPTIONS, future('TXFJ6', '202610'), future('TXFK6', '202611'), future('TXFL6', '202612')].map(c => [c.code, c]));
const FUTURES = [['TXFJ6', 'TXFK6'], ['TXFJ6', 'TXFL6'], ['TXFK6', 'TXFL6']] as const;
const accounts = ['1111111', '2222222'].map(account_id => ({ account_type: 'F', broker_id: 'BR', account_id, signed: true, person_id: '', username: '' }) as unknown as Account);

const buttons = () => [...document.querySelectorAll('button')];
const button = (label: RegExp) => buttons().find(b => label.test(b.textContent ?? ''));
const exec = () => button(/組合下單$|^確認|^先|^傳送中/)!;
const leg = (i: number) => document.querySelectorAll<HTMLInputElement>('input[placeholder^="代碼"]')[i]!;
const field = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const QTY = 'input[inputmode="numeric"]', TARGET = 'input[placeholder="目標淨價"]', PRICE = 'input[inputmode="decimal"]:not([placeholder])';
const type = (input: Element, value: string) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
};
const blur = (i: number) => { leg(i).dispatchEvent(new FocusEvent('focusout', { bubbles: true })); };
const watching = () => !!button(/^\s*監控中/);
const stops = () => m.notify.mock.calls.filter(([n]) => n.title.includes('到價監控停止')).length;
const pairOf = (codes: readonly string[]) => [...codes].sort().join('|');
const microtasks = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

let root: Root | undefined;
beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    m.accounts.mockResolvedValue(accounts);
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
    await refreshAccounts();
});
afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const setMode = (simulation: boolean) => observeServerInfo(beginServerInfoRequest(), { simulation } as ServerInfo);
const totals = { manual: 0, watch: 0, started: 0, lateLists: 0 };
let rootSeq = 0;

const run = async (seed: number) => {
    let state = seed * 7919 + 17;
    const random = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const int = (n: number) => Math.floor(random() * n);
    const one = <T,>(list: readonly T[]) => list[int(list.length)]!;
    const log: string[] = [];
    const where = () => `seed ${seed}：${log.slice(-20).join(' → ')}`;

    vi.clearAllMocks();
    localStorage.clear();
    selectAccount(accounts[0]!);
    setMode(true);

    // ---- 報價：每個合約都不同，拿錯兩腳或型別算出來的淨價會對不上
    const history: Record<string, [number, number] | null>[] = [];
    const moveQuotes = () => {
        const now: Record<string, [number, number] | null> = {};
        for (const code of Object.keys(contracts)) now[code] = random() < 0.12 ? null : [1 + int(4000) / 10, 0];
        for (const pair of FUTURES) now[pair.join('/')] = random() < 0.12 ? null : [int(400) - 200, 0];
        for (const [code, q] of Object.entries(now)) {
            if (q) q[1] = q[0] + 2;
            m.quotes[code] = { bidask: { bid_price: [q?.[0] ?? 0], ask_price: [q?.[1] ?? 9], bid_volume: [q ? 5 : 0], ask_volume: [5] } };
        }
        history.push(now);
    };
    const pricesOf = (codes: string[], comboType: string | null, now: (typeof history)[number]) => {
        const mid = (code: string) => { const q = now[code]; return q ? (q[0] + q[1]) / 2 : NaN; };
        // 期貨用組合自己的報價，沒有才用兩腳合成
        if (codes[0]!.startsWith('TXF')) return [mid(codes.join('/')), mid(codes[1]!) - mid(codes[0]!)];
        // 跨式、勒式兩腳同向相加；其他一買一賣相減
        const strangle = codes[0]![8] !== codes[1]![8] && codes[0]!.slice(0, 8) !== codes[1]!.slice(0, 8);
        return [(comboType === 'Straddle' || strangle ? 1 : -1) * mid(codes[0]!) + mid(codes[1]!)];
    };
    moveQuotes();

    // ---- 查合約：立刻查到、晚到、失敗、或一直沒回
    let waiting: (() => void)[] = [];
    let calm = true;
    // 快建的合約清單：初次立刻回，換成沒載入過的商品就晚到
    let lists: (() => void)[] = [];
    m.options.mockImplementation(async () => { if (!calm) await new Promise<void>(resolve => { lists.push(resolve); }); return OPTIONS; });
    m.lookup.mockImplementation((code: string) => new Promise((resolve, reject) => {
        const roll = calm ? 1 : random();
        if (roll < 0.05) reject(new Error('404'));
        else if (roll < 0.1) return; // 一直沒回
        else if (roll < 0.5) waiting.push(() => (random() < 0.85 ? resolve(contracts[code]) : reject(new Error('404'))));
        else resolve(contracts[code]);
    }));

    // ---- 使用者要求的內容（由測試自己記，不看元件內部）
    /** 每腳：要求的代碼；換腳還沒查到時，欄位裡還是 shown */
    let slots = [{ want: '', shown: '' }, { want: '', shown: '' }];
    const align = () => { // 畫面自動換序時跟著換
        const fits = (s: (typeof slots)[number], i: number) => [s.want, s.shown].includes(leg(i).value);
        if (!(fits(slots[0]!, 0) && fits(slots[1]!, 1)) && fits(slots[0]!, 1) && fits(slots[1]!, 0)) slots.reverse();
        slots.forEach((s, i) => { if (leg(i).value === s.want) s.shown = s.want; }); // 查到了
    };
    const wantType = new Map<string, string>();
    let action = 'Buy', quantity = 1, changes = 0, manualChanges = 0;
    /** 手動淨價打的時候畫面上是哪兩腳；kept：之後兩腳與型別都沒改過，一定要照它送 */
    let typed: { price: number; pair: string; kept: boolean } | null = null;
    const dropTyped = () => { if (typed) typed.kept = false; };
    const changed = (manualOnly = false) => { manualChanges += 1; if (!manualOnly) changes += 1; };
    const wantLegs = (next: typeof slots) => {
        if (pairOf(next.map(s => s.want)) !== pairOf(slots.map(s => s.want))) { changed(); dropTyped(); }
        slots = next;
    };

    // ---- 每一筆送出都檢查
    type Started = { changes: number; legs: string; comboType: string | null; action: string; quantity: number; target: number; account: string };
    let first: { text: string; changes: number; account: string } | null = null, second = { text: '', account: '' }, started: Started | null = null;
    let gates: (() => void)[] = [];
    const violations: string[] = [];
    const check = (ok: boolean, what: string) => { if (!ok) violations.push(`${what}；${where()}`); };
    m.place.mockImplementation(async (combo, order, account, { beforeDispatch }) => {
        if (!calm && random() < 0.5) await new Promise<void>(resolve => { gates.push(resolve); });
        beforeDispatch();
        const codes: string[] = combo.legs.map((l: { code: string }) => l.code);
        const what = `${combo.combo_type} ${codes.join('+')} ${order.action} ${order.quantity} @ ${order.price}`;
        const pair = pairOf(codes);
        check(pair === pairOf(slots.map(s => s.want)), `兩腳不是最後要求的 ${what} ${JSON.stringify([slots, leg(0).value, leg(1).value, locked(0), locked(1)])}`);
        const ambiguous = codes[0]!.slice(3, 8) === codes[1]!.slice(3, 8) && codes[0]!.startsWith('TXO');
        check(combo.combo_type === (codes[0]!.startsWith('TXF') ? 'TimeSpread' : ambiguous ? wantType.get(pair) : null), `型別不是最後選的 ${what}`);
        check(order.action === action && order.quantity === quantity, `方向或口數不是最後要求的 ${what}`);
        if (order.order_type === 'FOK') { // 手動一律用 FOK，監控固定 IOC
            totals.manual += 1;
            check(!!first && first.changes === manualChanges, `按第一下之後改過內容 ${what}`);
            const [, side, n, p, dirs] = /^確認(買進|賣出)組合 (\d+) @ (\S+)（(.*)）$/.exec(second.text) ?? [];
            check(side === (order.action === 'Buy' ? '買進' : '賣出') && Number(n) === order.quantity && Number(p) === order.price && codes.join() === dirs?.replace(/買|賣/g, '').split('／').join(), `和按鈕寫的「${second.text}」不同 ${what}`);
            check(first?.text.replace(/@ [^（]*（/, '（') === second.text.replace(/@ [^（]*（/, '（'), `兩下之間確認文字變了「${first?.text}」 ${what}`);
            // 帳戶用按第二下時選的，而且兩下之間沒換過（#139）
            check(first?.account === account.account_id && second.account === account.account_id, `帳戶不是按下時的 ${what}`);
            const rounding = (codes[0]!.startsWith('TXF') ? 0.5 : 0.05) + 1e-6; // 帶入時四捨五入到整數／一位小數
            check(typed?.pair === pair && typed.price === order.price || !typed?.kept && history.some(h => pricesOf(codes, combo.combo_type, h).some(p => Math.abs(p - order.price) <= rounding)), `淨價不是這一組的 ${what} ${JSON.stringify(typed)}`);
        } else {
            totals.watch += 1;
            const s = started;
            check(!!s && s.changes === changes, `啟動監控之後改過內容 ${what}`);
            check(!!s && s.legs === codes.join() && s.comboType === combo.combo_type && s.action === order.action && s.quantity === order.quantity && s.target === order.price && s.account === account.account_id, `和啟動監控時不同 ${what}`);
        }
        return { order: { id: 'c', seqno: '1' }, status: { status: 'Submitted' } };
    });

    let simulation = true;
    // 換環境時帳戶可能跟著換，以現在選的為準
    const selected = () => getAccountState().selectedFutures?.account_id ?? '';
    // ---- 操作。現在做不了的就略過
    const release = () => { const list = waiting; waiting = []; list.sort(() => random() - 0.5).forEach(f => f()); };
    const dispatch = () => { const list = gates; gates = []; list.forEach(f => f()); };
    const press = () => {
        const text = exec().textContent!;
        if (exec().disabled) return;
        if (/^確認/.test(text)) second = { text, account: selected() };
        else first = { text: '', changes: manualChanges, account: selected() };
        exec().click();
    };
    const loaded = (i: number) => leg(i).closest('div')!.parentElement!.children.length > 1;
    const locked = (i: number) => !!leg(i).parentElement!.querySelector('[title^="已鎖定"]');
    /** 第一下之後按鈕寫的內容 */
    const seen = () => { if (first && !first.text && /^確認/.test(exec().textContent!)) first.text = exec().textContent!; };
    /** 不等畫面更新也能做的改動 */
    const edits: Record<string, () => void> = {
        'T 字': () => {
            align();
            const open = [0, 1].filter(i => !locked(i));
            const at = open.find(i => !loaded(i)) ?? open[0];
            const code = one(OPTIONS).code;
            log.push(code);
            pickOptionLeg(code);
            if (at !== undefined) wantLegs(slots.map((s, i) => (i === at ? { want: code, shown: leg(i).value } : s)));
        },
        'T 字點同一個合約': () => {
            align();
            const open = [0, 1].filter(i => !locked(i));
            const at = open.find(i => !loaded(i)) ?? open[0];
            if (at === undefined || !loaded(at)) return;
            const code = leg(at).value;
            pickOptionLeg(code);
            wantLegs(slots.map((s, i) => (i === at ? { want: code, shown: code } : s)));
        },
        換帳戶: () => { const to = one(accounts); if (to.account_id !== selected()) selectAccount(to); },
        換環境: () => { simulation = !simulation; setMode(simulation); changed(); },
        列表: () => { const pair = one(FUTURES); log.push(pair.join()); pickCombo({ code: pair.join('/'), combo_type: 'TimeSpread', legs: pair.map(code => ({ code })) } as never); wantLegs(pair.map(code => ({ want: code, shown: code }))); },
        口數: () => { const n = 1 + int(4); if (n === quantity || field(QTY).value !== String(quantity)) return; type(field(QTY), String(n)); quantity = n; changed(); },
        方向: () => { const to = one(['Buy', 'Sell']); button(to === 'Buy' ? /^買進組合$/ : /^賣出組合$/)!.click(); if (to !== action) changed(); action = to; },
        手動淨價: () => { const p = 1000 + int(5000); type(field(PRICE), String(p)); typed = { price: p, pair: pairOf([leg(0).value, leg(1).value]), kept: [0, 1].every(i => loaded(i) && slots.some(s => s.want === leg(i).value)) }; changed(true); },
    };
    const ops: Record<string, () => Promise<void> | void> = {
        換腳: async () => {
            align();
            const i = int(2), code = random() < 0.7 ? one(OPTIONS).code : one(Object.keys(contracts));
            if (leg(i).value === code) return;
            log.push(`${i}:${code}`);
            await act(async () => type(leg(i), code));
            wantLegs(slots.map((s, j) => (j === i ? { want: code, shown: code } : s)));
            await act(async () => blur(i));
        },
        離開欄位: () => act(async () => blur(int(2))),
        'Enter': () => act(async () => { leg(int(2)).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }),
        重按同一個策略: async () => {
            const at = buttons().find(b => b.title && /^(價差|跨式|勒式|轉逆)$/.test(b.textContent!) && b.getAttribute('aria-pressed') === 'true');
            if (!at) return;
            const label = at.textContent!;
            log.push(label);
            await act(async () => { at.click(); if (random() < 0.5) dispatch(); });
            plan(label);
        },
        鎖定: () => act(async () => { one(buttons().filter(b => /^(已鎖定|鎖定此腳)/.test(b.title))).click(); }),
        快建: async () => {
            const label = one(['價差', '跨式', '勒式', '轉逆']);
            log.push(label);
            if (!builderOpen()) return;
            const at = buttons().filter(b => b.textContent === label)[0]!;
            await act(async () => at.click());
            plan(label);
            if (random() < 0.7) await act(async () => { await vi.advanceTimersByTimeAsync(400); });
        },
        收合或展開快建: async () => {
            align();
            await act(async () => button(/策略快建/)!.click());
            fillDefault();
        },
        換成清單晚到的商品: async () => {
            const select = document.querySelector<HTMLSelectElement>('select');
            if (!builderOpen() || !select) return;
            const value = `R${rootSeq += 1}`;
            await act(async () => {
                select.append(Object.assign(document.createElement('option'), { value }));
                select.value = value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            });
            plan('價差'); // 清單還沒回來，兩腳清空
        },
        清單回來: async () => {
            if (!lists.length) return;
            align();
            totals.lateLists += 1;
            await act(async () => { const list = lists; lists = []; list.forEach(f => f()); });
            fillDefault();
        },
        履約價: async () => {
            const select = document.querySelector<HTMLSelectElement>('select[aria-label="履約價"]');
            const label = buttons().find(b => b.title && /^(價差|跨式|勒式|轉逆)$/.test(b.textContent!) && b.getAttribute('aria-pressed') === 'true')?.textContent;
            if (!select || !label) return;
            await act(async () => { select.value = one(['17000', '17100', '17200']); select.dispatchEvent(new Event('change', { bubbles: true })); });
            log.push(`${label}${select.value}`);
            plan(label);
        },
        型別: () => act(async () => {
            const label = one(['跨式', '轉換／逆轉']);
            const at = [...document.querySelectorAll('span')].find(s => s.textContent === '型別')?.parentElement?.querySelectorAll('button');
            const b = [...at ?? []].find(x => x.textContent === label);
            if (!b) return;
            align();
            log.push(label);
            b.click();
            // 換腳還在查時，選的是畫面上這兩腳的型別
            chooseType(pairOf([leg(0).value, leg(1).value]), label === '跨式' ? 'Straddle' : 'ConversionReversal');
        }),
        報價: () => act(async () => { moveQuotes(); root!.render(<ComboTicket />); vi.setSystemTime(Date.now() + 2500); }),
        查到: () => act(async () => release()),
        按送出: () => act(async () => press()),
        '改了馬上按送出': async () => { // 畫面還沒更新
            if (!/^確認/.test(exec().textContent!)) return;
            const what = one(Object.keys(edits)), before = `${manualChanges}${selected()}`;
            log.push(what);
            await act(async () => { edits[what]!(); if (`${manualChanges}${selected()}` !== before) press(); });
        },
        '改了才送到送出前檢查': async () => {
            if (!gates.length) return;
            const what = one(Object.keys(edits));
            log.push(what);
            await act(async () => { edits[what]!(); dispatch(); await microtasks(); });
        },
        送出前檢查: () => act(async () => dispatch()),
        監控: () => act(async () => {
            const b = button(/^啟動監控$|監控中/)!;
            if (b.disabled) return;
            if (watching()) { b.click(); started = null; return; }
            align();
            const codes = [leg(0).value, leg(1).value];
            started = {
                changes, legs: codes.join(), action, quantity, target: Number(field(TARGET).value), account: selected(),
                comboType: codes[0]!.startsWith('TXF') ? 'TimeSpread' : codes[0]!.slice(3, 8) === codes[1]!.slice(3, 8) ? wantType.get(pairOf(codes)) ?? null : null,
            };
            b.click();
            totals.started += 1;
        }),
        目標價: () => act(async () => { if (!watching()) type(field(TARGET), String(one(['-100', '0', '60', '150', '300']))); }),
    };
    const chooseType = (pair: string, to: string) => {
        if (wantType.get(pair) === to) return;
        // 型別改了，原本打的淨價不沿用；第一次選保留
        if (wantType.has(pair)) dropTyped();
        wantType.set(pair, to);
        changed();
    };
    const builderOpen = () => !!button(/^勒式$/);
    /** 不是使用者按的：兩腳都空白才會帶入快建亮著的那個策略 */
    const fillDefault = () => {
        if (slots.some(s => s.want || s.shown) || !document.querySelector('select[aria-label="履約價"]')) return;
        const label = buttons().find(b => b.title && /^(價差|跨式|勒式|轉逆)$/.test(b.textContent!) && b.getAttribute('aria-pressed') === 'true')?.textContent;
        log.push(`填入${label}`);
        if (label) plan(label);
    };
    /** 快建目前選的兩腳與型別 */
    const plan = (label: string) => {
        const strikes = [...document.querySelectorAll<HTMLSelectElement>('select[aria-label$="履約價"]')].map(s => Number(s.value));
        const [lo, hi] = [Math.min(...strikes), Math.max(...strikes)];
        const codes = label === '價差' ? [option(hi, 'C').code, option(lo, 'C').code]
            : label === '勒式' ? [option(hi, 'C').code, option(lo, 'P').code]
                : [option(lo, 'C').code, option(lo, 'P').code];
        const valid = strikes.length > 0 && (['跨式', '轉逆'].includes(label) || lo !== hi);
        wantLegs(valid ? codes.map(code => ({ want: code, shown: code })) : [{ want: '', shown: '' }, { want: '', shown: '' }]);
        if (valid && ['跨式', '轉逆'].includes(label)) chooseType(pairOf(codes), label === '跨式' ? 'Straddle' : 'ConversionReversal');
    };

    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root!.render(<ComboTicket />));
    await act(async () => button(/連動 T 字/)!.click());
    await act(async () => button(/策略快建/)!.click());
    await act(async () => button(/^FOK$/)!.click());
    // 列表與 T 字上一輪點過的會帶進來，先填好兩腳
    for (const [i, code] of ['TXO17200J6', 'TXO17100J6'].entries()) { await act(async () => type(leg(i), code)); await act(async () => blur(i)); }
    await act(async () => type(field(TARGET), '60'));
    calm = false;
    slots = [{ want: 'TXO17200J6', shown: 'TXO17200J6' }, { want: 'TXO17100J6', shown: 'TXO17100J6' }];

    // 常按送出與啟動監控，才有單可以檢查
    const names = [...Object.keys(ops), ...Object.keys(edits), ...Array<string>(9).fill('按送出'), ...Array<string>(6).fill('報價'), ...Array<string>(4).fill('查到'), '監控', '監控', '監控', '送出前檢查', '送出前檢查', '清單回來', '清單回來', '收合或展開快建'];
    for (let step = 0; step < 60; step += 1) {
        const name = one(names), before = { changes, stops: stops(), on: watching() }, was = JSON.stringify([slots, leg(0).value, leg(1).value, locked(0), locked(1)]);
        log.push(name);
        if (ops[name]) await ops[name]!();
        else await act(async () => edits[name]!());
        align();
        seen();
        if (stops() > before.stops && before.on && !violations.length) {
            const body = m.notify.mock.calls.filter(([n]) => n.title.includes('到價監控停止')).at(-1)![0].body as string;
            check(/嘗試上限/.test(body) || changes > before.changes || /兩腳合約/.test(body) && /查到|離開欄位/.test(name), `監控無故停止：${body} ${was} ${JSON.stringify([slots, started])}`);
        }
        if (violations.length) break;
    }
    expect(violations).toEqual([]);

    // 最後什麼都不改，正常兩下一定送得出去，而且只送一筆
    calm = true;
    await act(async () => { dispatch(); release(); await vi.advanceTimersByTimeAsync(400); });
    if (watching()) await ops.監控!();
    for (const [i, code] of ['TXO17000J6', 'TXO17000V6'].entries()) { await act(async () => type(leg(i), '')); await act(async () => type(leg(i), code)); await act(async () => blur(i)); }
    await act(async () => edits.列表!());
    await act(async () => edits.手動淨價!());
    m.place.mockClear();
    await ops.按送出!();
    seen();
    await ops.按送出!();
    expect(violations).toEqual([]);
    expect(m.place, `${where()}；${exec().textContent}；${JSON.stringify(m.notify.mock.calls.at(-1))}`).toHaveBeenCalledTimes(1);
    await act(async () => root!.unmount());
    root = undefined;
    document.body.innerHTML = '';
};

const SEEDS = Number(process.env.COMBO_SEEDS ?? 60);
it(`${SEEDS} 組隨機操作`, async () => {
    for (let seed = Number(process.env.COMBO_FROM ?? 1), n = 0; n < SEEDS; seed += 1, n += 1) await run(seed);
    // 手動與監控都真的送出過，檢查才算數
    expect(Math.min(totals.manual, totals.watch, totals.started, totals.lateLists)).toBeGreaterThan(SEEDS / 5);
}, 60_000);
