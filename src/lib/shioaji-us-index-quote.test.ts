// 美股指數（SDK 1.8.1）訂閱：走一般 /stream/subscribe（推送是既有的 quote_idx），body 帶
// security_type IND、region US；登記 key 是 US:IND:CODE；只接受 Quote，不走美股 SSE
import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ post: vi.fn(), register: vi.fn(), registerRaw: vi.fn(), unregister: vi.fn() }));
vi.mock('./api', () => ({ apiPost: m.post, apiGet: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn() }));
vi.mock('./stream', () => ({ registerSubscription: m.register, unregisterSubscription: m.unregister,
    registerSubscriptionRaw: m.registerRaw, registerCapabilitySubscription: vi.fn(), unregisterCapabilitySubscription: vi.fn() }));
import { isUsIndexContract, subscribeContractQuotes, subscribeQuote, unsubscribeQuote } from './shioaji';

const comp = { code: 'COMP', security_type: 'IND' as const, exchange: 'NASDAQ' as const, region: 'US' as const, target_code: null };
beforeEach(() => { vi.clearAllMocks(); m.post.mockResolvedValue({ success: true }); });

it('subscribes the index topic with an IND body and registers it under US:IND:COMP', async () => {
    expect(isUsIndexContract(comp)).toBe(true);
    await subscribeContractQuotes(comp);
    expect(m.post).toHaveBeenCalledTimes(1);
    expect(m.post.mock.calls[0]![0]).toBe('/api/v1/stream/subscribe');
    expect(m.post.mock.calls[0]![1]).toEqual({ security_type: 'IND', region: 'US', exchange: 'NASDAQ', code: 'COMP', target_code: null, quote_type: 'Quote', intraday_odd: false });
    expect(m.registerRaw).toHaveBeenCalledWith('US:IND:COMP', 'Quote', m.post.mock.calls[0]![1]);
    expect(m.register).not.toHaveBeenCalled();
    await unsubscribeQuote(comp, 'Quote');
    expect(m.post.mock.calls[1]![0]).toBe('/api/v1/stream/unsubscribe');
    expect(m.post.mock.calls[1]![1]).toMatchObject({ security_type: 'IND', region: 'US', code: 'COMP', quote_type: 'Quote' });
    expect(m.unregister).toHaveBeenCalledWith('US:IND:COMP', 'Quote');
});

it('refuses tick, bid/ask and odd-lot feeds for an index without calling the server', async () => {
    await expect(subscribeQuote(comp, 'Tick')).rejects.toThrow('美股指數只有指數報價');
    await expect(subscribeQuote(comp, 'BidAsk')).rejects.toThrow('美股指數只有指數報價');
    await expect(subscribeQuote(comp, 'Quote', { oddLot: true })).rejects.toThrow('美股指數只有指數報價');
    await expect(unsubscribeQuote(comp, 'Tick')).resolves.toMatchObject({ success: true });
    expect(m.post).not.toHaveBeenCalled();
});
