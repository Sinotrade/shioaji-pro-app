// 排行榜的排版規則（編譯後的 CSS）。實際排版在瀏覽器量，這裡鎖住會造成回歸的宣告。
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';

interface Rule { selector: string; declarations: Record<string, string>; conditions: string[] }
let rules: Rule[];
let classes: typeof import('./scanner-panel.css');

// 只解析編譯後的規則與條件，不模擬瀏覽器 specificity 或實際排版。
function parseRules(css: string, conditions: string[] = []): Rule[] {
    const result: Rule[] = [];
    let cursor = 0;
    while (cursor < css.length) {
        const open = css.indexOf('{', cursor);
        if (open < 0) break;
        let depth = 1;
        let close = open + 1;
        for (; close < css.length && depth; close++) {
            if (css[close] === '{') depth++;
            if (css[close] === '}') depth--;
        }
        const selector = css.slice(cursor, open).trim();
        const body = css.slice(open + 1, close - 1);
        if (selector.startsWith('@')) result.push(...parseRules(body, [...conditions, selector]));
        else result.push({ selector, conditions, declarations: Object.fromEntries(body.split(';').flatMap(part => {
            const colon = part.indexOf(':');
            return colon < 0 ? [] : [[part.slice(0, colon).trim(), part.slice(colon + 1).trim()]];
        })) });
        cursor = close;
    }
    return result;
}

beforeAll(async () => {
    const built = await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [vanillaExtractPlugin({ identifiers: 'debug' })],
        build: { write: false, minify: false, cssCodeSplit: false, lib: {
            entry: path.resolve('src/components/scanner-panel.css.ts'), formats: ['es'],
        } },
    });
    const output = (Array.isArray(built) ? built : [built]).flatMap(bundle => 'output' in bundle ? bundle.output : []);
    const css = output.find(asset => asset.type === 'asset' && asset.fileName.endsWith('.css'));
    const js = output.find(asset => asset.type === 'chunk');
    if (!css || css.type !== 'asset' || !js || js.type !== 'chunk') throw new Error('排行榜 CSS 編譯沒有產出樣式或 class 對照');
    rules = parseRules(String(css.source).replace(/\/\*[\s\S]*?\*\//g, ''));
    classes = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(js.code).toString('base64')}`);
}, 60_000);

/** 極窄：代號欄放不下 6 字的門檻 */
const COMPACT = '10.75rem';
/** 第 2 行的數字就是排名依據的榜 */
const BASIS_MODES = ['vol', 'amt'];

const dot = (className: string) => `.${className}`;
/** 選擇器正好是 selector 的宣告；maxWidth 給容器門檻時只看那個門檻底下的規則，不給就只看沒有條件的 */
function declared(selector: string, maxWidth?: string): Record<string, string> {
    const applies = (rule: Rule) => maxWidth === undefined
        ? !rule.conditions.length
        : rule.conditions.some(condition => condition.startsWith('@container') && new RegExp(`max-width:\\s*${maxWidth}\\)`).test(condition));
    return Object.assign({}, ...rules
        .filter(rule => applies(rule) && rule.selector.split(',').some(part => part.trim() === selector))
        .map(rule => rule.declarations));
}
const basisNumber = (mode: string) => `${dot(classes.row)}[data-mode="${mode}"] ${dot(classes.scSub)}`;

describe('編譯後的排行榜 CSS', () => {
    it('量榜、額榜的依據數字用主要文字色，和價格同大小、同字重；其他榜維持次要文字色的小字', () => {
        // 價格的字級來自列、字重來自 scValue
        expect(declared(dot(classes.scValue))['font-size']).toBeUndefined();
        expect(declared(dot(classes.scPrice))['font-size']).toBeUndefined();
        for (const mode of BASIS_MODES) {
            const rule = declared(basisNumber(mode));
            expect(rule.color, mode).toBe(declared(dot(classes.scCode)).color);
            expect(rule['font-size'], mode).toBe('inherit');
            expect(rule['font-weight'], mode).toBe(declared(dot(classes.scValue))['font-weight']);
        }
        const others = declared(dot(classes.scSub));
        expect(others.color).toBe(declared(dot(classes.rank)).color);
        expect(others['font-size']).toBe('0.62rem');
        expect(rules.filter(rule => /\[data-mode="(?!vol"|amt")/.test(rule.selector))).toEqual([]);
    });

    it('極窄時量榜、額榜多一行放依據數字，寬度跟著面板；其他榜照舊收起', () => {
        expect(declared(dot(classes.scSub), COMPACT).display).toBe('none');
        for (const mode of BASIS_MODES) {
            const rule = declared(basisNumber(mode), COMPACT);
            expect(rule.display, mode).toBe('block');
            expect(rule['grid-row'], mode).toBe('3');
            // 字級 150% 的最窄面板欄寬加起來比面板寬：這一行不跟著欄，右緣留在面板內
            expect(rule['grid-column'], mode).toBe('1 / -1');
            expect(rule['justify-self'], mode).toBe('start');
            expect(rule.width, mode).toMatch(/^calc\(100cqw - /);
        }
        expect(declared(dot(classes.scSub))['text-align']).toBe('right');
    });

    it('榜別鈕的字不拆成兩行，放不下時整顆換到下一列；複選的做多、放空維持原本的排法', () => {
        expect(declared(dot(classes.modeSwitcher))['flex-wrap']).toBe('wrap');
        expect(declared(`${dot(classes.modeSwitcher)} > button`)['white-space']).toBe('nowrap');
        // 做多、放空共用 switcher 與 sw：這兩個本身不換列、也不禁止換行，複選的門檻列才會和原本一樣
        expect(declared(dot(classes.switcher))['flex-wrap']).toBeUndefined();
        for (const name of `${classes.sw.on} ${classes.sw.off}`.split(' ')) {
            expect(declared(dot(name))['white-space'], name).toBeUndefined();
        }
    });

    it('讀取失敗的說明可以換行，不截斷', () => {
        const rule = declared(dot(classes.errorText));
        expect(rule['text-align']).toBe('center');
        expect(rule['white-space']).toBeUndefined();
        expect(rule.overflow).toBeUndefined();
        expect(rule['text-overflow']).toBeUndefined();
    });
});
