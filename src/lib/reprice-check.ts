// src/lib/reprice-check.ts — 改價送出前的價格檢查（下單面板、圖表拖曳等所有台股改價共用）
//
// 有效價格、漲跌停與跳動點都用新委託現有的規則（limit-state、ticksize、tick-bands）。
// 只擋確定不合法的價格：查不到商品、沒有漲跌停、級距未載入時一律放行，由券商判斷。

import { isWarrantContract } from './contract-market';
import { ensureContract } from './contracts-cache';
import { hasPriceLimits } from './limit-state';
import { resolveContract } from './shioaji';
import { bandTickFor, ensureTickBands } from './tick-bands';
import type { ContractInfo } from './types/contract';
import type { Trade } from './types/order';
import { fmtNum } from './utils/format';
import { roundToTick } from './utils/ticksize';

/** 查商品最多等這麼久；逾時視為不知道，不耽誤改價 */
export const REPRICE_LOOKUP_MS = 2_000;

async function known<T>(work: () => Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work(),
            new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), REPRICE_LOOKUP_MS); }),
        ]);
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

function limitProblem(c: ContractInfo, price: number): string | null {
    if (!hasPriceLimits(c)) return null;
    const up = Number(c.limit_up);
    const down = Number(c.limit_down);
    return price > up || price < down ? `委託價 ${fmtNum(price)} 超出漲跌停（${fmtNum(down)}～${fmtNum(up)}），未送出改價` : null;
}

/** 這個價位的跳動點是確定的（不是退回參考價所在級距或猜的）才檢查 */
async function tickKnown(c: ContractInfo, price: number): Promise<boolean> {
    if (c.security_type === 'FUT' || c.security_type === 'OPT') {
        // 選擇權與股票期貨是分級距的：沒有級距表名稱就不確定
        if (!c.tick_rule) return c.security_type === 'FUT' && c.underlying_kind !== 'S' && Number(c.tick) > 0;
        const { tick_rule: rule, security_type: type } = c;
        await known(() => ensureTickBands(rule, type));
        return bandTickFor(rule, price) !== undefined;
    }
    if (isWarrantContract(c)) return true;
    // 本地級距表只涵蓋上市櫃普通股、特別股與 00 開頭的 ETF；興櫃、ETN、可轉債等不猜
    return c.security_type === 'STK' && c.exchange !== 'OES' && (c.code.startsWith('00') || /^[1-9]\d{3}[A-Z]?$/.test(c.code));
}

/** 不能送出的原因；null＝可以送出（或無法確定，交給券商判斷） */
export async function repriceProblem(trade: Pick<Trade, 'contract'>, price: number): Promise<string | null> {
    if (!Number.isFinite(price) || price <= 0) return '請輸入有效的正數價格，未送出改價';
    const code = trade.contract.target_code || trade.contract.code;
    const type = trade.contract.security_type ?? undefined;
    const contract = await known(() => ensureContract(code, type));
    if (!contract) return null;
    if (limitProblem(contract, price)) {
        // 快取可能還是前一個交易日的漲跌停：以重新查到的為準，查不到就不擋
        const fresh = await known(() => resolveContract(code, type));
        const problem = fresh ? limitProblem(fresh, price) : null;
        if (problem) return problem;
    }
    if (await tickKnown(contract, price) && Math.abs(roundToTick(contract, price) - price) > 1e-6) {
        return `委託價 ${fmtNum(price)} 不在跳動點上，未送出改價`;
    }
    return null;
}
