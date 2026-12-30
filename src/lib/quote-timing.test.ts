import { expect, it } from 'vitest';
import { createQuoteTiming, createSamples } from './quote-timing';

function rig(sent: Record<string, number> = {}) {
    let now = 1000, hidden = false;
    let paints: (() => void)[] = [];
    const timing = createQuoteTiming({ now: () => now, hidden: () => hidden, afterPaint: f => { paints.push(f); }, sentAt: c => sent[c] });
    return { timing, probe: timing.probe, tick: (ms: number) => { now += ms; }, hide: (v: boolean) => { hidden = v; },
        paint: () => { const due = paints; paints = []; due.forEach(f => f()); }, asked: () => paints.length };
}

it('measures from the oldest update that is not on screen yet', () => {
    const r = rig({ A: 995 });
    r.probe.received('A', false);
    r.tick(40);
    r.probe.received('A', false);
    r.tick(10);
    r.probe.notified(['A'], false);
    r.tick(8);
    r.paint();
    const report = r.timing.report();
    expect(report.received).toBe(2);
    expect(report.wait).toMatchObject({ count: 1, max: 50 });
    expect(report.paint).toMatchObject({ count: 1, max: 58 });
    expect(report.shown).toMatchObject({ count: 1, max: 63 });
});

it('a code no panel shows gives no sample and does not age into a false one', () => {
    const r = rig();
    r.probe.received('HIDDEN', false);
    r.tick(50);
    r.probe.notified([], false);
    r.tick(5000);
    r.probe.received('HIDDEN', false);
    r.tick(3);
    r.probe.notified(['HIDDEN'], false);
    expect(r.timing.report().wait).toMatchObject({ count: 1, max: 3 });
    expect(r.timing.report().shown.count).toBe(0);
});

it('odd lots and round lots of one code are timed apart; several notices share one frame', () => {
    const r = rig();
    r.probe.received('A', false);
    r.tick(5);
    r.probe.received('A', true);
    r.probe.notified(['A'], false);
    r.probe.notified(['A'], true);
    expect(r.asked()).toBe(1);
    r.tick(5);
    r.paint();
    expect(r.timing.report().paint).toMatchObject({ count: 2, max: 10 });
});

it('a hidden page and a reset leave no paint samples behind', () => {
    const r = rig();
    r.probe.received('A', false);
    r.hide(true);
    r.probe.notified(['A'], false);
    expect(r.asked()).toBe(0);
    r.hide(false);
    r.probe.received('A', false);
    r.probe.notified(['A'], false);
    r.timing.reset();
    r.tick(100);
    r.paint();
    expect(r.timing.report()).toMatchObject({ received: 0, wait: { count: 0 }, paint: { count: 0 } });
    r.probe.received('A', false);
    r.probe.notified(['A'], false);
    r.paint();
    expect(r.timing.report().paint.count).toBe(1);
});

it('percentiles over the newest samples, the longest over all', () => {
    const s = createSamples(100);
    s.add(999);
    for (let i = 1; i <= 100; i++) s.add(i);
    expect(s.summary()).toEqual({ count: 101, p50: 50, p95: 95, p99: 99, max: 999 });
});
