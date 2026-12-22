import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ base: 'http://fixture.invalid' }));
vi.mock('./runtime', () => ({ getApiBase: () => m.base }));
type Handler = (event: { data: unknown }) => void;
class FakeChannel {
    static all: FakeChannel[] = [];
    handlers: Handler[] = [];
    constructor(public name: string) { FakeChannel.all.push(this); }
    addEventListener(_: string, handler: Handler) { this.handlers.push(handler); }
    postMessage(data: unknown) { for (const peer of [...FakeChannel.all]) if (peer !== this && peer.name === this.name) peer.handlers.forEach(h => h({ data })); }
    close() {}
}
const A = { account_type: 'F', broker_id: 'fixture', account_id: 'a' };
const B = { ...A, account_id: 'b' };
const unknown = () => Object.assign(new Error('逾時'), { mutationOutcomeUnknown: true });
const load = () => import('./qty-change-guard');
beforeEach(() => {
    vi.resetModules(); FakeChannel.all = []; vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('after an unknown result the same order refuses another change, with the reason, until its report arrives', async () => {
    const g = await load();
    const send = vi.fn(async () => { throw unknown(); });
    await expect(g.guardQtyChange(A, 'o1', 0, send)).rejects.toMatchObject({ mutationOutcomeUnknown: true });
    await expect(g.guardQtyChange(A, 'o1', 0, send)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('上一次改量') });
    expect(send).toHaveBeenCalledTimes(1);
    await g.guardQtyChange(A, 'o2', 0, async () => 'sent'); // other orders are free
    g.settleQtyChange({ kind: 'order', id: 'o1', opType: 'UpdateQty' });
    await expect(g.guardQtyChange(A, 'o1', 0, async () => 'sent')).resolves.toBe('sent');
});

it('a refused or never sent change does not lock', async () => {
    const g = await load();
    await expect(g.guardQtyChange(A, 'o1', 0, async () => { throw new Error('400 數量錯誤'); })).rejects.toThrow('400');
    await expect(g.guardQtyChange(A, 'o1', 0, async () => { throw Object.assign(new Error('x'), { mutationNotStarted: true }); })).rejects.toThrow('x');
    await expect(g.guardQtyChange(A, 'o1', 0, async () => 'sent')).resolves.toBe('sent');
});

it('an update settles it when it shows the reduction, or started 5 s after the unknown result', async () => {
    const g = await load();
    const lock = () => g.guardQtyChange(A, 'o1', 1, async () => { throw unknown(); }).catch(() => undefined);
    const locked = () => g.guardQtyChange(A, 'o1', 1, async () => 'sent').then(() => false, () => true);
    const update = async (account: typeof A, startedAt: number, cancelled: number | string | undefined) => {
        g.settleQtyChangesByUpdate(account, startedAt, id => (id === 'o1' ? cancelled : undefined));
        return locked();
    };
    await lock();
    expect(await update(A, 999_999, 2)).toBe(true); // started before: it may not have seen it
    expect(await update(B, 1_009_000, 2)).toBe(true); // another account
    expect(await update(A, 1_000_001, 1)).toBe(true); // the broker may not have applied it yet
    expect(await update(A, 1_000_001, '1.0')).toBe(true);
    expect(await update(A, 1_000_001, undefined)).toBe(true); // not listed
    expect(await update(A, 1_000_001, 2)).toBe(false);
    await lock();
    expect(await update(A, 1_004_999, 1)).toBe(true);
    expect(await update(A, 1_005_000, 1)).toBe(false);
});

it.each([['UpdateQty', false], ['Cancel', false], ['UpdatePrice', true], ['New', true], ['Reject', true]])('a %s report of the order keeps it locked: %s', async (opType, kept) => {
    const g = await load();
    await g.guardQtyChange(A, 'o1', 0, async () => { throw unknown(); }).catch(() => undefined);
    g.settleQtyChange({ kind: 'order', id: 'o1', opType });
    expect(await g.guardQtyChange(A, 'o1', 0, async () => 'sent').then(() => false, () => true)).toBe(kept);
});

it('holds in every window, also one opened later, and is lifted in all of them', async () => {
    const main = await load();
    vi.resetModules();
    const popout = await load();
    await popout.guardQtyChange(A, 'o1', 0, async () => { throw unknown(); }).catch(() => undefined);
    await expect(main.guardQtyChange(A, 'o1', 0, async () => 'sent')).rejects.toThrow('上一次改量');
    vi.resetModules();
    const later = await load();
    await expect(later.guardQtyChange(A, 'o1', 0, async () => 'sent')).rejects.toThrow('上一次改量');
    main.settleQtyChange({ kind: 'order', id: 'o1', opType: 'UpdateQty' });
    await expect(later.guardQtyChange(A, 'o1', 0, async () => 'sent')).resolves.toBe('sent');
    await expect(popout.guardQtyChange(A, 'o1', 0, async () => 'sent')).resolves.toBe('sent');
});
