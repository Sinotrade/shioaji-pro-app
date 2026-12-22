// A fill that arrives before its order row leaves 「成交回報缺少委託資料」 open
// for a moment: shown only when it lasts.
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TradingQueryStatus } from '../lib/trading-state';
import { BRIEF_ISSUE_MS, useLastingQuery } from './use-lasting-query';

const query = (reasons: TradingQueryStatus['reasons'], error: string | null = reasons.length ? 'E' : null) =>
    ({ updatedAt: 1, error, reasons, needsReconcile: reasons.length > 0 }) as TradingQueryStatus;
let shown: TradingQueryStatus;
function Probe({ q }: { q: TradingQueryStatus }) { shown = useLastingQuery(q); return null; }
let view: ReactTestRenderer;
const show = (q: TradingQueryStatus) => act(() => { if (view) view.update(createElement(Probe, { q })); else view = create(createElement(Probe, { q })); });

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.useFakeTimers(); view = undefined as never; });
afterEach(() => { act(() => view.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('a missing order row that recovers within 3 s is never shown', () => {
    show(query([]));
    show(query(['metadata-missing']));
    expect(shown).toMatchObject({ error: null, reasons: [], needsReconcile: false });
    act(() => { vi.advanceTimersByTime(BRIEF_ISSUE_MS - 1); });
    expect(shown.error).toBeNull();
    show(query([]));
    act(() => { vi.advanceTimersByTime(BRIEF_ISSUE_MS); });
    show(query(['metadata-missing'])); // a new one waits again
    expect(shown.error).toBeNull();
});

it('one that lasts is shown as it is', () => {
    const q = query(['metadata-missing']);
    show(q);
    act(() => { vi.advanceTimersByTime(BRIEF_ISSUE_MS); });
    expect(shown).toBe(q);
});

it('any other problem is shown at once, also beside a missing order row', () => {
    for (const reasons of [['disconnect'], ['metadata-missing', 'unknown-fill']] as const) {
        const q = query([...reasons]);
        show(q);
        expect(shown).toBe(q);
    }
});
