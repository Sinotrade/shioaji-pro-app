// src/lib/limit-state.ts — 成交價是否位於漲停／跌停（各面板共用一份）
//
// 規則：
// - 指數（IND）與興櫃（OES）沒有漲跌停 → 永遠 null
// - 漲跌停價缺席或不合理（limit_up <= limit_down、limit_down <= 0）→ null
// - 以跳動價位的精度（小數位數，至少 2 位）四捨五入後再比較，消掉 0.1
//   級距累加的浮點誤差。不用「半檔容差」：期權級距表尚未載入時
//   tickSizeFor 會退回參考價所在級距，半檔可能大於停板附近的真實級距，
//   把停板前一檔誤判成停板

import type { ContractInfo } from './types/contract';
import type { Snapshot, SseTick } from './types/market';
import { tickDecimals, tickSizeFor } from './utils/ticksize';

export type LimitState = 'up' | 'down' | null;

export type LimitContract = Pick<
    ContractInfo,
    'code' | 'exchange' | 'security_type' | 'target_code' | 'limit_up' | 'limit_down'
> &
    Partial<Pick<ContractInfo, 'tick_rule' | 'tick' | 'underlying_kind'>>;

// 商品有沒有有效的漲跌停價：指數、興櫃沒有；權證、組合商品退回值是 0／0；
// 漲跌停價缺席或不合理（跌停 <= 0、漲停 <= 跌停）也視為沒有。看板據此決定要不要顯示停板組
export function hasPriceLimits(
    contract: Pick<ContractInfo, 'exchange' | 'security_type' | 'limit_up' | 'limit_down'>,
): boolean {
    if (contract.security_type === 'IND' || contract.exchange === 'OES') return false;
    const lu = Number(contract.limit_up);
    const ld = Number(contract.limit_down);
    return Number.isFinite(lu) && Number.isFinite(ld) && ld > 0 && lu > ld;
}

export function limitStateOf(
    contract: LimitContract,
    price: number | undefined | null,
): LimitState {
    if (!hasPriceLimits(contract)) return null;
    if (price === undefined || price === null || !Number.isFinite(price) || price <= 0) {
        return null;
    }
    const lu = Number(contract.limit_up);
    const ld = Number(contract.limit_down);
    const decimals = Math.max(
        2,
        tickDecimals(tickSizeFor(contract, lu)),
        tickDecimals(tickSizeFor(contract, ld)),
    );
    const round = (v: number) => Number(v.toFixed(decimals));
    const px = round(price);
    if (px >= round(lu)) return 'up';
    if (px <= round(ld)) return 'down';
    return null;
}

// 參考價跟著報價自己推（現價減漲跌）：盤前開 App 或 App 跨夜開著時，合約已換成新交易日的參考價與漲跌停，
// 快照或即時成交卻還是前一天的。沒成交商品的快照可能是 0／0，推出 0 時回 undefined（照用合約參考價）
export function quoteReference(
    tick: Pick<SseTick, 'close' | 'price_chg'> | undefined,
    snapshot: Pick<Snapshot, 'close' | 'change_price'> | undefined,
): number | undefined {
    const derived = tick
        ? tick.price_chg ? Number(tick.close) - Number(tick.price_chg) : NaN
        : snapshot ? snapshot.close - snapshot.change_price : NaN;
    return Number.isFinite(derived) && derived > 0 ? derived : undefined;
}

// 漲跌停跟著合約走：報價推出的參考價（quoteReference）和合約差超過半個跳動時，兩者不是同一個交易日，
// 不判停板。推不出參考價時當成同一天
export function limitsSameDay(
    contract: Parameters<typeof tickSizeFor>[0] & Pick<ContractInfo, 'reference'>,
    quoteRef: number | undefined,
): boolean {
    return quoteRef === undefined
        || Math.abs(quoteRef - contract.reference) < tickSizeFor(contract, contract.reference) / 2;
}
