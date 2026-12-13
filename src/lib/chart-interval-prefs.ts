import { useSyncExternalStore } from 'react';
import { CHART_INTERVALS, type ChartInterval } from './workspace';

const KEY = 'sj-pro-chart-quick-intervals';
export const DEFAULT_QUICK_INTERVALS: readonly ChartInterval[] = [
    '1m', '3m', '5m', '15m', '60m', '4h', '1D', '1W', '1M',
];

function readIntervals(): readonly ChartInterval[] {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
        if (Array.isArray(stored)) {
            const known = CHART_INTERVALS.filter(label => stored.includes(label));
            // An empty selection intentionally puts every interval in the menu.
            if (!stored.length || known.length) return known;
        }
    } catch { /* Invalid or inaccessible browser storage. */ }
    return DEFAULT_QUICK_INTERVALS;
}

let quickIntervals = readIntervals();
const listeners = new Set<() => void>();
function refresh() {
    listeners.forEach(listener => listener());
}

function onStorage(event: StorageEvent) {
    if (event.key !== KEY && event.key !== null) return;
    quickIntervals = readIntervals();
    refresh();
}

// Popouts can edit preferences while the main workspace has no mounted charts.
if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function useQuickIntervals() {
    return useSyncExternalStore(subscribe, () => quickIntervals);
}

export function saveQuickIntervals(selection: readonly ChartInterval[]) {
    quickIntervals = CHART_INTERVALS.filter(label => selection.includes(label));
    try {
        localStorage.setItem(KEY, JSON.stringify(quickIntervals));
    } catch { /* Keep the current window's preferences in memory. */ }
    refresh();
}
