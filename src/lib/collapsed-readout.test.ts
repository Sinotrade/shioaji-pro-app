// @vitest-environment happy-dom
// 單行讀值列：找出放不下而收起（換到下一行、被隱藏）的項目，寫進 title。
// happy-dom 不做排版，每一項的位置由測試直接給；真實幾何在瀏覽器量。
import { describe, expect, it } from 'vitest';
import { collapsedText, syncCollapsedTitle } from './collapsed-readout';

const ROW_TOP = 100;
const LINE = 23;

interface Item {
    text: string;
    /** 離讀值列頂端多遠（px）；0 = 第一行頂端 */
    top?: number;
    /** 這一項自己被省略號截斷（內容比框寬） */
    cut?: boolean;
}

function row(items: Item[]): HTMLElement {
    const el = document.createElement('span');
    el.getBoundingClientRect = () => ({ top: ROW_TOP, height: LINE }) as DOMRect;
    for (const item of items) {
        const child = document.createElement('span');
        child.textContent = item.text;
        child.getBoundingClientRect = () => ({ top: ROW_TOP + (item.top ?? 0), height: 19 }) as DOMRect;
        Object.defineProperty(child, 'clientWidth', { value: 60 });
        Object.defineProperty(child, 'scrollWidth', { value: item.cut ? 74 : 60 });
        el.append(child);
    }
    return el;
}

// 第二行：樣式的 row-gap 讓它離第一行再遠一行
const NEXT = LINE * 2;

describe('collapsedText', () => {
    it('全部在第一行時沒有收起的項目（同一行內基線對齊、置中的項目只比行頂低幾 px）', () => {
        const el = row([
            { text: '試撮 2,030 +0.25%', top: 1 },
            { text: '2,025' },
            { text: '+40.00', top: 3 },
            { text: ' (+2.02%)', top: 3 },
            { text: '均 2,012.02', top: 3 },
        ]);
        expect(collapsedText(el)).toBe('');
    });

    it('換到下一行的項目依畫面順序列出，看得到的不列', () => {
        const el = row([
            { text: '2,025' },
            { text: '+40.00', top: 3 },
            { text: ' (+2.02%)', top: 3 },
            { text: '均 2,012.02', top: NEXT + 3 },
            { text: '高 2,035 低 2,000', top: NEXT + 3 },
            { text: '量 12,383', top: NEXT + 3 },
        ]);
        expect(collapsedText(el)).toBe('均 2,012.02 高 2,035 低 2,000 量 12,383');
    });

    it('漲跌幅開頭的空白不帶進提示；沒有文字的項目略過', () => {
        const el = row([
            { text: '45,889' },
            { text: '', top: NEXT },
            { text: ' (+1.50%)', top: NEXT + 3 },
            { text: '量 12,383', top: NEXT * 2 + 3 },
        ]);
        expect(collapsedText(el)).toBe('(+1.50%) 量 12,383');
    });

    it('不支援 row-gap 的舊瀏覽器：第二行緊貼第一行下方，一樣算收起', () => {
        const el = row([{ text: '2,025' }, { text: '量 12,383', top: LINE - 0.02 }]);
        expect(collapsedText(el)).toBe('量 12,383');
    });

    it('第一項比讀值列寬、被省略號截斷時也列出', () => {
        const el = row([{ text: '45,889', cut: true }, { text: '+679 (+1.50%)', top: NEXT + 3 }]);
        expect(collapsedText(el)).toBe('45,889 +679 (+1.50%)');
    });

    it('只有第一項會被截斷：其他項目的寬度差不當成收起', () => {
        const el = row([{ text: '2,025' }, { text: '+40.00', top: 3, cut: true }]);
        expect(collapsedText(el)).toBe('');
    });

    it('沒有任何項目時回空字串', () => {
        expect(collapsedText(row([]))).toBe('');
    });
});

describe('syncCollapsedTitle', () => {
    it('有收起的項目時寫進 title，全部放得下時拿掉 title', () => {
        const el = row([{ text: '2,025' }, { text: '量 12,383', top: NEXT + 3 }]);
        syncCollapsedTitle(el);
        expect(el.getAttribute('title')).toBe('量 12,383');

        const wide = row([{ text: '2,025' }, { text: '量 12,383', top: 3 }]);
        wide.title = '量 12,383';
        syncCollapsedTitle(wide);
        expect(wide.hasAttribute('title')).toBe(false);
    });

    it('數字更新後再滑過，title 跟著換成新的值', () => {
        const el = row([{ text: '2,025' }, { text: '量 12,383', top: NEXT + 3 }]);
        syncCollapsedTitle(el);
        el.children[1]!.textContent = '量 12,400';
        syncCollapsedTitle(el);
        expect(el.title).toBe('量 12,400');
    });
});
