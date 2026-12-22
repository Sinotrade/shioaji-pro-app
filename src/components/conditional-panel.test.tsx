// src/components/conditional-panel.test.tsx — 條件單管理面板 (#226): rows,
// sections, tabs and the per-row actions (every one a command to the engine).

import { createElement } from 'react';
import '../test/server-mode-confirmed';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TriggerOrder } from '../lib/trigger-engine';
import type { Sources } from '../lib/conditional/rows';

const ENV = 'http://sim.invalid|simulation';
const F = { account_type: 'F' as const, broker_id: 'b', account_id: '9804567' };

const m = vi.hoisted(() => ({
    sources: null as unknown as Sources,
    pause: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    resolve: vi.fn(async () => undefined),
    modify: vi.fn(async () => undefined),
    pauseAll: vi.fn(async () => ({ changed: 1, failed: [] as string[] })),
    group: vi.fn(async () => undefined),
    priv: true,
    bgOn: false as boolean | null,
    flatten: vi.fn(async (_scope: unknown) => ({ remaining: [], notSent: [], cancelFailed: [] })),
    views: [] as unknown[],
    plan: null as object | null | undefined,
}));

vi.mock('../lib/conditional/use-conditional', async () => {
    const { projectRows } = await import('../lib/conditional/rows');
    return {
        useConditionalView: () => ({ ...projectRows(m.sources), stream: 'live', envNow: ENV, executing: true }),
        useStreamStatus: () => 'live',
    };
});
vi.mock('../lib/trigger-engine', () => ({
    setTriggerPaused: m.pause,
    removeTrigger: m.remove,
    pendingSendPlan: () => m.plan, resolvePendingTrigger: m.resolve,
    modifyTrigger: m.modify,
    setTriggerGroup: m.group,
    modifyTriggerGroup: m.modify,
    acknowledgeExit: vi.fn(),
    requestPendingPrices: vi.fn(async () => undefined),
    addTrigger: vi.fn(),
}));
vi.mock('../lib/bracket', () => ({
    acknowledgeBracketExit: vi.fn(), dismissBracket: vi.fn(), modifyBracket: vi.fn(), reconcileBracket: vi.fn(),
}));
vi.mock('../lib/main-window-commands', () => ({ isMainWindow: () => true }));
vi.mock('../lib/privacy', async (orig) => ({
    ...(await orig<typeof import('../lib/privacy')>()),
    usePrivacyMode: () => m.priv,
    maskAccountId: (id: string, priv: boolean) => priv ? `•••••${id.slice(-2)}` : id,
}));
vi.mock('../lib/contracts-cache', () => ({ useContract: () => undefined, getCachedContract: () => undefined, ensureContract: async () => undefined }));
vi.mock('../lib/stream', () => ({ getQuote: () => ({ tick: { close: 48212 } }), subscribeQuoteStore: () => () => undefined,
    subscribeStatusStore: () => () => undefined, getStreamStatus: () => 'live' }));
vi.mock('../lib/execution/background', () => ({
    useBackgroundPrograms: () => [], useBackgroundSetting: () => m.bgOn, markBackgroundHandled: vi.fn(), pauseBackgroundProgram: vi.fn(), removeBackgroundBracket: vi.fn(),
    resolveBackgroundTrigger: vi.fn(), resumeBackgroundProgram: vi.fn(),
}));
vi.mock('../lib/execution/bracket-contract', async (orig) => ({
    ...(await orig<typeof import('../lib/execution/bracket-contract')>()),
    bracketViews: () => m.views,
}));
vi.mock('./background-bracket-status', () => ({ BracketRearm: () => null }));
vi.mock('./pending-confirm', () => ({ PendingConfirmItemCard: () => null }));
vi.mock('./conditional-form', async () => ({
    ...(await vi.importActual<typeof import('./conditional-form')>('./conditional-form')),
    NewConditionalDialog: () => createElement('div', { id: 'new-dialog' }),
}));
vi.mock('../lib/conditional/bracket-policy', () => ({ useBracketPolicy: () => null }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => ENV }));
vi.mock('../lib/conditional/runtime', () => ({ pauseAll: m.pauseAll, runFlatten: m.flatten, flattenSummary: () => '摘要',
    pauseAllEligible: (t: { role?: string; bracketId?: string }) => t.role === 'entry' && !t.bracketId }));
