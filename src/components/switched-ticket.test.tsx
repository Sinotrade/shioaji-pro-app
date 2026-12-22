// 閃電面板切到「一般」，表單下面的五檔要和表單同一個單位：盤中零股看零股的五檔，不拿整股墊底
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from '../lib/types/contract';
import type { StockOrderLot } from '../lib/types/order';

const m = vi.hoisted(() => ({ lot: (_: string) => {}, odd: undefined as unknown, oddCodes: [] as string[] }));
vi.mock('./order-ticket', () => ({ OrderTicket: ({ onLotChange }: { onLotChange: (lot: string) => void }) => { m.lot = onLotChange; return null; } }));
vi.mock('../hooks/use-stream', () => ({ useStreamStatus: () => 'live', useQuote: (code: string | null, o?: { oddLot?: boolean }) => {
    if (o?.oddLot) { if (code) m.oddCodes.push(code); return code ? m.odd : undefined; }
    return { bidask: { code: '2330', bid_price: ['600'], bid_volume: [77], ask_price: ['601'], ask_volume: [88] } };
} }));
vi.mock('../lib/contracts-cache', () => ({ useContract: () => undefined }));
vi.mock('../lib/shioaji', () => ({ fetchSnapshots: async () => [] }));
import { SwitchedTicket } from './switched-ticket';

const stk = { code: '2330', name: '示範', security_type: 'STK', exchange: 'TSE', reference: 600, limit_up: 660, limit_down: 540 } as unknown as ContractInfo;
const text = (n: ReactTestInstance): string => n.children.map(c => (typeof c === 'string' ? c : text(c))).join('');
let view: ReactTestRenderer;
const caption = () => view.root.findAll(n => n.props['data-testid'] === 'switched-ticket-depth-caption').map(text)[0];
const use = async (lot: StockOrderLot) => { await act(async () => { m.lot(lot); }); };

beforeEach(async () => {
    m.odd = undefined; m.oddCodes = [];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await act(async () => { view = create(createElement(SwitchedTicket, { contract: stk, onPlaced: vi.fn(), draft: { current: null } })); });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it('whole lots: the whole-lot book, no label, no odd-lot subscription', () => {
    expect(text(view.root)).toContain('600');
    expect(text(view.root)).toContain('77');
    expect(caption()).toBeUndefined();
    expect(m.oddCodes).toEqual([]);
});

it('盤中零股: only odd-lot prices, labelled; empty until they arrive', async () => {
    await use('IntradayOdd');
    expect(caption()).toBe('盤中零股五檔（股）');
    expect(m.oddCodes).toContain('2330');
    for (const lotValue of ['600', '601', '77', '88']) expect(text(view.root)).not.toContain(lotValue);
    m.odd = { bidask: { code: '2330', bid_price: ['598'], bid_volume: [321], ask_price: ['603'], ask_volume: [45] } };
    await act(async () => { view.update(createElement(SwitchedTicket, { contract: { ...stk }, onPlaced: vi.fn(), draft: { current: null } })); });
    expect(text(view.root)).toContain('598');
    expect(text(view.root)).toContain('321');
    expect(text(view.root)).not.toContain('77');
});

it('盤後零股 has no book of its own: the whole-lot one, and the label says so', async () => {
    await use('Odd');
    expect(caption()).toBe('整股五檔（張）・盤後零股沒有五檔');
    expect(text(view.root)).toContain('600');
    await use('Common');
    expect(caption()).toBeUndefined();
});
