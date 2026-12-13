// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChartIntervalToolbar } from './chart-interval-toolbar';
import { DEFAULT_QUICK_INTERVALS, saveQuickIntervals } from '../lib/chart-interval-prefs';
import { CHART_INTERVALS } from '../lib/workspace';

beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    saveQuickIntervals(DEFAULT_QUICK_INTERVALS);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const more = () => screen.getByRole('button', { name: /更多 K 線週期/ });
async function customize(user: ReturnType<typeof userEvent.setup>) {
    await user.click(more());
    await user.click(await screen.findByRole('menuitem', { name: '自訂週期列' }));
    return within(await screen.findByRole('dialog', { name: '自訂週期列' }));
}

it('edits shortcuts without switching the chart, including when hiding the active interval', async () => {
    const user = userEvent.setup();
    const pick = vi.fn();
    render(<ChartIntervalToolbar interval="4h" onPick={pick} />);
    const dialog = await customize(user);
    expect(dialog.getAllByRole('checkbox')).toHaveLength(CHART_INTERVALS.length);
    await user.click(dialog.getByRole('checkbox', { name: '4h' }));
    await user.click(dialog.getByRole('checkbox', { name: '2m' }));
    await user.click(dialog.getByRole('button', { name: '套用' }));
    expect(pick).not.toHaveBeenCalled();
    expect(more().textContent).toBe('4h');
    expect(screen.queryByRole('button', { name: '4h' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '2m' }));
    expect(pick).toHaveBeenCalledWith('2m');
    await user.click(more());
    expect(screen.getByRole('menuitemradio', { name: '4 小時' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('menuitemradio', { name: '2 分鐘' })).toBeNull();
});

it.each([{ labels: CHART_INTERVALS }, { labels: [] }])('keeps customization accessible at either selection limit %#', async ({ labels }) => {
    const user = userEvent.setup();
    saveQuickIntervals(labels);
    render(<ChartIntervalToolbar interval="1M" onPick={vi.fn()} />);
    const dialog = await customize(user);
    await user.click(dialog.getByRole('button', { name: '恢復預設' }));
    await user.click(dialog.getByRole('button', { name: '取消' }));
    expect(screen.getAllByRole('button')).toHaveLength(labels.length + 1);
    const retry = await customize(user);
    await user.click(retry.getByRole('button', { name: '恢復預設' }));
    await user.click(retry.getByRole('button', { name: '套用' }));
    expect(screen.getAllByRole('button')).toHaveLength(DEFAULT_QUICK_INTERVALS.length + 1);
});

it('syncs another window’s choices in interval order and falls back on invalid storage', () => {
    render(<ChartIntervalToolbar interval="2m" onPick={vi.fn()} />);
    const key = 'sj-pro-chart-quick-intervals';
    function change(value: string) {
        localStorage.setItem(key, value);
        fireEvent(window, new StorageEvent('storage', { key }));
    }
    change('["4h","invalid","2m","2m"]');
    expect(screen.getAllByRole('button').map(b => b.textContent)).toEqual(['2m', '4h', '更多']);
    change('[]');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    change('broken');
    expect(screen.getAllByRole('button')).toHaveLength(DEFAULT_QUICK_INTERVALS.length + 1);
});
