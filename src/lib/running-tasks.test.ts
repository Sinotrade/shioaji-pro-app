import { expect, it, vi } from 'vitest';

vi.mock('./runtime', () => ({ getApiBase: () => 'running-tasks-test' }));
const load = async () => { vi.resetModules(); return import('./running-tasks'); };

it('one window sees what runs in another, until it stops', async () => {
    const popout = await load();
    const main = await load();
    const stopCombo = popout.startRunningTask('組合單到價');
    const stopGrid = main.startRunningTask('鋪單跟隨');
    await vi.waitFor(() => expect([...main.getRunningTasks()].sort()).toEqual(['組合單到價', '鋪單跟隨'].sort()));
    const reloaded = await load(); // asks what is running
    await vi.waitFor(() => expect(reloaded.getRunningTasks()).toHaveLength(2));
    stopCombo();
    stopCombo();
    await vi.waitFor(() => expect(main.getRunningTasks()).toEqual(['鋪單跟隨']));
    stopGrid();
    expect(main.getRunningTasks()).toEqual([]);
});
