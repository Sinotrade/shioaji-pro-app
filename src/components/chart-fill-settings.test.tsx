// 成交標記的設定面板：形狀、標籤、顏色（買賣各自換色／跟 K 棒同色）、帳戶範圍 — 都是全域偏好，點了就寫入
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Segmented、Switch 用 src/ui 的替身（ui-design-system.md〈新增 src/ui 元件或參數〉）：分段是帶 aria-label 的 div 加 aria-pressed 的按鈕，開關是 role=switch 的按鈕
vi.mock('../ui', () => import('../ui/test-double'));

// localStorage 用記憶體（要在偏好模組載入前就位）
const store = vi.hoisted(() => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
        getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v),
    };
    return store;
});

import { DRAWING_PALETTE } from '../lib/chart-drawings';
import {
    CHART_FILL_BUY_KEY as BUY, CHART_FILL_COLOR_KEY as COLOR, CHART_FILL_SCOPE_KEY as SCOPE, CHART_FILL_SELL_KEY as SELL, CHART_FILL_SHAPE_KEY as SHAPE,
    CHART_FILL_STYLE_KEY as STYLE, chartFillColors, getChartFillColor, getChartFillScope, getChartFillStyle, setChartFillBuy, setChartFillColor,
    setChartFillScope, setChartFillSell, setChartFillShape, setChartFillStyle, useChartFillBuy, useChartFillColor, useChartFillScope, useChartFillSell,
    useChartFillShape, useChartFillStyle,
} from '../lib/chart-fill-prefs';
import * as drawStyles from './chart-drawing-tools.css';
import { ChevronUp } from 'lucide-react';
import { ChartFillSettings, FILL_SHAPE_NAME, FillShapeIcon } from './chart-fill-settings';

const CANDLE = { up: '#f23645', down: '#16b389' };
const DEFAULTS = chartFillColors('dark', CANDLE, 'distinct'); // 深色主題的預設藍買橘賣
// 面板的 props 由全域偏好的 hook 帶入（使用端的接法）：點了寫入偏好就跟著重畫
function Panel() {
    const [color, buy, sell] = [useChartFillColor(), useChartFillBuy(), useChartFillSell()];
    return createElement(ChartFillSettings, {
        shape: useChartFillShape(), style: useChartFillStyle(), color, scope: useChartFillScope(),
        colors: chartFillColors('dark', CANDLE, color, { buy, sell }), custom: { buy, sell }, account: '期貨 ****567',
    });
}

let view: ReactTestRenderer;
const mount = () => act(() => { view = create(createElement(Panel)); });
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setChartFillShape('triangle');
    setChartFillStyle('price');
    setChartFillColor('distinct');
    setChartFillScope('active');
    setChartFillBuy('');
    setChartFillSell('');
});
afterEach(() => {
    act(() => view?.unmount());
    vi.unstubAllGlobals();
});

