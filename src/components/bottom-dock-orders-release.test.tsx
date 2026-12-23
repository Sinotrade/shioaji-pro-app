import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { Trade } from '../lib/types/order';
const mocks = vi.hoisted(() => ({ release: vi.fn() }));
vi.mock('../lib/shioaji', () => ({ updateOrderQty: vi.fn(), updateOrderPrice: vi.fn(), cancelOrder: vi.fn() }));
vi.mock('../lib/trading-state', () => ({ canReleaseOrder: () => true, releaseUnconfirmedOrder: mocks.release }));
vi.mock('./bottom-dock-us', () => ({ usAccountGroupKey: () => '', UsOrderActions: () => null, usOrderPriceText: () => '', usOrderRowKey: () => '', usStatusBucket: () => 'dead', UsTag: () => null }));
vi.mock('../lib/us/us-trading-state', () => ({ usRemaining: () => '0' }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
import { ReleaseOrderButton } from './bottom-dock-orders';
let view: ReactTestRenderer;
afterEach(async () => { await act(async () => view.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('needs two presses, not a double click, and forgets the first one after a while', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const trade = { order: { id: 'a1', action: 'Sell' }, status: { msg: '價格超過漲跌幅範圍' } } as Trade;
    await act(async () => { view = create(createElement(ReleaseOrderButton, { trade })); });
    const button = () => view.root.findByType('button');
    const press = () => act(async () => button().props.onClick({ stopPropagation() {} }));
    const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
    expect(button().children).toEqual(['我已核對，釋放股數']);
    await press();
    expect(button().children).toEqual(['再按一次釋放']);
    await wait(100);
    await press(); // the second half of a double click
    expect(mocks.release).not.toHaveBeenCalled();
    await wait(10_000);
    expect(button().children).toEqual(['我已核對，釋放股數']);
    await press();
    await wait(1_000);
    await press();
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(trade);
});
