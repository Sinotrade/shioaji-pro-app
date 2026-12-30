// src/components/fit-vol.test.tsx：窄欄的量。全部寫法都在 DOM（測試環境不跑容器查詢，畫面上由 CSS 只留一個），
// 每個寫法帶自己寬度區間的 class；縮寫與「…」才有 tooltip
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FitVol } from './fit-vol';
import * as styles from './fit-vol.css';

let view: ReactTestRenderer | undefined;
const render = (props: Parameters<typeof FitVol>[0]) => {
    act(() => { view = create(createElement(FitVol, props)); });
    return view!.root.children[0] as ReactTestInstance;
};
const spans = (box: ReactTestInstance) => (box.children[0] as ReactTestInstance).children as ReactTestInstance[];
const texts = (box: ReactTestInstance) => spans(box).map(s => s.children.join(''));

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => { act(() => view?.unmount()); view = undefined; vi.unstubAllGlobals(); });

it('102,529：完整、10.3萬、10萬、…；每個寫法只在盒子寬度落在自己的區間時顯示', () => {
    const box = render({ value: 102_529, align: 'end', label: '買量', unit: '張' });
    expect(box.props.className).toBe(styles.fitBoxAlign.end);
    expect(texts(box)).toEqual(['102,529', '10.3萬', '10萬', '…']);
    // 寬 7、6、4、1 ch：放得下 7ch 顯示完整；6～7ch 顯示 10.3萬；4～6ch 顯示 10萬；更窄才是「…」
    expect(spans(box).map(s => s.props.className)).toEqual([
        styles.fitMin[7],
        `${styles.fitMin[6]} ${styles.fitMax[7]} ${styles.fitAlt}`,
        `${styles.fitMin[4]} ${styles.fitMax[6]} ${styles.fitAlt}`,
        `${styles.fitMax[4]} ${styles.fitAlt}`,
    ]);
    // 完整數字不加 tooltip（滑過去仍是格子本身的「限價買 …」）
    expect(spans(box).map(s => s.props.title)).toEqual([undefined, '買量 102,529 張', '買量 102,529 張', '買量 102,529 張']);
});

it('一萬以下只有完整數字與「…」；零股以股計', () => {
    const box = render({ value: 2511, align: 'start', label: '賣量', unit: '股' });
    expect(box.props.className).toBe(styles.fitBoxAlign.start);
    expect(texts(box)).toEqual(['2,511', '…']);
    expect(spans(box)[1]!.props.className).toBe(`${styles.fitMax[5]} ${styles.fitAlt}`);
    expect(spans(box)[1]!.props.title).toBe('賣量 2,511 股');
});

it('沒有量：空盒子照樣佔位', () => {
    const box = render({ value: undefined, align: 'end', label: '買量', unit: '張' });
    expect(box.type).toBe('span');
    expect(box.children).toHaveLength(0);
});

it('hug：盒子寬＝完整數字寬（多 1px，用負邊界抵掉，不推動旁邊的字），前面的字貼著數字；格子本身是盒子時帶上格子的樣式', () => {
    const box = render({ value: 1_234_567, align: 'end', label: '賣量合計', unit: '張', hug: true, className: 'cell' });
    expect(box.props.className).toBe(`${styles.fitBoxAlign.end} ${styles.hug} cell`);
    expect(box.props.style).toEqual({ width: 'calc(9ch + 1px)', marginInlineStart: '-1px' });
    expect(texts(box)).toEqual(['1,234,567', '123萬', '…']);
    expect(render({ value: 1_913, align: 'start', label: '買量合計', unit: '張', hug: true }).props.style).toEqual({ width: 'calc(5ch + 1px)', marginInlineEnd: '-1px' });
    expect(render({ value: 5, align: 'end', label: '買量', unit: '張' }).props.style).toBeUndefined();
});

it('每個級距的 class 都不同（1～16ch）', () => {
    const all = Array.from({ length: 16 }, (_, i) => [styles.fitMin[i + 1], styles.fitMax[i + 1]]).flat();
    expect(all.every(c => typeof c === 'string' && c.length > 0)).toBe(true);
    expect(new Set(all).size).toBe(32);
});
