// 當日走勢標題列的讀值（編譯後的 CSS）。放不下的讀值要整項收起、高度固定一行；
// 實際排版在瀏覽器量，這裡鎖住會造成回歸（數字被切到一半、圖表高度跳動）的宣告。
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';

let css: string;
let classes: typeof import('./intraday-chart.css');

beforeAll(async () => {
    const built = await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [vanillaExtractPlugin({ identifiers: 'debug' })],
        build: { write: false, minify: false, cssCodeSplit: false, lib: {
            entry: path.resolve('src/components/intraday-chart.css.ts'), formats: ['es'],
        } },
    });
    const output = (Array.isArray(built) ? built : [built]).flatMap(bundle => 'output' in bundle ? bundle.output : []);
    const asset = output.find(item => item.type === 'asset' && item.fileName.endsWith('.css'));
    const js = output.find(item => item.type === 'chunk');
    if (!asset || asset.type !== 'asset' || !js || js.type !== 'chunk') throw new Error('當日走勢 CSS 編譯沒有產出樣式或 class 對照');
    css = String(asset.source).replace(/\/\*[\s\S]*?\*\//g, '');
    classes = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(js.code).toString('base64')}`);
}, 60_000);

/** 某個選擇器的宣告（同一個選擇器有多條規則時，後面的蓋過前面的） */
function declarations(selector: string): Record<string, string> {
    const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1]!.trim() === selector);
    if (!found.length) throw new Error(`找不到 ${selector} 的編譯結果`);
    return Object.fromEntries(found.flatMap(m => m[2]!.split(';').flatMap(part => {
        const colon = part.indexOf(':');
        return colon < 0 ? [] : [[part.slice(0, colon).trim(), part.slice(colon + 1).trim()]];
    })));
}
const dot = (className: string) => `.${className.split(' ').at(-1)}`;
const rem = (value: string) => Number(/^([\d.]+)rem$/.exec(value)![1]);

describe('當日走勢標題列的讀值', () => {
    it('放不下的讀值整項換行，高度固定一行所以看不到，不會切到一半', () => {
        const stats = declarations(dot(classes.stats));
        expect(stats['flex-wrap']).toBe('wrap');
        expect(stats['align-content']).toBe('flex-start');
        expect(stats.overflow).toBe('hidden');
        expect(stats['white-space']).toBe('nowrap');
        expect(stats.height).toBeDefined();
        // 第一行比容器矮時，下一行也不能露出一截
        expect(stats['row-gap']).toBe(stats.height);
    });

    it('一行的高度是大字價的字級乘標題列的行高，跟著字級設定縮放（不寫死 px）', () => {
        const stats = declarations(dot(classes.stats));
        const price = declarations(dot(classes.price));
        const legend = declarations(dot(classes.legend));
        const line = /^calc\(([\d.]+)rem \* ([\d.]+)\)$/.exec(stats.height!);
        expect(line, stats.height).not.toBeNull();
        expect(Number(line![1])).toBe(rem(price['font-size']!));
        expect(Number(line![2])).toBe(Number(legend['line-height']));
        // 鎖漲跌停的亮燈和大字價同一個字級，高度才一樣
        expect(declarations(dot(classes.lockPrice.up))['font-size']).toBe(price['font-size']);
        expect(declarations(dot(classes.lockPrice.down))['font-size']).toBe(price['font-size']);
    });

    it('連第一項都放不下時用省略號收尾，不留看似完整的數字', () => {
        const first = declarations(`${dot(classes.stats)} > :first-child`);
        expect(first['min-width']).toBe('0');
        expect(first.overflow).toBe('hidden');
        expect(first['text-overflow']).toBe('ellipsis');
    });

    it('漲跌幅自成一項，和漲跌之間只隔文字開頭的空白（抵銷讀值之間的間距）', () => {
        const stats = declarations(dot(classes.stats));
        const pct = declarations(dot(classes.chgPct));
        expect(stats['column-gap']).toMatch(/^\d+px$/);
        expect(pct['margin-left']).toBe(`-${stats['column-gap']}`);
        expect(pct['white-space']).toBe('pre');
    });
});
