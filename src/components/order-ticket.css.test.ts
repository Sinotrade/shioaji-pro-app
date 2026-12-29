// 下單面板在窄面板的排法：用編譯後的樣式算出數字欄放得下幾個字。實際排版在瀏覽器量，
// 這裡鎖住寬度門檻和標題寬、步進鈕、字級、留白之間的關係，改了其中一個、門檻沒跟著改就會失敗。
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import * as ticket from './order-ticket.css';
import * as us from './us-ticket.css';

interface Rule { selector: string; container: string | null; declarations: Record<string, string> }
let rules: Rule[];

beforeAll(async () => {
    const built = await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [vanillaExtractPlugin({ identifiers: 'debug' })],
        build: { write: false, minify: false, cssCodeSplit: false, lib: {
            entry: ['order-ticket', 'us-ticket'].map(name => path.resolve(`src/components/${name}.css.ts`)), formats: ['es'],
        } },
    });
    const output = (Array.isArray(built) ? built : [built]).flatMap(bundle => 'output' in bundle ? bundle.output : []);
    const asset = output.find(item => item.type === 'asset' && item.fileName.endsWith('.css'));
    if (!asset || asset.type !== 'asset') throw new Error('下單面板 CSS 編譯沒有產出樣式');
    const declarations = (body: string) => Object.fromEntries(body.split(';').flatMap(part => {
        const colon = part.indexOf(':');
        return colon < 0 ? [] : [[part.slice(0, colon).trim(), part.slice(colon + 1).trim()]];
    }));
    const parse = (css: string, container: string | null): Rule[] =>
        [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1]!.trim(), container, declarations: declarations(m[2]!) }));
    const css = String(asset.source).replace(/\/\*[\s\S]*?\*\//g, '');
    const AT = /@container ([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g;
    rules = [...parse(css.replace(AT, ''), null), ...[...css.matchAll(AT)].flatMap(m => parse(m[2]!, m[1]!.trim()))];
}, 60_000);

const dot = (className: string) => `.${className.split(' ')[0]}`;
/** calc(10.02rem + 70px)、calc(11rem / 18.4)、var(--space-md)、5px 換成這個根字級下的 px */
function px(value: string, rem: number): number {
    const flat = value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => rules.find(r => r.declarations[name] !== undefined)!.declarations[name]!);
    return flat.replace(/calc\(|\)/g, '').split('+').reduce((sum, part) => {
        const [size, by = '1'] = part.split('/') as [string, string?];
        return sum + parseFloat(size) * (/rem\s*$/.test(size) ? rem : 1) / parseFloat(by);
    }, 0);
}
const limitPx = (rule: Rule, rem: number) => px(/max-width:\s*(.+)\)$/.exec(rule.container!)![1]!, rem);
/** 面板內寬 width 時 selector 的屬性值；同一個 selector 的容器規則蓋過一般規則 */
function css(selector: string, property: string, width: number, rem: number): string | undefined {
    return rules.filter(r => r.selector === selector && r.declarations[property] !== undefined && (r.container === null || width <= limitPx(r, rem)))
        .map(r => r.declarations[property]).at(-1);
}

const SCROLLBAR = 8; // theme.css.ts 的 ::-webkit-scrollbar
const FONT_SCALES = [1, 1.15, 1.3, 1.5];
const stepperLabel = () => `${dot(ticket.fieldLabel)}:has(+ ${dot(ticket.stepBtn)})`;
const stacked = (width: number, rem: number) => css(dot(ticket.fieldRow), 'flex-wrap', width, rem) === 'wrap' && css(stepperLabel(), 'width', width, rem) === '100%';

const value = (selector: string, property: string, width: number, rem: number) => px(css(selector, property, width, rem)!, rem);
/** 面板內寬 width 時，扣掉捲軸和左右留白後一列有多寬 */
const rowWidth = (width: number, rem: number) =>
    width - SCROLLBAR - 2 * px(css(dot(ticket.body), 'padding-left', width, rem) ?? css(dot(ticket.body), 'padding', width, rem)!, rem);
