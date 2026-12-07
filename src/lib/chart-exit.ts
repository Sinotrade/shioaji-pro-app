// src/lib/chart-exit.ts — K 線圖點價停損／停利：只保護現有部位
//
// 圖上點一下停損或停利，以前是「點在現價上方／下方」決定買或賣、數量照
// 下單設定、期貨照設定的自動開平倉，送出時不看持倉：多單停利成交後價格
// 回落，停損又賣一次就變空單；點錯邊還會加碼。現在：
// - 沒有持倉（或持倉未確認）就不建立，說明原因；
// - 方向由持倉決定：多單（或現股）出場是賣、空單（當沖先賣待回補）是買；
//   停損／停利必須點在現價對的那一邊（多單停損在下、停利在上）；
// - 數量以持倉為上限（股票：整股算張、零股算股）；期貨一律平倉送出；
// - 股票沿用 #403 的出場判斷（exit-intent `panelStockIntent`）：不是出場的
//   單（融資／融券部位、超過持股）不建立。
// 停損與停利由觸價引擎自動配成二擇一（trigger-engine `addChartExit`）。

import { getTradingState, type TradingState } from './trading-state';
import { accountCoverRoom } from './flash-order-totals';
import { clickCondition } from './flash-trigger';
import { panelStockIntent } from './conditional/exit-intent';
import { SHARES_PER_LOT } from './odd-lot';
import type { Action, StockOrderLot } from './types/order';

export interface ChartExitRequest {
    market: 'S' | 'F';
    kind: 'stop' | 'take';
    account: { account_type: string; broker_id: string; account_id: string };
    /** tradable code (target_code || code) — what positions are keyed by */
    orderCode: string;
    /** product name shown in the message */
    label: string;
    /** stocks: 整股 or 盤中零股 */
    orderLot?: StockOrderLot;
    /** clicked price */
    price: number;
    /** the price the trigger watches now (odd-lot trades for 零股) */
    ref: number;
    /** quantity from the chart order settings (order unit) */
    qty: number;
}

export type ChartExitPlan =
    | { ok: true; action: Action; condition: 'above' | 'below'; quantity: number; held: number; unit: string }
    | { ok: false; reason: string };

const known = (q: TradingState['queries'][keyof TradingState['queries']] | undefined) =>
    !!q && q.updatedAt !== null && !q.needsReconcile;

/** What a chart stop / take click becomes, or why it is not created. */
export function chartExitPlan(r: ChartExitRequest, state: TradingState = getTradingState(), nowMs = Date.now()): ChartExitPlan {
    const word = r.kind === 'stop' ? '停損' : '停利';
    if (!known(state.queries?.positions)) {
        return { ok: false, reason: `${r.label} 的持倉尚未確認（查詢中或待對帳），圖表${word}沒有建立；請等持倉更新後再點` };
    }
    const a = r.account;
    const rows = state.positions.filter(p => p.account && p.account.account_type === a.account_type
        && p.account.broker_id === a.broker_id && p.account.account_id === a.account_id && p.code === r.orderCode
        && Number.isFinite(p.quantity) && p.quantity > 0);
    const odd = r.market === 'S' && r.orderLot === 'IntradayOdd';
    const unit = r.market === 'F' ? '口' : odd ? '股' : '張';
    let held: number; // order units
    let action: Action;
    if (r.market === 'F') {
        const net = rows.reduce((s, p) => s + (p.direction === 'Sell' ? -p.quantity : p.quantity), 0);
        if (net === 0) return { ok: false, reason: noPosition(r.label, word) };
        held = Math.abs(net);
        action = net > 0 ? 'Sell' : 'Buy';
    } else {
        // 現股：賣出持有的現股；或買進回補今天的當沖先賣（委託／成交回報算出）
        const cash = rows.filter(p => p.direction === 'Buy' && (!('cond' in p) || !p.cond || p.cond === 'Cash'))
            .reduce((s, p) => s + p.quantity, 0);
        if (cash > 0) {
            held = odd ? cash : Math.floor(cash / SHARES_PER_LOT);
            if (held <= 0) return { ok: false, reason: `${r.label} 持股 ${cash} 股不足一張；請在下單設定把單位改成盤中零股` };
            action = 'Sell';
        } else {
            const room = known(state.queries?.orders) ? accountCoverRoom(state.trades, a, r.orderCode, odd, nowMs) : 0;
            if (room > 0) {
                held = room;
                action = 'Buy';
            } else if (rows.length) {
                return { ok: false, reason: `${r.label} 的部位不是現股（融資／融券），圖表${word}只送現股，沒有建立；請用下單面板或條件單` };
            } else {
                return { ok: false, reason: noPosition(r.label, word) };
            }
        }
    }
    // 多單（賣出出場）：停損在現價下方、停利在上方；空單相反
    const side = clickCondition(r.price, r.ref);
    if (side !== 'above' && side !== 'below') return { ok: false, reason: side };
    const want: 'above' | 'below' = (r.kind === 'stop') === (action === 'Sell') ? 'below' : 'above';
    if (side !== want) {
        const pos = action === 'Sell' ? '多單' : '空單';
        return { ok: false, reason: `${pos}的${word}價要在現價 ${r.ref} ${want === 'below' ? '下方' : '上方'}；點在另一邊會變成加碼，沒有建立` };
    }
    const quantity = Math.min(r.qty, held);
    if (r.market === 'S' && panelStockIntent({ account: a, orderCode: r.orderCode, orderLot: r.orderLot, action, quantity },
        state, nowMs) !== 'exit') {
        return { ok: false, reason: `${r.label} 的持股無法確認可以${action === 'Sell' ? '賣出' : '回補'}，圖表${word}沒有建立` };
    }
    return { ok: true, action, condition: want, quantity, held, unit };
}

function noPosition(label: string, word: string): string {
    return `${label} 沒有持倉：圖表${word}只用來保護現有部位，不會開新倉，所以沒有建立`;
}
