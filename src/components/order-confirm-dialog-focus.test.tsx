// 委託確認視窗只有「取消」設 autoFocus，開啟時焦點才會在「取消」（UX-TRADE-6，docs/design/README.md〈介面規範〉）。
// react-test-renderer 沒有瀏覽器，這裡只檢查屬性，不檢查實際的焦點
import { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    request: { code: '2330', action: 'Buy' as const, price: 1000, quantity: 1, unit: '張', simulation: true },
}));
vi.mock('../hooks/use-esc-close', () => ({ useEscClose: () => undefined }));
vi.mock('../lib/trigger-engine', () => ({ usePendingPrices: () => ({}) }));
vi.mock('../lib/order-confirm', () => ({
    getPendingOrderConfirm: () => m.request,
    subscribeOrderConfirm: () => () => undefined,
    resolveOrderConfirm: vi.fn(),
}));
vi.mock('react-dom', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-dom')>(),
    createPortal: (children: unknown) => children,
}));

import { OrderConfirmHost } from './order-confirm-dialog';

it('UX-TRADE-6：委託確認視窗只有「取消」設 autoFocus，「確認」沒有', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal('document', { body: {} });
    let rendered!: ReactTestRenderer;
    try {
        await act(async () => { rendered = create(<OrderConfirmHost />); });
        const buttons = rendered.root.findAllByType('button');
        const focused = buttons.filter((b) => b.props.autoFocus).map((b) => b.children.join(''));
        expect(focused, 'UX-TRADE-6：只有「取消」可以有 autoFocus').toEqual(['取消']);
    } finally {
        if (rendered) await act(async () => rendered.unmount());
        vi.unstubAllGlobals();
        Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    }
});
