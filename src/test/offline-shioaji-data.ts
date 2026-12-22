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
