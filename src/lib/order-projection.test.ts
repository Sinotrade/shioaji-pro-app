import { expectedOutcome, opCodes } from './fixtures/op-code-cases';
import { describeOrderVoice, isMarketNewOrder } from './broadcast/broadcast-events';
import { remainingWorkingOrderQuantity } from './working-order-quantity';
import nativeMutations from './fixtures/native-simulation-mutations-1.7.5.json';
import { describe, expect, it } from 'vitest';
import { describeOrderReport, normalizeOrderEvent, type OrderEventReport } from './order-report';
import { projectOrderReport, projectTradeDeal } from './order-projection';
import type { AccountedTrade } from './types/order';
import type { Account } from './types/portfolio';

const stock: Account = { account_type: 'S', broker_id: 'test', account_id: 'a', person_id: 'fixture', username: 'fixture', signed: true };
const future: Account = { ...stock, account_type: 'F' };
// Documented 1.7.5 externally tagged wire payload; values are synthetic.
function order(account = stock, op = 'New', overrides: Record<string, unknown> = {}, status: Record<string, unknown> = {}, contract: Record<string, unknown> = {}, opCode = '00') {
    const variant = account.account_type === 'S' ? 'StockOrder' : 'FuturesOrder';
    return normalizeOrderEvent({ state: variant, data: { [variant]: {
        operation: { op_type: op, op_code: opCode, op_msg: opCode === '00' ? '' : 'Rejected' },
        order: { id: 'trade-1', seqno: 'seq-1', ordno: 'ord-1', account, action: 'Buy', price: 100, quantity: 3, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common', order_cond: 'Cash', oc_type: 'Auto', custom_field: 'grid', ...overrides },
        status: { exchange_ts: 1789200000, order_quantity: 3, cancel_quantity: 0, modified_price: 0, ...status },
        contract: { code: account.account_type === 'S' ? '2330' : 'TXF', full_code: account.account_type === 'F' ? 'TXFI6' : undefined, security_type: account.account_type === 'S' ? 'STK' : 'FUT', exchange: account.account_type === 'S' ? 'TSE' : 'TAIFEX', ...contract },
    } } })!;
}
function deal(account = stock, overrides: Record<string, unknown> = {}) {
    const variant = account.account_type === 'S' ? 'StockDeal' : 'FuturesDeal';
    return normalizeOrderEvent({ state: variant, data: { [variant]: {
        trade_id: 'trade-1', seqno: 'seq-1', ordno: 'ord-1', exchange_seq: 'fill-1', broker_id: account.broker_id, account_id: account.account_id,
        action: 'Buy', code: account.account_type === 'S' ? '2330' : 'TXF', full_code: account.account_type === 'F' ? 'TXFI6' : undefined,
        price: 101, quantity: 1, order_lot: 'Common', order_cond: 'Cash', ts: 1789200001, ...overrides,
    } } })!;
}

describe('wire order projection', () => {
    it.each([stock, future])('preserves partial fills, deduplicates and reaches Filled for $account_type', account => {
        const rows = projectOrderReport([], order(account), [account])!;
        const partial = projectTradeDeal(rows, deal(account))!;
        expect(partial[0]!.status).toMatchObject({ status: 'PartFilled', deal_quantity: 1 });
        expect(projectTradeDeal(partial, deal(account))).toBe(partial);
        const filled = projectTradeDeal(partial, deal(account, { exchange_seq: 'fill-2', quantity: 2 }))!;
        expect(filled[0]!.status).toMatchObject({ status: 'Filled', deal_quantity: 3 });
        expect(filled[0]!.status.deals).toHaveLength(2);
        expect(projectOrderReport(filled, order(account), [account])![0]!.status.deal_quantity).toBe(3);
    });
    it('requires an order baseline for deal-before-order, then accepts a replay', () => {
        expect(projectTradeDeal([], deal())).toBeNull();
        const rows = projectOrderReport([], order(), [stock])!;
        expect(projectTradeDeal(rows, deal())![0]!.status.deal_quantity).toBe(1);
    });
    it('isolates equal order IDs and exchange sequences across accounts', () => {
        const other = { ...stock, account_id: 'b' };
        let rows = projectOrderReport([], order(), [stock, other])!;
        rows = projectOrderReport(rows, order(other), [stock, other])!;
        rows = projectTradeDeal(rows, deal(other))!;
        expect(rows.map(t => t.status.deal_quantity)).toEqual([0, 1]);
        expect(projectTradeDeal(rows, deal({ ...stock, broker_id: 'other' }))).toBeNull();
    });
    it('does not erase working orders on rejected cancellation', () => {
        const rows = projectTradeDeal(projectOrderReport([], order(), [stock])!, deal())!;
        expect(projectOrderReport(rows, order(stock, 'Cancel', {}, { cancel_quantity: 2 }, {}, '99'), [stock])).toBe(rows);
        expect(projectOrderReport(rows, order(stock, 'Cancel', {}, { cancel_quantity: 2 }), [stock])![0]!.status).toMatchObject({ status: 'Cancelled', deal_quantity: 1, cancel_quantity: 2 });
    });
    it('retains market IOC, grid tag and futures full_code', () => {
        const rows = projectOrderReport([], order(future, 'New', { price: 0, price_type: 'MKT', order_type: 'IOC' }), [future])!;
        expect(rows[0]!.contract.code).toBe('TXFI6');
        expect(rows[0]!.order).toMatchObject({ price: 0, price_type: 'MKT', order_type: 'IOC', custom_field: 'grid', octype: 'Auto' });
        expect(projectOrderReport([], order(future, 'New', {}, {}, { full_code: undefined }), [future])).toBeNull();
    });
    it('rejects incomplete account identity, missing fill identity and overfill', () => {
        expect(projectOrderReport([], order(stock, 'New', { account: {} }), [stock])).toBeNull();
        const rows = projectOrderReport([], order(), [stock])!;
        expect(projectTradeDeal(rows, deal(stock, { exchange_seq: '' }))).toBeNull();
        expect(projectTradeDeal(rows, deal(stock, { quantity: 4 }))).toBeNull();
    });
    it('refuses a contradictory futures full_code rather than applying the fill to another contract', () => {
        const rows = projectOrderReport([], order(future), [future])!;
        expect(projectTradeDeal(rows, deal(future, { full_code: 'TXFJ6' }))).toBeNull();
    });
    it('does not turn a missing execution price into a zero-price fill', () => {
        const rows = projectOrderReport([], order(), [stock])!;
        expect(projectTradeDeal(rows, deal(stock, { price: undefined }))).toBeNull();
    });
});
it('accepts futures deal actual code when full_code is empty only against known canonical trade', () => {
    const rows = projectOrderReport([], order(future), [future])!;
    expect(projectTradeDeal(rows, deal(future, {full_code:'',code:'TXFI6'}))![0]!.status.deal_quantity).toBe(1);
    expect(projectTradeDeal(rows, deal(future, {full_code:'',code:'TXF'}))).toBeNull();
    expect(projectTradeDeal(rows, deal(future, {full_code:'',code:'TXFJ6'}))).toBeNull();
});

it('keeps the original Trade quantity through native price and quantity updates', () => {
    const account = { ...future, broker_id: 'fixture', account_id: 'fixture' };
    const [newEvent, priceEvent, qtyEvent] = nativeMutations.map(normalizeOrderEvent);
    const baseline = projectOrderReport([], order(account), [account])![0]!;
    const raw = nativeMutations[0]!.data.FuturesOrder!;
    const known = { ...baseline, contract: { ...baseline.contract, code: raw.contract.code },
        order: { ...baseline.order, id: raw.order.id, quantity: 2 },
        status: { ...baseline.status, order_ts: newEvent!.ts, order_quantity: 2 } };
    let rows = projectOrderReport([known], newEvent!, [account])!;
    rows = projectOrderReport(rows, priceEvent!, [account])!;
    expect(rows[0]!.status).toMatchObject({status:'Submitted', modified_price:44990, order_quantity:2});
    rows = projectOrderReport(rows, qtyEvent!, [account])!;
    expect(rows[0]!.status).toMatchObject({status:'Submitted', order_quantity:2, cancel_quantity:1, deal_quantity:0});
    expect(rows[0]!.order.quantity).toBe(2);
    expect(projectOrderReport(rows, qtyEvent!, [account])![0]!.status).toEqual(rows[0]!.status);
});
it.each([stock, future])('retains partial reduction, fills and cumulative cancellation for $account_type', account => {
    let rows = projectOrderReport([], order(account, 'New', {quantity:5}, {order_quantity:5}), [account])!;
    rows = projectOrderReport(rows, order(account, 'UpdateQty', {quantity:5}, {order_quantity:4,cancel_quantity:1}), [account])!;
    expect(rows[0]!.status).toMatchObject({status:'Submitted',order_quantity:5,cancel_quantity:1});
    rows = projectTradeDeal(rows, deal(account))!;
    expect(projectOrderReport(rows, order(account, 'UpdateQty', {quantity:5}, {order_quantity:3,cancel_quantity:1}), [account])).toBeNull();
    rows = projectOrderReport(rows, order(account, 'Cancel', {quantity:5}, {order_quantity:0,cancel_quantity:3}), [account])!;
    expect(rows[0]!.status).toMatchObject({status:'Cancelled',order_quantity:5,cancel_quantity:4,deal_quantity:1});
});

it('replays native reductions, final cancel and New/Cover fills without duplicate cancellation', () => {
    const account = { ...future, broker_id:'fixture', account_id:'fixture' };
    let rows: NonNullable<ReturnType<typeof projectOrderReport>> = [];
    for (const raw of nativeMutations) {
        const report = normalizeOrderEvent(raw)!;
        if (report.kind === 'order') {
            const body = raw.data.FuturesOrder!;
            if (!rows.some(t => t.order.id === report.id)) {
                // HTTP canonical contract baseline, as used by pending New replay.
                const baseline = projectOrderReport([], order(account), [account])![0]!;
                rows.push({...baseline, contract:{...baseline.contract,code:body.contract.code},
                    order:{...baseline.order,id:report.id,quantity:report.quantity},
                    status:{...baseline.status,order_ts:report.ts,order_quantity:report.quantity}});
            }
            rows = projectOrderReport(rows, report, [account])!;
            expect(rows).not.toBeNull();
            if (report.opType === 'Cancel') {
                const cancelled = rows.find(t => t.order.id === report.id)!;
                expect(cancelled.status).toMatchObject({status:'Cancelled',order_quantity:2,cancel_quantity:2});
                expect(projectOrderReport(rows, report, [account])).toBe(rows);
            }
        } else {
            rows = projectTradeDeal(rows, report)!;
            expect(rows).not.toBeNull();
            expect(rows.find(t => t.order.id === report.tradeId)!.status).toMatchObject({status:'Filled',deal_quantity:1});
            expect(projectTradeDeal(rows, report)).toBe(rows);
        }
    }
    expect(rows.filter(t => t.status.status === 'Filled').map(t => [t.order.action,t.order.octype])).toEqual([['Buy','New'],['Sell','Cover']]);
});

it('projects redacted production stock Cancel, New3, price change and reduction to two working lots', async () => {
    const { default: events } = await import('./fixtures/production-stock-mutations-1.7.5.json');
    const { remainingWorkingOrderQuantity } = await import('./working-order-quantity');
    const account = {...stock, broker_id:'fixture',account_id:'fixture'};
    const reports = events.map(normalizeOrderEvent);
    expect(reports.map(r => r?.kind === 'order' ? [r.opType,r.opCode] : null)).toEqual([
        ['Cancel','00'],['New','00'],['UpdatePrice','00'],['UpdateQty','00'],
    ]);
    const [cancel,newOrder,price,reduction] = reports;
    if (cancel?.kind !== 'order') throw new Error('Expected captured Cancel order');
    // The cancelled old order predates capture; establish its one-lot baseline explicitly.
    const baseline = projectOrderReport([],order(account,'New',{id:cancel!.id,quantity:1},
        {order_quantity:1},{code:cancel!.code}),[account])!;
    const cancelled = projectOrderReport(baseline,cancel!,[account])!;
    expect(cancelled[0]!.status).toMatchObject({status:'Cancelled',order_quantity:1,cancel_quantity:1});
    let rows = projectOrderReport(cancelled,newOrder!,[account])!;
    rows = projectOrderReport(rows,price!,[account])!;
    expect(rows[1]!.status.modified_price).toBe(42.5);
    rows = projectOrderReport(rows,reduction!,[account])!;
    expect(rows[1]!.order).toMatchObject({quantity:3,price:42.5});
    expect(rows[1]!.status).toMatchObject({status:'Submitted',order_quantity:3,cancel_quantity:1,deal_quantity:0});
    expect(remainingWorkingOrderQuantity(rows[1]!)).toBe(2);
    expect(rows[1]!.status.modified_price || rows[1]!.order.price).toBe(42.5);
    expect(projectOrderReport(rows,reduction!,[account])![1]!.status).toEqual(rows[1]!.status);
});

it('hydrates missing PendingSubmit identifiers from production futures New and isolates a rejected order', async () => {
    const { default: events } = await import('./fixtures/production-futures-identifiers-1.7.5.json');
    const account = {...future, broker_id:'fixture',account_id:'fixture'};
    const reports = events.map(normalizeOrderEvent);
    const [failed,accepted,cancelled] = reports;
    if (failed?.kind !== 'order' || accepted?.kind !== 'order' || cancelled?.kind !== 'order') throw new Error('Expected order wire');
    expect(failed.opCode).toBe('99Q9');
    expect(accepted.id).not.toBe(failed.id);
    const baseline = projectOrderReport([],order(account),[account])![0]!;
    // Explicit HTTP-like pending baseline: canonical contract known, broker
    // sequence/order numbers absent until the captured New acknowledgement.
    const pending = (index: number) => ({...baseline,
        contract:{...baseline.contract,code:events[index]!.data.FuturesOrder.contract.full_code || events[index]!.data.FuturesOrder.contract.code},
        order:{...baseline.order,id:reports[index]!.kind === 'order' ? reports[index]!.id : '',seqno:'',ordno:'',quantity:3},
        status:{...baseline.status,status:'PendingSubmit' as const,order_quantity:3}});
    let rows = projectOrderReport([pending(0),pending(1)],failed,[account])!;
    expect(rows[0]!.status.status).toBe('Failed');
    expect(rows[1]!.status.status).toBe('PendingSubmit');
    rows = projectOrderReport(rows,accepted,[account])!;
    expect(rows[1]!.order).toMatchObject({id:accepted.id,seqno:accepted.seqno,ordno:accepted.ordno});
    expect(accepted.seqno).not.toBe(''); expect(accepted.ordno).not.toBe('');
    expect(rows[1]!.status.status).toBe('Submitted');
    expect(cancelled).toMatchObject({opType:'Cancel',opCode:'00',orderQuantity:3,cancelQuantity:3,priceType:'CXL'});
    rows = projectOrderReport(rows,cancelled,[account])!;
    expect(rows[0]!.status.status).toBe('Failed');
    expect(rows[1]!.status).toMatchObject({status:'Cancelled',order_quantity:3,cancel_quantity:3});
});

it('preserves original futures quantity across native UPD/UPL/CXL order field changes', async () => {
    const { default: events } = await import('./fixtures/production-futures-reduced-order-fields-1.7.5.json');
    const { remainingWorkingOrderQuantity } = await import('./working-order-quantity');
    const account = {...future,broker_id:'fixture',account_id:'fixture'};
    const reports=events.map(normalizeOrderEvent);
    expect(reports.map(r=>r?.kind==='order'?[r.opType,r.quantity,r.orderQuantity,r.cancelQuantity,r.priceType]:null)).toEqual([
        ['New',2,2,0,'LMT'],['UpdateQty',1,1,1,'UPD'],['UpdatePrice',2,2,0,'UPL'],['Cancel',1,1,1,'CXL'],
    ]);
    let rows=projectOrderReport([],reports[0]!,[account])!;
    expect(rows[0]!.status).toMatchObject({status:'Submitted',order_quantity:2,cancel_quantity:0});
    rows=projectOrderReport(rows,reports[1]!,[account])!;
    expect(rows).not.toBeNull();
    expect(rows[0]!.order.quantity).toBe(2);
    expect(rows[0]!.status).toMatchObject({status:'Submitted',order_quantity:2,cancel_quantity:1});
    expect(remainingWorkingOrderQuantity(rows[0]!)).toBe(1);
    rows=projectOrderReport(rows,reports[2]!,[account])!;
    expect(rows[0]!.order.quantity).toBe(2);
    expect(rows[0]!.status).toMatchObject({status:'Submitted',order_quantity:2,cancel_quantity:1});
    expect(rows[0]!.status.modified_price || rows[0]!.order.price).toBe(490);
    expect(remainingWorkingOrderQuantity(rows[0]!)).toBe(1);
    rows=projectOrderReport(rows,reports[3]!,[account])!;
    expect(rows[0]!.order.quantity).toBe(2);
    expect(rows[0]!.status).toMatchObject({status:'Cancelled',order_quantity:2,cancel_quantity:2});
    expect(remainingWorkingOrderQuantity(rows[0]!)).toBe(0);
    expect(projectOrderReport(rows,reports[3]!,[account])).toBe(rows);
});

it('a background-engine futures New without full_code is projected with the engine\'s order code (QA 10/12 持倉暫未套用)', () => {
    const report = order(future, 'New', {}, {}, { full_code: undefined });
    expect(projectOrderReport([], report, [future])).toBeNull();
    const rows = projectOrderReport([], report, [future], 'TXFJ6')!;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.contract.code).toBe('TXFJ6');
    // only for a New: a later report of an unknown order is still refused
    expect(projectOrderReport([], order(future, 'Cancel', {}, {}, { full_code: undefined }), [future], 'TXFJ6')).toBeNull();
    // a full_code on the wire always wins over the hint
    expect(projectOrderReport([], order(future, 'New'), [future], 'MXFJ6')![0]!.contract.code).toBe('TXFI6');
});

