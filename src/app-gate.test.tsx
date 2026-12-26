import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    load: vi.fn(),
    focus: vi.fn(async () => undefined),
    search: '',
    label: null as string | null,
}));

vi.mock('./App', () => ({ default: () => 'APP' }));
vi.mock('./components/onboarding-setup', () => ({ OnboardingSetup: () => 'ONBOARDING' }));
vi.mock('./lib/tauri', () => ({ isTauri: true, loadDesktopSettings: mocks.load }));
vi.mock('./lib/window-role', async (importOriginal) => {
    const real = await importOriginal<typeof import('./lib/window-role')>();
    return {
        ...real,
        isChildWindow: () => real.isChildWindow(mocks.search, mocks.label),
        focusMainWindow: mocks.focus,
    };
});

import { AppGate } from './app-gate';
import { cacheDesktopConfigured } from './lib/desktop-setup-state';

class MemoryStorage {
    private data = new Map<string, string>();
    getItem(key: string) { return this.data.get(key) ?? null; }
    setItem(key: string, value: string) { this.data.set(key, value); }
    removeItem(key: string) { this.data.delete(key); }
}

let view: ReactTestRenderer | undefined;
const text = () => JSON.stringify(view?.toJSON() ?? null);

async function mount() {
    await act(async () => { view = create(createElement(AppGate)); });
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', new MemoryStorage());
    const target = new EventTarget();
    vi.stubGlobal('window', Object.assign(target, { location: { search: '', reload: vi.fn() } }));
    mocks.search = '';
    mocks.label = null;
    mocks.load.mockReset();
});
afterEach(async () => {
    await act(async () => view?.unmount());
    view = undefined;
    vi.unstubAllGlobals();
});

describe('child windows never read settings.json', () => {
    it.each([
        ['?popout=chart&code=2330', null],
        ['?popout=traypanel', 'tray'],
        ['?popout=flash&code=TXFR1', 'popout-flashtile-3'],
        ['', 'popout-chart-9'], // native child window without the query
    ])('%s (%s) renders the app from the non-secret flag', async (search, label) => {
        mocks.search = search;
        mocks.label = label;
        cacheDesktopConfigured(true);
        await mount();
        expect(text()).toContain('APP');
        expect(mocks.load).not.toHaveBeenCalled();
    });

    it('shows the main-window setup notice until the main window finishes setup', async () => {
        mocks.search = '?popout=traypanel';
        mocks.label = 'tray';
        await mount();
        expect(text()).toContain('請在主視窗完成設定');
        expect(text()).not.toContain('APP');
        expect(mocks.load).not.toHaveBeenCalled();

        await act(async () => view!.root.findByType('button').props.onClick());
        expect(mocks.focus).toHaveBeenCalledTimes(1);

        // the main window saves keys → only the boolean is published
        await act(async () => { cacheDesktopConfigured(true); });
        expect(text()).toContain('APP');
        expect(localStorage.getItem('sj-desktop-configured')).toBe('true');
    });

    it('treats a published "not configured" flag as setup pending', async () => {
        mocks.search = '?popout=chart';
        cacheDesktopConfigured(false);
        await mount();
        expect(text()).toContain('請在主視窗完成設定');
        expect(mocks.load).not.toHaveBeenCalled();
    });
});

describe('reused hidden tray window', () => {
    it.each(['focus', 'visibilitychange'])(
        're-reads the flag on %s without relying on a storage event',
        async (trigger) => {
            mocks.search = '?popout=traypanel';
            mocks.label = 'tray';
            const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
            vi.stubGlobal('document', doc);
            await mount();
            expect(text()).toContain('請在主視窗完成設定');

            // Another window wrote the flag, but no storage/custom event
            // reached this hidden WebView.
            localStorage.setItem('sj-desktop-configured', 'true');
            expect(text()).toContain('請在主視窗完成設定');

            await act(async () => {
                if (trigger === 'focus') window.dispatchEvent(new Event('focus'));
                else doc.dispatchEvent(new Event('visibilitychange'));
            });
            expect(text()).toContain('APP');
            expect(mocks.load).not.toHaveBeenCalled();
        },
    );
});

describe('main window still loads settings', () => {
    it('shows a zh-TW error with retry instead of a blank page or setup when the read fails', async () => {
        mocks.label = 'main';
        mocks.load.mockRejectedValueOnce(new Error('store unavailable'));
        await mount();
        expect(text()).toContain('無法讀取本機設定');
        expect(text()).not.toContain('ONBOARDING');
        expect(text()).not.toContain('APP');

        mocks.load.mockResolvedValueOnce({ configured: true });
        await act(async () => view!.root.findByType('button').props.onClick());
        // Bootstrap also stopped on the shared rejection. Retry must re-enter it.
        expect(window.location.reload).toHaveBeenCalledTimes(1);
        expect(mocks.load).toHaveBeenCalledTimes(1);

        await act(async () => view!.unmount());
        await mount();
        expect(mocks.load).toHaveBeenCalledTimes(2);
        expect(text()).toContain('APP');
    });

    it('opens the dashboard when keys exist', async () => {
        mocks.label = 'main';
        mocks.load.mockResolvedValue({ configured: true });
        await mount();
        expect(mocks.load).toHaveBeenCalledTimes(1);
        expect(text()).toContain('APP');
    });

    it('opens first-run setup when keys are missing', async () => {
        mocks.label = 'main';
        mocks.load.mockResolvedValue({ configured: false });
        await mount();
        expect(mocks.load).toHaveBeenCalledTimes(1);
        expect(text()).toContain('ONBOARDING');
    });
});
