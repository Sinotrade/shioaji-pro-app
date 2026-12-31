import nativeMutations from './fixtures/native-simulation-mutations-1.7.5.json';
import { describe, expect, it } from 'vitest';
import { describeOrderReport, normalizeOrderEvent, type OrderEventReport } from './order-report';
import { describeOrderVoice, isMarketNewOrder } from './broadcast/broadcast-events';
import { positionFill } from './portfolio-projection';
import { projectOrderReport, projectTradeDeal } from './order-projection';
import type { AccountedTrade } from './types/order';
import type { Account } from './types/portfolio';

const stock: Account = { account_type: 'S', broker_id: 'test', account_id: 'a', person_id: 'fixture', username: 'fixture', signed: true };
const future: Account = { ...stock, account_type: 'F' };
// Documented 1.7.5 externally tagged wire payload; values are synthetic.
function order(account = stock, op = 'New', overrides: Record<string, unknown> = {}, status: Record<string, unknown> = {}, contract: Record<string, unknown> = {}, opCode = '00') {
    const variant = account.account_type === 'S' ? 'StockOrder' : 'FuturesOrder';
    const report = normalizeOrderEvent({ state: variant, data: { [variant]: {
        operation: { op_type: op, op_code: opCode, op_msg: opCode === '00' ? '' : 'Rejected' },
        order: { id: 'trade-1', seqno: 'seq-1', ordno: 'ord-1', account, action: 'Buy', price: 100, quantity: 3, price_type: 'LMT', order_type: 'ROD', order_lot: 'Common', order_cond: 'Cash', oc_type: 'Auto', custom_field: 'grid', ...overrides },
        status: { exchange_ts: 1789200000, order_quantity: 3, cancel_quantity: 0, modified_price: 0, ...status },
        contract: { code: account.account_type === 'S' ? '2330' : 'TXF', full_code: account.account_type === 'F' ? 'TXFI6' : undefined, security_type: account.account_type === 'S' ? 'STK' : 'FUT', exchange: account.account_type === 'S' ? 'TSE' : 'TAIFEX', ...contract },
    } } });
    if (report?.kind !== 'order') throw new Error('Expected order fixture');
    return report;
}
function deal(account = stock, overrides: Record<string, unknown> = {}) {
    const variant = account.account_type === 'S' ? 'StockDeal' : 'FuturesDeal';
    return normalizeOrderEvent({ state: variant, data: { [variant]: {
        trade_id: 'trade-1', seqno: 'seq-1', ordno: 'ord-1', exchange_seq: 'fill-1', broker_id: account.broker_id, account_id: account.account_id,
        action: 'Buy', code: account.account_type === 'S' ? '2330' : 'TXF', full_code: account.account_type === 'F' ? 'TXFI6' : undefined,
        price: 101, quantity: 1, order_lot: 'Common', order_cond: 'Cash', ts: 1789200001, ...overrides,
    } } })!;
}

