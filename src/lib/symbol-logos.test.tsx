// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SymbolLogo } from '../components/symbol-logo';
import { LOGO_BASE_URL } from './company-data';
import { setSymbolLogosSourceForTest } from './symbol-logos';

vi.mock('../components/symbol-logo.css', () => ({ logo: { standard: 'logo' }, image: 'image' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const png = 'a'.repeat(64);
const getDataset = vi.fn();
let root: Root, host: HTMLElement;
beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    root = createRoot(host);
    getDataset.mockReset().mockImplementation(async (key: string) => ({
        data: key === 'tw/logos' ? [{ code: '2330', png }, { code: '1101', png: '../x' }] : [{ code: 'AAPL', png: 'b'.repeat(64) }],
        meta: { sha256: key, stale: false },
    }));
    setSymbolLogosSourceForTest({ getDataset });
});
afterEach(async () => { await act(async () => root.unmount()); setSymbolLogosSourceForTest(null); vi.useRealTimers(); });
const show = (code: string, name: string, type = 'STK', region: string | null = null) => act(async () => {
    root.render(<SymbolLogo key={code + type} code={code} name={name} type={type} region={region} size="standard" />);
});
const img = () => host.querySelector('img');

it('shows the first letter until the image has loaded, and keeps it when the image fails', async () => {
    await show('2330', '台積電');
    expect(img()!.getAttribute('src')).toBe(`${LOGO_BASE_URL}png/${png}.png`);
    expect(host.textContent).toBe('台');
    await act(async () => { img()!.dispatchEvent(new Event('error')); });
    expect(host.textContent).toBe('台');
    await act(async () => { img()!.dispatchEvent(new Event('load')); });
    expect(host.textContent).toBe('');
    expect(host.querySelector('[data-image]')).not.toBeNull();
});

it('reads only the region on screen; indexes, futures and unlisted codes keep a letter without a request for them', async () => {
    await show('2330', '加權指數', 'IND');
    await show('TXFR1', '臺股期貨', 'FUT');
    expect(getDataset).not.toHaveBeenCalled();
    await show('0050', '元大台灣50');
    await show('1101', '台泥'); // 不是雜湊的檔名不採用
    expect(img()).toBeNull();
    expect(host.textContent).toBe('台');
    expect(getDataset.mock.calls).toEqual([['tw/logos']]);
    await show('AAPL', 'Apple', 'STK', 'US');
    expect(img()).not.toBeNull();
    expect(host.textContent).toBe('A');
});

it('retries a failed index after a minute, not on every row', async () => {
    getDataset.mockRejectedValueOnce(new Error('offline'));
    await show('2330', '台積電');
    await show('1101', '台泥');
    expect(getDataset).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await show('2330', '台積電');
    expect(img()).not.toBeNull();
});

it('keeps retrying while the list stays open, waiting longer each time, and stops once it is closed', async () => {
    getDataset.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('integrity'));
    await show('2330', '台積電');
    expect(img()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(getDataset).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(119_000); });
    expect(getDataset).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(img()).not.toBeNull();
    getDataset.mockRejectedValue(new Error('offline'));
    await show('AAPL', 'Apple', 'STK', 'US');
    await show('TXFR1', '臺股期貨', 'FUT');
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(getDataset).toHaveBeenCalledTimes(4);
});

it('goes back to the letter when an image that loaded before can no longer be read', async () => {
    await show('2330', '台積電');
    await act(async () => { img()!.dispatchEvent(new Event('load')); });
    await show('1101', '台泥');
    await show('2330', '台積電');
    expect(host.textContent).toBe('');
    await act(async () => { img()!.dispatchEvent(new Event('error')); });
    expect(host.textContent).toBe('台');
});