// A read-back row (order response, cache, update_status) counts whole fills in
// deal_quantity but may omit their details. With `floor` its deal_quantity is a lower
// bound, and so is the sum of the distinct details: the row is the larger of the two.
describe('projectTradeDeal floor: deal_quantity read back without every detail', () => {
    // order quantity 3 (or `quantity`), read back with `dealQuantity` and the listed details
    const read = (dealQuantity: number, seqs: string[] = [], quantity = 3) => projectOrderReport([], order(stock, 'New', { quantity }, { order_quantity: quantity }), [stock])!.map(t => ({ ...t,
        status: { ...t.status, status: dealQuantity >= quantity ? 'Filled' as const : 'PartFilled' as const, deal_quantity: dealQuantity,
            deals: seqs.map(seq => ({ seq, ts: 1789200001, quantity: 1, price: 101 })) } }));
    const fill = (seq: string, quantity = 1, ts = 1789200001) => deal(stock, { exchange_seq: seq, quantity, ts });
    const apply = (rows: AccountedTrade[], ...fills: OrderEventReport[]) => fills.reduce<AccountedTrade[] | null>((r, f) => r && projectTradeDeal(r, f, true), rows);
    const book = (rows: AccountedTrade[] | null) => rows && { dq: rows[0]!.status.deal_quantity, status: rows[0]!.status.status, seqs: rows[0]!.status.deals.map(d => d.seq) };

    it('a deal the read counted only adds its detail; quantity and status stay as read', () => {
        expect(book(apply(read(1), fill('A')))).toEqual({ dq: 1, status: 'PartFilled', seqs: ['A'] });
        // the unlisted quantity is used up: the next deal adds
        expect(book(apply(read(1), fill('A'), fill('B')))).toEqual({ dq: 2, status: 'PartFilled', seqs: ['A', 'B'] });
        // a Filled row without details is not an overfill
        expect(book(apply(read(3), fill('A'), fill('B'), fill('C')))).toEqual({ dq: 3, status: 'Filled', seqs: ['A', 'B', 'C'] });
        // detail already listed: unchanged
        const listed = read(2, ['A']);
        expect(apply(listed, fill('A'))).toBe(listed);
    });

    it('not counted by the read: adds as before', () => {
        expect(book(apply(read(0), fill('A')))).toEqual({ dq: 1, status: 'PartFilled', seqs: ['A'] });
        // read dq 2 is one listed 2-lot detail; this 1-lot fill was not counted yet
        const rows = read(0).map(t => ({ ...t, status: { ...t.status, deal_quantity: 2, deals: [{ seq: 'A', ts: 1789200001, quantity: 2, price: 101 }] } }));
        expect(book(apply(rows, fill('B')))).toEqual({ dq: 3, status: 'Filled', seqs: ['A', 'B'] });
    });

    // Review repro: quantity 2, fills A then B. The late order response reflects A only
    // (deal_quantity 1, deals []); B's report beat the response and was parked.
    it('response reflects A, parked B replays first: 1 until A arrives, then 2 (never 1 for good, never 3)', () => {
        const afterB = apply(read(1, [], 2), fill('B', 1, 1789200002))!;
        expect(book(afterB)).toEqual({ dq: 1, status: 'PartFilled', seqs: ['B'] });
        expect(book(apply(afterB, fill('A', 1, 1789200001)))).toEqual({ dq: 2, status: 'Filled', seqs: ['B', 'A'] });
    });

    // Unequal fills: A is 2 lots, B 1 lot; the read counts A only (deal_quantity 2).
    it.each([
        { name: 'B then A replayed (reports reversed)', order: ['B', 'A'] },
        { name: 'A then B replayed', order: ['A', 'B'] },
    ])('unequal fills, $name: ends at 3 for an order of 3 or 4, no overfill and no double count', ({ order: seqs }) => {
        const fills = { A: fill('A', 2, 1789200001), B: fill('B', 1, 1789200002) } as const;
        for (const quantity of [3, 4]) {
            const end = apply(read(2, [], quantity), ...seqs.map(s => fills[s as 'A' | 'B']));
            expect(book(end)).toEqual({ dq: 3, status: quantity === 3 ? 'Filled' : 'PartFilled', seqs });
        }
    });

    it('an overfill stays visible (null), even for a fill that looks like a listed one under another seq', () => {
        const rows = read(0, [], 1).map(t => ({ ...t, status: { ...t.status, status: 'Filled' as const, deal_quantity: 1,
            deals: [{ seq: '1', ts: 1789200001, quantity: 1, price: 101 }] } }));
        expect(apply(rows, fill('000001'))).toBeNull();
        expect(projectTradeDeal(rows, fill('000001'))).toBeNull();
    });

    it('without floor a deal always adds, even on a row with unlisted quantity', () => {
        expect(projectTradeDeal(read(1), fill('A'))![0]!.status).toMatchObject({ status: 'PartFilled', deal_quantity: 2 });
    });
});

