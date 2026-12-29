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

it('剛加入的標示是疊在列上的細外框、只淡出：不鋪底色、不佔高度也不位移，減少動態效果時不播動畫', () => {
    const mark = rules().filter(r => /^\.watchlist_addedOverlay__\w+$/.test(r.selector));
    const props = (body: string) => [...body.matchAll(/([\w-]+)\s*:/g)].map(m => m[1]);
    const flat = (body: string) => body.replace(/\s+/g, '').replace(/;$/, '');
    // 本體一條，減少動態效果的 @media 裡一條：只有框線與動畫。沒有底色與透明度（列上的漲跌色對比不變），也沒有改位置或大小的宣告
    expect(mark.map(r => props(r.body))).toEqual([['border', 'border-radius', 'animation'], ['animation']]);
    expect(mark[0]!.body).toMatch(/border:\s*1px solid var\(--color-info__\w+\)/);
    expect(mark[0]!.body).toMatch(/animation:\s*watchlist_addedOut__\w+ \S+ ease-in 1\.3s forwards/);
    // 表格一格一層：只有第一格畫左邊、最後一格畫右邊，整列連成一個框
    const cell = rules().filter(r => /^\.watchlist_tableRow__\w+ td:not\(:(first|last)-child\) > \.watchlist_addedOverlay__\w+$/.test(r.selector));
    expect(cell.map(r => [/:(first|last)-child/.exec(r.selector)![1], flat(r.body)])).toEqual([['first', 'border-left-width:0'], ['last', 'border-right-width:0']]);
    // 漲跌停整列實心：資訊色在紅綠底上看不出來，框線改用列上的字色，並往內縮 space[1]：框的裡外都是實心底，
    // 淺色主題的白框才不會貼著列外面的白底
    const gap = (body: string) => flat(body).replace(/var\(--space-1__\w+\)/g, 'S');
    const solid = rules().filter(r => /^\.watchlist_limitSolid_(up|down)__\w+ \.watchlist_addedOverlay__\w+$/.test(r.selector));
    expect(solid.map(r => gap(r.body))).toEqual(['border-color:currentColor;inset:S', 'border-color:currentColor;inset:S']);
    // 表格一格一層：上下往內縮，左右只縮整列的頭尾，框才連得起來
    const solidCell = rules().filter(r => /^\.watchlist_tableRow__\w+\.watchlist_limitSolid_(up|down)__\w+ td(:(first|last)-child)? > \.watchlist_addedOverlay__\w+$/.test(r.selector));
    const each = [['all', 'inset:S0'], ['first', 'left:S'], ['last', 'right:S']];
    expect(solidCell.map(r => [/ td(?::(first|last)-child)? /.exec(r.selector)![1] ?? 'all', gap(r.body)])).toEqual([...each, ...each]);
    // 同一個 @media 裡還有價格閃動的兩條
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{(?:[^{}]*\{[^{}]*\})*?\s*\.watchlist_addedOverlay__\w+\s*\{\s*animation:\s*none/);
    // 疊在列上的那一層（和價格閃動共用）：絕對定位，不擋點擊
    const layer = rules().filter(r => /^\.watchlist_overlay__\w+$/.test(r.selector));
    expect(layer).toHaveLength(1);
    expect(layer[0]!.body).toMatch(/position:\s*absolute/);
    expect(layer[0]!.body).toMatch(/pointer-events:\s*none/);
    const frames = /@keyframes watchlist_addedOut__\w+\s*\{([^{}]*\{[^{}]*\})\s*\}/.exec(css);
    expect(frames![1]!.replace(/\s+/g, '')).toMatch(/^to\{opacity:0;?\}$/);
});

it('只有多一行盤前盤後價時數字才對齊第一行的基線，其他列照格線置中', () => {
    const baseline = rules().filter(r => /align-self:\s*baseline/.test(r.body));
    expect(baseline).toHaveLength(1);
    expect(baseline[0]!.selector).toMatch(/\[data-ext\] \.watchlist_quoteCell__\w+$/);
});
