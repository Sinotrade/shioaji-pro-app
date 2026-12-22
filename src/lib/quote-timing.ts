// src/lib/quote-timing.ts — dev only: how long a quote waits before it is on
// screen. Off in every release build (main.tsx imports it only in dev). The
// numbers stay in this window's memory: read them with
// `__quoteTiming.report()` in the console; nothing is stored or sent.
//
//   wait   oldest update not yet shown → the panels are told
//   paint  the same update → the next frame has been drawn
//   shown  age of the newest value on screen, from the time the load server
//          (scripts/quote-load) sent it; 0 samples with a real server
//   frame  time between two frames (a long one = the page was busy)
//
// "Drawn" is the first task after the next animation frame. It is close to,
// not the same as, the moment the display lights up.

export interface QuoteProbe {
    received(code: string, oddLot: boolean): void;
    /** Panels that show these codes are being told now. */
    notified(codes: readonly string[], oddLot: boolean): void;
}

export interface TimingSummary { count: number; p50: number; p95: number; p99: number; max: number }
export interface QuoteTimingReport {
    seconds: number;
    /** updates received, shown here or not */
    received: number;
    /** updates per second */
    rate: number;
    wait: TimingSummary;
    paint: TimingSummary;
    shown: TimingSummary;
    frame: TimingSummary;
}

/** Newest samples kept of each number (bounds the memory of a long run). */
export const KEPT_SAMPLES = 50_000;

export function createSamples(kept = KEPT_SAMPLES) {
    const values = new Float64Array(kept);
    let total = 0;
    let max = 0;
    return {
        add(value: number) {
            values[total % kept] = value;
            total += 1;
            if (value > max) max = value;
        },
        clear() { total = 0; max = 0; },
        summary(): TimingSummary {
            const sorted = values.slice(0, Math.min(total, kept)).sort();
            const at = (q: number) => sorted.length ? round(sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]!) : 0;
            return { count: total, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: round(max) };
        },
    };
}
const round = (ms: number) => Math.round(ms * 100) / 100;

export function createQuoteTiming(io: {
    now: () => number;
    hidden: () => boolean;
    /** Run once the frame after this moment is drawn. */
    afterPaint: (done: () => void) => void;
    /** When the newest value held for this code was sent, on `now`'s clock. */
    sentAt: (code: string, oddLot: boolean) => number | undefined;
}) {
    const wait = createSamples(), paint = createSamples(), shown = createSamples(), frame = createSamples();
    const regular = new Map<string, number>(), odd = new Map<string, number>();
    let received = 0;
    let since = io.now();
    let run = 0;
    let due: { first: number; sent: number | undefined }[] = [];
    const probe: QuoteProbe = {
        received(code, oddLot) {
            received += 1;
            const oldest = oddLot ? odd : regular;
            if (!oldest.has(code)) oldest.set(code, io.now());
        },
        notified(codes, oddLot) {
            const oldest = oddLot ? odd : regular;
            const at = io.now();
            const batch: typeof due = [];
            for (const code of codes) {
                const first = oldest.get(code);
                if (first === undefined) continue;
                wait.add(at - first);
                batch.push({ first, sent: io.sentAt(code, oddLot) });
            }
            // codes no panel shows are not told: they start over with their next update
            oldest.clear();
            // a hidden page draws nothing
            if (!batch.length || io.hidden()) return;
            const asked = due.length > 0;
            due.push(...batch);
            if (asked) return;
            const started = run;
            io.afterPaint(() => {
                const painted = due;
                due = [];
                if (started !== run || io.hidden()) return;
                const now = io.now();
                for (const { first, sent } of painted) {
                    paint.add(now - first);
                    if (sent !== undefined) shown.add(now - sent);
                }
            });
        },
    };
    return {
        probe,
        frame(ms: number) { if (!io.hidden()) frame.add(ms); },
        reset() {
            run += 1;
            received = 0;
            since = io.now();
            regular.clear();
            odd.clear();
            due = [];
            for (const s of [wait, paint, shown, frame]) s.clear();
        },
        report(): QuoteTimingReport {
            const seconds = round((io.now() - since) / 1000);
            return { seconds, received, rate: seconds > 0 ? Math.round(received / seconds) : 0,
                wait: wait.summary(), paint: paint.summary(), shown: shown.summary(), frame: frame.summary() };
        },
    };
}
