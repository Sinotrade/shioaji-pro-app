// renameWatchlist = POST the new list, then DELETE the old id (no rename endpoint).
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn() }));
vi.mock('../lib/runtime', () => ({ getApiBase: () => 'http://127.0.0.1:21323', isTauri: false }));
vi.mock('../lib/api', async (original) => ({
    ...await original<object>(),
    apiGet: mocks.get,
    apiPost: mocks.post,
    apiDelete: mocks.del,
}));

const { renameWatchlist } = await import('../lib/shioaji');
const old = { id: 'old', name: '舊名', contracts: [{ code: '2330', security_type: 'STK' as const, exchange: 'TSE' }] };
const created = { ...old, id: 'new', name: '新名' };

beforeEach(() => {
    mocks.get.mockReset().mockResolvedValue([old, created]).mockResolvedValueOnce([old]);
    mocks.post.mockReset().mockResolvedValue(created);
    mocks.del.mockReset().mockResolvedValue(old);
});

it('recreates the list under the new name and deletes the old id', async () => {
    expect(await renameWatchlist(old, '新名')).toEqual({ ...created, oldDeleted: true });
    expect(mocks.post).toHaveBeenCalledWith('/api/v1/watchlist', { name: '新名', contracts: old.contracts });
    expect(mocks.del.mock.calls).toEqual([['/api/v1/watchlist/old']]);
});

it('retries a failed delete of the old list once', async () => {
    mocks.del.mockRejectedValueOnce(new Error('500'));
    expect(await renameWatchlist(old, '新名')).toMatchObject({ id: 'new', oldDeleted: true });
    expect(mocks.del).toHaveBeenCalledTimes(2);
});

it('reports a kept old list instead of throwing, and never deletes the new list', async () => {
    mocks.del.mockRejectedValue(Object.assign(new Error('500'), { status: 500 }));
    expect(await renameWatchlist(old, '新名')).toEqual({ ...created, oldDeleted: false });
    expect(mocks.del.mock.calls).toEqual([['/api/v1/watchlist/old'], ['/api/v1/watchlist/old']]);
});

it('treats 404 on the retry as deleted: the first delete went through', async () => {
    mocks.del.mockRejectedValueOnce(new Error('timeout'))
        .mockRejectedValueOnce(Object.assign(new Error('404'), { status: 404 }));
    expect(await renameWatchlist(old, '新名')).toMatchObject({ oldDeleted: true });
});

it('still throws when the new list could not be created, leaving the old one alone', async () => {
    mocks.post.mockRejectedValue(new Error('500'));
    await expect(renameWatchlist(old, '新名')).rejects.toMatchObject({ reason: 'unconfirmed' });
    expect(mocks.del).not.toHaveBeenCalled();
});