vi.mock('./conditional-dialogs', () => ({ ConditionalSettingsDialog: () => createElement('div', { id: 'settings-dialog' }),
    FlattenDialog: (p: { contract: { code: string } | null }) => createElement('div', { id: 'flatten-dialog', 'data-code': p.contract?.code ?? '' }) }));
vi.mock('../lib/conditional/panel-bracket', () => ({ placePanelBracket: vi.fn() }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ accounts: [], selectedFutures: null, selectedStock: null }) }));

const { conditionParts, ConditionalPanel, ConditionalBracketCards, OPEN_CONDITIONAL_PANEL_EVENT, RUNNER_TEXT } = await import('./conditional-panel');
const styles = await import('./conditional-panel.css');

const trig = (over: Partial<TriggerOrder> = {}): TriggerOrder => ({
    id: 'tg-1', code: 'TXFJ6', orderCode: 'TXFJ6', condition: 'below', price: 47900, action: 'Sell', quantity: 1, kind: 'stop',
    env: ENV, account: F, createdAt: 1, ...over,
});

const sources = (over: Partial<Sources> = {}): Sources => ({
    triggers: [], brackets: [], exits: [], ended: [], pendingConfirm: [], feedMissing: [], executing: true,
    envNow: ENV, streamLive: true, now: Date.now(), ...over,
});

function render(contract: unknown = null) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let r!: ReactTestRenderer;
    act(() => { r = create(createElement(ConditionalPanel, { contract: contract as never })); });
    return r;
}
const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const byLabel = (r: ReactTestRenderer, label: string) => r.root.findAll(n => n.type === 'button' && n.props['aria-label'] === label);
const button = (r: ReactTestRenderer, label: string) => r.root.findAllByType('button').find(b => text(b).includes(label))!;
const del = (r: ReactTestRenderer) => r.root.findAll(n => n.type === 'button' && n.props['data-testid'] === 'cond-delete');
const click = async (b: ReactTestInstance, quick = false) => {
    if (!quick) vi.advanceTimersByTime(500);
    await act(async () => { b.props.onClick(); });
};

