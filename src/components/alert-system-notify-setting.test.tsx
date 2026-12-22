// src/components/alert-system-notify-setting.test.tsx — #458: turning the
// option on asks for permission first; refused → stays off with a note.
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    supported: true,
    on: false,
    perm: 'default' as string,
    answer: 'granted' as string,
    set: vi.fn(),
    request: vi.fn(),
}));

vi.mock('../lib/conditional/settings', () => ({
    useConditionalSettings: () => ({ alertSystemNotify: m.on }),
    setConditionalSettings: (p: { alertSystemNotify?: boolean }) => { m.set(p); if (p.alertSystemNotify !== undefined) m.on = p.alertSystemNotify; },
}));
vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/system-notification', () => ({
    systemNotifySupported: () => m.supported,
    systemNotifyPermission: async () => m.perm,
    requestSystemNotifyPermission: async () => { m.request(); return m.answer; },
}));

const { AlertSystemNotifySetting, ALERT_SYSTEM_NOTIFY_TEXT: T } = await import('./alert-system-notify-setting');

const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
async function render() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let r!: ReactTestRenderer;
    await act(async () => { r = create(createElement(AlertSystemNotifySetting)); });
    return r;
}
const sw = (r: ReactTestRenderer) => r.root.findAll(n => n.type === 'button' && n.props.role === 'switch')[0];
async function click(r: ReactTestRenderer) { await act(async () => { sw(r)!.props.onClick(); }); }

beforeEach(() => { m.supported = true; m.on = false; m.perm = 'default'; m.answer = 'granted'; m.set.mockReset(); m.request.mockReset(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('AlertSystemNotifySetting', () => {
    it('web: no switch, says desktop only', async () => {
        m.supported = false;
        const r = await render();
        expect(sw(r)).toBeUndefined();
        expect(text(r.root)).toContain(T.desktopOnly);
    });

    it('default off; turning on asks permission, granted → on', async () => {
        const r = await render();
        expect(sw(r)!.props['aria-checked']).toBe(false);
        await click(r);
        expect(m.request).toHaveBeenCalledTimes(1);
        expect(m.set).toHaveBeenCalledWith({ alertSystemNotify: true });
    });

    it('on: reminds where the OS per-app switch lives (the App cannot read it)', async () => {
        m.on = true; m.perm = 'granted';
        const r = await render();
        expect(text(r.root)).toContain(T.osCheck);
    });

    it('denied → stays off and explains where to allow it', async () => {
        m.answer = 'denied';
        const r = await render();
        await click(r);
        expect(m.set).not.toHaveBeenCalled();
        expect(text(r.root)).toContain(T.denied);
    });

    it('dismissed prompt → stays off with a note', async () => {
        m.answer = 'default';
        const r = await render();
        await click(r);
        expect(m.set).not.toHaveBeenCalled();
        expect(text(r.root)).toContain(T.notGranted);
    });

    it('turning off never asks', async () => {
        m.on = true; m.perm = 'granted';
        const r = await render();
        await click(r);
        expect(m.request).not.toHaveBeenCalled();
        expect(m.set).toHaveBeenCalledWith({ alertSystemNotify: false });
    });

    it('on but permission later revoked → note shown', async () => {
        m.on = true; m.perm = 'denied';
        const r = await render();
        expect(text(r.root)).toContain(T.denied);
    });
});
