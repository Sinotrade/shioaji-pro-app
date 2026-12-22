import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { useLastOpen } from './use-session-values';

let root: ReactTestRenderer | undefined;
afterEach(() => { act(() => root?.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('開盤的計時器早幾毫秒響：再等到真的開盤，不會停在上一個時段（#675 後續）', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const open = Date.parse('2026-12-22T15:00:00+08:00');
    vi.setSystemTime(open - 1000);
    let seen = 0;
    const Probe = () => { seen = useLastOpen({ security_type: 'FUT' } as Parameters<typeof useLastOpen>[0]); return null; };
    act(() => { root = create(createElement(Probe)); });
    vi.setSystemTime(open - 1005); // 系統時間往回校正 5 毫秒
    act(() => { vi.advanceTimersByTime(1000); });
    expect(seen).toBeLessThan(open);
    act(() => { vi.advanceTimersByTime(10); });
    expect(seen).toBe(open);
});