// PR #400 review P1: 委託合計要靠 order_cond 判斷回補，不能把缺欄位當成現股
describe('stock order conditions on projected rows', () => {
    it('carries order_cond from a stock order report and never invents daytrade_short', () => {
        const rows = projectOrderReport([], order(stock, 'New', { order_cond: 'MarginTrading' }), [stock])!;
        expect(rows[0]!.order.order_cond).toBe('MarginTrading');
        expect(rows[0]!.order).not.toHaveProperty('daytrade_short');
        expect(projectOrderReport([], order(future), [future])![0]!.order).not.toHaveProperty('order_cond');
    });
    it('fills a missing order_cond from the stock deal report, keeping an existing one', () => {
        const rows = projectOrderReport([], order(), [stock])!;
        const bare = rows.map(t => ({ ...t, order: { ...t.order, order_cond: undefined } }));
        expect(projectTradeDeal(bare, deal(stock, { order_cond: 'MarginTrading' }))![0]!.order.order_cond).toBe('MarginTrading');
        expect(projectTradeDeal(rows, deal(stock, { order_cond: 'MarginTrading' }))![0]!.order.order_cond).toBe('Cash');
    });
    it('a floor deal that only adds its detail also fills a missing order_cond', () => {
        const rows = projectOrderReport([], order(), [stock])!.map(t => ({ ...t, order: { ...t.order, order_cond: undefined },
            status: { ...t.status, status: 'PartFilled' as const, deal_quantity: 1, deals: [] } }));
        const next = projectTradeDeal(rows, deal(stock, { order_cond: 'MarginTrading' }), true)![0]!;
        expect(next.status.deal_quantity).toBe(1);
        expect(next.order.order_cond).toBe('MarginTrading');
    });
});


