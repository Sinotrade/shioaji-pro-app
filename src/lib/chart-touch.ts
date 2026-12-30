// src/lib/chart-touch.ts — K 線圖右鍵選單的觸價單：在這個價位買進或賣出會掛什麼
//
// 只有規則，不建立、不送單。數量、單位、信用條件、倉別照圖表下單設定；方向由
// 成交價決定（在現價上方＝漲到、下方＝跌到）；是不是平倉照持倉判斷，和閃電下單
// 的觸價單同一套規則（flash-trigger）。選單把這裡算出來的內容寫出來，選了就掛。

import { chartActionCredit, chartEffective, chartOrderUnit, type ChartOrderMarket, type ChartOrderSettings } from './chart-order-settings';
import { manualExitCheck } from './conditional/exit-intent';
import { clickCondition, defaultValidity, triggerConditionProblem, triggerIntent, triggerKind } from './flash-trigger';
import { limitProblem } from './limit-state';
import type { TradingState } from './trading-state';
import { triggerCreditFields } from './trigger-credit';
import type { NewTrigger } from './trigger-engine';
import type { ContractBase } from './types/contract';
import type { Action } from './types/order';
import type { Account } from './types/portfolio';
import { fmtNum, fmtPrice } from './utils/format';
import { warrantMarketOrderBlock } from './warrant-rules';

export interface ChartTouchRequest {
    contract: ContractBase;
    market: ChartOrderMarket;
    settings: ChartOrderSettings;
    account: Account | undefined;
    action: Action;
    price: number;
    /** 觸價引擎看的成交價（零股看零股成交價） */
    ref: number | null;
    /** 圖表已知不能下這一邊的原因（固定帳號不見了、融券不能買…） */
    blocked?: string | null;
}

export type ChartTouchPlan =
    | { ok: true; label: string; text: string; order: NewTrigger }
    | { ok: false; label: string; reason: string };

export function chartTouchPlan(r: ChartTouchRequest, state?: TradingState): ChartTouchPlan {
    const { contract, market, settings, action, price, ref } = r;
    const eff = chartEffective(settings, market);
    const odd = market === 'S' && settings.lot === 'IntradayOdd';
    const credit = triggerCreditFields(eff.credit, action);
    const verb = `${chartActionCredit(eff.credit, action)}${action === 'Buy' ? '買進' : '賣出'}`;
    const label = `觸價${verb} ${fmtNum(settings.qty)} ${chartOrderUnit(market, settings.lot)}`;
    const condition = clickCondition(price, ref);
    if (!r.account) return { ok: false, label, reason: r.blocked ?? '沒有可用的下單帳號' };
    const reason = r.blocked ?? warrantMarketOrderBlock(contract)
        ?? triggerConditionProblem({ market, creditCond: eff.credit.cond, daytradeShort: eff.credit.daytradeShort })
        ?? limitProblem(contract, price);
    if (reason) return { ok: false, label, reason };
    if (condition !== 'above' && condition !== 'below') return { ok: false, label, reason: ref === null ? '尚未收到即時成交價' : '和現價相同，會立刻觸發' };
    const orderLot = odd ? { orderLot: 'IntradayOdd' as const } : {};
    const octype = eff.octype;
    // 平倉要扣掉同一邊還在掛的委託；持倉還沒確認時一律當進場（觸發時照樣過風控）
    const closes = manualExitCheck({ account: r.account, orderCode: contract.target_code || contract.code, action,
        quantity: settings.qty, octype, ...orderLot, ...credit }, state).role === 'exit';
    const intent = triggerIntent({ market, octype, effect: closes ? 'reduce' : 'open', exitSafe: true, action, qty: settings.qty,
        credit, coverRoom: closes ? settings.qty : 0 });
    return {
        ok: true, label,
        text: `${condition === 'above' ? '漲到' : '跌到'} ${fmtPrice(price)} 時${odd ? '以漲跌停價' : '市價'}${verb}${intent.role === 'exit' ? '（平倉）' : ''}`,
        order: {
            code: contract.code, condition, price, action, quantity: settings.qty, kind: triggerKind(condition, action),
            ...(intent.role === 'entry' ? { role: 'entry' as const } : {}),
            ...(intent.octype ? { octype: intent.octype } : {}),
            ...orderLot, ...credit, validity: defaultValidity(market === 'F'),
        },
    };
}
