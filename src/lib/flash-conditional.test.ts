// #677：平倉沒有成交、恢復停損停利時，「已穿價」只看這個時段的成交價
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ quote: undefined as unknown }));
vi.mock('./stream', () => ({ getQuote: () => m.quote }));
import { flashLastPrice } from './flash-conditional';
import type { Snapshot } from './types/market';

const fut = { code: 'TXFR1', security_type: 'FUT' } as Parameters<typeof flashLastPrice>[0];
const old = { date: '2026/12/22', time: '13:44:59', close: '94' };
const snap = (datetime: string, close: number) => ({ datetime, close }) as unknown as Snapshot;

// 12/22（二）夜盤開盤後 5 分鐘；電腦剛醒來，即時價還是日盤的
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-22T15:05:00+08:00')); });
afterEach(() => { vi.useRealTimers(); m.quote = undefined; });

it('上一個時段的成交價不算：沒有價', async () => {
    m.quote = { tick: old };
    expect(await flashLastPrice(fut)).toBeNull();
    expect(await flashLastPrice(fut, snap('2026-12-22T13:44:59', 94))).toBeNull();
});
it('舊的即時價加新的快照：用快照；這個時段的即時價優先', async () => {
    m.quote = { tick: old };
    expect(await flashLastPrice(fut, snap('2026-12-22T15:04:00', 101))).toBe(101);
    m.quote = { tick: { date: '2026/12/22', time: '15:04:30', close: '102' } };
    expect(await flashLastPrice(fut, snap('2026-12-22T15:04:00', 101))).toBe(102);
});
it('試撮不是成交', async () => {
    m.quote = { tick: { date: '2026/12/22', time: '15:04:30', close: '94', simtrade: true } };
    expect(await flashLastPrice(fut)).toBeNull();
});
