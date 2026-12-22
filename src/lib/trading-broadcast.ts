// src/lib/trading-broadcast.ts — how the main window hands its trading state
// to the popouts over BroadcastChannel. postMessage clones what it is given in
// both windows, so a state with many fills is only sent when it changed:
//   state        the whole state (first frame, and the answer to `request`)
//   state-patch  only the top-level fields replaced since revision `base`
//   state-same   nothing changed since `rev` (the 1 s heartbeat)
// The state is immutable: a field that changed has a new reference.
// A popout that cannot place a frame (missed one, another main window) asks for
// the whole state and does not count that frame as a sign of a current copy.

type Fields = Record<string, unknown>;
export type TradingFrame =
    | { kind: 'state'; state: object; rev?: string; cacheContinuous: boolean }
    | { kind: 'state-patch'; base: string; rev: string; patch: Fields; cacheContinuous: boolean }
    | { kind: 'state-same'; rev: string; cacheContinuous: boolean };

/** Main window: the smallest frame that brings the popouts to `state`. */
export function createTradingFrames(session: string) {
    let sent: object | null = null;
    let count = 0;
    const rev = () => `${session}:${count}`;
    return (state: object, cacheContinuous: boolean, whole = false): TradingFrame => {
        const last = sent;
        sent = state;
        if (last === state && !whole) return { kind: 'state-same', rev: rev(), cacheContinuous };
        const base = rev();
        if (last !== state) count += 1;
        if (whole || !last) return { kind: 'state', state, rev: rev(), cacheContinuous };
        const before = last as Fields, after = state as Fields, patch: Fields = {};
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[key] !== after[key]) patch[key] = after[key];
        return { kind: 'state-patch', base, rev: rev(), patch, cacheContinuous };
    };
}

/** Popout: the main window's state after `frame`, the same object while
 * nothing changed. Null: the frame does not continue the copy held here. */
export function createTradingReceiver<T extends object>(valid: (state: unknown) => state is T) {
    let copy: T | null = null;
    let at: string | undefined;
    return {
        accept(frame: TradingFrame): T | null {
            if (frame.kind === 'state') {
                if (!valid(frame.state)) return null;
                copy = frame.state;
                at = frame.rev;
                return copy;
            }
            const expected = frame.kind === 'state-same' ? frame.rev : frame.base;
            if (!copy || at === undefined || at !== expected) return null;
            if (frame.kind === 'state-patch') {
                const next: unknown = { ...copy, ...frame.patch };
                if (!valid(next)) return null;
                copy = next;
                at = frame.rev;
            }
            return copy;
        },
        forget() { copy = null; at = undefined; },
    };
}
