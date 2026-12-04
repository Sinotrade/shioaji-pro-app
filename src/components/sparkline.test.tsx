// Sparkline data: the closes load once, the live price extends the curve one point a
// minute (no kbars polling), and a flat price is not drawn in the up color.
import { createElement, type ComponentProps } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractBase } from '../lib/types/contract';
import { Sparkline } from './sparkline';

const mocks = vi.hoisted(() => ({ kbars: vi.fn() }));
vi.mock('../lib/shioaji', () => ({ fetchKbars: mocks.kbars }));
vi.mock('../lib/theme-store', () => ({ useThemeSettings: () => ({}), themeKey: () => 'dark' }));
vi.mock('../theme.css', () => ({
    vars: { color: { up: 'var(--up)', down: 'var(--down)', flat: 'var(--flat)', mutedForeground: 'var(--muted)' } },
}));

// the last stroke of the current frame is the price line (the baseline is stroked first)
let line: { points: number; color: string } | null = null;
let points = 0;
const ctx = {
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineJoin: '',
    setTransform() {},
    setLineDash() {},
    clearRect() {
        line = null;
    },
    beginPath() {
        points = 0;
    },
    moveTo() {
        points = 1;
    },
    lineTo() {
        points++;
    },
    stroke() {
        line = { points, color: ctx.strokeStyle };
    },
};

const kbars = (closes: number[]) => ({ datetime: closes.map(() => '2026-12-04 09:00:00'), Close: closes });
const contract = (code: string) => ({ code }) as ContractBase;

describe('Sparkline', () => {
    let renderer: ReactTestRenderer | null = null;
    const el = (props: ComponentProps<typeof Sparkline>) => createElement(Sparkline, props);
    const mount = (props: ComponentProps<typeof Sparkline>) =>
        act(async () => {
            renderer = create(el(props), {
                createNodeMock: () => ({ clientWidth: 64, width: 0, height: 0, getContext: () => ctx }),
            });
        });

    beforeEach(() => {
        line = null;
        mocks.kbars.mockReset();
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        vi.stubGlobal('window', { devicePixelRatio: 1 });
        vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => name }));
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
            cb(0);
            return 1;
        });
        vi.stubGlobal('cancelAnimationFrame', () => undefined);
    });
    afterEach(() => {
        act(() => renderer?.unmount());
        renderer = null;
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('loads the closes once and extends the curve from the live price, one point a minute', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('GROW');
        await mount({ contract: c });
        expect(line?.points).toBe(2);

        // a moving price over a full cache TTL: no refetch, the curve grows one close a minute
        for (const v of [12, 13, 14, 15, 16]) {
            act(() => renderer!.update(el({ contract: c, last: v })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
        }
        expect(mocks.kbars).toHaveBeenCalledTimes(1);
        expect(line?.points).toBe(8);
    });

    it('does not grow while the price stays put (closed market)', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('CLOSED');
        await mount({ contract: c, last: 11 });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
        });
        expect(mocks.kbars).toHaveBeenCalledTimes(1);
        expect(line?.points).toBe(3);

        act(() => renderer!.update(el({ contract: c, last: 12 })));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(60_000);
        });
        expect(line?.points).toBe(4);

        // traded, then the market closed with the app open: no repeat closes all night
        await act(async () => {
            await vi.advanceTimersByTimeAsync(30 * 60_000);
        });
        expect(line?.points).toBe(4);
    });

    it('draws at most 90 evenly spaced points plus the live price, loaded and appended alike', async () => {
        mocks.kbars.mockResolvedValue(kbars(Array.from({ length: 300 }, (_, i) => 100 + i)));
        const c = contract('LONG');
        await mount({ contract: c, last: 500 });
        expect(line?.points).toBe(91);

        for (let v = 501; v < 601; v++) {
            act(() => renderer!.update(el({ contract: c, last: v })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
        }
        expect(line?.points).toBe(91);
    });

    it('stops its minute timer on unmount, even after a price move the last tick has not seen', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('UNMOUNT');
        await mount({ contract: c, last: 11 });
        act(() => renderer!.update(el({ contract: c, last: 12 })));
        act(() => renderer!.unmount());
        renderer = null;
        expect(vi.getTimerCount()).toBe(0);
    });

    it('skips a minute with no live price (試撮) instead of breaking the curve', async () => {
        mocks.kbars.mockResolvedValue(kbars([10, 11]));
        const c = contract('SIM');
        await mount({ contract: c, last: 11 });
        for (const v of [12, undefined, 13]) {
            act(() => renderer!.update(el({ contract: c, last: v })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(60_000);
            });
        }
        // 10, 11, 12, 13 plus the live 13
        expect(line?.points).toBe(5);
    });

    it('draws a flat price in the flat color, not the up color', async () => {
        mocks.kbars.mockResolvedValue(kbars([9, 10]));
        const c = contract('FLAT');
        await mount({ contract: c, last: 10, reference: 10 });
        expect(line?.color).toBe('--flat');

        act(() => renderer!.update(el({ contract: c, last: 11, reference: 10 })));
        expect(line?.color).toBe('--up');
        act(() => renderer!.update(el({ contract: c, last: 9, reference: 10 })));
        expect(line?.color).toBe('--down');
        // no reference: compared with the first close
        act(() => renderer!.update(el({ contract: c, last: 9 })));
        expect(line?.color).toBe('--flat');
    });
});