beforeEach(() => {
    vi.useFakeTimers();
    m.priv = true;
    for (const f of [m.pause, m.remove, m.resolve, m.modify]) f.mockClear();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('ConditionalPanel', () => {
    it('empty: the empty state with 新增條件單', async () => {
        m.sources = sources();
        const r = render();
        expect(text(r.root)).toContain('目前沒有條件單');
        await click(button(r, '新增條件單'));
        expect(r.root.findAll(n => n.props.id === 'new-dialog')).toHaveLength(1);
    });

    it('a US product selected: Taiwan conditions stay listed and work; 全平並取消 never takes the US code', async () => {
        m.sources = sources({ triggers: [trig()] });
        const r = render({ code: 'AAPL', name: 'Apple', security_type: 'STK', exchange: 'NASDAQ', region: 'US' });
        expect(text(r.root)).toContain('TXFJ6');
        expect(text(r.root)).toContain('盯價中');
        await click(byLabel(r, '暫停')[0]!);
        expect(m.pause).toHaveBeenCalledWith('tg-1', true);
        await click(button(r, '全平並取消'));
        expect(r.root.findAll(n => n.props.id === 'flatten-dialog')[0]!.props['data-code']).toBe('');
    });

    it('pins 需要你處理 above 執行中, masks accounts and counts per tab', () => {
        m.sources = sources({ triggers: [trig(), trig({ id: 'p', code: '2330', orderCode: '2330', price: 1080, quantity: 2,
            account: { account_type: 'S', broker_id: 'b', account_id: '0418812' }, pending: { price: 1072, at: 1, reason: 'restart' } })] });
        const r = render();
        const all = text(r.root);
        const sections = r.root.findAll(n => n.type === 'td' && n.props.colSpan === 9).map(text);
        expect(sections).toEqual(['需要你處理', '執行中']);
        // short label in the table; the sentence on hover / in the details
        const status = r.root.findAll(n => n.props['data-testid'] === 'cond-status' && n.type === 'span');
        expect(status.map(text)).toEqual(['已穿價', '盯價中']);
        expect(status[0]!.props.title).toBe('恢復時已穿價，未自動送出');
        expect(all).toContain('[期] •••••67');
        expect(all).not.toContain('9804567');
        expect(all).toContain('待確認 1');
        expect(text(button(r, '觸價單'))).toBe('觸價單2');
        expect(all).toContain('−312'); // 47,900 vs last 48,212
    });

    it('pause / resume / cancel go to the engine; cancel needs a second, deliberate click', async () => {
        m.sources = sources({ triggers: [trig()] });
        let r = render();
        await click(byLabel(r, '暫停')[0]!);
        expect(m.pause).toHaveBeenCalledWith('tg-1', true);
        expect(del(r)[0]!.props.title).toBe('刪除這張條件單，不送任何委託、不動持倉');
        await click(del(r)[0]!);
        expect(m.remove).not.toHaveBeenCalled();
        expect(text(r.root)).toContain('再按一次刪除');
        await click(del(r)[0]!, true); // a double-click does not pass
        expect(m.remove).not.toHaveBeenCalled();
        await click(del(r)[0]!);
        expect(m.remove).toHaveBeenCalledWith('tg-1');
        m.sources = sources({ triggers: [trig({ paused: true })] });
        act(() => r.unmount());
        r = render();
        expect(byLabel(r, '暫停')).toHaveLength(0);
        await click(byLabel(r, '恢復')[0]!);
        expect(m.pause).toHaveBeenCalledWith('tg-1', false);
    });

    it('要拆單的待確認：主視窗算好才列出來；還不知道就不送，再按一次重新詢問', async () => {
        m.sources = sources({ triggers: [trig({ quantity: 8, pending: { price: 47800, at: 1, reason: 'restart' } })] });
        const r = render();
        m.plan = undefined;
        await click(button(r, '現在送出'));
        await click(button(r, '確認送出'));
        expect(m.resolve).not.toHaveBeenCalled();
        expect(text(r.root)).toContain('部位確認中');
        m.plan = { steps: [{ label: '平倉賣出', parts: [5, 1] }], type: '市價' };
        try {
            await click(button(r, '現在送出'));
            expect(text(r.root).replace(/[\u2060-\u2064]/g, '')).toContain('平倉賣出 5 口、1 口，共 2 筆');
            await click(button(r, '確認送出'));
            expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false, parts: [5, 1] });
        } finally { m.plan = null; }
    });

    it('不必拆的待確認：主視窗還沒回覆就按第二次，照送、不說部位確認中；要拆的仍等列出來', async () => {
        const { requestPendingPrices } = await import('../lib/trigger-engine');
        m.sources = sources({ triggers: [trig({ pending: { price: 47800, at: 1, reason: 'restart' } })] });
        const r = render();
        try {
            vi.mocked(requestPendingPrices).mockReturnValueOnce(new Promise(() => undefined));
            await click(button(r, '現在送出'));
            await click(button(r, '確認送出'));
            expect(text(r.root)).not.toContain('部位確認中');
            // 帶空的各筆口數回去核對：其實要拆的話，引擎會擋下
            expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false, parts: [] });
            m.resolve.mockClear();
            m.plan = { steps: [{ label: '平倉賣出', parts: [5, 1] }], type: '市價' };
            vi.mocked(requestPendingPrices).mockReturnValueOnce(new Promise(() => undefined));
            await click(button(r, '現在送出'));
            await click(button(r, '確認送出'));
            expect(m.resolve).not.toHaveBeenCalled();
            expect(text(r.root)).toContain('部位確認中');
        } finally { m.plan = null; }
    });

    it('a 待確認 trigger: 現在送出 needs a confirm click; 保留盯價 keeps it', async () => {
        m.sources = sources({ triggers: [trig({ pending: { price: 47800, at: 1, reason: 'restart' } })] });
        const r = render();
        await click(button(r, '現在送出'));
        expect(m.resolve).not.toHaveBeenCalled();
        await click(button(r, '確認送出'));
        expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: false, parts: [] });
        // 保留盯價: the secondary action, in the primary slot's menu
        await click(byLabel(r, '其他動作')[0]!);
        await click(button(r, '保留盯價'));
        expect(m.resolve).toHaveBeenCalledWith('tg-1', 'keep');
    });

    it('「仍要送出」 replacing 確認送出 under the pointer: a quick press does not send', async () => {
        m.sources = sources({ triggers: [trig({ pending: { price: 47800, at: 1, reason: 'restart' } })] });
        m.resolve.mockRejectedValueOnce(new Error('目前已未穿價'));
        const r = render();
        await click(button(r, '現在送出'));
        await click(button(r, '確認送出'));
        m.resolve.mockClear();
        await act(async () => { button(r, '仍要送出').props.onClick(); });
        expect(m.resolve).not.toHaveBeenCalled();
        await click(button(r, '仍要送出'));
        expect(m.resolve).toHaveBeenCalledWith('tg-1', 'send', { allowUnpast: true, parts: [] });
    });

    it('the pencil opens the edit form and history; saving sends a modify', async () => {
        m.sources = sources({ triggers: [trig({ history: [{ at: 1, text: '建立 · 測試' }] })] });
        const r = render();
        await click(byLabel(r, '修改')[0]!);
        expect(text(r.root)).toContain('歷程');
        expect(text(r.root)).toContain('建立 · 測試');
        const input = r.root.findAll(n => n.type === 'input' && n.props['aria-label'] === '觸發價')[0]!;
        await act(async () => { input.props.onChange({ target: { value: '47,850' } }); });
        await click(button(r, '儲存修改'));
        expect(m.modify).toHaveBeenCalledWith('tg-1', { price: 47850, quantity: 1, send: { type: 'MKT' }, validity: null });
    });

    it('#268 history and status text re-mask marked holdings and never render marker characters', async () => {
        const pv = await import('../lib/privacy');
        const detail = `可賣出現股僅 ${pv.secretMoney('200 股')}，其餘 ${pv.secretMoney('300 股')}未保護`;
        m.sources = sources({ triggers: [trig({ history: [{ at: 1, text: detail }] })] });
        const r = render();
        await click(byLabel(r, '修改')[0]!);
        const shown = () => [text(r.root), ...r.root.findAll(n => typeof n.props.title === 'string').map(n => n.props.title as string)].join('|');
        expect(shown()).toContain('可賣出現股僅 200 股，其餘 300 股未保護');
        await act(async () => { pv.setPrivacyMoney(true); });
        try {
            expect(shown()).toContain('可賣出現股僅 •••••，其餘 •••••未保護');
            expect(shown()).not.toMatch(/200 股|300 股/);
        } finally {
            await act(async () => { pv.setPrivacyMoney(false); });
        }
        expect(shown()).not.toMatch(/[\u2061-\u2063]/);
    });

    it('已結束（今日） tab lists finished ones without actions', async () => {
        m.sources = sources({ triggers: [trig()], ended: [{ id: 'x', trigger: trig({ id: 'x' }), reason: 'cancelled', at: Date.now() }] });
        const r = render();
        await click(button(r, '已結束（今日）'));
        expect(text(r.root)).toContain('已取消');
        expect(del(r)).toHaveLength(0);
    });

    it('a 待確認 leg of a 二擇一 is decided from its row', async () => {
        m.sources = sources({ triggers: [trig({ id: 'u', group: 'g', condition: 'above', price: 48400, action: 'Buy' }),
            trig({ id: 'd', group: 'g', pending: { price: 47800, at: 1, reason: 'resume' } })] });
        const r = render();
        await click(button(r, '現在送出'));
        await click(button(r, '確認送出'));
        expect(m.resolve).toHaveBeenCalledWith('d', 'send', { allowUnpast: false, parts: [] });
    });

    it('header: 設定 and 全平並取消 open their dialogs; 全部暫停 pauses (entries by default)', async () => {
        m.sources = sources({ triggers: [trig({ role: 'entry' })] });
        const r = render();
        await click(button(r, '全部暫停'));
        expect(m.pauseAll).toHaveBeenCalledWith(true);
        await click(button(r, '設定'));
        expect(r.root.findAll(n => n.props.id === 'settings-dialog')).toHaveLength(1);
        await click(button(r, '全平並取消'));
        expect(r.root.findAll(n => n.props.id === 'flatten-dialog')).toHaveLength(1);
    });

    it('nothing left after a cancel: a disabled 全部暫停, never 全部恢復 (QA 10/12)', () => {
        m.sources = sources({ ended: [{ id: 'x', trigger: trig({ id: 'x', role: 'entry' }), reason: 'cancelled', at: Date.now() }] });
        const r = render();
        expect(button(r, '全部暫停').props.disabled).toBe(true);
        expect(r.root.findAllByType('button').some(b => text(b).includes('全部恢復'))).toBe(false);
    });

    it('a 全平 leftover: 再平倉剩餘部位 (deliberate second click) runs 全平並取消 for that product', async () => {
        const acct = { account_type: 'S' as const, broker_id: 'b', account_id: 's1' };
        m.sources = sources({ leftovers: [{ id: 'l1', at: 1, env: ENV, order: { account: acct, code: '2330', action: 'Sell', quantity: 7000, market: 'stock' } }] });
        const r = render();
        await click(button(r, '再平倉'));
        expect(m.flatten).not.toHaveBeenCalled();
        await click(button(r, '確認再平倉'));
        expect(m.flatten).toHaveBeenCalledWith({ type: 'code', codes: ['2330'], account: acct });
    });

    it('only paused ones left: 全部恢復 resumes', async () => {
        m.sources = sources({ triggers: [trig({ role: 'entry', paused: true })] });
        const r = render();
        await click(button(r, '全部恢復'));
        expect(m.pauseAll).toHaveBeenCalledWith(false);
    });

    it('a 二擇一 is paused / cancelled as one group (one command, no tick between legs)', async () => {
        m.sources = sources({ triggers: [trig({ id: 'u', group: 'g', condition: 'above', price: 48400, action: 'Buy' }), trig({ id: 'd', group: 'g' })] });
        const r = render();
        await click(byLabel(r, '暫停')[0]!);
        expect(m.group).toHaveBeenCalledWith(['u', 'd'], 'pause');
        await click(del(r)[0]!);
        await click(del(r)[0]!);
        expect(m.group).toHaveBeenCalledWith(['u', 'd'], 'remove');
        expect(m.remove).not.toHaveBeenCalled();
    });

    const at = (width: number) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let r!: ReactTestRenderer;
        act(() => { r = create(createElement(ConditionalPanel, { contract: null }), { createNodeMock: () => ({ getBoundingClientRect: () => ({ width }) }) }); });
        return r;
    };
    const heads = (r: ReactTestRenderer) => r.root.findAll(n => n.type === 'th').map(text);
    const ALL = ['商品', '類型', '方向／數量', '條件', '現價／距離', '狀態', '有效期', '帳戶', '操作'];
    // 帳戶, 有效期, 現價 and then 類型 give way before 商品 (its month) or the price in 條件 is cut
    it.each([[1200, []], [900, ['帳戶']], [820, ['帳戶', '有效期']], [760, ['帳戶', '有效期', '現價／距離']],
        [660, ['帳戶', '有效期', '現價／距離', '類型']]] as [number, string[]][])('at %spx these columns give way: %s', (width, gone) => {
        m.sources = sources({ triggers: [trig({ pending: { price: 1, at: 1, reason: 'restart' } })] });
        const r = at(width);
        const shown = ALL.filter(h => !gone.includes(h));
        expect(heads(r)).toEqual(shown);
        expect(r.root.findAll(n => n.type === 'col')).toHaveLength(shown.length);
        expect(r.root.find(n => n.type === 'td' && text(n) === '需要你處理').props.colSpan).toBe(shown.length);
        const cells = r.root.findAll(n => n.type === 'td' && n.parent!.props['aria-expanded'] === false);
        expect(cells).toHaveLength(shown.length);
        expect(cells.at(-1)!.props.className).toContain(styles.opsCell);
        expect(cells.at(-1)!.findAll(n => n.type === 'button' && n.props['data-testid'] === 'cond-delete')).toHaveLength(1);
        // fixed columns leave 條件 at least 150px
        const fixed = r.root.findAll(n => n.type === 'col').reduce((w, c) => w + (c.props.style?.width ?? 0), 0);
        expect(width - fixed).toBeGreaterThanOrEqual(150);
    });

    it('操作 is as wide as its widest row, not a fixed set of slots', () => {
        const ops = () => at(1200).root.findAll(n => n.type === 'col').at(-1)!.props.style.width as number;
        m.sources = sources({ triggers: [trig()] }); // 修改、暫停、刪除
        const icons = ops();
        m.sources = sources({ triggers: [trig({ pending: { price: 1, at: 1, reason: 'restart' } })] }); // 現在送出、其他、刪除
        expect(icons).toBeLessThan(ops());
        expect(ops()).toBeLessThan(196);
    });

    it.each([
        ['≤ 47,900 停損', ['≤ 47,900', '停損']],
        ['停損 47,900 · 停利 48,300', ['停損 47,900', '· 停利 48,300']],
        ['對手價 ≤ 47,900 停損 · ≥ 48,300 停利', ['對手價 ≤ 47,900', '停損', '· ≥ 48,300', '停利']],
        ['停損 成交價−50 檔 · 停利 +100 檔 · 移動停損', ['停損 成交價−50 檔', '· 停利 +100 檔', '· 移動停損']],
        ['13:25 括號單時間出場', ['13:25', '括號單時間出場']],
        ['全平並取消', ['全平並取消']],
        ['停損 47,900（移動中） · 停利 48,300', ['停損 47,900', '（移動中）', '· 停利 48,300']],
        ['13:25 全平並取消（此商品）', ['13:25', '全平並取消', '（此商品）']],
    ])('條件 is cut between its parts, never inside a price: %s', (condition, parts) => {
        expect(conditionParts(condition)).toEqual(parts);
    });

    it('「…」 follows the width 條件 really has: a new 待確認 row widens 操作 and takes it from 條件', () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let over = false;
        const node = { getBoundingClientRect: () => ({ width: 700 }), clientHeight: 18, get scrollHeight() { return over ? 36 : 18; } };
        const oco = [trig({ id: 'u', group: 'g', condition: 'above', price: 48400, action: 'Buy' }), trig({ id: 'd', group: 'g' })];
        let r!: ReactTestRenderer;
        m.sources = sources({ triggers: oco });
        act(() => { r = create(createElement(ConditionalPanel, { contract: null }), { createNodeMock: () => node }); });
        const more = () => r.root.findAll(n => n.type === 'span' && n.props.className === styles.conditionMore).length;
        expect(more()).toBe(0);
        over = true;
        m.sources = sources({ triggers: [...oco, trig({ id: 'p', code: '2330', orderCode: '2330', price: 1080, pending: { price: 1, at: 1, reason: 'restart' } })] });
        act(() => { r.update(createElement(ConditionalPanel, { contract: null })); });
        expect(more()).toBe(2); // the old row too, not only the new one
    });

    it('the 背景／視窗 tag has its own room and is never cut with the text', () => {
        const width = (r: ReactTestRenderer, head: string) => r.root.findAll(n => n.type === 'col')[heads(r).indexOf(head)]!.props.style.width as number;
        m.sources = sources({ triggers: [trig({ pending: { price: 1, at: 1, reason: 'restart' } })] });
        const plain = [width(at(660), '方向／數量'), width(at(1200), '類型')];
        m.bgOn = true;
        const narrow = at(660), wide = at(1200);
        expect([width(narrow, '方向／數量'), width(wide, '類型')]).toEqual(plain.map(w => w + 16));
        for (const r of [narrow, wide]) {
            const tag = r.root.find(n => n.type === 'span' && n.props.role === 'img');
            expect(tag.parent!.parent!.props.className).toBe(styles.withTag);
        }
        m.bgOn = false;
    });

    it('已結束 with nothing to press has no 操作 column; its details span the rest', async () => {
        m.sources = sources({ triggers: [trig()], ended: [{ id: 'x', trigger: trig({ id: 'x' }), reason: 'cancelled', at: Date.now() }] });
        const r = render();
        expect(heads(r)).toContain('操作');
        await click(r.root.findAll(n => n.type === 'button' && n.props.role === 'tab').find(b => text(b).includes('已結束'))!);
        expect(heads(r)).toEqual(['商品', '類型', '方向／數量', '條件', '現價／距離', '狀態', '結束時間', '帳戶']);
        expect(r.root.findAll(n => n.type === 'col')).toHaveLength(8);
        await act(async () => { r.root.find(n => n.type === 'tr' && n.props['aria-expanded'] === false).props.onClick(); });
        expect(r.root.findAll(n => n.type === 'td' && n.props.colSpan === 8)).toHaveLength(1);
    });

    it('背景持續執行 on: each row says where it runs; off: no label', () => {
        m.sources = sources({ triggers: [trig()] });
        m.bgOn = false;
        expect(render().root.findAll(n => n.props.role === 'img')).toHaveLength(0);
        m.bgOn = true;
        const tags = render().root.findAll(n => n.type === 'span' && n.props.role === 'img');
        expect(tags.map(t => t.props.title)).toEqual([RUNNER_TEXT.window]);
        m.bgOn = false;
    });
});

