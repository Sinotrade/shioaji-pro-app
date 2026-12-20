import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import captured from './fixtures/native-simulation-event-id-1.7.6.json';
import type { OrderEventReport } from './order-report';

// Drives the real stream.ts order_event handler (not a copied helper): the
// SSE frame is parsed, admitted through the event_id ledger and fanned out.
const m = vi.hoisted(() => ({ base: 'http://fixture.invalid', simulation: true as boolean | undefined }));
vi.mock('./runtime', () => ({ getApiBase: () => m.base, getStreamBase: () => m.base }));
vi.mock('./api', () => ({ apiPost: vi.fn() }));
vi.mock('./server-info-store', () => ({ forgetServerInfo: vi.fn(), knownServerInfo: () => (m.simulation === undefined ? undefined : { simulation: m.simulation }) }));

type Listener = (event: { data: string }) => void;
class FakeEventSource {
    static last: FakeEventSource | null = null;
    listeners = new Map<string, Listener[]>();
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) { FakeEventSource.last = this; }
    addEventListener(name: string, listener: Listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]); }
    close() {}
    emit(name: string, data: unknown) { for (const l of this.listeners.get(name) ?? []) l({ data: JSON.stringify(data) }); }
}

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    m.base = 'http://fixture.invalid'; m.simulation = true;
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function connect() {
    const stream = await import('./stream');
    const seen: OrderEventReport[] = [];
    stream.onOrderEvent(r => seen.push(r));
    stream.ensureStream();
    return { seen, source: FakeEventSource.last! };
}

it('fans out each captured 1.7.6 report once and drops a redelivered event_id', async () => {
    const { seen, source } = await connect();
    for (const frame of captured.events) source.emit('order_event', frame);
    for (const frame of captured.events) source.emit('order_event', frame);
    expect(seen).toHaveLength(captured.events.length);
    expect(seen.map(r => r.eventId)).toEqual(captured.events.map(e => (e.data as unknown as Record<string, { event_id: string }>)[e.state]!.event_id));
});

it('keeps reports with an empty (historical/pre-1.7.6) event_id', async () => {
    const { seen, source } = await connect();
    const frame = { state: 'StockDeal', data: { StockDeal: { event_id: '', trade_id: 'x', code: '2330', price: 1, quantity: 1 } } };
    source.emit('order_event', frame); source.emit('order_event', frame);
    expect(seen).toHaveLength(2);
});

it('takes a report the host sent twice once, and two that only look alike twice (#561)', async () => {
    const { seen, source } = await connect();
    let n = 0;
    const emit = (frame: object, later = 8) => { vi.advanceTimersByTime(later); source.emit('order_event', frame); };
    const count = (...frames: [object, number?][]) => { const before = seen.length; frames.forEach(f => emit(...f)); return seen.length - before; };
    const report = (op: string, code: string, ts: number | undefined, order = {}, status = {}) => ({ state: 'StockOrder', data: { StockOrder: {
        event_id: `v1:o:1:${++n}`, operation: { op_type: op, op_code: code, op_msg: '' }, order: { id: 'x', seqno: '7', ordno: 'A1', action: 'Buy', price: 10, quantity: 5, ...order },
        status: { id: 'x', exchange_ts: ts, order_quantity: 5, cancel_quantity: 0, modified_price: 0, ...status }, contract: { code: '2330' } } } });
    const deal = (exchange_seq: string | undefined, ts = 1789200000, event_id = `v1:d:1:${++n}`) => ({ state: 'StockDeal', data: { StockDeal: { event_id, trade_id: 'x', code: '2330', price: 1, quantity: 1, exchange_seq, ts } } });
    for (const [op, code] of [['New', '00'], ['New', '99'], ['Cancel', '00'], ['Cancel', '88'], ['UpdatePrice', '00'], ['UpdateQty', '00'], ['Reject', '00']] as const) {
        for (const ts of [1789200000, 0, undefined]) expect(count([report(op, code, ts), 1000], [report(op, code, ts)]), `${op} ${code} ${ts}`).toBe(1);
        // also when the copy comes late
        expect(count([report(op, code, 1789200001), 1000], [report(op, code, 1789200001), 60_000])).toBe(1);
    }
    // two changes
    expect(count([report('UpdatePrice', '00', 1789200002, {}, { modified_price: 11 }), 1000], [report('UpdatePrice', '00', 1789200002, {}, { modified_price: 12 })],
        [report('UpdatePrice', '00', 1789200002.2, {}, { modified_price: 11 })])).toBe(3);
    expect(count([report('UpdateQty', '00', 1789200003, {}, { order_quantity: 4, cancel_quantity: 1 }), 1000], [report('UpdateQty', '00', 1789200003, {}, { order_quantity: 3, cancel_quantity: 1 })])).toBe(2);
    expect(count([report('Cancel', '88', 1789200004), 1000], [report('Cancel', '88', 1789200004.3)])).toBe(2);
    // another order
    expect(count([report('New', '00', 0, { id: 'y' }), 1000], [report('New', '00', 0, { id: 'z' })])).toBe(2);
    // fills: exchange_seq decides
    expect(count([deal('1'), 1000], [deal('1')], [deal('1', 1789200000, '')], [deal('2')], [deal(undefined)], [deal(undefined)])).toBe(4);
});

it('does not treat the same event_id from another environment as a duplicate', async () => {
    const { seen, source } = await connect();
    const frame = captured.events[0]!;
    source.emit('order_event', frame);
    m.simulation = false; // same base restarted in production mode
    source.emit('order_event', frame);
    m.base = 'http://other.invalid';
    source.emit('order_event', frame);
    expect(seen).toHaveLength(3);
});
