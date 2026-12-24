// @vitest-environment happy-dom
// 切面板的下單安全：焦點不落在按鈕或輸入框、離開改價框不送出、連按兩下 Esc 不變
import { readFileSync } from 'node:fs';
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Trade } from '../lib/types/order';

const h = vi.hoisted(() => ({
    escCancelAll: false, cancelAllOrders: vi.fn(async () => 1), notify: vi.fn(), updatePrice: vi.fn(async () => ({})), updateQty: vi.fn(async () => ({})),
}));
vi.mock('../lib/risk', () => ({ getRiskSettings: () => ({ escCancelAll: h.escCancelAll }) }));
vi.mock('../lib/trade', () => ({ cancelAllOrders: h.cancelAllOrders, notify: h.notify }));
vi.mock('../lib/shioaji', () => ({ updateOrderQty: h.updateQty, updateOrderPrice: h.updatePrice, cancelOrder: vi.fn() }));
vi.mock('../components/bottom-dock-us', () => ({ usAccountGroupKey: () => '', UsOrderActions: () => null, usOrderPriceText: () => '', usOrderRowKey: () => '', usStatusBucket: () => 'dead', UsTag: () => null }));
vi.mock('../lib/us/us-trading-state', () => ({ usRemaining: () => '0' }));

import { OrderEditor } from '../components/bottom-dock-orders';
import { resetEscCancelArm } from '../lib/esc-cancel-arm';
import { trackFocusedPanel } from '../lib/shortcuts/guards';
import { useDockTabRequest, whenPanelShown } from '../lib/shortcuts/panels';
import { __setShortcutPlatformForTests, resetAllBindings, setBinding } from '../lib/shortcuts/store';
import { useChartShortcuts } from './use-chart-shortcuts';
import { TICKET_ACTION_EVENT, useHotkeys } from './use-hotkeys';
import { usePanelShortcuts } from './use-panel-shortcuts';

const locate = vi.fn();
const send = vi.fn();
const side = vi.fn();
const interval = vi.fn();
const hide = vi.fn();
const trade = { order: { id: 'fixture', price: 100, quantity: 3 }, contract: { code: 'FIXTURE' },
    status: { status: 'Submitted', deal_quantity: 0, cancel_quantity: 0, modified_price: 0 } } as unknown as Trade;

function Chart() {
    const host = useRef<HTMLDivElement>(null);
    useChartShortcuts(host, '.chart', { interval, hideDrawings: hide });
    return <div className='chart'><button>工具列</button><div ref={host} data-panel-focus /></div>;
}
function Dock() {
    const [tab, setTab] = useState('positions');
    useDockTabRequest(setTab);
    return (
        <>
            <div role='tablist'>
                {['positions', 'orders', 'account'].map((t) => <button key={t} role='tab' aria-selected={t === tab} onClick={() => setTab(t)}>{t}</button>)}
            </div>
            {tab === 'orders' && <OrderEditor trade={trade} field='price' onChanged={() => {}} />}
        </>
    );
}
function App() {
    useHotkeys({ onOpenPalette: () => {}, onAfterCancelAll: () => {} });
    usePanelShortcuts(locate);
    return (
        <>
            <div data-block-id='c1' data-block-type='chart'><Chart /></div>
            <div data-block-id='c2' data-block-type='chart'><Chart /></div>
            <div data-block-id='t' data-block-type='ticket'><form onSubmit={send}><input /><button type='submit' onClick={send}>買進</button></form></div>
            <div data-block-id='f' data-block-type='flash'><button onClick={send}>市價買</button></div>
            <div data-block-id='d' data-block-type='dock'><Dock /></div>
        </>
    );
}

let root: Root;
let untrack: () => void;
const cell = (id: string) => document.querySelector<HTMLElement>(`[data-block-id="${id}"]`)!;
const press = async (init: KeyboardEventInit) => {
    const target = document.activeElement ?? document.body;
    await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
        target.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, ...init }));
        await new Promise((r) => setTimeout(r, 20));
    });
};
const mod = (n: number) => ({ code: `Digit${n}`, key: String(n), metaKey: true });
const tab = (code: 'BracketLeft' | 'BracketRight') => ({ code, key: code === 'BracketLeft' ? '{' : '}', metaKey: true, shiftKey: true });
const esc = { code: 'Escape', key: 'Escape' };

beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    localStorage.clear();
    __setShortcutPlatformForTests('mac');
    h.escCancelAll = false;
    resetEscCancelArm();
    vi.clearAllMocks();
    window.addEventListener(TICKET_ACTION_EVENT, side);
    untrack = trackFocusedPanel();
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => root.render(<App />));
});
afterEach(async () => {
    untrack();
    await act(async () => root.unmount());
    window.removeEventListener(TICKET_ACTION_EVENT, side);
    resetAllBindings();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
});

describe('切到面板後不會送單', () => {
    it.each([[3, 't'], [4, 'f'], [5, 'd'], [6, 'd']])('⌘%s：焦點在面板本身，按 Enter、空白鍵、B、S 都沒有送出', async (n, id) => {
        await press(mod(n));
        expect(document.activeElement).toBe(cell(id));
        expect(locate).toHaveBeenLastCalledWith(id);
        for (const key of [{ code: 'Enter', key: 'Enter' }, { code: 'Space', key: ' ' }, { code: 'KeyB', key: 'b' }, { code: 'KeyS', key: 's' }]) await press(key);
        expect(send).not.toHaveBeenCalled();
        // B、S 和焦點不在輸入框時一樣，只切買賣
        expect(side).toHaveBeenCalledTimes(2);
    });

    it('離開面板後不留 tabindex', async () => {
        await press(mod(3));
        await press(mod(4));
        expect(cell('t').hasAttribute('tabindex')).toBe(false);
    });

    it('委託確認開著時不能切', async () => {
        const box = document.body.appendChild(document.createElement('div'));
        box.innerHTML = '<div role="dialog" aria-modal="true"><button>取消</button></div>';
        const cancel = box.querySelector('button')!;
        cancel.focus();
        for (const key of [mod(1), mod(2), mod(3), mod(4), mod(5), mod(6), tab('BracketRight')]) await press(key);
        expect(document.activeElement).toBe(cancel);
        expect(locate).not.toHaveBeenCalled();
    });
});

it.each([['⌘3', mod(3)], ['⌘5', mod(5)], ['下一個分頁', tab('BracketRight')]])('改價打到一半用%s離開：不送出改價', async (_, key) => {
    await press(mod(6));
    await act(async () => cell('d').querySelector<HTMLElement>('button:not([role="tab"])')!.click());
    const input = cell('d').querySelector('input')!;
    expect(document.activeElement).toBe(input);
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '123');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press(key);
    await press({ code: 'Enter', key: 'Enter' });
    expect(document.activeElement).not.toBe(input);
    expect(h.updatePrice).not.toHaveBeenCalled();
    expect(h.updateQty).not.toHaveBeenCalled();
});

it.each([[true, 1], [false, 0]])('切過面板後連按兩下 Esc 和以前一樣（設定 %s）', async (on, times) => {
    h.escCancelAll = on;
    await press(mod(3));
    await press(esc);
    await press(esc);
    expect(h.cancelAllOrders).toHaveBeenCalledTimes(times);
});

it('同一種面板有好幾個：再按一次換下一個；沒有的面板說明一下', async () => {
    for (const id of ['c1', 'c2', 'c1']) {
        await press(mod(2));
        expect(locate).toHaveBeenLastCalledWith(id);
    }
    await press(mod(1));
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '版面上沒有「自選清單」面板' }));
});

