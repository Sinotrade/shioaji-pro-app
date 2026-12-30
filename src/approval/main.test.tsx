// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

import {
    APPROVAL_FIXTURES,
    ApprovalView,
    summarizeApproval,
    type ApprovalRequest,
} from './main';

function render(request: ApprovalRequest) {
    return renderToStaticMarkup(
        createElement(ApprovalView, {
            request,
            remaining: 15,
            busy: false,
            error: null,
            detailOpen: false,
            onToggleDetail: () => {},
            onRespond: () => {},
        }),
    );
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('Agent 核可視窗：新單', () => {
    it.each(['WRT', 'STK'])('權證（對帳可能標 %s）以張顯示，不是口', (securityType) => {
        const html = text(render({
            ...APPROVAL_FIXTURES.place!,
            payload: { contract: { code: '030392', security_type: securityType, exchange: 'TSE' },
                order: { action: 'Buy', price: 1.68, quantity: 2, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common' } },
        } as ApprovalRequest));
        expect(html).toContain('2 張');
        expect(html).not.toContain('2 口');
    });

    it('新單仍顯示買賣方向、價格與數量', () => {
        const html = text(render(APPROVAL_FIXTURES.place!));
        expect(html).toContain('買進 CCFI6');
        expect(html).toContain('2 口');
        expect(html).toContain('130.50');
        expect(html).toContain('核准');
        expect(html).toContain('報價已變動，請重新確認');
    });
});

describe('Agent 核可視窗：刪改單（A-03）', () => {
    it('刪單以操作為標題，顯示原委託與剩餘量，不寫成買進 N 張', () => {
        const html = text(render(APPROVAL_FIXTURES.cancel!));
        expect(html).toContain('刪單 2330');
        expect(html).toContain('2330 台積電');
        expect(html).toContain('原委託 買進 1,000 × 5 張');
        expect(html).toContain('委託書號 W0001');
        expect(html).toContain('刪除剩餘未成交 2 張');
        expect(html).toContain('****4567');
        expect(html).toContain('核准刪單');
        expect(html).not.toMatch(/買進\s*2330/);
        expect(html).not.toContain('報價已變動');
    });

    it.each(['     ', '00000', 'a1b2c3d4'])('預約單還沒有書號（%j）時顯示序號', (ordno) => {
        const base = APPROVAL_FIXTURES.cancel!;
        const payload = base.payload as { order: object };
        const request = { ...base, payload: { ...payload, order: { ...payload.order, ordno } } };
        expect(summarizeApproval(request as ApprovalRequest)).toMatchObject({ orderNo: null, seqno: '000123' });
        const html = text(render(request as ApprovalRequest));
        expect(html).toContain('委託序號 000123');
        expect(html).not.toContain('委託書號');
    });

    it('書號和序號都是全 0：兩個都不顯示', () => {
        const base = APPROVAL_FIXTURES.cancel!;
        const payload = base.payload as { order: object };
        const html = text(render({ ...base, payload: { ...payload, order: { ...payload.order, ordno: '00000', seqno: '000000' } } } as ApprovalRequest));
        expect(html).not.toMatch(/委託書號|委託序號/);
    });

    it('舊版 native payload（無 operation 欄）仍是刪單卡，剩餘量由狀態推算', () => {
        const summary = summarizeApproval(APPROVAL_FIXTURES['cancel-legacy']!);
        expect(summary).toMatchObject({ kind: 'modify', operation: 'cancel_order', remaining: 2 });
        const html = text(render(APPROVAL_FIXTURES['cancel-legacy']!));
        expect(html).toContain('刪除剩餘未成交 2 張');
        expect(html).not.toMatch(/買進\s*2330/);
    });

    it('改價顯示原價到新價', () => {
        const html = text(render(APPROVAL_FIXTURES.update_price!));
        expect(html).toContain('改價 2330');
        expect(html).toContain('剩餘未成交 2 張');
        expect(html).toContain('1,000 → 995');
        expect(html).toContain('核准改價');
    });

    it('減量顯示減少量與減量後剩餘', () => {
        const html = text(render(APPROVAL_FIXTURES.update_qty!));
        expect(html).toContain('減量 2330');
        expect(html).toContain('減少 1 張');
        expect(html).toContain('減量後剩餘 1 張');
        expect(html).toContain('核准減量');
    });

    it('缺少 status 時剩餘量顯示 —，不以原委託量代替', () => {
        const payload = {
            contract: { security_type: 'STK', code: '2330' },
            order: { action: 'Buy', price: 1000, quantity: 5, price_type: 'LMT', order_type: 'ROD' },
            request: { trade_id: 'x' },
        };
        expect(summarizeApproval({ operation: 'cancel_order', payload })).toMatchObject({
            kind: 'modify',
            remaining: null,
        });
        const html = text(render({ ...APPROVAL_FIXTURES.cancel!, payload }));
        expect(html).toContain('刪除剩餘未成交 —');
        expect(html).not.toContain('刪除剩餘未成交 5 張');
        const bare = text(render({ ...APPROVAL_FIXTURES.cancel!, payload: { request: { trade_id: 'x' } } }));
        expect(bare).toContain('刪除剩餘未成交 —');
    });

    it('外層 operation 為準；payload.operation 不一致時只顯示操作名稱', () => {
        const mismatched: ApprovalRequest = {
            ...APPROVAL_FIXTURES.cancel!,
            payload: { ...(APPROVAL_FIXTURES.place!.payload as object), operation: 'place_order' },
        };
        expect(summarizeApproval(mismatched)).toBeNull();
        const html = text(render(mismatched));
        expect(html).not.toMatch(/買進\s*CCFI6/);
        expect(html).not.toContain('原委託');
        expect(html).toContain('刪單 操作 刪單');
        expect(html).toContain('核准刪單');
        // 反向：外層是新單、payload 宣稱刪單，也不畫刪單卡
        const reversed: ApprovalRequest = {
            ...APPROVAL_FIXTURES.place!,
            payload: APPROVAL_FIXTURES.cancel!.payload,
        };
        expect(summarizeApproval(reversed)).toBeNull();
        expect(text(render(reversed))).not.toContain('刪除剩餘未成交');
    });

    it('限價缺價格顯示 —；只有 MKT／MKP 顯示市價', () => {
        const order = { ...(APPROVAL_FIXTURES.cancel!.payload as { order: object }).order } as Record<string, unknown>;
        delete order.price;
        const noPrice = { ...APPROVAL_FIXTURES.cancel!, payload: { ...(APPROVAL_FIXTURES.cancel!.payload as object), order } };
        const html = text(render(noPrice));
        expect(html).toContain('原委託 買進 — × 5 張');
        expect(html).not.toContain('市價');
        for (const priceType of ['MKT', 'MKP']) {
            const market = { ...APPROVAL_FIXTURES.cancel!, payload: { ...(APPROVAL_FIXTURES.cancel!.payload as object), order: { ...order, price_type: priceType } } };
            expect(text(render(market))).toContain('原委託 買進 市價 × 5 張');
        }
        const place = APPROVAL_FIXTURES.place!.payload as { futures_order: Record<string, unknown> };
        const { price: _omit, ...futuresOrder } = place.futures_order;
        const newNoPrice = text(render({ ...APPROVAL_FIXTURES.place!, payload: { ...place, futures_order: futuresOrder } }));
        expect(newNoPrice).toContain('價格 —');
        const newMarket = text(render({ ...APPROVAL_FIXTURES.place!, payload: { ...place, futures_order: { ...futuresOrder, price_type: 'MKT', order_type: 'IOC' } } }));
        expect(newMarket).toContain('價格 市價');
    });

    it('期貨刪單以口為單位', () => {
        const futures: ApprovalRequest = {
            ...APPROVAL_FIXTURES.cancel!,
            payload: {
                operation: 'cancel_order',
                remaining_quantity: 1,
                contract: { security_type: 'FUT', code: 'TXFJ6', exchange: 'TAIFEX' },
                order: { action: 'Sell', price: 23000, quantity: 3, price_type: 'LMT', order_type: 'ROD' },
                status: { status: 'PartFilled', order_quantity: 3, deal_quantity: 2, cancel_quantity: 0 },
                request: { trade_id: 'f1' },
            },
        };
        const html = text(render(futures));
        expect(html).toContain('原委託 賣出 23,000 × 3 口');
        expect(html).toContain('刪除剩餘未成交 1 口');
    });
});

describe('核可視窗重用時的誤觸防護', () => {
    const first = APPROVAL_FIXTURES.place!;
    const second = { ...first, id: 'second' };
    const respond = vi.fn();
    let pending: ApprovalRequest;
    let refresh: () => void;
    let unmount: () => void;
    const button = (label = '核准') =>
        [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(label))!;
    const click = (label?: string) => act(async () => button(label).click());
    const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
    const paint = () => act(async () => {
        vi.advanceTimersToNextFrame();
        vi.advanceTimersToNextFrame();
    });

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('__sjApprovalBoot', {
            isFailed: () => false,
            mounted: vi.fn(),
            onFail: (fn: () => void) => { unmount = fn; },
        });
        pending = first;
        respond.mockReset().mockResolvedValue(undefined);
        const { invoke } = await import('@tauri-apps/api/core');
        const { listen } = await import('@tauri-apps/api/event');
        vi.mocked(invoke).mockImplementation(async (command, args) =>
            command === 'agent_approval_pending' ? pending : respond(args));
        vi.mocked(listen).mockImplementation(async (_, handler) => {
            refresh = () => handler({ event: 'agent-approval:pending', id: 1, payload: null });
            return () => {};
        });
        // 重新載入入口，連同 respond 後的 pending 重查一起測。
        document.body.innerHTML = '<div id="root"></div>';
        vi.resetModules();
        await act(async () => { await import('./main'); });
    });

    afterEach(async () => {
        await act(async () => unmount());
        document.body.replaceChildren();
        vi.restoreAllMocks();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('連點兩下，第二下落在新請求也只核准第一筆', async () => {
        await paint();
        await advance(700);
        pending = second;
        await click();
        await click();
        expect(respond.mock.calls).toEqual([[{ id: first.id, approved: true }]]);
    });

    it.each(['exact_mutation', 'auto_session'])('%s 畫出後滿 700 ms 才能核准', async (kind) => {
        pending = { ...second, kind };
        await act(async () => refresh());
        const label = kind === 'auto_session' ? '授權本次 Auto' : '核准';
        await paint();
        await advance(699);
        await click(label);
        expect(respond).not.toHaveBeenCalled();
        expect(button(label).getAttribute('aria-disabled')).toBe('true');
        await advance(1);
        expect(button(label).getAttribute('aria-disabled')).not.toBe('true');
        await click(label);
        expect(respond).toHaveBeenCalledWith({ id: second.id, approved: true });
    });

    it('拒絕立即生效', async () => {
        await click('拒絕');
        expect(respond).toHaveBeenCalledWith({ id: first.id, approved: false });
    });

    it('換筆不保留核准焦點', async () => {
        await paint();
        await advance(700);
        button().focus();
        pending = second;
        await act(async () => refresh());
        expect(document.activeElement).not.toBe(button());
    });

    it('解鎖後仍擋下 Enter 和空白鍵的重複按鍵', async () => {
        await paint();
        await advance(700);
        button().focus();
        for (const key of ['Enter', ' ']) {
            const event = new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true });
            button().dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
        }
    });

    it('縮放只有移動按鈕才重新鎖定 700 ms', async () => {
        await paint();
        await advance(700);
        const resize = () => act(async () => { window.dispatchEvent(new Event('resize')); });
        await resize();
        expect(button().disabled).toBe(false);
        vi.spyOn(button(), 'getBoundingClientRect').mockReturnValue(new DOMRect(1, 0));
        await resize();
        await advance(699);
        expect(button().disabled).toBe(true);
        await advance(1);
        expect(button().disabled).toBe(false);
    });

    it('視窗縮放移動按鈕會重新計時，持續移動最多等兩秒', async () => {
        await paint();
        let x = 0;
        vi.spyOn(button(), 'getBoundingClientRect').mockImplementation(() => new DOMRect(x, 0));
        for (let i = 0; i < 3; i++) {
            await advance(600);
            x++;
            await act(async () => { window.dispatchEvent(new Event('resize')); });
        }
        await advance(199);
        expect(button().disabled).toBe(true);
        await advance(1);
        expect(button().disabled).toBe(false);
    });

    it('原生端未收下核准時，同一筆能再按一次，不會自動重送', async () => {
        await paint();
        await advance(700);
        respond.mockRejectedValueOnce('');
        await click();
        expect(respond).toHaveBeenCalledTimes(1);
        await click();
        expect(respond.mock.calls).toEqual(Array(2).fill([{ id: first.id, approved: true }]));
    });
});
