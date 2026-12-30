// src/components/fit-vol.css.test.ts：編譯實際的樣式，核對容器查詢的門檻。class 對不對見 fit-vol.test.tsx
import path from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { build } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import { VOL_FIT_MAX_CH, volFit } from '../lib/vol-fit';

let css = '';
/** 某一級的收起條件（去掉容器名稱），例：(width < 4.2em) */
const condition = (kind: 'fitMin' | 'fitMax', ch: number) => {
    const found = [...css.matchAll(new RegExp(`@container [\\w-]+ ([^{]+)\\{\\s*\\.fit-vol_${kind}_${ch}__\\w+ \\{\\s*display: none;?\\s*\\}`, 'g'))];
    expect(found, `${kind} ${ch}`).toHaveLength(1);
    return found[0]![1]!.trim();
};

beforeAll(async () => {
    const built = await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [vanillaExtractPlugin({ identifiers: 'debug' })],
        build: { write: false, minify: false, cssCodeSplit: false, lib: { entry: path.resolve('src/components/fit-vol.css.ts'), formats: ['es'] } },
    });
    const asset = (Array.isArray(built) ? built : [built]).flatMap(b => ('output' in b ? b.output : [])).find(a => a.type === 'asset' && a.fileName.endsWith('.css'));
    if (asset?.type !== 'asset') throw new Error('量欄的樣式編譯沒有產出 CSS');
    css = String(asset.source);
}, 60_000);

it('1～16 級：門檻是 n × 0.6em，長短寫法的條件剛好相反', () => {
    for (let ch = 1; ch <= VOL_FIT_MAX_CH; ch++) {
        const min = condition('fitMin', ch);
        expect(Number(/^\(width < ([\d.]+)em\)$/.exec(min)?.[1]), min).toBeCloseTo(ch * 0.6, 6);
        expect(condition('fitMax', ch)).toBe(`not ${min}`);
    }
});

it('尺寸容器的字級是「字寬 ÷ 0.6」：備用字型時 0.6em 仍等於那個字型的字寬；文字換回外層的字級', () => {
    expect(css).toMatch(/\.fit-vol_fit__\w+ \{[^}]*container-type: inline-size;[^}]*font-size: calc\(1ch \/ 0?\.6\)/);
    expect(css).toMatch(/\.fit-vol_fit__\w+ > span \{\s*font-size: calc\(2em - 1ch \/ 0?\.6\)/);
});

it('盒子不撐高所在的列：字級 150% 時字高 23.6px、五檔列高 22px，撐高會讓整列往下移', () => {
    expect(css).toMatch(/\.fit-vol_box__\w+ \{[^}]*min-height: 0;/);
});

// 舊版 WebView2 的 >= 容許 1/64px 誤差、< 不容許：兩個條件不是同一個比較時，門檻前 1/64px 內會一起收起來、量變空白
it.each([-2, -1, -0.5, 0, 0.5, 1, 2])('欄寬比門檻多 %d/64 px：剛好顯示一個寫法，而且放得下', d => {
    const hidden = (kind: 'fitMin' | 'fitMax', ch: number, em: number) => {
        const [, not, op, at] = /^(not )?\(width (<|>=) ([\d.]+)em\)$/.exec(condition(kind, ch))!;
        const hit = op === '<' ? em < Number(at) : em >= Number(at) - 1 / 64 / 12.512;
        return not ? !hit : hit;
    };
    for (const v of [9, 999, 12_345, 102_529, 1_234_567]) {
        const cands = volFit(v);
        for (const { ch } of cands) {
            const em = Number((ch * 0.6).toFixed(1)) + d / 64 / 12.512; // 字級 115% 時五檔量的字級 12.512px
            const shown = cands.filter((c, i) => !(c.text !== '…' && hidden('fitMin', c.ch, em)) && !(i > 0 && hidden('fitMax', cands[i - 1]!.ch, em)));
            expect(shown.map(c => c.text), `${v} 在 ${ch} 字寬的門檻`).toHaveLength(1);
            if (shown[0]!.text !== '…') expect(shown[0]!.ch * 0.6).toBeLessThanOrEqual(em + 1e-9);
        }
    }
});
