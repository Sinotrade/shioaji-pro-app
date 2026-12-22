// src/lib/trading-snapshot.ts — the trading state as it is now, for a last
// check before an order, without importing the service behind it.

import type { TradingState } from './trading-state';

type Snapshot = Pick<TradingState, 'positions' | 'positionIssues' | 'trades'>;
let read: () => Partial<Snapshot> = () => ({});
/** Called by trading-state when it loads. */
export function provideTradingSnapshot(source: () => Partial<Snapshot>) { read = source; }
export const tradingSnapshot = (): Snapshot => ({ positions: [], positionIssues: [], trades: [], ...read() });