describe('#561 Taiwan operation outcomes', () => {
    for (const c of opCodes) for (const op of ['New', 'Cancel', 'UpdatePrice', 'UpdateQty', 'Reject']) {
        it(`${op} / ${c.code || 'missing'}: notification, voice and row`, () => {
            const report = order(stock, op, {}, { cancel_quantity: 3, order_quantity: 0 }, {}, c.code);
            const result = expectedOutcome(c, op);
            expect(report).toMatchObject({ outcome: result, failed: result === 'Failed' });
            const failed = result === 'Failed' || op === 'Reject';
            const message = describeOrderReport(report);
            const voice = describeOrderVoice(report);
            const label = op === 'Reject' ? (result === 'Ended' ? '交易所退單' : undefined) : ({ Reserved: '委託預約中', Filled: '委託已成交', InProgress: ({ Cancel: '刪單處理中', UpdatePrice: '改價處理中', UpdateQty: '改量處理中' } as Record<string, string>)[op] ?? '委託處理中', Ended: '委託已取消', Unknown: '委託待確認' } as Record<string, string>)[result];
            if (op === 'Reject') expect(message.title).not.toMatch(/成功/);
            expect(message.kind).toBe(failed ? 'err' : label ? 'info' : 'ok');
            if (label) {
                if (op === 'Reject') expect(JSON.stringify(message)).toContain((report.kind === 'order' && report.opMsg) || '代碼');
                expect(message.title).toContain(label);
                if (result === 'InProgress') expect(voice).toBeNull(); // the 00 that follows is spoken
                else expect(voice).toContain(label);
                expect(isMarketNewOrder({ ...report, price: 0 })).toBe(false);
            }
            if (result === 'InProgress') expect(JSON.stringify(message)).not.toMatch(/待確認|請核對|勿重送|成功/);
            if (result === 'Unknown') {
                expect(JSON.stringify(message)).toContain(c.code);
                expect(JSON.stringify(message)).toContain('Rejected');
                expect(message.title).not.toMatch(/成功|失敗/);
            }
            const base = projectOrderReport([], order(stock, 'New', {}, {}, {}, '53'), [stock])!;
            const rows = projectOrderReport(op === 'New' ? [] : base, report, [stock])!;
            if (op === 'New') {
                expect(rows[0]!.status).toMatchObject({ deal_quantity: 0, status:
                    ({ Reserved: 'PreSubmitted', Failed: 'Failed', Ended: 'Cancelled', Unknown: 'PendingSubmit', InProgress: 'PendingSubmit' } as Record<string, string>)[result] ?? 'Submitted' });
            } else if (result === 'Failed' && op !== 'Reject') {
                expect(rows).toBe(base);
                const action = { Cancel: '刪單', UpdatePrice: '改價', UpdateQty: '改量' }[op];
                expect(message.title).toContain(action + '失敗');
                expect(voice).toContain(action + '失敗');
            } else if (op === 'Reject' && result !== 'Ended') {
                expect(rows).toBe(base);
            } else if (result === 'Ended') {
                expect(message.title).not.toContain('改價');
                expect(JSON.stringify(message)).not.toContain('改價');
                expect(rows[0]!.status).toMatchObject({ status: 'Cancelled', cancel_quantity: 3, deal_quantity: 0 });
            }
        });
    }

    it.each([stock, future])('reservation, release, fills and cancellation for $account_type', account => {
        const apply = (rows: AccountedTrade[], code: string, op = 'New') =>
            projectOrderReport(rows, order(account, op, {}, { cancel_quantity: op === 'Cancel' ? 3 : 0 }, {}, code), [account])!;
        const reserved = apply([], '53');
        expect(remainingWorkingOrderQuantity(reserved[0]!)).toBe(3);
        expect(reserved[0]!.status.status).toBe('PreSubmitted');
        const released = apply(reserved, '00');
        expect(released).toHaveLength(1);
        expect(released[0]!.status.status).toBe('Submitted');
        const partial = projectTradeDeal(reserved, deal(account))!;
        expect(partial[0]!.status.status).toBe('PartFilled');
        const filled = projectTradeDeal(apply(reserved, '111'), deal(account, { quantity: 3 }))!;
        expect(filled[0]!.status.status).toBe('Filled');
        const cancelled = apply(reserved, '00', 'Cancel');
        expect(cancelled[0]!.status.status).toBe('Cancelled');
        expect(apply(reserved, '88', 'Cancel')).toBe(reserved);
        for (const rows of [released, partial, filled, cancelled]) expect(apply(rows, '53')).toBe(rows);
        expect(projectOrderReport(reserved, order(account, 'New', { id: 'other' }), [account])).toHaveLength(2);
    });
});

