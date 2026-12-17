import { describe, expect, it, vi } from 'vitest';
import { chartPriceFormat, chartTickPriceFormat, createPriceFormatSync } from './chart-price-format';

const US = { region: 'US' };
const TW = { region: 'TW' };

describe('chart price format', () => {
    it('TW stays 2 decimals; US follows the price ($1+ → 2, under $1 → 4, unknown → 2)', () => {
        expect(chartPriceFormat(TW, 0.5)).toEqual({ type: 'price', precision: 2, minMove: 0.01 });
        expect(chartPriceFormat(US, 0.5)).toEqual({ type: 'price', precision: 4, minMove: 0.0001 });
        expect(chartPriceFormat(US, 98.08)).toMatchObject({ precision: 2 });
        expect(chartPriceFormat(US, null)).toMatchObject({ precision: 2 });
    });
    it('applies only on change and again after reset', () => {
        const apply = vi.fn();
        const s = createPriceFormatSync(apply);
        s.sync(US, 0.5);
        s.sync(US, 0.6);
        s.sync(US, 1.2);
        s.sync(TW, 1000);
        expect(apply.mock.calls.map((c) => c[0].precision)).toEqual([4, 2]);
        s.reset();
        s.sync(TW, 1000);
        expect(apply).toHaveBeenCalledTimes(3);
    });

    it('K 線（#422）：台股有跳動點的商品依跳動點顯示，指數／美股／還沒價格照位數', () => {
        const txf = { region: 'TW', code: 'TXFR1', security_type: 'FUT', exchange: 'TAIFEX', tick: 1 };
        const tsmc = { region: 'TW', code: '2330', security_type: 'STK', exchange: 'TSE' };
        const tse = { region: 'TW', code: '001', security_type: 'IND', exchange: 'TSE' };
        const f = chartTickPriceFormat(txf, 23456)!;
        expect(f.format).toMatchObject({ type: 'custom', minMove: 1 });
        if (f.format.type !== 'custom') throw new Error('custom');
        expect(f.format.formatter(23456.37)).toBe('23456');
        expect(f.format.formatter(123456)).toBe('123456'); // 軸標籤不分千位
        const s = chartTickPriceFormat(tsmc, 1500)!;
        expect(s.format.minMove).toBe(5);
        if (s.format.type !== 'custom') throw new Error('custom');
        expect(s.format.formatter(1502.6)).toBe('1505');
        expect(s.format.formatter(88.37)).toBe('88.4');
        expect(chartTickPriceFormat(tse, 23000)).toBeNull();
        expect(chartTickPriceFormat({ ...tsmc, region: 'US', code: 'AAPL' }, 200)).toBeNull();
        expect(chartTickPriceFormat(tsmc, null)).toBeNull();

        const apply = vi.fn();
        const sync = createPriceFormatSync(apply, { snapToTick: true });
        sync.sync(tsmc, null); // 還沒價格：先 2 位
        sync.sync(tsmc, 1500);
        sync.sync(tsmc, 1495); // 同一級距不重設
        sync.sync(tsmc, 990); // 換級距（1 元）重設
        sync.sync(tse, 23000);
        expect(apply.mock.calls.map((c) => c[0].type === 'custom' ? `tick ${c[0].minMove}` : `digits ${c[0].precision}`)).toEqual(['digits 2', 'tick 5', 'tick 1', 'digits 2']);
        // 沒開 snapToTick（走勢圖）維持原行為
        const plain = vi.fn();
        createPriceFormatSync(plain).sync(tsmc, 1500);
        expect(plain.mock.calls[0]![0]).toEqual({ type: 'price', precision: 2, minMove: 0.01 });
    });

    it('刻度不吸附（跳 5 放大時不印一排重複的 1500），formatter 讀最新商品資料', () => {
        const tsmc = { region: 'TW', code: '2330', security_type: 'STK', exchange: 'TSE' };
        const f = chartTickPriceFormat(tsmc, 1500)!;
        if (f.format.type !== 'custom') throw new Error('custom');
        expect(f.format.tickmarksFormatter([1498, 1499, 1500, 1501])).toEqual(['1498', '1499', '1500', '1501']);
        expect(f.format.tickmarksFormatter([88.25, 88.5])).toEqual(['88.3', '88.5']);
        // 同一個 key（商品、級距沒變）但商品資料更新：formatter 用最新的
        let latest: Record<string, unknown> = { region: 'TW', code: 'TXO', security_type: 'OPT', exchange: 'TAIFEX', tick: 1 };
        const apply = vi.fn();
        const sync = createPriceFormatSync(apply, { snapToTick: true });
        sync.sync(latest as any, 200);
        latest = { ...latest, tick: 0.5 };
        sync.sync(latest as any, 200.5);
        // 先前套上的 formatter（同 key 時 series 上留的就是它）也改用最新的商品資料
        const first = apply.mock.calls[0]![0];
        expect(first.formatter(30.4)).toBe('30.5');
    });
});