describe('ConditionalBracketCards (order ticket)', () => {
    const view = (over: Record<string, unknown> = {}) => ({
        programId: 'bkt-1', levelId: 'l0', rearm: false, origin: 'entry', anomalous: 0, env: ENV, account: { accountType: 'F', brokerId: 'b', accountId: 'a1' },
        quoteCode: 'TXFR1', orderCode: 'TXFJ6', side: 'Buy', quantity: 1, stop: 48000, take: null, state: 'protected', paused: false,
        held: null, entryFilled: 1, position: 1, unprotected: 0, exit: null, pendingLeg: null, attention: false,
        actions: { markHandled: true, rearm: false, decide: false, pause: true, resume: false, remove: false },
        detail: null, createdAt: 1, updatedAt: 2, ...over,
    });
    afterEach(() => { m.views = []; vi.unstubAllGlobals(); });

    it('ended ones collapse into a count with a way to the panel; live ones stay cards', () => {
        m.views = [view(), view({ programId: 'bkt-2', state: 'done', actions: { markHandled: false, rearm: false, decide: false, pause: false, resume: true, remove: true } }),
            view({ programId: 'bkt-3', state: 'handled', actions: { markHandled: false, rearm: false, decide: false, pause: false, resume: false, remove: true } })];
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const dispatch = vi.fn();
        vi.stubGlobal('window', { dispatchEvent: dispatch, addEventListener: vi.fn(), removeEventListener: vi.fn() });
        let r!: ReactTestRenderer;
        act(() => { r = create(createElement(ConditionalBracketCards, { code: 'TXFR1' })); });
        const all = text(r.root);
        expect(all).toContain('已結束 2 張');
        expect(all).not.toContain('已改由你自行處理');
        expect(byLabel(r, '恢復')).toHaveLength(0);
        expect(byLabel(r, '暫停')).toHaveLength(1); // the live one
        act(() => { button(r, '在條件單管理查看').props.onClick(); });
        expect(dispatch.mock.calls[0]![0].type).toBe(OPEN_CONDITIONAL_PANEL_EVENT);
    });

    it('nothing for the product: nothing rendered', () => {
        m.views = [view({ quoteCode: 'MXFR1', orderCode: 'MXFJ6' })];
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let r!: ReactTestRenderer;
        act(() => { r = create(createElement(ConditionalBracketCards, { code: 'TXFR1' })); });
        expect(r.toJSON()).toBeNull();
    });
});