describe('⌘3 在沒有下單面板的版面', () => {
    it('切到閃電下單面板，不按它的任何按鈕；有下單面板時不會去閃電', async () => {
        await press(mod(3));
        expect(locate).toHaveBeenLastCalledWith('t');
        cell('t').removeAttribute('data-block-type');
        const clicked = vi.fn();
        cell('f').addEventListener('click', clicked);
        await press(mod(3));
        expect(document.activeElement).toBe(cell('f'));
        expect(locate).toHaveBeenLastCalledWith('f');
        for (const key of [{ code: 'Enter', key: 'Enter' }, { code: 'Space', key: ' ' }]) await press(key);
        expect(clicked).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });
    it('兩種都沒有：說明的是下單面板', async () => {
        for (const id of ['t', 'f']) cell(id).removeAttribute('data-block-type');
        await press(mod(3));
        expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ title: '版面上沒有「下單面板」面板' }));
    });
});

it('快捷鍵切面板直接跳過去，不平滑捲動', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    expect(app).toContain("scrollToBlock(id, 'instant')");
    expect(app).toContain('usePanelShortcuts(jumpToBlock)');
});

it('「新增面板」與指令面板加完面板，直接跳到新面板；已經打開的單一面板跳到那一個', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    expect(app).toContain('onAddPanel={addBlockAndJump}');
    expect(app).toContain('onAdd={addBlockAndJump}');
    expect(app).toContain('const id = addBlock(type) ?? workspace.blocks.find((b) => b.type === type)?.id;');
    expect(app).toContain('if (id) jumpToBlock(id);');
    // 「查看條件單管理」與自選清單的「開啟 K 線」也直接跳，不平滑捲動
    expect(app).toContain("openConditionalRef.current = () => addBlockAndJump('conditional');");
    expect(app).toMatch(/if \(alert\) setAlertChart\(id\);\s+jumpToBlock\(id\);/);
});

describe('剛加的面板要等格線再更新一次才畫出來', () => {
    const frames = async (n: number) => {
        for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
    };
    it('第一次還找不到就再找，畫出來後只處理一次', async () => {
        const run = vi.fn();
        whenPanelShown('new', run);
        await frames(3);
        expect(run).not.toHaveBeenCalled();
        const el = document.createElement('div');
        el.dataset.blockId = 'new';
        document.body.append(el);
        await frames(3);
        expect(run.mock.calls).toEqual([[el]]);
        el.remove();
    });
    it('一直沒有這個面板：找 30 次就停', async () => {
        const find = vi.spyOn(document, 'querySelector');
        whenPanelShown('gone', () => {});
        await frames(35);
        expect(find.mock.calls.filter(([s]) => s === '[data-block-id="gone"]')).toHaveLength(30);
        find.mockRestore();
    });
});

it('分頁：下一個、上一個，頭尾相接', async () => {
    const selected = () => cell('d').querySelector('[aria-selected="true"]')!.textContent;
    await press(mod(5));
    await press(tab('BracketRight'));
    expect(selected()).toBe('orders');
    await press(tab('BracketLeft'));
    await press(tab('BracketLeft'));
    expect(selected()).toBe('account');
});

describe('K 線圖', () => {
    const alt = (n: number, extra: KeyboardEventInit = {}) => ({ code: `Digit${n}`, key: '¡', altKey: true, ...extra });
    it('焦點在圖上才作用，只動那一張；對話框開著、按住重複不作用', async () => {
        await press(alt(3));
        expect(interval).not.toHaveBeenCalled();
        await press(mod(2));
        await press(alt(3));
        expect(interval).toHaveBeenCalledExactlyOnceWith(3);
        await press({ code: 'KeyH', key: 'Ó', altKey: true, shiftKey: true });
        expect(hide).toHaveBeenCalledTimes(1);
        await press(alt(4, { repeat: true }));
        const box = document.body.appendChild(document.createElement('div'));
        box.innerHTML = '<div role="dialog"></div>';
        await press(alt(4));
        expect(interval).toHaveBeenCalledTimes(1);
    });
    it('改成別的修飾鍵時九個一起換', async () => {
        expect(setBinding('chart.interval', 'Ctrl+Digit4').level).toBe('ok');
        await press(mod(2));
        await press({ code: 'Digit7', key: '7', ctrlKey: true });
        expect(interval).toHaveBeenCalledExactlyOnceWith(7);
    });
});
