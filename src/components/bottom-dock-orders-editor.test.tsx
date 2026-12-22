import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { Trade } from '../lib/types/order';
const mocks = vi.hoisted(() => ({ qty: vi.fn(async () => ({})), notify: vi.fn(), reconcile: vi.fn(async () => undefined), result: vi.fn(async () => 'confirmed') }));
vi.mock('../lib/trading-state', () => ({ reconcileOrdersOnce: mocks.reconcile }));
vi.mock('../lib/shioaji', () => ({ updateOrderQty: mocks.qty, updateOrderPrice: vi.fn(), cancelOrder: vi.fn() }));
// 委託表併入美股列：美股操作模組在 import 時碰 window，測試裡換成空殼
vi.mock('./bottom-dock-us', () => ({ usAccountGroupKey: () => '', UsOrderActions: () => null, usOrderPriceText: () => '', usOrderRowKey: () => '', usStatusBucket: () => 'dead', UsTag: () => null }));
vi.mock('../lib/us/us-trading-state', () => ({ usRemaining: () => '0' }));
vi.mock('../lib/trade', () => ({ notify: mocks.notify }));
vi.mock('../lib/change-confirm', async original => ({ changeUnconfirmedNotice: (await original<typeof import('../lib/change-confirm')>()).changeUnconfirmedNotice, changeResult: mocks.result }));
import { OrderEditor } from './bottom-dock-orders';
import { updateOrderPrice } from '../lib/shioaji';
let view: ReactTestRenderer | undefined;
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.clearAllMocks(); });
async function mount(quantity: number, deal_quantity = 0, cancel_quantity = 0) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const trade = { order: { id: 'fixture', quantity }, contract: { code: 'FIXTURE' },
        status: { status: deal_quantity ? 'PartFilled' : 'Submitted', deal_quantity, cancel_quantity } } as Trade;
    await act(async () => { view = create(createElement(OrderEditor, { trade, field: 'qty', onChanged: vi.fn() })); });
    await act(async () => view!.root.findByType('button').props.onClick());
}
async function submit(value?: string) {
    if (value !== undefined) await act(async () => view!.root.findByType('input').props.onChange({target:{value}}));
    await act(async () => view!.root.findByType('input').props.onKeyDown({key:'Enter'}));
}
it('converts desired remaining 2 out of 3 into reduction 1', async () => {
    await mount(3); await submit('2');
    expect(mocks.qty).toHaveBeenCalledExactlyOnceWith('fixture', 1);
});
it('subtracts prior fills and cumulative cancellations before calculating reduction', async () => {
    await mount(5, 1, 2);
    expect(view!.root.findByType('input').props.value).toBe('2');
    await submit('1');
    expect(mocks.qty).toHaveBeenCalledExactlyOnceWith('fixture', 1);
});
it.each([undefined, '3', '4', '0', '-1', '1.5', ''])('does not send unchanged, increasing or invalid remainder %s', async value => {
    await mount(3); await submit(value);
    expect(mocks.qty).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({title:'未送出減量', body:expect.stringContaining('全部取消請使用刪單')}));
});

async function reprice(value: string) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const trade = { order: { id: 'fixture', quantity: 1, price: 38000 }, contract: { code: 'TXFA7' }, status: { status: 'Submitted', modified_price: 0 } } as Trade;
    await act(async () => { view = create(createElement(OrderEditor, { trade, field: 'price', onChanged: vi.fn() })); });
    await act(async () => view!.root.findByType('button').props.onClick());
    await submit(value);
}
it('送出前擋下的改價寫「未送出改價」與原因，不寫結果未知', async () => {
    vi.mocked(updateOrderPrice).mockRejectedValueOnce(Object.assign(new Error('委託價 3,800,038,010 超出漲跌停（34,000～42,000），未送出改價'), { mutationNotStarted: true }));
    await reprice('3800038010');
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'err', title: '未送出改價', body: '委託價 3,800,038,010 超出漲跌停（34,000～42,000），未送出改價' });
});
it('改價沒有回覆：寫結果不確定，不寫失敗，說明可以直接刪單', async () => {
    vi.mocked(updateOrderPrice).mockRejectedValueOnce(Object.assign(new Error('改單結果未確認'), { mutationOutcomeUnknown: true }));
    await reprice('38001');
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'err', title: '改價結果不確定', body: expect.stringContaining('要刪單可以直接刪') });
    await vi.waitFor(() => expect(mocks.reconcile).toHaveBeenCalledTimes(1));
});
it('改價送出的通知標題不帶 emoji（圖示由通知元件顯示）', async () => {
    vi.mocked(updateOrderPrice).mockResolvedValueOnce({} as Trade);
    await reprice('38001');
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: '改價已送出' }));
});
it.each([['unconfirmed', '未確認改價'], ['refused', undefined]])('改價送出後的結果是 %s', async (result, title) => {
    mocks.result.mockResolvedValueOnce(result);
    vi.mocked(updateOrderPrice).mockResolvedValueOnce({} as Trade);
    await reprice('38001');
    expect(mocks.result).toHaveBeenCalledWith(expect.objectContaining({ order: expect.objectContaining({ id: 'fixture' }) }), { kind: 'price', price: 38001 }, expect.any(Number));
    expect(mocks.notify).toHaveBeenNthCalledWith(1, expect.objectContaining({ title: '改價已送出', body: 'TXFA7 → 38001；等待確認' }));
    // 失敗的回報自己會通知
    if (title) expect(mocks.notify).toHaveBeenNthCalledWith(2, expect.objectContaining({ title, body: expect.stringContaining('請看委託列') }));
    else expect(mocks.notify).toHaveBeenCalledTimes(1);
});
it('改價回 400（沒有回報）：寫出原因', async () => {
    vi.mocked(updateOrderPrice).mockRejectedValueOnce(Object.assign(new Error('400 無原委託內容'), { orderRefused: true }));
    await reprice('38001');
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({ kind: 'err', title: '改價被拒', body: '無原委託內容' });
    await vi.waitFor(() => expect(mocks.reconcile).toHaveBeenCalledTimes(1));
});
