// src/lib/quote-timing-dev.ts — turns quote-timing.ts on in this window (dev
// only, see main.tsx): `?quoteTiming`, or VITE_QUOTE_TIMING=1 for every window.
import { getQuote, setQuoteProbe } from './stream';
import { createQuoteTiming } from './quote-timing';

/** Field the load server adds to its quotes; no real server sends it. */
type Stamped = { load_sent_at?: number };

export function installQuoteTiming() {
    // one clock for every window and the load server on this machine
    const now = () => performance.timeOrigin + performance.now();
    const timing = createQuoteTiming({
        now,
        hidden: () => document.hidden,
        afterPaint: (done) => {
            requestAnimationFrame(() => {
                const { port1, port2 } = new MessageChannel();
                port1.onmessage = () => { port1.close(); done(); };
                port2.postMessage(null);
            });
        },
        sentAt: (code, oddLot) => {
            const quote = getQuote(code, oddLot);
            const at = Math.max((quote?.tick as Stamped | undefined)?.load_sent_at ?? 0, (quote?.bidask as Stamped | undefined)?.load_sent_at ?? 0);
            return at || undefined;
        },
    });
    setQuoteProbe(timing.probe);
    let last: number | null = null;
    const frame = (at: number) => {
        if (last !== null) timing.frame(at - last);
        last = at;
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    // the first frame after the page shows again is no slow frame
    document.addEventListener('visibilitychange', () => { last = null; });
    Object.assign(window, { __quoteTiming: { report: timing.report, reset: timing.reset } });
    console.info('[quote-timing] on: __quoteTiming.report() / __quoteTiming.reset()');
}
