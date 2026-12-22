// 持倉列「平」「反」的期交所口數上限：超過市價單上限改範圍市價 IOC，確認前就寫明。沒有送出委託。
import '../test/mock-order-reconciliation';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account, AccountedPosition } from '../lib/types/portfolio';
const mocks = vi.hoisted(() => ({ place: vi.fn(), stock: vi.fn(), notify: vi.fn(), close: vi.fn(), simulation: undefined as boolean | undefined }));
vi.mock('../lib/trade', () => ({ placeQuickOrder: mocks.place, placeStockExitByShares: mocks.stock, notify: mocks.notify }));
vi.mock('../lib/flash-conditional', () => ({ flashReadClose: mocks.close }));
vi.mock('../hooks/use-stream', () => ({ useTradingLive: () => true }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async (code: string) => ({ code, name: code, security_type: 'FUT', underlying_kind: 'I', root: code }) }));
vi.mock('../lib/server-info-store', () => ({ useServerInfo: () => null, yesterdayQuantityNotice: () => null, knownServerInfo: () => ({ simulation: mocks.simulation }), subscribeServerInfo: () => () => undefined }));
vi.mock('./bottom-dock-shared', async original => ({ ...await original<object>(), useMeasuredWidth: () => ({ ref: { current: null }, width: 1400 }) }));
import { PositionsPane } from './bottom-dock-positions';
import { ArmLockButton } from './bottom-dock-shared';
const selected: Account = { account_type: 'F', broker_id: 'BR', account_id: 'SELECTED', signed: true, person_id: '', username: '' };
const owner = { ...selected, account_id: 'OWNER' };
const position: AccountedPosition = { account: owner, code: 'TMF', id: 1, direction: 'Buy', quantity: 3, price: 100, last_price: 100, pnl: 0 };
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
let view: ReactTestRenderer | undefined;
afterEach(async () => { vi.useRealTimers(); await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); mocks.simulation = undefined; mocks.close.mockReset(); });
async function mount(row: AccountedPosition | AccountedPosition[]) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    await act(async () => { view = create(createElement(PositionsPane, { positions: Array.isArray(row) ? row : [row], initialStatus: 'ready', mode: 'merged', market: 'all', scopeKey: '', fallback: { stock: null, futures: selected }, onChanged: vi.fn(), onSelectCode: vi.fn() })); });
    await act(async () => { view!.root.findAllByType(ArmLockButton)[0]!.props.onToggle(); });
}
async function click(label: string) {
    const button = view!.root.findAllByType('button').find(b => b.children.filter(c => typeof c === 'string').join('').trim() === label)!;
    await act(async () => { await button.props.onClick({ stopPropagation: vi.fn() }); });
}
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const said = () => mocks.notify.mock.calls.map(([n]) => `${n.title} ${n.body}`).join('\n').replace(/[\u2060-\u2064]/g, '');
const opts = () => mocks.place.mock.calls[0]![4] as { futuresPriceType?: string; confirmNote?: string };

it.each([
    ['平', '2026-12-22T21:00:00+08:00', 6, 6, true],
    ['平', '2026-12-22T21:00:00+08:00', 5, 5, false],
    ['反', '2026-12-22T21:00:00+08:00', 3, 6, true],
    ['反', '2026-12-22T10:00:00+08:00', 5, 10, false],
    ['反', '2026-12-22T10:00:00+08:00', 6, 12, true],
])('%s（%s，持有 %i 口）送 %i 口，改範圍市價＝%s', async (label, time, held, sent, range) => {
    at(time);
    mocks.place.mockResolvedValue({ order: { id: 'c1' }, status: { status: 'PendingSubmit' } });
    mocks.close.mockResolvedValue({ final: true, filled: sent });
    await mount({ ...position, quantity: held });
    await click(label);
    expect(mocks.place).toHaveBeenCalledOnce();
    expect(mocks.place.mock.calls[0]![3]).toBe(sent);
    expect(opts().futuresPriceType).toBe(range ? 'MKP' : undefined);
    if (range) expect(opts().confirmNote).toContain('超過');
    else expect(opts().confirmNote).toBeUndefined();
});

it('開盤前交易所不收範圍市價：超過上限就不送並說明', async () => {
    at('2026-12-22T08:35:00+08:00');
    await mount({ ...position, quantity: 11 });
    await click('平');
    expect(mocks.place).not.toHaveBeenCalled();
    expect(said()).toContain('盤前');
    expect(said()).toContain('仍有 11 口');
});

it('沒有收單：說部位仍在與口數，不補送', async () => {
    at('2026-12-22T21:00:00+08:00');
    mocks.place.mockRejectedValue(Object.assign(new Error('無同方限價委託'), { mutationNotStarted: true }));
    await mount({ ...position, quantity: 6 });
    await click('平');
    expect(mocks.place).toHaveBeenCalledOnce();
    expect(said()).toContain('仍有 6 口');
});

it('送出後只成交一部分：說剩下幾口，不補送', async () => {
    at('2026-12-22T21:00:00+08:00');
    mocks.place.mockResolvedValue({ order: { id: 'c1' }, status: { status: 'PendingSubmit' } });
    mocks.close.mockResolvedValue({ final: true, filled: 2 });
    await mount({ ...position, quantity: 6 });
    await click('平');
    await vi.waitFor(() => expect(said()).toContain('仍有 4 口'));
    expect(mocks.place).toHaveBeenCalledOnce();
});
