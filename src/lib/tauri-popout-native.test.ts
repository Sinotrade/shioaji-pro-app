import { beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    getByLabel: vi.fn(),
    created: [] as string[],
    show: vi.fn(),
    focus: vi.fn(),
}));
vi.mock('./runtime', async importOriginal => ({ ...await importOriginal<object>(), isTauri: true }));
vi.mock('./trade', () => ({ notify: vi.fn() }));
vi.mock('./flash-focus', () => ({ reopenFlash: vi.fn(async () => true) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
    WebviewWindow: class {
        constructor(label: string) { m.created.push(label); }
        static getByLabel = m.getByLabel;
    },
}));

import { reopenFlash } from './flash-focus';
import { openFlashTiles, openPopout } from './tauri';

beforeEach(() => {
    vi.mocked(reopenFlash).mockClear();
    m.getByLabel.mockReset().mockResolvedValue(null);
    m.created.length = 0;
    m.show.mockReset();
    m.focus.mockReset();
});

it('focuses the one stable native flash window when its source is opened again', async () => {
    await openPopout('flash', 'TMF', { win: 'stable' });
    expect(m.created).toEqual(['popout-flash-stable']);

    m.getByLabel.mockResolvedValue({ show: m.show.mockResolvedValue(undefined), setFocus: m.focus.mockResolvedValue(undefined) });
    await openPopout('flash', 'TMF', { win: 'stable' });
    expect(m.created).toEqual(['popout-flash-stable']);
    expect(m.show).toHaveBeenCalledOnce();
    expect(reopenFlash).toHaveBeenCalledExactlyOnceWith('stable', 'TMF');
    expect(reopenFlash).toHaveBeenCalledBefore(m.show);
    expect(m.focus).toHaveBeenCalledOnce();

    m.getByLabel.mockResolvedValue(null);
    await openPopout('flash', 'TMF', { win: 'other-panel' });
    expect(m.created).toEqual(['popout-flash-stable', 'popout-flash-other-panel']);
});

it('閃電全開重用原生視窗也要等對應視窗鎖定', async () => {
    vi.stubGlobal('window', { screen: { availWidth: 1200, availHeight: 800 } });
    try {
        m.getByLabel.mockResolvedValue({ show: m.show, setFocus: m.focus });
        vi.mocked(reopenFlash).mockResolvedValueOnce(false);
        await openFlashTiles(['2330'], undefined, () => ({ win: 'tile' }));
        expect(m.getByLabel).toHaveBeenCalledWith('popout-flashtile-tile');
        expect(reopenFlash).toHaveBeenCalledExactlyOnceWith('tile', '2330');
        expect(m.show).not.toHaveBeenCalled();
        expect(m.focus).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllGlobals();
    }
});
