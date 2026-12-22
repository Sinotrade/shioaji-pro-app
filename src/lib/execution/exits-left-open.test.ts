import { expect, it } from 'vitest';
import { exitsLeftOpen } from './background-orders';
import type { OrderProgram } from './model';

const program = (o: { status: string; filled: number; kind?: string; opens?: boolean; role?: string; detail?: string; priceType?: string }) => ({
    id: 'p1', kind: o.kind ?? 'bracket', opens: o.opens ?? false,
    binding: { contract: { market: 'futures', orderCode: 'TXFJ6' } },
    levels: [{ entry: { type: 'touch', order: { priceType: o.priceType ?? 'MKT' } }, exit: { type: 'oco', order: { priceType: 'MKT' } },
        orders: [{ key: 'k', role: o.role ?? 'exit', qty: 12, status: o.status, filled: o.filled, detail: o.detail ?? null }] }],
}) as unknown as OrderProgram;
const working = [program({ status: 'working', filled: 0 })];

it('an exit that ended with lots left says how many are still open, once', () => {
    const ended = [program({ status: 'ended', filled: 5 })];
    expect(exitsLeftOpen(working, ended)).toEqual([{ code: 'TXFJ6', filled: 5, left: 7, range: false }]);
    expect(exitsLeftOpen(ended, ended)).toEqual([]);
    expect(exitsLeftOpen([], ended)).toEqual([]);
});

it('an exit that was placed and ended between two reads is told too', () => {
    const idle = [{ ...working[0]!, levels: [{ ...working[0]!.levels[0]!, orders: [] }] }];
    expect(exitsLeftOpen(idle, [program({ status: 'ended', filled: 0 })])).toEqual([{ code: 'TXFJ6', filled: 0, left: 12, range: false }]);
});

it('a filled exit, an opening entry, 收盤前平倉 and an order that ended with its session say nothing here', () => {
    expect(exitsLeftOpen(working, [program({ status: 'filled', filled: 12 })])).toEqual([]);
    expect(exitsLeftOpen(working, [program({ status: 'ended', filled: 0, kind: 'trigger', opens: true, role: 'entry' })])).toEqual([]);
    expect(exitsLeftOpen(working, [program({ status: 'ended', filled: 0, kind: 'flatten', role: 'entry' })])).toEqual([]);
    expect(exitsLeftOpen(working, [program({ status: 'ended', filled: 0, detail: 'sessionEnded' })])).toEqual([]);
});

it('a stop or take trigger (its entry order closes) counts as an exit', () => {
    expect(exitsLeftOpen(working, [program({ status: 'ended', filled: 0, kind: 'trigger', role: 'entry' })]))
        .toEqual([{ code: 'TXFJ6', filled: 0, left: 12, range: false }]);
});
