// src/lib/custom-worker.ts — runs user indicator code, for the chart and for
// validation. Always started by isolated-worker.ts (no network, no access to
// the app); custom-compute.ts terminates it when a run takes too long.

import { runCustom, type BarsInput } from './custom-runtime';

self.onmessage = (
    e: MessageEvent<{
        source: string;
        bars: BarsInput;
        params: Record<string, number>;
    }>,
) => {
    const { source, bars, params } = e.data;
    (self as unknown as Worker).postMessage(runCustom(source, bars, params));
};
