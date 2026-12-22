// 持倉列「平」「反」的期交所口數上限：超過市價單上限就不送，說部位還在。沒有送出委託。
import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account, AccountedPosition } from '../lib/types/portfolio';
const mocks = vi.hoisted(() => ({ place: vi.fn(), stock: vi.fn(), notify: vi.fn(), simulation: undefined as boolean | undefined, auto: null as string | null, reverse: vi.fn() }));
vi.mock('../lib/trade', () => ({ placeQuickOrder: mocks.place, placeStockExitByShares: mocks.stock, notify: mocks.notify }));
vi.mock('../lib/reverse-split', () => ({ reverseInParts: mocks.reverse }));
vi.mock('../hooks/use-stream', () => ({ useTradingLive: () => true }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async (code: string) => ({ code, name: code, security_type: 'FUT', underlying_kind: 'I', root: code }),
    useContract: (code: string) => ({ code, name: code, security_type: 'FUT', underlying_kind: 'I', root: code }), getCachedContract: () => undefined }));
vi.mock('../lib/server-info-store', () => ({ captureServerMode: () => () => true, useServerInfo: () => null, yesterdayQuantityNotice: () => null, knownServerInfo: () => ({ simulation: mocks.simulation }), subscribeServerInfo: () => () => undefined }));
vi.mock('./bottom-dock-shared', async original => ({ ...await original<object>(), useMeasuredWidth: () => ({ ref: { current: null }, width: 1400 }) }));
import { PositionsPane } from './bottom-dock-positions';
import { ArmLockButton } from './bottom-dock-shared';
const selected: Account = { account_type: 'F', broker_id: 'BR', account_id: 'SELECTED', signed: true, person_id: '', username: '' };
const owner = { ...selected, account_id: 'OWNER' };
const position: AccountedPosition = { account: owner, code: 'TMF', id: 1, direction: 'Buy', quantity: 3, price: 100, last_price: 100, pnl: 0 };
beforeEach(() => { mocks.auto = null; vi.useFakeTimers({ toFake: ['Date'] }); });
let view: ReactTestRenderer | undefined;
afterEach(async () => { vi.useRealTimers(); await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); mocks.simulation = undefined; });
async function mount(row: AccountedPosition | AccountedPosition[]) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: (k: string) => k === 'sj-pro-order-auto-split' ? mocks.auto : null, setItem: vi.fn() });
    await act(async () => { view = create(createElement(PositionsPane, { positions: Array.isArray(row) ? row : [row], initialStatus: 'ready', mode: 'merged', market: 'all', scopeKey: '', fallback: { stock: null, futures: selected }, onChanged: vi.fn(), onSelectCode: vi.fn() })); });
    await act(async () => { view!.root.findAllByType(ArmLockButton)[0]!.props.onToggle(); });
}
async function click(label: string) {
    const button = view!.root.findAllByType('button').find(b => b.children.filter(c => typeof c === 'string').join('').trim() === label)!;
    await act(async () => { await button.props.onClick({ stopPropagation: vi.fn() }); });
}
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const said = () => mocks.notify.mock.calls.map(([n]) => `${n.title} ${n.body}`).join('\n').replace(/[\u2060-\u2064]/g, '');

it.each([
    ['平', '2026-12-22T21:00:00+08:00', 5, 5],
    ['反', '2026-12-22T10:00:00+08:00', 5, 10],
])('%s（%s，持有 %i 口）在上限內：照送 %i 口市價', async (label, time, held, sent) => {
    at(time);
    mocks.place.mockResolvedValue({ order: { id: 'c1' }, status: { status: 'PendingSubmit' } });
    await mount({ ...position, quantity: held });
    await click(label);
    expect(mocks.place).toHaveBeenCalledOnce();
    expect(mocks.place.mock.calls[0]![3]).toBe(sent);
    expect(mocks.place.mock.calls[0]![4]).not.toHaveProperty('futuresPriceType');
});

it.each([
    ['平', '2026-12-22T21:00:00+08:00', 6],
    ['反', '2026-12-22T21:00:00+08:00', 3], // 反手送 2 倍：6 口
    ['反', '2026-12-22T10:00:00+08:00', 6],
    ['平', '2026-12-22T08:35:00+08:00', 11],
])('%s（%s，持有 %i 口）超過上限、自動拆單關閉：不送、不改價別，說部位還在', async (label, time, held) => {
    mocks.auto = '0';
    at(time);
    await mount({ ...position, quantity: held });
    await click(label);
    expect(mocks.place).not.toHaveBeenCalled();
    expect(said()).toContain('市價每筆最多');
    expect(said()).toContain(`仍有 ${held} 口`);
});

it('自動拆單開啟：平倉交給送單流程拆單，中途停止就說已送與沒有送出的口數', async () => {
    at('2026-12-22T21:00:00+08:00');
    mocks.place.mockResolvedValue({ order: { id: 'c1' }, status: { status: 'PendingSubmit' },
        split: { trades: [], parts: 2, total: 6, sent: 5, unknown: 0, unsent: 1, stopped: '保證金不足' } });
    await mount({ ...position, quantity: 6 });
    await click('平');
    expect(mocks.place.mock.calls[0]![3]).toBe(6);
    expect(mocks.place.mock.calls[0]![4]).toMatchObject({ ocType: 'Cover', split: { entry: false } });
    expect(said()).toMatch(/平倉未完整確認.*已送出 5 口、1 口沒有送出/);
});

it('自動拆單開啟：反手的 2 倍口數超過上限，改走先平倉再開倉', async () => {
    at('2026-12-22T21:00:00+08:00');
    mocks.reverse.mockResolvedValue(undefined);
    await mount({ ...position, quantity: 6 });
    await click('反');
    expect(mocks.place).not.toHaveBeenCalled();
    expect(mocks.reverse.mock.calls[0]![1]).toEqual({ direction: 'Buy', quantity: 6 });
    expect(mocks.reverse.mock.calls[0]![3]).toEqual({ close: [5, 1], open: [5, 1] });
});

it('沒有開下單確認：持倉列先寫出會拆成哪幾筆，送出時帶著同一份', async () => {
    at('2026-12-22T21:00:00+08:00');
    mocks.place.mockResolvedValue({ order: { id: 'c1' }, status: { status: 'PendingSubmit' } });
    await mount({ ...position, quantity: 8 });
    const note = view!.root.findAll(n => n.type === 'span' && n.props['data-testid'] === 'close-split-note');
    expect(note.map(n => n.children.join(''))).toEqual(['平倉市價拆 2 筆：5 口、3 口，成交價可能不同']);
    await click('平');
    expect(mocks.place.mock.calls[0]![4]).toMatchObject({ split: { parts: [5, 3] } });
});

it('上限以內的持倉列不寫', async () => {
    at('2026-12-22T21:00:00+08:00');
    await mount({ ...position, quantity: 5 });
    expect(view!.root.findAll(n => n.props['data-testid'] === 'close-split-note')).toHaveLength(0);
});
