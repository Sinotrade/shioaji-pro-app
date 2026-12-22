import { describe, expect, it } from 'vitest';
import { createTradingFrames, createTradingReceiver, type TradingFrame } from './trading-broadcast';

type S = { positions: { code: string }[]; trades: number[]; note?: string };
const valid = (s: unknown): s is S => !!s && Array.isArray((s as S).positions) && Array.isArray((s as S).trades);
const wire = (frame: TradingFrame) => structuredClone(frame);
const start = (): S => ({ positions: [{ code: 'A' }], trades: [1, 2, 3] });

describe('trading state frames', () => {
    it('whole once, then only the changed fields, then nothing', () => {
        const frames = createTradingFrames('m');
        const a = start();
        const b: S = { ...a, positions: [{ code: 'B' }] };
        expect(frames(a, true)).toEqual({ kind: 'state', state: a, rev: 'm:1', cacheContinuous: true });
        expect(frames(a, false)).toEqual({ kind: 'state-same', rev: 'm:1', cacheContinuous: false });
        expect(frames(b, true)).toEqual({ kind: 'state-patch', base: 'm:1', rev: 'm:2', patch: { positions: b.positions }, cacheContinuous: true });
        expect(frames(b, true)).toMatchObject({ kind: 'state-same', rev: 'm:2' });
        expect(frames(b, true, true)).toEqual({ kind: 'state', state: b, rev: 'm:2', cacheContinuous: true });
    });

    it('a popout follows any sequence of changes, removed fields included, and keeps one object while nothing changes', () => {
        const frames = createTradingFrames('m'), popout = createTradingReceiver(valid);
        let s = start();
        const steps: S[] = [s, s = { ...s, note: 'x' }, s = { ...s, trades: [...s.trades, 4] }, s = { positions: [], trades: s.trades }];
        for (const step of steps) {
            const got = popout.accept(wire(frames(step, true)));
            expect(got).toEqual(step);
            expect(popout.accept(wire(frames(step, true)))).toBe(got);
        }
    });

    it('a frame that does not continue the copy is refused until the whole state arrives', () => {
        const frames = createTradingFrames('m'), popout = createTradingReceiver(valid);
        const a = start(), b = { ...a, trades: [9] }, c = { ...b, positions: [] };
        expect(popout.accept(wire(frames(a, true)))).toEqual(a);
        frames(b, true); // lost
        expect(popout.accept(wire(frames(c, true)))).toBeNull();
        expect(popout.accept(wire(frames(c, true)))).toBeNull();
        expect(popout.accept(wire(frames(c, true, true)))).toEqual(c);
        expect(popout.accept(wire(frames(c, true)))).toEqual(c);
        // another main window (a reload) counts from its own start
        const other = createTradingFrames('n');
        other(a, true);
        expect(popout.accept(wire(other(a, true)))).toBeNull();
        popout.forget();
        expect(popout.accept(wire(frames(c, true)))).toBeNull();
    });

    it('a whole state without a revision (older main window) is taken, a broken one is not', () => {
        const popout = createTradingReceiver(valid);
        const a = start();
        expect(popout.accept({ kind: 'state', state: a, cacheContinuous: true })).toBe(a);
        expect(popout.accept({ kind: 'state-same', rev: 'm:1', cacheContinuous: true })).toBeNull();
        expect(popout.accept({ kind: 'state', state: { positions: 1 }, cacheContinuous: true })).toBeNull();
    });
});