describe('#561 queued orders and orders the exchange cancels on a price change', () => {
    const on = (rows: AccountedTrade[], code: string, op = 'New', status: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}, account = stock) =>
        projectOrderReport(rows, order(account, op, overrides, status, {}, code), [account]);

    it('25 shows 送出中 until its 00, and says nothing about an order known better', () => {
        const queued = on([], '25')!;
        expect(queued[0]!.status.status).toBe('PendingSubmit');
        expect(remainingWorkingOrderQuantity(queued[0]!)).toBe(3);
        expect(on(queued, '00')![0]!.status).toMatchObject({ status: 'Submitted', status_code: '00' });
        expect(on(queued, '99')![0]!.status.status).toBe('Failed');
        const filled = projectTradeDeal(queued, deal(stock))!;
        expect(filled[0]!.status).toMatchObject({ status: 'PartFilled', status_code: '', msg: '' });
        for (const rows of [on([], '00')!, on([], '53')!, filled, on([], '120')!]) expect(on(rows, '25')).toBe(rows);
    });

    it('any 99… rejects a futures New only', () => {
        for (const code of ['99Q9', '99Q1', '9910', '991', '99Q99']) {
            expect(order(future, 'New', {}, {}, {}, code)).toMatchObject({ outcome: 'Failed', failed: true });
            expect(order(stock, 'New', {}, {}, {}, code)).toMatchObject({ outcome: 'Unknown', failed: false });
            expect(on([], code, 'New', {}, {}, future)![0]!.status.status).toBe('Failed');
        }
        // VPN: the plain code decides, the text never does
        const raw = order(future, 'New', {}, {}, {}, '00').raw as { data: { FuturesOrder: { operation: object } } };
        raw.data.FuturesOrder.operation = { op_type: 'New', op_code: '25', op_msg: '99Q9' };
        expect(normalizeOrderEvent(raw)).toMatchObject({ outcome: 'InProgress' });
    });

    it('UpdatePrice/120 ends the row at its old price; quantities only when they add up', () => {
        const working = projectTradeDeal(on([], '00')!, deal(stock))!;
        const exact = on(working, '120', 'UpdatePrice', { cancel_quantity: 2, modified_price: 101 }, { price: 101 })!;
        expect(exact[0]).toMatchObject({ order: { price: 100 }, status: { status: 'Cancelled', cancel_quantity: 2, deal_quantity: 1, modified_price: 0 } });
        // a fill is missing: no count is guessed, and the late fill still joins
        const short = on(working, '120', 'UpdatePrice', { cancel_quantity: 1 })!;
        expect(short[0]!.status).toMatchObject({ status: 'Cancelled', cancel_quantity: 0, deal_quantity: 1 });
        expect(remainingWorkingOrderQuantity(short[0]!)).toBe(0);
        expect(projectTradeDeal(short, deal(stock, { exchange_seq: 'fill-2' }))![0]!.status).toMatchObject({ status: 'Cancelled', deal_quantity: 2 });
        // after a reduction the report may count either way: left to the listing
        const reduced = on(on([], '00')!, '00', 'UpdateQty', { order_quantity: 2, cancel_quantity: 1 })!;
        for (const cancel_quantity of [2, 3]) {
            const row = on(reduced, '120', 'UpdatePrice', { cancel_quantity }, { quantity: 2 })![0]!;
            expect(row.status).toMatchObject({ status: 'Cancelled', cancel_quantity: 1 });
        }
        // a reserved order too, and a finished one is left alone
        expect(on(on([], '53')!, '120', 'UpdatePrice', { cancel_quantity: 3 })![0]!.status).toMatchObject({ status: 'Cancelled', cancel_quantity: 3 });
        const filled = projectTradeDeal(on([], '00')!, deal(stock, { quantity: 3 }))!;
        expect(on(filled, '120', 'UpdatePrice', { cancel_quantity: 3 })).toBe(filled);
    });

    it.each(['120', '141'])('a Cancel or UpdateQty with %s leaves the row working', code => {
        const working = on([], '00')!;
        for (const op of ['Cancel', 'UpdateQty']) expect(on(working, code, op, { cancel_quantity: 3, order_quantity: 0 })).toBe(working);
    });
});

