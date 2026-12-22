// #660 每個視窗跟著商品異動重讀自己用到的商品；讀不到會再試
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractInfo } from './types/contract';
const m = vi.hoisted(() => ({ resolve: vi.fn(), emit: undefined as undefined | ((e: unknown) => void) }));
vi.mock('./shioaji', () => ({ resolveContract: m.resolve }));
vi.mock('./stream', () => ({ registerCodeAlias: vi.fn(), onContractEvent: (l: (e: unknown) => void) => { m.emit = l; return () => { m.emit = undefined; }; } }));
vi.mock('./tick-bands', () => ({ prefetchTickBands: vi.fn() }));
import { getCachedContract, primeContract, refreshCachedContracts } from './contracts-cache';
import { startContractRefresh } from './contract-refresh';

const c = (code: string, security_type: string, reference: number) => ({ code, security_type, target_code: null, reference, limit_up: reference * 1.1, limit_down: reference * 0.9 }) as unknown as ContractInfo;
const event = (security_type: string | null, patch = {}) => m.emit!({ region: 'TW', security_type, base_changed: false, info_changed: true, ...patch });
const asked = () => m.resolve.mock.calls.map(x => x[0]);
let stop: () => void;

beforeEach(() => {
    vi.useFakeTimers();
    m.resolve.mockReset();
    primeContract(c('TXFR1', 'FUT', 100));
    primeContract(c('2330', 'STK', 100));
    stop = startContractRefresh();
});
afterEach(() => { stop(); vi.useRealTimers(); });

it('a futures event re-reads the futures this window holds, once for a burst', async () => {
    m.resolve.mockResolvedValue(c('TXFR1', 'FUT', 200));
    event('FUT'); event('FUT');
    await vi.advanceTimersByTimeAsync(300);
    expect(asked()).toEqual(['TXFR1']);
    expect(getCachedContract('TXFR1')).toMatchObject({ reference: 200, limit_up: 220.00000000000003 });
});

it('a reconnect or maintenance (no type) re-reads everything; an event without changes nothing', async () => {
    m.resolve.mockImplementation(async (code: string, type: string) => c(code, type, 300));
    event(null, { info_changed: false });
    await vi.advanceTimersByTimeAsync(300);
    expect(asked()).toEqual([]);
    event(null, { action: 'RECONNECT', base_changed: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(asked().sort()).toEqual(['2330', 'TXFR1']);
});

it('a failed read is retried until it answers, also when another type changes meanwhile', async () => {
    m.resolve.mockRejectedValue(new Error('503'));
    event('FUT');
    await vi.advanceTimersByTimeAsync(300);
    m.resolve.mockImplementation(async (code: string, type: string) => { if (type === 'FUT' && m.resolve.mock.calls.length < 4) throw new Error('503'); return c(code, type, 200); });
    event('STK');
    await vi.advanceTimersByTimeAsync(300);
    expect(getCachedContract('TXFR1')!.reference).toBe(100);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked()).toEqual(['TXFR1', '2330', 'TXFR1']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getCachedContract('TXFR1')!.reference).toBe(200);
    expect(asked()).toHaveLength(4); // 讀到就停
});

it('a delisted contract (404) is not asked again', async () => {
    m.resolve.mockRejectedValue(Object.assign(new Error('404'), { status: 404 }));
    event('FUT');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asked()).toEqual(['TXFR1']);
});

it('the same content keeps the object; a late answer of an older read does not win', async () => {
    const before = getCachedContract('TXFR1');
    m.resolve.mockResolvedValue({ ...before });
    await refreshCachedContracts('FUT');
    expect(getCachedContract('TXFR1')).toBe(before);
    let late!: (v: ContractInfo) => void;
    m.resolve.mockReturnValueOnce(new Promise(r => { late = r; })).mockResolvedValueOnce(c('TXFR1', 'FUT', 200));
    const old = refreshCachedContracts('FUT');
    await refreshCachedContracts('FUT');
    late(c('TXFR1', 'FUT', 150));
    expect(await old).toEqual([]);
    expect(getCachedContract('TXFR1')!.reference).toBe(200);
});