// 看得到的文字（示意字元與色塊是 aria-hidden，不算）；鈕的名稱以 aria-label 優先（只有顏色列的買／賣鈕與色塊有）
const text = (n: ReactTestInstance | string): string => typeof n === 'string' ? n : n.props['aria-hidden'] ? '' : n.children.map(text).join('');
const name = (b: ReactTestInstance): string => b.props['aria-label'] ?? text(b).trim();
const groups = (label: string) => view.root.findAll((n) => n.type === 'div' && n.props['aria-label'] === label);
const row = (label: string) => groups(label)[0]!.findAllByType('button');
const pressed = (label: string) => row(label).filter((b) => b.props['aria-pressed']).map(name);
const click = (b: ReactTestInstance) => act(() => b.props.onClick());
const pick = (label: string, option: string) => click(row(label).find((b) => name(b) === option)!);
// 顏色列：買／賣兩顆鈕、鈕上的色塊、哪一邊的色盤開著、色盤裡描邊（選中）的色塊
type Side = '買的顏色' | '賣的顏色';
const side = (label: Side) => row('顏色').find((b) => name(b) === label)!;
const chips = () => (['買的顏色', '賣的顏色'] as const).map((label) => side(label).findAllByProps({ 'aria-hidden': true })[0]!.props.style.background);
const expanded = () => (['買的顏色', '賣的顏色'] as const).map((label) => side(label).props['aria-expanded']);
// 色塊後面的箭頭（lucide ChevronDown／ChevronUp）：down 可展開、up 已展開
const carets = () => (['買的顏色', '賣的顏色'] as const).map((label) => side(label).findAllByType(ChevronUp).length ? 'up' : 'down');
const active = (label: Side) => row(label).filter((b) => b.props.className === drawStyles.swatch.active).map(name);
// 開關（src/ui 的 Switch，立即生效的設定不用勾選框：ui-design-system.md〈元件選用〉）
const toggle = (label: string) => view.root.find((n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-label'] === label);
const candle = () => toggle('跟 K 棒同色');
const setCandle = (checked: boolean) => { if (candle().props['aria-checked'] !== checked) click(candle()); };
// 色盤前面的小字：正在換哪一邊
const pickerSide = (label: Side) => text(groups(label)[0]!.findAllByType('span')[0]!);

it('形狀四選一、標籤三選一：aria-pressed 是目前的偏好，點了就寫入；沒有「不畫／顯示」也沒有「完成」', () => {
    mount();
    expect(view.root.findAllByType('button').map(name)).toEqual([
        '三角形', '箭頭', '圓點', '菱形', '不標', '買賣', '價格', '買的顏色', '賣的顏色', '跟 K 棒同色', '全部帳戶',
    ]);
    // 色鈕不是分段裡的選項（沒有 aria-pressed）；跟 K 棒同色是另一個開關
    expect([pressed('顏色'), candle().props['aria-checked']]).toEqual([[], false]);
    expect(view.root.findAll((n) => n.type === 'input')).toEqual([]); // 沒有瀏覽器預設外觀的勾選框
    expect([pressed('形狀'), pressed('標籤')]).toEqual([['三角形'], ['價格']]);
    for (const [label, value] of [['箭頭', 'arrow'], ['圓點', 'circle'], ['菱形', 'diamond'], ['三角形', 'triangle']] as const) {
        pick('形狀', label);
        expect([pressed('形狀'), store.get(SHAPE)]).toEqual([[label], value]);
    }
    for (const [label, value] of [['不標', 'dot'], ['買賣', 'side'], ['價格', 'price']] as const) {
        pick('標籤', label);
        expect([pressed('標籤'), getChartFillStyle(), store.get(STYLE)]).toEqual([[label], value, value]);
    }
    expect(pressed('形狀')).toEqual(['三角形']); // 兩列各管各的
});

it('預覽列：買、賣各一個示意圖示（lucide），跟著目前的形狀、標籤與圖上的買賣色換', () => {
    setChartFillBuy(DRAWING_PALETTE[7]);
    mount();
    const preview = () => view.root.find((n) => n.props['data-fill-preview'] === '');
    const samples = () => preview().findAllByType(FillShapeIcon).map((i) => [i.props.shape, i.props.side, i.props.color]);
    expect([samples(), text(preview())]).toEqual([[['triangle', 'buy', DRAWING_PALETTE[7]], ['triangle', 'sell', DEFAULTS.sell]], '962965']);
    for (const [label, shape] of Object.entries(FILL_SHAPE_NAME).map(([shape, label]) => [label, shape])) {
        pick('形狀', label!);
        expect(samples().map(([s]) => s)).toEqual([shape, shape]);
    }
    pick('標籤', '買賣');
    expect(text(preview())).toBe('買 2口賣 2口');
    pick('標籤', '不標');
    expect(text(preview())).toBe('買賣');
});

it('點「買的顏色」展開色盤；選色寫入買色（賣色不動），原本同 K 棒就切回買賣各一色；「預設」把自選色清成空字串', () => {
    setChartFillBuy(DRAWING_PALETTE[0]);
    setChartFillColor('candle');
    mount();
    expect([expanded(), carets(), groups('買的顏色'), chips()]).toEqual([[false, false], ['down', 'down'], [], [CANDLE.up, CANDLE.down]]);
    click(side('買的顏色'));
    expect([expanded(), carets(), getChartFillColor()]).toEqual([[true, false], ['up', 'down'], 'candle']); // 只是打開色盤，還沒換
    expect([pickerSide('買的顏色'), row('買的顏色').map(name)]).toEqual(['買', [...DRAWING_PALETTE.map((c) => `顏色 ${c}`), '預設色']]);
    expect([active('買的顏色'), pressed('買的顏色')]).toEqual([[], []]); // 同 K 棒時自選色和預設色都沒在用
    pick('買的顏色', `顏色 ${DRAWING_PALETTE[2]}`);
    expect([store.get(BUY), store.get(SELL), getChartFillColor(), store.get(COLOR)]).toEqual([DRAWING_PALETTE[2], '', 'distinct', 'distinct']);
    expect([chips(), active('買的顏色'), pressed('買的顏色')]).toEqual([[DRAWING_PALETTE[2], DEFAULTS.sell], [`顏色 ${DRAWING_PALETTE[2]}`], [`顏色 ${DRAWING_PALETTE[2]}`]]); // 沒選的賣色用預設
    expect(expanded()).toEqual([true, false]); // 色盤留著，可以繼續換
    pick('買的顏色', '預設色');
    expect([store.get(BUY), getChartFillColor(), chips(), active('買的顏色'), pressed('買的顏色')]).toEqual(['', 'distinct', [DEFAULTS.buy, DEFAULTS.sell], [], ['預設色']]);
    click(side('買的顏色')); // 再點一次收起
    expect([expanded(), groups('買的顏色')]).toEqual([[false, false], []]);
});

it('賣色一樣換；色盤一次只開一邊', () => {
    mount();
    click(side('買的顏色'));
    click(side('賣的顏色'));
    expect([expanded(), groups('買的顏色').length, groups('賣的顏色').length, pickerSide('賣的顏色')]).toEqual([[false, true], 0, 1, '賣']);
    pick('賣的顏色', `顏色 ${DRAWING_PALETTE[5]}`);
    expect([store.get(SELL), store.get(BUY), chips()]).toEqual([DRAWING_PALETTE[5], '', [DEFAULTS.buy, DRAWING_PALETTE[5]]]);
    pick('賣的顏色', '預設色');
    expect([store.get(SELL), chips()]).toEqual(['', [DEFAULTS.buy, DEFAULTS.sell]]);
});

it('勾「跟 K 棒同色」切換 candle／distinct 並收起色盤；自選色留著，取消勾選後還在', () => {
    setChartFillBuy(DRAWING_PALETTE[1]);
    mount();
    click(side('買的顏色'));
    expect([candle().props['aria-checked'], expanded(), active('買的顏色')]).toEqual([false, [true, false], [`顏色 ${DRAWING_PALETTE[1]}`]]);
    setCandle(true);
    expect([getChartFillColor(), store.get(COLOR), candle().props['aria-checked']]).toEqual(['candle', 'candle', true]);
    expect([expanded(), groups('買的顏色'), chips()]).toEqual([[false, false], [], [CANDLE.up, CANDLE.down]]);
    setCandle(false);
    expect([getChartFillColor(), store.get(COLOR), candle().props['aria-checked']]).toEqual(['distinct', 'distinct', false]);
    expect([store.get(BUY), chips()]).toEqual([DRAWING_PALETTE[1], [DRAWING_PALETTE[1], DEFAULTS.sell]]);
});

it('帳戶那一列：「全部帳戶」開關；關著時寫出目前帳戶名稱，打開改成全部帳戶，再關回來', () => {
    mount();
    const all = () => toggle('全部帳戶');
    const line = () => [all().props['aria-checked'], text(all().parent!.parent!).trim()];
    expect(line()).toEqual([false, '全部帳戶目前：期貨 ****567']);
    click(all());
    expect([getChartFillScope(), store.get(SCOPE), line()]).toEqual(['all', 'all', [true, '全部帳戶合併同一市場所有帳戶；明細逐筆列出帳戶']]);
    click(all());
    expect([getChartFillScope(), store.get(SCOPE), line()]).toEqual(['active', 'active', [false, '全部帳戶目前：期貨 ****567']]);
});
