// src/lib/frame-batch.ts — collect items and hand them over once per screen
// frame. While the page is hidden there are no frames: only the newest `max`
// items are kept and they are handed over with the first frame after it shows.
// Where there are no frames at all (tests, no DOM) every item goes at once.
export function createFrameBatch<T>(apply: (items: T[]) => void, max: number) {
    let items: T[] = [];
    let frame: number | null = null;
    const cancel = () => {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
    };
    const flush = () => {
        cancel();
        if (!items.length) return;
        const ready = items;
        items = [];
        apply(ready);
    };
    return {
        /** Oldest first. */
        push(item: T) {
            items.push(item);
            if (items.length > max) items.shift();
            if (typeof requestAnimationFrame !== 'function') flush();
            else frame ??= requestAnimationFrame(() => { frame = null; flush(); });
        },
        /** Hand over what is waiting now. */
        flush,
        /** Drop what is waiting. */
        clear() { cancel(); items = []; },
    };
}
