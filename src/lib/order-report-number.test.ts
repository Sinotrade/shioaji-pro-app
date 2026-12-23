// 還沒有書號的回報（空白、全 0、或填委託 id）不寫「委託書號」
import { expect, it } from 'vitest';
import { describeOrderReport, normalizeOrderEvent } from './order-report';

const report = (ordno: string) => normalizeOrderEvent({ state: 'StockOrder', data: { StockOrder: {
    operation: { op_type: 'New', op_code: '00', op_msg: '' },
    order: { id: '1030CD', seqno: '1030CD', ordno, action: 'Buy', price: 69.5, quantity: 1, order_type: 'ROD', price_type: 'LMT',
        order_cond: 'Cash', order_lot: 'Common', account: { account_type: 'S', broker_id: 'b', account_id: 'a' } },
    status: { order_quantity: 1, cancel_quantity: 0 }, contract: { code: '1216', security_type: 'STK' } } } })!;
const shown = (ordno: string) => JSON.stringify(describeOrderReport(report(ordno)));

it('names the book number only when there is one', () => {
    expect(shown('277E3F')).toContain('委託書號 277E3F');
    for (const none of ['     ', '00000', '00', '', '1030CD']) expect(shown(none), JSON.stringify(none)).not.toContain('委託書號');
});
