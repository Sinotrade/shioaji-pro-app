import { expect, it } from 'vitest';
import { endedInPart, orderStatusLabel, orderStatusWithNumber, tradeStatusLabel } from './order-status-label';

it('every broker status has a Chinese label', () => {
    const labels = (['Cancelled', 'Filled', 'PartFilled', 'Inactive', 'Failed', 'PendingSubmit', 'PreSubmitted', 'Submitted'] as const).map(s => orderStatusLabel(s));
    expect(labels).toEqual(['已取消', '全部成交', '部分成交', '未確認', '失敗', '送出中', '預約中', '已委託']);
    for (const l of labels) expect(l).not.toMatch(/[A-Za-z]/);
});

it('a reservation with a real order number is placed, without one still reserved', () => {
    expect(orderStatusLabel('PreSubmitted', 'v000F')).toBe('已委託');
    for (const ordno of [undefined, null, '', '     ', '00000']) expect(orderStatusLabel('PreSubmitted', ordno)).toBe('預約中');
    // the order's own id in the ordno field is not a number yet
    expect(orderStatusLabel('PreSubmitted', 'FF0001', 'FF0001')).toBe('預約中');
    expect(tradeStatusLabel({ status: { status: 'PreSubmitted' }, order: { id: 'FF0001', ordno: 'FF0001' } })).toBe('預約中');
    expect(orderStatusLabel('PendingSubmit', 'v000F')).toBe('送出中');
    expect(orderStatusWithNumber({ status: { status: 'PreSubmitted' }, order: { seqno: '003627', ordno: 'v000F' } })).toBe('已委託 #003627');
});

it('order feedback reads 「送出中 #003627」, not the raw broker status', () => {
    const text = orderStatusWithNumber({ status: { status: 'PendingSubmit' }, order: { seqno: '003627', id: 'abcdef123456' } });
    expect(text).toBe('送出中 #003627');
    expect(orderStatusWithNumber({ status: { status: 'Submitted' }, order: { seqno: '', id: 'abcdef123456' } })).toBe('已委託 #abcdef12');
});

it('an unknown status is shown as such, never guessed', () => {
    expect(orderStatusLabel('SomethingNew')).toBe('狀態 SomethingNew');
    expect(orderStatusLabel(undefined)).toBe('狀態未知');
    expect(orderStatusLabel('constructor')).toBe('狀態 constructor');
});

it('an answer without an order number shows the status alone', () => {
    expect(orderStatusWithNumber({ status: { status: 'Submitted' } })).toBe('已委託');
    expect(orderStatusWithNumber({})).toBe('狀態未知');
});

it('an ended order that filled only in part says how much, whichever source ended it', () => {
    const row = (status: string, quantity: number | string, deal_quantity: number | string, cancel_quantity: number | string) =>
        ({ order: { seqno: '003627', quantity }, status: { status, deal_quantity, cancel_quantity } });
    // update_status after a partial fill and a delete
    expect(orderStatusWithNumber(row('Filled', 3, 1, 2))).toBe('成交 1／3，其餘已取消 #003627');
    // the same order projected from the reports
    expect(tradeStatusLabel(row('Cancelled', 3, 1, 2))).toBe('成交 1／3，其餘已取消');
    // US rows carry decimal strings
    expect(endedInPart(row('Filled', '3', '1.0', '2'))).toBe('成交 1／3，其餘已取消');
    // a market order whose rest the exchange returned: no cancelled lots
    expect(tradeStatusLabel(row('Filled', 3, 1, 0))).toBe('成交 1／3，其餘已取消');
    // an odd lot is in shares
    expect(tradeStatusLabel({ order: { quantity: 500, order_lot: 'IntradayOdd' }, status: { status: 'Filled', deal_quantity: 200, cancel_quantity: 300 } }))
        .toBe('成交 200／500 股，其餘已取消');
    expect(tradeStatusLabel(row('Filled', 3, 3, 0))).toBe('全部成交');
    expect(tradeStatusLabel(row('Cancelled', 3, 0, 3))).toBe('已取消');
    expect(tradeStatusLabel(row('PartFilled', 3, 1, 1))).toBe('部分成交');
});