describe('#561 exchange rejections, system cancels and reserved futures orders', () => {
    const with_ = (account: Account, op: string, code: string, msg: string, status: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}) => {
        const raw = order(account, op, overrides, status, {}, code).raw as { data: Record<string, { operation: object }> };
        Object.values(raw.data)[0]!.operation = { op_type: op, op_code: code, op_msg: msg };
        return normalizeOrderEvent(raw)!;
    };
    const project = (rows: AccountedTrade[], report: ReturnType<typeof with_>, account = future) => projectOrderReport(rows, report, [account]);

    it('Reject/00 ends an accepted order, keeps its fills and reads as 交易所退單', () => {
        const working = projectTradeDeal(project([], with_(future, 'New', '00', ''))!, deal(future))!;
        const reject = with_(future, 'Reject', '00', '超過動態價格穩定標準-退單價', { cancel_quantity: 2 });
        expect(reject).toMatchObject({ outcome: 'Ended', failed: false });
        const ended = project(working, reject)!;
        expect(ended[0]!.status).toMatchObject({ status: 'Cancelled', cancel_quantity: 2, deal_quantity: 1, msg: '交易所退單：超過動態價格穩定標準-退單價' });
        expect(remainingWorkingOrderQuantity(ended[0]!)).toBe(0);
        const message = describeOrderReport(reject);
        expect(message.kind).toBe('err');
        expect(message.title).toContain('交易所退單');
        expect(JSON.stringify(message.lines)).toContain('超過動態價格穩定標準-退單價');
        expect(describeOrderVoice(reject)).toContain('交易所退單');
        // an order already shown as failed stays failed
        const refused = project([], with_(future, 'New', '99', ''))!;
        expect(project(refused, reject)).toBe(refused);
        // without the count nothing is guessed; a late fill still joins
        const unsure = project(working, with_(future, 'Reject', '00', ''))!;
        expect(unsure[0]!.status).toMatchObject({ status: 'Cancelled', cancel_quantity: 0 });
        expect(projectTradeDeal(unsure, deal(future, { exchange_seq: 'fill-2' }))![0]!.status).toMatchObject({ status: 'Cancelled', deal_quantity: 2 });
    });

    it('a Cancel shows the exchange text, so a system cancel does not read as the user\'s own', () => {
        const cancel = with_(future, 'Cancel', '00', '超過動態價格穩定標準', { cancel_quantity: 3 });
        expect(describeOrderReport(cancel).title).toContain('委託已取消');
        expect(JSON.stringify(describeOrderReport(cancel).lines)).toContain('超過動態價格穩定標準');
        expect(describeOrderReport(with_(future, 'Cancel', '00', '', { cancel_quantity: 3 })).lines).toHaveLength(2);
        expect(project(project([], with_(future, 'New', '00', ''))!, cancel)![0]!.status).toMatchObject({ status: 'Cancelled', msg: '超過動態價格穩定標準' });
    });

    it('預約完成 on a futures New/00 is 預約中 until something settles it', () => {
        const reserved = with_(future, 'New', '00', ' 預約完成 ');
        expect(reserved).toMatchObject({ outcome: 'Reserved', ordno: 'ord-1' });
        expect(describeOrderReport(reserved).title).toContain('委託預約中');
        const rows = project([], reserved)!;
        expect(rows[0]).toMatchObject({ order: { ordno: 'ord-1' }, status: { status: 'PreSubmitted' } });
        expect(remainingWorkingOrderQuantity(rows[0]!)).toBe(3);
        // changing it releases nothing, although it already has its number
        const cheaper = project(rows, with_(future, 'UpdatePrice', '00', '', { modified_price: 99 }))!;
        expect(cheaper[0]!.status).toMatchObject({ status: 'PreSubmitted', modified_price: 99 });
        const released = project(rows, with_(future, 'New', '00', ''))!;
        const filled = projectTradeDeal(rows, deal(future))!;
        const cancelled = project(rows, with_(future, 'Cancel', '00', '', { cancel_quantity: 3 }))!;
        expect([released, filled, cancelled].map(r => r[0]!.status.status)).toEqual(['Submitted', 'PartFilled', 'Cancelled']);
        for (const settled of [released, filled, cancelled]) expect(project(settled, reserved)).toBe(settled);
        // only that exact text, on a futures New/00
        for (const [account, op, code, msg] of [[stock, 'New', '00', '預約完成'], [future, 'New', '00', '預約完成。'], [future, 'New', '00', '預約'],
            [future, 'UpdatePrice', '00', '預約完成']] as const) expect(with_(account, op, code, msg)).toMatchObject({ outcome: 'Ok' });
        expect(with_(future, 'New', '99', '預約完成')).toMatchObject({ outcome: 'Failed' });
    });
});