/** 寬 box 的數字框放得下幾個數字（等寬字，一個字 0.6em） */
function fits(box: number, width: number, rem: number) {
    const right = px(css(dot(ticket.numInput), 'padding', width, rem)!.split(' ')[1]!, rem);
    const left = css(dot(ticket.numInput), 'padding-left', width, rem);
    return (box - 2 - right - (left === undefined ? right : px(left, rem))) / (0.6 * value(dot(ticket.numInput), 'font-size', width, rem));
}
/** 價格、數量的輸入框在面板內寬 width 時放得下幾個數字 */
function digits(width: number, rem: number) {
    const gap = value(dot(ticket.fieldRow), 'gap', width, rem);
    const inline = stacked(width, rem) ? 0 : value(dot(ticket.fieldLabel), 'width', width, rem) + gap;
    return fits(rowWidth(width, rem) - inline - 2 * (value(dot(ticket.stepBtn), 'width', width, rem) + gap), width, rem);
}

describe('下單面板的價格與數量', () => {
    it('從最窄（206px）起，字級 100% 到 150% 都放得下 7 個字（2512.35、16543.5）', () => {
        for (const scale of FONT_SCALES) {
            for (let panel = 206; panel <= 420; panel++) expect(digits(panel - 2, 16 * scale), `面板 ${panel}px、字級 ${scale * 100}%`).toBeGreaterThanOrEqual(7);
        }
    });

    it('預設寬度（1280 與 1600 的視窗）、字級 115% 時標題仍在左邊，左右留白不變', () => {
        for (const panel of [259, 326]) {
            expect(stacked(panel - 2, 18.4), `面板 ${panel}px`).toBe(false);
            expect(css(dot(ticket.body), 'padding-left', panel - 2, 18.4)).toBeUndefined();
        }
        // 1600 的視窗：數字框的留白也不變，美股的提示字（市價 219.92）才不會位移
        expect(rules.filter(r => r.selector.endsWith(dot(ticket.numInput)) && r.declarations['padding-left'] !== undefined
            && (r.container === null || 324 <= limitPx(r, 18.4)))).toEqual([]);
    });

    it('停損、停利縮到最小也放得下 7 個字；標題旁邊放不下時整組換到下一列', () => {
        for (const rem of FONT_SCALES.map(scale => 16 * scale)) {
            const min = px(css(dot(ticket.bracketInput), 'min-width', 204, rem)!, rem);
            expect((min - 2 - 8) / (0.6 * 0.92 * rem)).toBeGreaterThanOrEqual(7);
            const group = css(dot(ticket.bracketInputs), 'flex', 204, rem)!.replace('1 1 ', '');
            expect(px(group, rem)).toBeGreaterThanOrEqual(min);
        }
    });

    it('分倉的帳號在窄面板自己一行，不用固定寬度撐出左右捲軸；預設寬度不變', () => {
        expect(css(dot(ticket.splitAcctLabel), 'width', 204, 24)).toBe('auto');
        for (const panel of [259, 326]) expect(css(dot(ticket.splitAcctLabel), 'width', panel - 2, 18.4)).toBe('7.6rem');
    });
});

