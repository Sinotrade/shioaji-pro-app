import '../test/mock-order-reconciliation';
import '../test/server-mode-confirmed';
import { operationNotice } from '../test/operation-notice';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account, AccountedPosition } from '../lib/types/portfolio';
const mocks = vi.hoisted(() => ({ place: vi.fn(), stock: vi.fn(), notify: vi.fn(), simulation: undefined as boolean | undefined }));
vi.mock('../lib/trade', () => ({ placeQuickOrder: mocks.place, placeStockExitByShares: mocks.stock, notify: mocks.notify }));
vi.mock('../hooks/use-stream', () => ({ useTradingLive: () => true }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async (code: string) => ({ code, name: code, security_type: code === '2330' ? 'STK' : code === '030392' ? 'WRT' : 'FUT' }) }));
vi.mock('../lib/server-info-store', () => ({ captureServerMode: () => () => true, useServerInfo: () => null, yesterdayQuantityNotice: () => null, knownServerInfo: () => ({ simulation: mocks.simulation }), subscribeServerInfo: () => () => undefined }));
vi.mock('./bottom-dock-shared', async original => ({ ...await original<object>(), useMeasuredWidth: () => ({ ref: { current: null }, width: 1400 }) }));
import { PositionsPane } from './bottom-dock-positions';
import { ArmLockButton } from './bottom-dock-shared';
const selected: Account = { account_type: 'F', broker_id: 'BR', account_id: 'SELECTED', signed: true, person_id: '', username: '' };
const owner = { ...selected, account_id: 'OWNER' };
const position: AccountedPosition = { account: owner, code: 'TMF', id: 1, direction: 'Buy', quantity: 3, price: 100, last_price: 100, pnl: 0 };
// 口數上限看盤別：固定在日盤（夜盤 6 口會改範圍市價，見 bottom-dock-positions-lot-limit）
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-22T10:00:00+08:00')); });
let view: ReactTestRenderer | undefined;
afterEach(async () => { vi.useRealTimers(); await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); mocks.simulation = undefined; });
async function mount(row: AccountedPosition | AccountedPosition[]) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    await act(async () => { view = create(createElement(PositionsPane, { positions: Array.isArray(row) ? row : [row], initialStatus: 'ready', mode: 'merged', market: 'all', scopeKey: '', fallback: { stock: null, futures: selected }, onChanged: vi.fn(), onSelectCode: vi.fn() })); });
    await act(async () => { view!.root.findAllByType(ArmLockButton)[0]!.props.onToggle(); });
}
it('shows loading before the first positions result and empty only after a successful read', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    const props = { positions: [], mode: 'merged' as const, market: 'all' as const,
        scopeKey: '', fallback: { stock: null, futures: selected },
        onChanged: vi.fn(), onSelectCode: vi.fn() };
    await act(async () => { view = create(createElement(PositionsPane, { ...props, initialStatus: 'loading' })); });
    expect(JSON.stringify(view!.toJSON())).toContain('載入持倉');
    expect(JSON.stringify(view!.toJSON())).not.toContain('NO OPEN POSITIONS');
    await act(async () => { view!.update(createElement(PositionsPane, { ...props, initialStatus: 'ready' })); });
    expect(JSON.stringify(view!.toJSON())).toContain('NO OPEN POSITIONS');
    await act(async () => { view!.update(createElement(PositionsPane, { ...props, initialStatus: 'failed' })); });
    expect(JSON.stringify(view!.toJSON())).toContain('持倉尚未確認');
    expect(JSON.stringify(view!.toJSON())).not.toContain('NO OPEN POSITIONS');
});
it('持倉只因券商暫時性錯誤失敗：灰字＋重試、原文在 title；真錯誤仍是紅字', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    const onRetry = vi.fn();
    const props = { positions: [], mode: 'merged' as const, market: 'all' as const, initialStatus: 'failed' as const,
        scopeKey: '', fallback: { stock: null, futures: selected }, onChanged: vi.fn(), onSelectCode: vi.fn(), onRetry };
    await act(async () => { view = create(createElement(PositionsPane, { ...props, failure: { kind: 'temporary', raw: '500 Internal Server Error' } })); });
    expect(JSON.stringify(view!.toJSON())).toContain('券商暫時查不到資料，稍後再試');
    expect(JSON.stringify(view!.toJSON())).not.toContain('持倉尚未確認');
    expect(view!.root.findAll(node => node.type === 'span' && node.props.title === '500 Internal Server Error')).toHaveLength(1);
    const retry = view!.root.findAll(node => node.type === 'button' && node.children.some(c => typeof c === 'string' && c.includes('重試')));
    retry[0]!.props.onClick();
    expect(onRetry).toHaveBeenCalledTimes(1);
    await act(async () => { view!.update(createElement(PositionsPane, { ...props, failure: { kind: 'unavailable', raw: 'no AS400Query Connection' } })); });
    expect(JSON.stringify(view!.toJSON())).toContain('券商持倉服務目前未開放');
    await act(async () => { view!.update(createElement(PositionsPane, { ...props, failure: null })); });
    expect(JSON.stringify(view!.toJSON())).toContain('持倉尚未確認');
    expect(JSON.stringify(view!.toJSON())).not.toContain('稍後再試');
});
async function click(label: string) {
    const button = view!.root.findAllByType('button').find(b => b.children.filter(c => typeof c === 'string').join('').trim() === label)!;
    await act(async () => { await button.props.onClick({ stopPropagation: vi.fn() }); });
}
it('closes the row owner with Cover even when another account is selected', async () => {
    mocks.place.mockResolvedValue({ status: { status: 'Submitted', deal_quantity: 0 } });
    await mount(position); await click('平');
    expect(mocks.place.mock.calls[0]!.slice(1)).toEqual(['Sell', null, 3, { account: owner, ocType: 'Cover', beforeSend: expect.any(Function), serverMode: expect.any(Function), split: { entry: false, quiet: true, parts: [3] } }]);
});
it('labels and blocks flattening only a position that needs reconciliation', async () => {
    await mount({ ...position, reconcileReason: '成交無法安全投影' });
    expect(JSON.stringify(view!.toJSON())).toContain('待對帳');
    await click('平');
    expect(mocks.place).not.toHaveBeenCalled();
    expect(operationNotice(mocks.notify, '平倉未成立（未送出或被券商拒絕）').body).toContain('請先更新持倉');
});
it('selects credit books independently when projected cash and margin rows share an ID', async () => {
    const stock = { ...owner, account_type: 'S' };
    const cash: AccountedPosition = { ...position, account: stock, code: '2330', quantity: 1000, yd_quantity: 0, cond: 'Cash' };
    await mount([cash, { ...cash, cond: 'MarginTrading' }]);
    const checkboxes = () => view!.root.findAllByType('input').filter(i => i.props.type === 'checkbox' && i.props.title !== '全選（批次平倉）');
    await act(async () => { checkboxes()[1]!.props.onChange(); });
    expect(checkboxes().map(c => c.props.checked)).toEqual([false, true]);
    expect(mocks.stock).not.toHaveBeenCalled();
});
it.each([true, false, undefined])('allows unsigned position exits only when simulation=%s (#228)', async simulation => {
    mocks.simulation = simulation;
    const unsigned = { ...owner, signed: false };
    mocks.place.mockResolvedValue({ status: { status: 'Submitted', deal_quantity: 0 } });
    await mount({ ...position, account: unsigned }); await click('平');
    if (simulation === true) {
        expect(mocks.place.mock.calls[0]![4]).toEqual({ account: unsigned, ocType: 'Cover', beforeSend: expect.any(Function), serverMode: expect.any(Function), split: { entry: false, quiet: true, parts: [3] } });
        expect(unsigned.signed).toBe(false);
    } else expect(mocks.place).not.toHaveBeenCalled();
});
it('does not infer an unknown owner from the selected account', async () => {
    await mount({ ...position, account: undefined }); await click('平');
    expect(mocks.place).not.toHaveBeenCalled();
    expect(operationNotice(mocks.notify, '平倉未完整確認').body).toContain('帳戶歸屬不明');
});
it.each(['Submitted', 'PartFilled', 'timeout'])('submits exactly one owner-scoped Auto reverse order for %s', async status => {
    if (status === 'timeout') mocks.place.mockRejectedValueOnce(new Error('timeout'));
    else mocks.place.mockResolvedValueOnce({ status: { status, deal_quantity: 1 } });
    await mount(position); await click('反');
    expect(mocks.place).toHaveBeenCalledTimes(1);
    expect(mocks.place.mock.calls[0]!.slice(1)).toEqual(['Sell', null, 6, { account: owner, ocType: 'Auto', beforeSend: expect.any(Function), serverMode: expect.any(Function) }]);
    if (status === 'timeout') expect(operationNotice(mocks.notify, '反手未完整確認').title).toBe('反手未完整確認');
});
it('does not send a second reverse order even when the HTTP response is Filled', async () => {
    mocks.place.mockResolvedValueOnce({ status: { status: 'Filled', deal_quantity: 6 } });
    await mount(position); await click('反');
    expect(mocks.place.mock.calls.map(call => call.slice(1))).toEqual([
        ['Sell', null, 6, { account: owner, ocType: 'Auto', beforeSend: expect.any(Function), serverMode: expect.any(Function) }],
    ]);
});
it('keeps stock shares and explicit owner in the split-exit helper', async () => {
    const stock = { ...owner, account_type: 'S' };
    mocks.stock.mockResolvedValue([]);
    await mount({ ...position, code: '2330', account: stock, quantity: 1500, yd_quantity: 1500, cond: 'Cash' }); await click('平');
    expect(mocks.stock.mock.calls[0]!.slice(1)).toEqual(['Sell', 1500, stock, { beforeSend: expect.any(Function), serverMode: expect.any(Function), voiceLabel: '平倉' }]);
    await click('反');
    expect(mocks.stock).toHaveBeenCalledTimes(1);
    expect(mocks.place).not.toHaveBeenCalled();
});
it('closes a warrant position through the stock exit, not as a market mismatch', async () => {
    const stock = { ...owner, account_type: 'S' };
    mocks.stock.mockResolvedValue([]);
    await mount({ ...position, code: '030392', account: stock, quantity: 2000, yd_quantity: 2000, cond: 'Cash' }); await click('平');
    expect(mocks.stock.mock.calls[0]!.slice(1)).toEqual(['Sell', 2000, stock, { beforeSend: expect.any(Function), serverMode: expect.any(Function), voiceLabel: '平倉' }]);
    expect(mocks.notify.mock.calls.flat().join()).not.toContain('不符');
});
// 金鑰沒有交易權限（HTTP 403）：sw 擋下、沒有送出 → 說明權限，不報「未完整確認」
it.each([['平', '平倉'], ['反', '反手']])('a %s rejected with 403 explains the missing trade permission', async (label, action) => {
    mocks.place.mockRejectedValueOnce(Object.assign(new Error('403 Forbidden'), { status: 403 }));
    await mount(position); await click(label);
    const n = operationNotice(mocks.notify, `${action}失敗：此金鑰沒有交易權限`);
    expect(n).toMatchObject({ kind: 'err', body: expect.stringContaining('API 管理頁') });
    expect(mocks.notify.mock.calls.flat().map(x => JSON.stringify(x)).join()).not.toMatch(/未完整確認|Forbidden/);
});
