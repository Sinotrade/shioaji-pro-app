// src/hooks/use-lasting-query.ts — what a panel shows of a trading query.

import { useEffect, useState } from 'react';
import type { TradingQueryStatus } from '../lib/trading-state';

export const BRIEF_ISSUE_MS = 3_000;

/** A fill often arrives just before its order row and is applied a moment
 * later. Only that (`metadata-missing` alone) waits BRIEF_ISSUE_MS before it
 * is shown; anything else shows at once. Display only: never decide an order
 * with it. */
export function useLastingQuery(query: TradingQueryStatus): TradingQueryStatus {
    const brief = query.reasons.length > 0 && query.reasons.every(r => r === 'metadata-missing');
    const [lasting, setLasting] = useState(false);
    useEffect(() => {
        if (!brief) return;
        const timer = setTimeout(() => setLasting(true), BRIEF_ISSUE_MS);
        return () => { clearTimeout(timer); setLasting(false); };
    }, [brief]);
    return brief && !lasting ? { ...query, reasons: [], error: null, needsReconcile: false } : query;
}