describe('送出鈕和結果訊息', () => {
    const at = (selector: string, property: string) => css(selector, property, 324, 18.4);

    it('欄位捲動時貼齊面板底部，底色不透明，欄位不會露出來', () => {
        expect(at(dot(ticket.body), 'overflow-y')).toBe('auto');
        expect(at(dot(ticket.submitBar), 'position')).toBe('sticky');
        // 捲動區的下留白也算進固定的位置，扣掉同樣的量才貼齊面板底部
        expect(at(dot(ticket.submitBar), 'bottom')).toBe(`calc(-1 * ${at(dot(ticket.body), 'padding')})`);
        expect(at(dot(ticket.submitBar), 'background')).toMatch(/^var\(--color-panel/);
    });

    it('不蓋住面板右下角拉大小的把手（把手沒有自己的層級，這一列有的話會在它上面）', () => {
        expect(at(dot(ticket.submitBar), 'z-index')).toBeUndefined();
    });

    it('鍵盤移到被擋住的欄位時捲到固定列上面；焦點在送出鈕上時欄位不跟著捲', () => {
        expect(at(`${dot(ticket.body)}:has(> :not(${dot(ticket.submitBar)}):focus-within)`, 'scroll-padding-bottom')).toBe('var(--submit-bar-height)');
        expect(at(dot(ticket.body), 'scroll-padding-bottom')).toBeUndefined();
    });

    it('固定留一行放結果，按鈕不會因為結果出現而移動；長訊息有上限，超過的自己捲動', () => {
        const line = px(at(dot(ticket.submitResult), 'min-height')!, 18.4);
        expect(line).toBeGreaterThanOrEqual(0.68 * 18.4 * 1.2);
        const max = px(at(dot(ticket.submitResult), 'max-height')!, 18.4);
        // 「結果不確定」的說明在最窄的面板約 5 行
        expect(max / line).toBeGreaterThanOrEqual(5);
        expect(at(dot(ticket.submitResult), 'overflow-y')).toBe('auto');
    });
});

describe('美股的價格與數量', () => {
    const unitRow = () => `${dot(ticket.fieldRow)}:has(> ${dot(us.unit)})`;
    const label = () => `${dot(ticket.fieldLabel)}:has(~ ${dot(us.unit)})`;

    it('一列放不下 8 個字（123.4567）、帶入鈕與單位時，標題和單位才移到上面', () => {
        expect(css(label(), 'width', 204, 18.4)).toBe('100%');
        expect(css(unitRow(), 'flex-wrap', 204, 18.4)).toBe('wrap');
        expect(css(`${dot(ticket.fieldLabel)} ~ ${dot(us.unit)}`, 'position', 204, 18.4)).toBe('absolute');
        expect(css(`${dot(ticket.fieldLabel)} + ${dot(ticket.numInput)}`, 'flex-basis', 204, 18.4)).toBe('calc(8ch + 10px)');
        expect(css(label(), 'width', 324, 18.4), '1600 視窗的預設寬度').toBeUndefined();
        for (const rem of FONT_SCALES.map(scale => 16 * scale)) {
            const limit = limitPx(rules.find(r => r.selector === label())!, rem);
            // 留白 2rem＋標題 3.4rem＋間距 0.75rem＋8 個字＋「市價帶入」4 個全形字＋USD（Inter 不到 2.1em）
            const row = (2 + 3.4 + 0.75 + 8 * 0.6 * 0.92 + 4 * 0.62 + 2.1 * 0.66) * rem + SCROLLBAR + 10 + 14;
            expect(limit).toBeGreaterThanOrEqual(row);
        }
    });

    /** 價格框的寬度：同一列有「市價帶入」（4 個全形字，框線加留白 14px）；標題和單位移到上面後還放不下，按鈕才換行 */
    function priceBox(width: number, rem: number) {
        const gap = value(dot(ticket.fieldRow), 'gap', width, rem);
        const row = rowWidth(width, rem);
        const button = 4 * 0.62 * rem + 14;
        if (css(label(), 'width', width, rem) !== '100%') return row - (3.4 + 2.1 * 0.66) * rem - 3 * gap - button;
        return 8 * 0.6 * 0.92 * rem + 10 + gap + button <= row ? row - gap - button : row;
    }

    it('從最窄起，字級 100% 到 150% 價格都放得下 8 個字；標題移到上面時，還沒輸入的提示字（市價 123.4567）也完整', () => {
        const price = `${dot(ticket.fieldLabel)} + ${dot(ticket.numInput)}`;
        for (const rem of FONT_SCALES.map(scale => 16 * scale)) {
            for (let width = 204; width <= 418; width++) {
                const at = `面板 ${width + 2}px、根字級 ${rem}px`;
                const box = priceBox(width, rem);
                expect(fits(box, width, rem), at).toBeGreaterThanOrEqual(8);
                if (css(label(), 'width', width, rem) !== '100%') continue;
                const font = px(css(`${price}::placeholder`, 'font-size', width, rem) ?? css(dot(ticket.numInput), 'font-size', width, rem)!, rem);
                // 2 個全形字、空格和 8 個數字
                expect((box - 10) / font, `${at} 的提示字`).toBeGreaterThanOrEqual(2 + 9 * 0.6);
            }
        }
    });

    it('帳戶：帳號留在標題右邊折行，不整段換到下一列', () => {
        expect(css(`${dot(ticket.fieldRow)} > ${dot(us.infoMeta)}`, 'flex', 204, 18.4)).toBe('1');
    });
});
