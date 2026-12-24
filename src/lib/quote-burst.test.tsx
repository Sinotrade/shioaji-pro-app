// @vitest-environment happy-dom
// Why quote notifications are batched (QUOTE_FLUSH_MS in stream.ts, 21f8a96d):
// at the open the whole page died with "Maximum update depth exceeded".
// React counts commits in a row that leave more work on the page and gives up
// above 50. A quote a panel reads (useSyncExternalStore) is drawn at once; if
// the panel then sets state in an effect, that second update waits for the next
// task. Quotes of one network chunk arrive with no task in between, so each one
// told on its own is such a commit, and more than 50 in a chunk are fatal.
// (react-test-renderer never draws inside a chunk, so this needs react-dom.)
// Whatever replaces the 50 ms wait must keep the last two cases passing.
import { createElement, useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let price = 0;
let panels = new Set<() => void>();
/** A panel that follows the price with state of its own, as many do. */
function Panel() {
    const now = useSyncExternalStore(l => { panels.add(l); return () => { panels.delete(l); }; }, () => price);
    const [seen, setSeen] = useState(0);
    useEffect(() => { setSeen(now); }, [now]);
    return createElement('b', null, now, '/', seen);
}
let root: Root;
let page: HTMLElement;
const nextTask = () => new Promise<void>(done => { setTimeout(done, 0); });
const tell = () => panels.forEach(l => l());

beforeEach(async () => {
    price = 0;
    panels = new Set();
    page = document.createElement('div');
    root = createRoot(page, { onUncaughtError: () => {} });
    root.render(createElement(Panel));
    await vi.waitFor(() => { expect(page.textContent).toBe('0/0'); expect(panels.size).toBe(1); });
});
afterEach(async () => { root.unmount(); await nextTask(); });

/** `quotes` messages of one chunk: the browser runs microtasks after each, and
 * no other task gets in between. */
async function chunk(quotes: number, each: () => void) {
    for (let i = 0; i < quotes; i++) {
        price += 1;
        each();
        for (let i = 0; i < 3; i++) await Promise.resolve();
    }
}
const run = async (quotes: number, each: () => void) => {
    try { await chunk(quotes, each); return null; } catch (e) { return (e as Error).message; }
};

it('one notice per quote: more than 50 quotes in a chunk are fatal', async () => {
    expect(await run(200, tell)).toMatch(/Maximum update depth exceeded/);
});

it('the same with fewer than 50 is fine: ordinary trading never shows it', async () => {
    expect(await run(40, tell)).toBeNull();
});

it('one notice per frame: any number of quotes in a chunk', async () => {
    for (let frame = 0; frame < 100; frame++) {
        expect(await run(200, () => {})).toBeNull();
        tell();
        await nextTask();
    }
    await vi.waitFor(() => expect(page.textContent).toBe('20000/20000'));
});

it('a notice at once for the first quote and one per frame after it', async () => {
    for (let frame = 0; frame < 100; frame++) {
        let first = true;
        expect(await run(200, () => { if (first) tell(); first = false; })).toBeNull();
        tell();
        await nextTask();
    }
    await vi.waitFor(() => expect(page.textContent).toBe('20000/20000'));
});