describe('#561 reserved orders and reused order ids', () => {
    const DAY = 86400;
    const at = (exchange_ts: number) => ({ exchange_ts });
    /** The same report, received `days` later: the day its id belongs to. */
    const days = <R extends OrderEventReport>(n: number, r: R): R => ({ ...r, receivedAt: r.receivedAt + n * DAY });
    const unreleased = { ordno: 'trade-1' }; // the sidecar repeats the order id until the release

    it('never shows the placeholder of an unreleased order as its 委託書號', () => {
        const reserved = order(stock, 'New', unreleased, {}, {}, '53');
        expect(JSON.stringify(describeOrderReport(reserved).lines)).not.toContain('委託書號');
        const rows = projectOrderReport([], reserved, [stock])!;
        expect(rows[0]!.order.ordno).toBe('');
        expect(projectOrderReport(rows, order(), [stock])![0]!.order.ordno).toBe('ord-1');
        expect(describeOrderReport(order()).lines.some(l => l.text.includes('委託書號 ord-1'))).toBe(true);
    });

    it.each(['UpdatePrice', 'UpdateQty'])('a successful %s leaves an unreleased order 預約中', op => {
        const rows = projectOrderReport([], order(stock, 'New', unreleased, {}, {}, '53'), [stock])!;
        const status = op === 'UpdateQty' ? { order_quantity: 2, cancel_quantity: 1 } : { modified_price: 99 };
        const changed = projectOrderReport(rows, order(stock, op, unreleased, status), [stock])!;
        expect(changed[0]!.status).toMatchObject({ status: 'PreSubmitted', status_code: '53', cancel_quantity: op === 'UpdateQty' ? 1 : 0 });
        expect(remainingWorkingOrderQuantity(changed[0]!)).toBe(op === 'UpdateQty' ? 2 : 3);
        // the release then carries what is left of it
        const released = projectOrderReport(changed, days(1, order(stock, 'New', { quantity: op === 'UpdateQty' ? 2 : 3 }, at(1789200000 + DAY))), [stock])!;
        expect(released).toHaveLength(1);
        expect(released[0]!.status.status).toBe('Submitted');
        expect(remainingWorkingOrderQuantity(released[0]!)).toBe(op === 'UpdateQty' ? 2 : 3);
    });

    it('a reservation released on a later day stays the one row and belongs to the new day', () => {
        const rows = projectOrderReport([], order(stock, 'New', unreleased, {}, {}, '53'), [stock])!;
        const released = projectOrderReport(rows, days(3, order(stock, 'New', {}, at(1789200000 + 3 * DAY))), [stock])!;
        expect(released).toHaveLength(1);
        expect(released[0]!.status).toMatchObject({ status: 'Submitted', order_ts: 1789200000 + 3 * DAY });
        // a repeat of the release is still this order
        const filled = projectTradeDeal(released, deal(stock, { ts: 1789200000 + 3 * DAY + 5 }))!;
        expect(projectOrderReport(filled, days(3, order(stock, 'New', {}, at(1789200000 + 3 * DAY))), [stock])![0]!.status).toMatchObject({ status: 'PartFilled', deal_quantity: 1 });
    });

    it('the refused release of a reserved order is not final: the next day can release it', () => {
        const rows = projectOrderReport([], order(stock, 'New', unreleased, {}, {}, '53'), [stock])!;
        const refused = projectOrderReport(rows, days(2, order(stock, 'New', {}, at(1789200000 + 2 * DAY), {}, '99')), [stock])!;
        expect(refused).toHaveLength(1);
        expect(refused[0]!.status.status).not.toBe('Failed');
        expect(refused[0]!.status.msg).toContain('預約異常，待確認');
        expect(refused[0]!.status.msg).toContain('代碼 99');
        expect(remainingWorkingOrderQuantity(refused[0]!)).toBe(3); // its cancel stays possible
        const release = (r: AccountedTrade[]) => projectOrderReport(r, days(3, order(stock, 'New', { ordno: 'new-1' }, at(1789200000 + 3 * DAY))), [stock])!;
        expect(release(refused)).toHaveLength(1);
        expect(release(refused)[0]).toMatchObject({ order: { ordno: 'new-1' }, status: { status: 'Submitted', deal_quantity: 0 } });
        // update_status called it Failed in between, the same day or before
        for (const seenAt of [undefined, refused[0]!.seenAt, refused[0]!.seenAt! + DAY]) {
            const read = [{ ...refused[0]!, seenAt, status: { ...refused[0]!.status, status: 'Failed' as const, status_code: '99' } }];
            expect(release(read)).toHaveLength(1);
            expect(release(read)[0]!.status.status).toBe('Submitted');
        }
        // an order that was not reserved is refused for good, and so is another
        // order of a later day with the id
        expect(projectOrderReport([], order(stock, 'New', {}, {}, {}, '99'), [stock])![0]!.status.status).toBe('Failed');
        expect(projectOrderReport(projectOrderReport([], order(), [stock])!, order(stock, 'New', {}, {}, {}, '99'), [stock])![0]!.status.status).toBe('Failed');
        expect(projectOrderReport(rows, days(1, order(stock, 'New', { price: 55 }, at(1789200000 + DAY), {}, '99')), [stock])![0]!.status.status).toBe('Failed');
    });

    it('the day of a report is the one it arrived on, whatever time it states', () => {
        for (const exchange_ts of [0, undefined, 1789200000 + 9 * DAY]) {
            const done = projectOrderReport(projectOrderReport([], order(stock, 'New', {}, { exchange_ts }), [stock])!, order(stock, 'Cancel', {}, { exchange_ts, cancel_quantity: 3 }), [stock])!;
            expect(done[0]!.status.status).toBe('Cancelled');
            expect(projectOrderReport(done, order(stock, 'New', {}, { exchange_ts }), [stock])![0]!.status.status).toBe('Cancelled');
            expect(projectOrderReport(done, days(1, order(stock, 'New', {}, { exchange_ts })), [stock])![0]!.status.status).toBe('Submitted');
        }
    });

    it('a read row without any time does not hide another order with its id', () => {
        const [row] = projectOrderReport([], order(), [stock])!;
        const read = { ...row!, seenAt: undefined, status: { ...row!.status, status: 'Cancelled' as const, cancel_quantity: 3, order_ts: 0 } };
        expect(projectOrderReport([read], order(stock, 'New', { price: 55 }), [stock])![0]!.status.status).toBe('Submitted');
        expect(projectOrderReport([read], order(), [stock])![0]!.status.status).toBe('Cancelled');
    });

    it.each(['Cancelled', 'Filled', 'PartFilled', 'Submitted', 'Failed'] as const)('an earlier day\'s %s row neither hides nor joins a new order with its id', status => {
        const [old] = projectOrderReport([], order(), [stock])!;
        const deals = status === 'Filled' ? 3 : status === 'PartFilled' ? 1 : 0;
        const yesterday = { ...old!, status: { ...old!.status, status, deal_quantity: deals, cancel_quantity: status === 'Cancelled' ? 3 : 0,
            deals: deals ? [{ seq: 'y', price: 1, quantity: deals, ts: 1789200100 }] : [] } };
        for (const code of ['00', '53', '77']) {
            const rows = projectOrderReport([yesterday], days(1, order(stock, 'New', { price: 55, quantity: 2 }, at(1789200000 + DAY), { code: '2317' }, code)), [stock])!;
            expect(rows).toHaveLength(1);
            expect(rows[0]!.status).toMatchObject({ deal_quantity: 0, cancel_quantity: 0, deals: [], order_ts: 1789200000 + DAY });
            expect(remainingWorkingOrderQuantity(rows[0]!)).toBe(2);
            expect(rows[0]!.contract.code).toBe('2317');
        }
        // the same day, 06:40 Taipei to 06:40, is still the same order
        if (status === 'Cancelled' || status === 'Filled') expect(projectOrderReport([yesterday], order(stock, 'New', {}, at(1789200000 + 3600)), [stock])![0]).toBe(yesterday);
    });

    it('a row read in milliseconds is dated like one in seconds', () => {
        const [old] = projectOrderReport([], order(), [stock])!;
        const done = { ...old!, seenAt: undefined, status: { ...old!.status, status: 'Cancelled' as const, cancel_quantity: 3, order_ts: 1789200000000 } };
        const received = (receivedAt: number) => ({ ...order(stock, 'New', {}, at(receivedAt)), receivedAt });
        expect(projectOrderReport([done], received(1789200060), [stock])![0]).toBe(done);
        expect(projectOrderReport([done], received(1789200000 + DAY), [stock])![0]!.status.status).toBe('Submitted');
    });
});

