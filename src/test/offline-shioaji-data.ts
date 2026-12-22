// Vitest setup: tests never read the published shioaji-data site.
// The product search hook loads US Chinese names from it on the first letter
// or Chinese input; a real download finishing mid-test would re-run searches
// at a random moment. Requests there fail like an offline network; tests that
// need the data use the fake host in lib/company-data/__fixtures__.
const realFetch = globalThis.fetch;
if (typeof realFetch === 'function') {
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (/^https:\/\/sinotrade\.github\.io\/shioaji-data(-logos)?\//.test(url)) {
            return Promise.reject(new TypeError('shioaji-data is offline in tests'));
        }
        return realFetch(input, init);
    }) as typeof fetch;
}

// Futures orders are refused between the day close and the night session
// (lib/futures-gap.ts). Tests that place orders without setting a time must
// pass at any hour, so a run in those hours sees a clock 4 hours ahead.
// Tests that set the time (fake timers) are not affected.
const realNow = Date.now.bind(Date);
const taipei = new Date(realNow() + 8 * 3600_000);
const minute = taipei.getUTCHours() * 60 + taipei.getUTCMinutes();
if (minute >= 13 * 60 + 30 && minute < 17 * 60 + 30) {
    const now = () => realNow() + 4 * 3600_000;
    Date.now = now;
    // `new Date()` and `Date()` read the clock themselves
    globalThis.Date = new Proxy(Date, {
        construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget) as object,
        apply: target => new target(now()).toString(),
    });
}
