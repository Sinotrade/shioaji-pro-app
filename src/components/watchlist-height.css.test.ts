// 自選列的高度與對齊規則（編譯後的 CSS）。實際排版在瀏覽器量，這裡鎖住會造成回歸的宣告。
import path from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { build } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import { ROOT_PX } from '../theme.css';

let css: string;
beforeAll(async () => {
    const built = await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [vanillaExtractPlugin({ identifiers: 'debug' })],
        build: { write: false, minify: false, cssCodeSplit: false, lib: {
            entry: path.resolve('src/components/watchlist.css.ts'), formats: ['es'],
        } },
    });
    const output = (Array.isArray(built) ? built : [built]).flatMap(bundle => 'output' in bundle ? bundle.output : []);
    const asset = output.find(item => item.type === 'asset' && item.fileName.endsWith('.css'));
    if (!asset || asset.type !== 'asset') throw new Error('自選清單 CSS 編譯沒有產出樣式');
    css = String(asset.source);
}, 60_000);

const rules = () => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1]!.trim(), body: m[2]! }));
const rowRule = (attrs: string) => rules().filter(r => /^\.watchlist_base__\w+/.test(r.selector) && r.selector.replace(/^\.\w+/, '') === attrs);

it('標準條列的美股列固定 46px，高度不看有沒有盤前盤後價（時段切換時列不移動）', () => {
    const us = rowRule('[data-mode="list"][data-region="US"]');
    expect(us).toHaveLength(1);
    const height = /min-height:\s*([\d.]+)rem/.exec(us[0]!.body);
    expect(Number(height![1]) * ROOT_PX).toBeCloseTo(46, 3);
    const byExt = rules().filter(r => r.selector.includes('[data-ext]'));
    expect(byExt.length).toBeGreaterThan(0);
    for (const rule of byExt) expect(rule.body).not.toMatch(/height|padding|margin/);
});

it('標誌選「大」時台股、美股列都是 48px，蓋過美股列的 46px', () => {
    const tall = rules().filter(r => r.selector.includes('[data-tall]'));
    expect(tall).toHaveLength(1);
    // 兩個 class 加一個屬性，和美股列的一個 class 加兩個屬性比，class 多的優先
    expect(tall[0]!.selector).toMatch(/^(\.watchlist_base__\w+)\1\[data-tall\]$/);
    expect(Number(/min-height:\s*([\d.]+)rem/.exec(tall[0]!.body)![1]) * ROOT_PX).toBeCloseTo(48, 3);
});

it('只有多一行盤前盤後價時數字才對齊第一行的基線，其他列照格線置中', () => {
    const baseline = rules().filter(r => /align-self:\s*baseline/.test(r.body));
    expect(baseline).toHaveLength(1);
    expect(baseline[0]!.selector).toMatch(/\[data-ext\] \.watchlist_quoteCell__\w+$/);
});
