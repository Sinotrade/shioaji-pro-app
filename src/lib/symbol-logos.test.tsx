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
const other = 'c'.repeat(64), third = 'd'.repeat(64);
const rows: Record<string, unknown[]> = {
    'tw/logos': [{ code: '2330', png }, { code: '1101', png: '../x' }],
    'us/logos': [{ code: 'AAPL', png: 'b'.repeat(64) }, { code: 'COMP', png: 'b'.repeat(64) }],
    'indexes/logos': [
        { region: 'TW', exchange: 'TSE', code: 'IX0001', png: other }, { region: 'US', exchange: 'NASDAQ', code: 'COMP', png: third },
    ],
    'derivatives/logos': [
        null, { root: 'TXF', kind: 'futures', png: other }, { root: 'TXO', kind: 'option', png: third },
        { root: 'CDF', kind: 'futures', underlying_kind: 'S', underlying_code: '2330', png }, { root: 'ZZF', kind: 'other', png },
    ],
};
const getDataset = vi.fn();
let root: Root, host: HTMLElement;
beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    root = createRoot(host);
    getDataset.mockReset().mockImplementation(async (key: string) => ({
        data: rows[key],
        meta: { sha256: key, stale: false },
    }));
    setSymbolLogosSourceForTest({ getDataset });
});
afterEach(async () => { await act(async () => root.unmount()); setSymbolLogosSourceForTest(null); vi.useRealTimers(); });
const show = (code: string, name: string, type = 'STK', region: string | null = null, more: { exchange?: string; root?: string } = {}) => act(async () => {
    root.render(<SymbolLogo key={code + type} code={code} name={name} type={type} region={region} size="standard" {...more} />);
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

it('reads only the index on screen; warrants and unlisted codes keep a letter without a request for them', async () => {
    await show('030001', '台積電權證', 'WRT');
    await show('ESH7', 'E-mini', 'FUT', 'US');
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

const image = () => img()?.getAttribute('src')?.slice(`${LOGO_BASE_URL}png/`.length, -4);
it('finds an index by region, exchange and code, apart from a stock with the same code', async () => {
    await show('IX0001', '加權指數', 'IND', 'TW', { exchange: 'TSE' });
    expect(image()).toBe(other);
    await show('COMP', 'Nasdaq Composite', 'IND', 'US', { exchange: 'NASDAQ' });
    expect(image()).toBe(third);
    await show('IX9999', '新指數', 'IND', 'TW', { exchange: 'TSE' });
    expect([image(), host.textContent]).toEqual([undefined, '新']);
    expect(getDataset.mock.calls).toEqual([['indexes/logos']]);
});

it('finds futures and options by product: every month and strike shares one image, one request for all rows', async () => {
    for (const code of ['TXFR1', 'TXFR2', 'TXFA7', 'TXFA7/B7']) {
        await show(code, '臺股期貨', 'FUT');
        expect(image()).toBe(other);
    }
    await show('TXFA7', '臺股期貨', 'FUT', 'TW', { root: 'TXF' });
    expect(image()).toBe(other);
    await show('TXO23000A7', '臺指選擇權', 'OPT');
    expect(image()).toBe(third);
    await show('CDFR1', '台積電期貨', 'FUT'); // 標的的圖
    expect(image()).toBe(png);
    await show('ZZFR1', '新商品期貨', 'FUT');
    expect([image(), host.textContent]).toEqual([undefined, '新']);
    expect(getDataset.mock.calls).toEqual([['derivatives/logos']]);
});

it('keeps stock logos and the letters when the data release has no index or derivative list', async () => {
    getDataset.mockImplementation(async (key: string) => {
        if (key !== 'tw/logos') throw new Error('not_found');
        return { data: rows[key], meta: { sha256: key, stale: false } };
    });
    await show('TXFR1', '臺股期貨', 'FUT');
    expect([image(), host.textContent]).toEqual([undefined, '臺']);
    await show('IX0001', '加權指數', 'IND', 'TW', { exchange: 'TSE' });
    expect([image(), host.textContent]).toEqual([undefined, '加']);
    await show('2330', '台積電');
    expect(image()).toBe(png);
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
    await show('030001', '權證', 'WRT');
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
