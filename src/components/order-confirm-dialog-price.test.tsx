import { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    prices: {} as Record<string, number>,
    request: {
        code: 'TXFR1', action: 'Sell' as const, price: null, quantity: 1,
        unit: '口', simulation: true, livePriceCode: 'TXFR1',
    },
    resolve: vi.fn(),
}));
vi.mock('../hooks/use-esc-close', () => ({ useEscClose: () => undefined }));
vi.mock('../lib/trigger-engine', () => ({ usePendingPrices: () => m.prices }));
vi.mock('../lib/order-confirm', () => ({
    getPendingOrderConfirm: () => m.request,
    privacyAccountLabel: (label: string) => label,
    subscribeOrderConfirm: () => () => undefined,
    resolveOrderConfirm: m.resolve,
}));
vi.mock('react-dom', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-dom')>(),
    createPortal: (children: unknown) => children,
}));

import { OrderConfirmHost } from './order-confirm-dialog';

it('updates the latest trigger price inside manual confirmation and blocks confirmation without a quote', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal('document', { body: {} });
    let rendered!: ReactTestRenderer;
    m.prices = {};
    try {
        await act(async () => { rendered = create(<OrderConfirmHost />); });
        const confirm = () => rendered.root.findAllByType('button').find(button => button.children.join('') === '確認賣出')!;
        expect(JSON.stringify(rendered.toJSON())).toContain('行情中斷');
        expect(confirm().props.disabled).toBe(true);

        m.prices = { TXFR1: 47900 };
        await act(async () => rendered.update(<OrderConfirmHost />));
        expect(JSON.stringify(rendered.toJSON())).toContain('47,900');
        expect(confirm().props.disabled).toBe(false);

        m.prices = { TXFR1: 47000 };
        await act(async () => rendered.update(<OrderConfirmHost />));
        expect(JSON.stringify(rendered.toJSON())).toContain('47,000');
        expect(JSON.stringify(rendered.toJSON())).not.toContain('47,900');
    } finally {
        if (rendered) await act(async () => rendered.unmount());
        vi.unstubAllGlobals();
        Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    }
});

it('拆單：依序列出實際會送的每一筆、總筆數、單別與成交價說明', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal('document', { body: {} });
    const before = m.request;
    let rendered!: ReactTestRenderer;
    m.request = { code: 'TXFR1', action: 'Sell', price: null, quantity: 16, unit: '口', simulation: true, reverse: { result: '多 8 口 → 空 8 口' },
        plan: { steps: [{ label: '平倉賣出', parts: [5, 3] }, { label: '開倉賣出', parts: [5, 3] }], type: '市價', note: '平倉沒有全部完成就不會開倉' } } as never;
    try {
        await act(async () => { rendered = create(<OrderConfirmHost />); });
        const text = (n: { children: unknown[] }): string => n.children.map(c => typeof c === 'string' ? c : text(c as never)).join('');
        expect(text(rendered.root.findByProps({ 'data-testid': 'order-confirm-plan' })))
            .toBe('1. 平倉賣出5 口、3 口2. 開倉賣出5 口、3 口共 4 筆（市價），依序送出；各筆成交價可能不同。平倉沒有全部完成就不會開倉');
        expect(text(rendered.root)).toContain('反手 賣出');
        expect(text(rendered.root)).toContain('部位多 8 口 → 空 8 口');
        expect(rendered.root.findAllByType('button').map(text)).toEqual(['取消', '確認反手']);
    } finally {
        if (rendered) await act(async () => rendered.unmount());
        m.request = before;
        vi.unstubAllGlobals();
        Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    }
});