describe('#561 ordinary and simulation reports', () => {
    const project = (rows: AccountedTrade[], report: OrderEventReport) => projectOrderReport(rows, report, [future])!;
    const accepted = order(future);
    const reserved = { ...accepted, opMsg: ' 預約完成 ' };
    const reject = { ...order(future, 'Reject', { quantity: 0, price: 120 }, { order_quantity: 0 }), opMsg: '超過動態價格穩定標準' };
    const cancel = order(future, 'Cancel', { quantity: 2 }, { cancel_quantity: 2 });

    it.each(['FUT', 'OPT'])('matches a suffixed %s fill without changing its identity', security_type => {
        const rows = project([], order(future, 'New', { ordno: 'v000F' }, {}, { security_type }));
        const fill = deal(future, { ordno: 'v000FK1Y' });
        expect(positionFill(fill, [future], rows)?.quantity).toBe(1);
        expect(fill.ordno).toBe('v000FK1Y');
        for (const ordno of ['v000GK1Y', 'v000F1', 'v000F12']) expect(positionFill(deal(future, { ordno }), [future], rows)).toBeNull();
        expect(positionFill(deal(stock, { ordno: 'ord-1K1Y' }), [stock], projectOrderReport([], order(stock), [stock])!)).toBeNull();
    });
    it('announces only the exact futures reservation, including market orders', () => {
        // 有真的書號就是已委託；書號空白或 00000 才是預約中
        expect(describeOrderReport(reserved)).toMatchObject({ kind: 'ok', title: describeOrderReport(accepted).title });
        expect(describeOrderVoice(reserved)).toBe(describeOrderVoice(accepted));
        for (const ordno of ['', '     ', '00000', reserved.id]) {
            expect(describeOrderReport({ ...reserved, ordno })).toMatchObject({ kind: 'info', title: '委託預約中 TXF' });
            expect(describeOrderVoice({ ...reserved, ordno })).toContain('委託預約中');
        }
        expect(isMarketNewOrder({ ...reserved, price: 0 })).toBe(false);
        expect(describeOrderReport({ ...reserved, opMsg: '預約完成。' }).kind).toBe('ok');
        expect(describeOrderReport({ ...order(stock), opMsg: '預約完成' }).kind).toBe('ok');
    });
    it('keeps a reservation through edits, releases on New or fill and ignores repeats', () => {
        const rows = project([], reserved);
        expect(rows[0]!.status.status).toBe('PreSubmitted');
        expect(project(rows, order(future, 'UpdatePrice'))[0]!.status.status).toBe('PreSubmitted');
        const released = project(rows, accepted);
        expect(released[0]!.status.status).toBe('Submitted');
        const filled = projectTradeDeal(rows, deal(future))!;
        expect(filled[0]!.status.status).toBe('PartFilled');
        for (const settled of [released, filled]) expect(project(settled, reserved)).toBe(settled);
    });
    it('reports exchange return with the reason and no band price or zero lots', () => {
        const message = describeOrderReport(reject);
        expect(message).toMatchObject({ kind: 'err', title: '交易所退單 TXF' });
        expect(JSON.stringify(message)).toContain(reject.opMsg);
        expect(JSON.stringify(message)).not.toMatch(/120|0 口/);
        expect(describeOrderVoice(reject)).toContain('交易所退單');
    });
    it.each(['00000', '00', '', 'trade-1'])('an ordno of %j is not given yet: the real one is no other order', none => {
        const rows = project([], order(future, 'New', { ordno: none }));
        expect(positionFill(deal(future), [future], rows)?.quantity).toBe(1);
        expect(project(rows, reject)[0]!.status.status).toBe('Cancelled');
        expect(project(project(rows, reject), order(future, 'Cancel', {}, { cancel_quantity: 3 }))[0]!.status.cancel_quantity).toBe(3);
        // once known, another one is refused
        const known = project([], accepted);
        expect(positionFill(deal(future, { ordno: 'ord-2' }), [future], known)).toBeNull();
        expect(project(known, { ...reject, ordno: 'ord-2' })).toBeNull();
    });
    it.each(['00000', '00', '', 'trade-1'])('a report with an ordno of %j keeps the number already known', none => {
        const rows = project([], order(future, 'New', { ordno: 'v000F' }));
        expect(project(rows, order(future, 'UpdatePrice', { ordno: none }))[0]!.order.ordno).toBe('v000F');
        expect(project(project([], order(future, 'New', { ordno: none })), order(future, 'UpdatePrice', { ordno: 'v000F' }))[0]!.order.ordno).toBe('v000F');
    });
    it('ends on Reject, keeps fills including late ones, and counts only the matching Cancel', () => {
        const rows = project([], accepted);
        const closed = project(rows, reject);
        expect(closed[0]).toMatchObject({ order: { quantity: 3, price: 100 }, status: { status: 'Cancelled', cancel_quantity: 0 } });
        expect(project(closed, accepted)).toBe(closed);
        const partial = projectTradeDeal(closed, deal(future))!;
        expect(partial[0]!.status.status).toBe('Cancelled');
        for (const result of [project(partial, cancel), project(project(projectTradeDeal(rows, deal(future))!, cancel), reject)]) {
            expect(project(result, cancel)[0]!.status).toMatchObject({ status: 'Cancelled', deal_quantity: 1, cancel_quantity: 2 });
            expect(result[0]!.status.deals).toHaveLength(1);
        }
    });
    describe('a Filled row whose fills and cancelled lots fall short', () => {
        /** 成交 1 口後被交易所退單，讀回 Filled 但還沒有取消量 */
        const short = (cancelled = 0) => projectTradeDeal(project([], accepted), deal(future))!
            .map(t => ({ ...t, status: { ...t.status, status: 'Filled' as const, cancel_quantity: cancelled } }));
        const cut = (n: number, f: Record<string, unknown> = {}, code = '00') => order(future, 'Cancel', { quantity: n, ...f }, { cancel_quantity: n }, {}, code);
        it.each([['Reject then Cancel', [reject, cancel]], ['Cancel then Reject', [cancel, reject]]] as const)('takes the exact balance: %s', (_name, reports) => {
            const rows = reports.reduce<AccountedTrade[]>(project, short());
            expect(rows[0]!.status).toMatchObject({ status: 'Filled', deal_quantity: 1, cancel_quantity: 2 });
            for (const again of [cancel, reject]) expect(project(rows, again)).toBe(rows);
        });
        it('counts lots taken off earlier', () => {
            expect(project(short(1), cut(1))[0]!.status.cancel_quantity).toBe(2);
        });
        it.each([1, 3])('leaves a Cancel of %i lots, not the exact balance, to reconcile', n => {
            expect(projectOrderReport(short(), cut(n), [future])).toBeNull();
        });
        it('does not take a refused Cancel, another order or a fully filled order', () => {
            const rows = short();
            expect(project(rows, cut(2, {}, '9910'))).toBe(rows);
            expect(projectOrderReport(rows, cut(2, { ordno: 'ord-2' }), [future])).toBeNull();
            const full = projectTradeDeal(project([], accepted), deal(future, { quantity: 3 }))!;
            expect(project(full, cancel)).toBe(full);
        });
    });
    it.each([['Cancel', '刪單被拒'], ['UpdatePrice', '改價被拒'], ['UpdateQty', '減量被拒']])('names the failed %s', (op, title) => {
        for (const code of ['9910', '88']) {
            const failed = order(future, op, {}, {}, {}, code);
            expect.soft(describeOrderReport(failed).title).toBe(`${title} TXF`);
            expect.soft(describeOrderVoice(failed)).toContain(title);
        }
    });
    it('failed edits leave the existing row intact', () => {
        const rows = project([], accepted);
        for (const op of ['Cancel', 'UpdatePrice', 'UpdateQty']) {
            expect(project(rows, order(future, op, { price: 110 }, {}, {}, '88'))).toBe(rows);
        }
    });
});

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
        status: { ...baseline.status, order_quantity: 2 } };
    let rows = projectOrderReport([known], newEvent!, [account])!;
    rows = projectOrderReport(rows, priceEvent!, [account])!;
    expect(rows[0]!.status).toMatchObject({status:'Submitted', modified_price:44990, order_quantity:2});
    rows = projectOrderReport(rows, qtyEvent!, [account])!;
    expect(rows[0]!.status).toMatchObject({status:'Submitted', order_quantity:2, cancel_quantity:1, deal_quantity:0});
    expect(rows[0]!.order.quantity).toBe(2);
    // the same report replayed onto a row that already counts it
    expect(projectOrderReport(rows, qtyEvent!, [account], null, 1)![0]!.status).toEqual(rows[0]!.status);
});
it.each([stock, future])('retains partial reduction, fills and cumulative cancellation for $account_type', account => {
    let rows = projectOrderReport([], order(account, 'New', {quantity:5}, {order_quantity:5}), [account])!;
    rows = projectOrderReport(rows, order(account, 'UpdateQty', {quantity:5}, {order_quantity:4,cancel_quantity:1}), [account])!;
    expect(rows[0]!.status).toMatchObject({status:'Submitted',order_quantity:5,cancel_quantity:1});
    rows = projectTradeDeal(rows, deal(account))!;
    const reduced = projectOrderReport(rows, order(account, 'UpdateQty', {quantity:5}, {order_quantity:3,cancel_quantity:1}), [account]);
    // stock: 3 left contradicts 1 filled + 2 cancelled of 5; futures only add this operation's lots
    expect(reduced?.[0]!.status.cancel_quantity).toBe(account === stock ? undefined : 2);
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
                    status:{...baseline.status,order_quantity:report.quantity}});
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

