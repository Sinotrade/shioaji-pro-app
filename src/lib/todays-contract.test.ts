import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractBase } from './types/contract';

const m = vi.hoisted(() => ({ resolve: vi.fn(), prime: vi.fn() }));
vi.mock('./shioaji', () => ({ resolveContract: m.resolve }));
vi.mock('./contracts-cache', () => ({ primeContract: m.prime }));
import { CONTRACT_WAIT_MS, todaysContract } from './todays-contract';

let n = 0;
let old: ContractBase;
const copy = () => ({ code: `35${++n}`, security_type: 'STK', exchange: 'TSE', limit_down: 18, update_date: '2026-10-07' }) as unknown as ContractBase;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-08T10:00:00+08:00')); m.resolve.mockReset(); m.prime.mockReset(); old = copy(); });
afterEach(() => { vi.useRealTimers(); });

it('yesterday\'s copy is read again, today\'s is not', async () => {
    const fresh = { ...old, limit_down: 17, update_date: '2026-10-08', disposition_match_interval_min: 5 };
    m.resolve.mockResolvedValue(fresh);
    expect(await todaysContract(old)).toMatchObject({ limit_down: 17, disposition_match_interval_min: 5 });
    expect(m.prime).toHaveBeenCalledWith(fresh);
    m.resolve.mockClear();
    const today = { ...old, update_date: '2026/10/08' } as unknown as ContractBase;
    expect(await todaysContract(today)).toBe(today);
    expect(m.resolve).not.toHaveBeenCalled();
});
it('a failed or slow read does not hold the order up', async () => {
    m.resolve.mockRejectedValue(new Error('offline'));
    expect(await todaysContract(old)).toBe(old);
    old = copy();
    m.resolve.mockReturnValue(new Promise(() => undefined));
    const read = todaysContract(old);
    await vi.advanceTimersByTimeAsync(CONTRACT_WAIT_MS);
    expect(await read).toBe(old);
});
it('one order waits once: a stop asks twice, and a late answer still updates the App', async () => {
    let answer!: (c: unknown) => void;
    m.resolve.mockReturnValue(new Promise(done => { answer = done; }));
    const first = todaysContract(old);
    await vi.advanceTimersByTimeAsync(CONTRACT_WAIT_MS);
    expect(await first).toBe(old);
    const second = todaysContract(old);
    await vi.advanceTimersByTimeAsync(0);
    expect(await second).toBe(old);
    expect(m.resolve).toHaveBeenCalledOnce();
    const fresh = { ...old, limit_down: 17, update_date: '2026-10-08' };
    answer(fresh);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.prime).toHaveBeenCalledWith(fresh);
    expect(await todaysContract(old)).toMatchObject({ limit_down: 17 });
    m.resolve.mockResolvedValue(fresh);
    await vi.advanceTimersByTimeAsync(10_000);
    await todaysContract(old);
    expect(m.resolve).toHaveBeenCalledTimes(2);
});
