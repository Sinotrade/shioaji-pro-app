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
    await expect(g.guardQtyChange(A, 'o1', send)).rejects.toMatchObject({ mutationOutcomeUnknown: true });
    await expect(g.guardQtyChange(A, 'o1', send)).rejects.toMatchObject({ mutationNotStarted: true, message: expect.stringContaining('上一次改量') });
    expect(send).toHaveBeenCalledTimes(1);
    await g.guardQtyChange(A, 'o2', async () => 'sent'); // other orders are free
    g.settleQtyChange('o1');
    await expect(g.guardQtyChange(A, 'o1', async () => 'sent')).resolves.toBe('sent');
});

it('a refused or never sent change does not lock', async () => {
    const g = await load();
    await expect(g.guardQtyChange(A, 'o1', async () => { throw new Error('400 數量錯誤'); })).rejects.toThrow('400');
    await expect(g.guardQtyChange(A, 'o1', async () => { throw Object.assign(new Error('x'), { mutationNotStarted: true }); })).rejects.toThrow('x');
    await expect(g.guardQtyChange(A, 'o1', async () => 'sent')).resolves.toBe('sent');
});

it('only an update of that account that started after the unknown result settles it', async () => {
    const g = await load();
    await g.guardQtyChange(A, 'o1', async () => { throw unknown(); }).catch(() => undefined);
    const locked = () => g.guardQtyChange(A, 'o1', async () => 'sent').then(() => false, () => true);
    g.settleQtyChangesByUpdate(A, 999_999);
    expect(await locked()).toBe(true);
    g.settleQtyChangesByUpdate(B, 1_000_001);
    expect(await locked()).toBe(true);
    g.settleQtyChangesByUpdate(A, 1_000_001);
    expect(await locked()).toBe(false);
});

it('holds in every window, also one opened later, and is lifted in all of them', async () => {
    const main = await load();
    vi.resetModules();
    const popout = await load();
    await popout.guardQtyChange(A, 'o1', async () => { throw unknown(); }).catch(() => undefined);
    await expect(main.guardQtyChange(A, 'o1', async () => 'sent')).rejects.toThrow('上一次改量');
    vi.resetModules();
    const later = await load();
    await expect(later.guardQtyChange(A, 'o1', async () => 'sent')).rejects.toThrow('上一次改量');
    main.settleQtyChange('o1');
    await expect(later.guardQtyChange(A, 'o1', async () => 'sent')).resolves.toBe('sent');
    await expect(popout.guardQtyChange(A, 'o1', async () => 'sent')).resolves.toBe('sent');
});
