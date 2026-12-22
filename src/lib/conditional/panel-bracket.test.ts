// src/lib/conditional/panel-bracket.test.ts — 括號單 from the panel (#226):
// rules and derived prices are refused before anything is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../test/server-mode-confirmed';

const m = vi.hoisted(() => ({ place: vi.fn(), host: vi.fn(), register: vi.fn(), add: vi.fn(), env: 'http://x|simulation' as string | null }));
vi.mock('../bracket', () => ({ ensureBracketHost: m.host, registerBracket: m.register, registrationFailureText: (e: unknown) => String(e) }));
vi.mock('../protection-env', () => ({ currentProtectionEnv: () => m.env }));
vi.mock('../trade', () => ({ notify: vi.fn(), placeQuickOrder: m.place }));
vi.mock('../trigger-engine', () => ({ addTrigger: m.add }));

const { placePanelBracket } = await import('./panel-bracket');
const STK = { code: '1234', security_type: 'STK', exchange: 'TSE' };
const TXF = { code: 'TXFJ6', security_type: 'FUT', exchange: 'TAIFEX', tick: 1 };
const A = { account_type: 'F', broker_id: 'b', account_id: 'a', person_id: '', signed: true, username: '' };
const plan = { tiers: [{ quantity: 1, takeTicks: 10 }], stopTicks: 40, trail: null, breakeven: null };

beforeEach(() => {
    for (const f of [m.place, m.host, m.register, m.add]) f.mockReset();
    m.place.mockResolvedValue({ order: { id: 'o1', seqno: '1' }, contract: { code: 'TXFJ6' } });
    m.env = 'http://x|simulation';
});

describe('placePanelBracket', () => {
    it('a stop that would be ≤ 0 is refused before sending', async () => {
        const r = await placePanelBracket({ contract: STK as never, account: A as never, action: 'Buy', entry: { type: 'LMT', price: 1 },
            plan: { ...plan, stopTicks: 200 }, refPrice: 1 });
        expect(r).toEqual({ error: expect.stringContaining('停損價小於等於 0') });
        expect(m.place).not.toHaveBeenCalled();
    });

    it('invalid rules are refused before sending', async () => {
        const r = await placePanelBracket({ contract: TXF as never, account: A as never, action: 'Buy', entry: { type: 'MKT' },
            plan: { ...plan, tiers: [{ quantity: 1, takeTicks: null }] }, refPrice: 48000 });
        expect(r).toEqual({ error: expect.stringContaining('移動停損') });
        expect(m.place).not.toHaveBeenCalled();
    });

    it('sends the entry, then registers each tier; the entry never goes out in another environment', async () => {
        expect(await placePanelBracket({ contract: TXF as never, account: A as never, action: 'Buy', entry: { type: 'LMT', price: 48150 },
            plan, refPrice: 48150 })).toBe('placed');
        expect(m.host).toHaveBeenCalledTimes(1);
        expect(m.register).toHaveBeenCalledTimes(1);
        const opts = m.place.mock.calls[0]![4] as { beforeSend: () => void; source: string; orderType: string };
        expect([opts.source, opts.orderType]).toEqual(['manual', 'ROD']);
        m.env = 'http://x|production';
        expect(() => opts.beforeSend()).toThrow('已切換');
    });
});

describe('placePanelBracket — 時間出場', () => {
    const at = (h: number, mi: number) => Date.UTC(2026, 9, 8, h - 8, mi); // Thu 2026-10-08, Taipei
    const S = { ...A, account_type: 'S' };
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(13, 0)); });
    afterEach(() => { vi.useRealTimers(); });
    const send = (contract: unknown, timeExit: { at: number } | { afterMin: number }, entry: unknown = { type: 'MKT' }) => placePanelBracket({
        contract: contract as never, account: (contract === STK ? S : A) as never, action: 'Buy', entry: entry as never, plan: { ...plan, timeExit }, refPrice: 48000 });

    it('a time that takes no market order is refused before the entry goes out', async () => {
        expect(await send(STK, { at: at(13, 25) })).toEqual({ error: expect.stringContaining('集合競價') });
        expect(await send(TXF, { at: at(13, 45) })).toEqual({ error: expect.stringContaining('不在交易時段') });
        expect(await send({ ...TXF, last_trading_date: '2026-10-08' }, { at: at(13, 30) })).toEqual({ error: expect.stringContaining('最後交易日') });
        expect(await send(TXF, { at: at(12, 59) })).toEqual({ error: expect.stringContaining('已過') });
        expect(await send(TXF, { afterMin: 45 })).toEqual({ error: expect.stringContaining('13:45') });
        expect(await send(STK, { afterMin: 25 })).toEqual({ error: expect.stringContaining('集合競價') });
        expect(m.place).not.toHaveBeenCalled();
        expect(await send(TXF, { afterMin: 44 })).toBe('placed');
        expect(await send(STK, { at: at(13, 24) })).toBe('placed');
    });

    it('a 觸價 entry with 成交後 N 分鐘 is not judged now (checked when it fills)', async () => {
        m.add.mockResolvedValue({ id: 't' });
        expect(await send(TXF, { afterMin: 60 }, { type: 'touch', price: 48100, condition: 'above', send: { type: 'MKP' }, validity: { type: 'today', until: at(13, 45) } })).toBe('trigger');
    });

    it('the order confirmation stayed open past the time: the entry is not sent', async () => {
        await send(TXF, { at: at(13, 20) });
        const { beforeSend } = m.place.mock.calls[0]![4] as { beforeSend: () => void };
        expect(beforeSend).not.toThrow();
        vi.setSystemTime(at(13, 21));
        expect(beforeSend).toThrow(/已過/);
    });
});