describe('#565 reduction quantities', () => {
    const base = (account: Account, quantity: number, contract = {}) => projectOrderReport([], order(account, 'New', {quantity}, {order_quantity:quantity}, contract), [account])!;
    // 12/18 正式實例：12 口減 4 口 → 改價 → 成交 8 口。正式的 order_quantity 是減掉的 4，模擬是剩下的 8。
    it.each([['production', 4, 4], ['simulation', 12, 8]])('futures 12 − 4, price change, 8 filled (%s)', (_env, quantity, left) => {
        let rows = projectOrderReport(base(future, 12), order(future, 'UpdateQty', {quantity}, {order_quantity:left,cancel_quantity:4}), [future])!;
        expect(rows[0]!).toMatchObject({ order: {quantity:12}, status: {status:'Submitted',cancel_quantity:4} });
        rows = projectOrderReport(rows, order(future, 'UpdatePrice', {quantity:12,price:101}, {order_quantity:_env === 'production' ? 12 : 8}), [future])!;
        expect(rows[0]!.status.cancel_quantity).toBe(4);
        rows = projectTradeDeal(rows, deal(future, {quantity:8}))!;
        expect(rows[0]!.status).toMatchObject({status:'Cancelled',deal_quantity:8,cancel_quantity:4});
    });
    it('futures 14, 2 filled, two reductions, then Cancel of the rest', () => {
        let rows = projectTradeDeal(base(future, 14), deal(future, {quantity:2}))!;
        for (const cut of [3, 3]) rows = projectOrderReport(rows, order(future, 'UpdateQty', {quantity:cut}, {order_quantity:cut,cancel_quantity:cut}), [future])!;
        expect(rows[0]!.status).toMatchObject({status:'PartFilled',cancel_quantity:6});
        rows = projectOrderReport(rows, order(future, 'Cancel', {quantity:6}, {order_quantity:6,cancel_quantity:6}), [future])!;
        expect(rows[0]!.status).toMatchObject({status:'Cancelled',deal_quantity:2,cancel_quantity:12});
    });
    it('counts one leg of a combo reduction', () => {
        const rows = projectOrderReport(base(future, 5), order(future, 'UpdateQty', {quantity:2}, {order_quantity:2,cancel_quantity:2}), [future])!;
        expect(projectOrderReport(rows, order(future, 'UpdateQty', {quantity:2}, {order_quantity:2,cancel_quantity:2}, {full_code:'TXFJ6'}), [future])).toBeNull();
        expect(rows[0]!.status.cancel_quantity).toBe(2);
    });
    it('stock 4 with 1 filled, reduced to 1 left', () => {
        const rows = projectTradeDeal(base(stock, 4), deal(stock, {quantity:1}))!;
        expect(projectOrderReport(rows, order(stock, 'UpdateQty', {quantity:4}, {order_quantity:1,cancel_quantity:2}), [stock])![0]!.status)
            .toMatchObject({status:'PartFilled',deal_quantity:1,cancel_quantity:2});
        // the fill the report already knows has not arrived here yet, or has overtaken it
        expect(projectOrderReport(base(stock, 4), order(stock, 'UpdateQty', {quantity:4}, {order_quantity:1,cancel_quantity:2}), [stock])).toBeNull();
        expect(projectOrderReport(rows, order(stock, 'UpdateQty', {quantity:4}, {order_quantity:3,cancel_quantity:1}), [stock])).toBeNull();
    });
    it('does not end a stock order on order_quantity 0, nor trust truncated emerging-market lots', () => {
        expect(projectOrderReport(base(stock, 5), order(stock, 'UpdateQty', {quantity:5}, {order_quantity:0,cancel_quantity:2}), [stock])).toBeNull();
        expect(projectOrderReport(base(stock, 5, {exchange:'OES'}), order(stock, 'UpdateQty', {quantity:5}, {order_quantity:4,cancel_quantity:1}, {exchange:'OES'}), [stock])).toBeNull();
    });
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