describe('#561 facts from production reports', () => {
    const raw_ = (op: string, code: string, o: Record<string, unknown> = {}, s: Record<string, unknown> = {}, msg = '') => {
        const raw = order(future, op, { quantity: 20, ...o }, s, {}, code).raw as { data: Record<string, { operation: object }> };
        Object.values(raw.data)[0]!.operation = { op_type: op, op_code: code, op_msg: msg };
        return normalizeOrderEvent(raw)!;
    };
    const put = (rows: AccountedTrade[], ...reports: OrderEventReport[]) => reports.reduce((now, r) =>
        (r.kind === 'deal' ? projectTradeDeal(now, r) : projectOrderReport(now, r, [future])) ?? now, rows);
    const fill = (quantity: number, o: Record<string, unknown> = {}) => deal(future, { quantity, ...o });
    const reject = raw_('Reject', '00', { quantity: 0, price: 120 }, { order_quantity: 0 }, '超過動態價格穩定標準-退單價');
    const removed = raw_('Cancel', '00', { quantity: 8 }, { order_quantity: 8, cancel_quantity: 8 });

    it.each([['Reject, Cancel', [reject, removed]], ['Cancel, Reject', [removed, reject]], ['each twice', [reject, reject, removed, removed, reject]]] as const)(
        '20 lots, 12 filled, 8 removed: %s', (_name, after) => {
            const ended = put([], raw_('New', '00'), fill(12), ...after);
            expect(ended).toHaveLength(1);
            expect(ended[0]).toMatchObject({ order: { quantity: 20, price: 100 }, status: { status: 'Cancelled', deal_quantity: 12, cancel_quantity: 8 } });
            expect(put(ended, raw_('New', '00'))).toBe(ended); // a late New revives nothing
        });

    it('a Reject alone leaves the removed quantity open and the order over', () => {
        const ended = put([], raw_('New', '00'), fill(12), reject);
        expect(ended[0]).toMatchObject({ order: { quantity: 20, price: 100 }, status: { status: 'Cancelled', deal_quantity: 12, cancel_quantity: 0 } });
        expect(remainingWorkingOrderQuantity(ended[0]!)).toBe(0);
    });

    it('a reservation dated in the future is kept under the day it arrived', () => {
        const now = Date.now() / 1000;
        const reserved = raw_('New', '00', {}, { exchange_ts: now + 86400 }, '預約完成');
        expect(reserved.ts).toBeLessThanOrEqual(Date.now() / 1000);
        const rows = put([], reserved);
        // the same order's release, deal or cancel, whatever the times
        expect(put(rows, raw_('New', '00', {}, { exchange_ts: now + 86400 }))[0]!.status.status).toBe('Submitted');
        expect(put(rows, fill(12, { ts: now + 86400 }))[0]!.status).toMatchObject({ status: 'PartFilled', deal_quantity: 12 });
        expect(put(rows, raw_('Cancel', '00', {}, { exchange_ts: now - 60, cancel_quantity: 20 }))[0]!.status.status).toBe('Cancelled');
        // another order of the next day that got the same id
        const other = raw_('New', '00', { quantity: 3, price: 90, ordno: 'ord-9' }, { exchange_ts: now + 86400 });
        const next = put(rows, { ...other, receivedAt: now + 86400 });
        expect(next).toHaveLength(1);
        expect(next[0]).toMatchObject({ order: { ordno: 'ord-9', quantity: 3, price: 90 }, status: { status: 'Submitted' } });
    });

    describe('orders of another channel: seqno 000000, one id', () => {
        const of = (ordno: string, o: Record<string, unknown> = {}) => ({ seqno: '000000', ordno, ...o });
        const two = put([], raw_('New', '00', of('v01qs')), raw_('New', '00', of('v022j', { quantity: 5, price: 90 })));
        const by = (rows: AccountedTrade[], ordno: string) => rows.find(t => t.order.ordno === ordno)!;

        it('stay two rows, and each report reaches its own', () => {
            expect(two.map(t => t.order.ordno)).toEqual(['v01qs', 'v022j']);
            const [first, second] = [by(two, 'v01qs'), by(two, 'v022j')];
            for (const r of [raw_('Cancel', '00', of('v022j', { quantity: 5 }), { cancel_quantity: 5 }), raw_('Reject', '00', of('v022j', { quantity: 0 }))]) {
                const rows = put(two, r);
                expect(by(rows, 'v01qs')).toBe(first);
                expect(by(rows, 'v022j').status.status).toBe('Cancelled');
            }
            // a production deal adds three characters to the order number
            const filled = put(two, fill(5, of('v022jT1L')));
            expect(by(filled, 'v01qs')).toBe(first);
            expect(by(filled, 'v022j').status).toMatchObject({ status: 'Filled', deal_quantity: 5 });
            expect(by(put(two, fill(5, of('v01qsX1O'))), 'v022j')).toBe(second);
        });

        it('what names neither of them changes nothing', () => {
            expect(projectTradeDeal(two, fill(5, of('')))).toBeNull();
            expect(projectTradeDeal(two, fill(5, of('v0999X1O')))).toBeNull();
            for (const op of ['Cancel', 'Reject']) expect(projectOrderReport(two, raw_(op, '00', of('v0999'), { cancel_quantity: 5 }), [future])).toBeNull();
            const one = put([], raw_('New', '00', of('v01qs')));
            expect(projectOrderReport(one, raw_('Cancel', '00', of('v022j'), { cancel_quantity: 20 }), [future])).toBeNull();
            expect(projectTradeDeal(one, fill(5, of('v022jT1L')))).toBeNull();
        });

        it('a reservation without its number yet keeps its release, not another order', () => {
            const reserved = put([], raw_('New', '53', of('trade-1')));
            const released = put(reserved, raw_('New', '00', of('v01qs')));
            expect(released).toHaveLength(1);
            expect(released[0]).toMatchObject({ order: { ordno: 'v01qs' }, status: { status: 'Submitted' } });
            expect(put(reserved, raw_('New', '00', of('v022j', { quantity: 5, price: 90 })))).toHaveLength(2);
        });

        it('an order with its own seqno is none of them', () => {
            const mine = put([], raw_('New', '00'));
            expect(projectOrderReport(mine, raw_('Cancel', '00', of(''), { cancel_quantity: 20 }), [future])).toBeNull();
        });
    });

    it('a short Filled row is over; its late deal and its Cancel complete the counts', () => {
        const [row] = put([], raw_('New', '00'), fill(12));
        const short = [{ ...row!, status: { ...row!.status, status: 'Filled' as const } }];
        expect(remainingWorkingOrderQuantity(short[0]!)).toBe(0);
        expect(put(short, fill(4, { exchange_seq: 'late' }))[0]!.status).toMatchObject({ status: 'Filled', deal_quantity: 16 });
        expect(put(short, removed)[0]!.status).toMatchObject({ status: 'Filled', deal_quantity: 12, cancel_quantity: 8 });
        expect(put(short, raw_('New', '00'))).toBe(short);
    });
});
