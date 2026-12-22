// src/lib/reprice-check.ts — 改價送出前的價格檢查（下單面板、圖表拖曳等所有台股改價共用）
//
// 有效價格、漲跌停與跳動點都用新委託現有的規則（limit-state、ticksize、tick-bands）。
// 只擋確定不合法的價格：查不到商品、沒有漲跌停、漲跌停不是當天的、級距未載入時
// 一律放行，由券商判斷。

import { taipeiParts } from './conditional/session';
import { isWarrantContract } from './contract-market';
import { ensureContract } from './contracts-cache';
import { hasPriceLimits } from './limit-state';
import { resolveContract } from './shioaji';
import { bandTickFor, ensureTickBands } from './tick-bands';
import type { ContractInfo } from './types/contract';
import type { Trade } from './types/order';
import { fmtNum } from './utils/format';
import { roundToTick } from './utils/ticksize';

/** 整個檢查最多這麼久；逾時視為不知道，不耽誤改價 */
export const REPRICE_CHECK_MS = 1_000;

/** 期貨選擇權的漲跌停盤中會放寬（例如 7／13／20%、8／12／16%），商品資訊只有第一階段：
 * 離參考價超過第一階段幅度的這個倍數才算打錯 */
const TYPO_STAGES = 3;

const isDerivative = (c: ContractInfo) => c.security_type === 'FUT' || c.security_type === 'OPT';

/** 漲跌停是現在這個交易時段的：update_date 是商品檔的產出日（台北）。期貨夜盤跨午夜，
 * 到早上換檔（07:45）前，前一個日曆日產出的仍然有效。 */
function limitsCurrent(c: ContractInfo, now: number): boolean {
    const day = (ms: number) => {
        const p = taipeiParts(ms);
        return `${p.y}${String(p.mo).padStart(2, '0')}${String(p.d).padStart(2, '0')}`;
    };
    const updated = (c.update_date ?? '').replace(/\D/g, '').slice(0, 8);
    if (updated === day(now)) return true;
    return isDerivative(c) && taipeiParts(now).h < 7 && updated === day(now - 24 * 3600_000);
}

function limitProblem(c: ContractInfo, price: number, now: number): string | null {
    if (!hasPriceLimits(c) || !limitsCurrent(c, now)) return null;
    const up = Number(c.limit_up);
    const down = Number(c.limit_down);
    if (isDerivative(c)) {
        const ref = Number(c.reference);
        if (!(ref >= down && ref <= up)) return null;
        return price > ref + TYPO_STAGES * (up - ref) || price < ref - TYPO_STAGES * (ref - down)
            ? `委託價 ${fmtNum(price)} 離參考價 ${fmtNum(ref)} 太遠，請確認有沒有打錯，未送出改價` : null;
    }
    return price > up || price < down ? `委託價 ${fmtNum(price)} 超出漲跌停（${fmtNum(down)}～${fmtNum(up)}），未送出改價` : null;
}

/** 這個價位的跳動點是確定的（不是退回參考價所在級距或猜的）才檢查 */
async function tickKnown(c: ContractInfo, price: number): Promise<boolean> {
    if (c.security_type === 'FUT' || c.security_type === 'OPT') {
        // 選擇權與股票期貨是分級距的：沒有級距表名稱就不確定
        if (!c.tick_rule) return c.security_type === 'FUT' && c.underlying_kind !== 'S' && Number(c.tick) > 0;
        await ensureTickBands(c.tick_rule, c.security_type);
        return bandTickFor(c.tick_rule, price) !== undefined;
    }
    if (isWarrantContract(c)) return true;
    // 本地級距表只涵蓋上市櫃普通股、特別股與 00 開頭的 ETF；興櫃、ETN、可轉債等不猜
    return c.security_type === 'STK' && c.exchange !== 'OES' && (c.code.startsWith('00') || /^[1-9]\d{3}[A-Z]?$/.test(c.code));
}

async function contractProblem(trade: Pick<Trade, 'contract'>, price: number): Promise<string | null> {
    const code = trade.contract.target_code || trade.contract.code;
    const type = trade.contract.security_type ?? undefined;
    const contract = await ensureContract(code, type);
    if (!contract) return null;
    if (await tickKnown(contract, price) && Math.abs(roundToTick(contract, price) - price) > 1e-6) {
        return `委託價 ${fmtNum(price)} 不在跳動點上，未送出改價`;
    }
    // App 記著的可能是換檔前的參考價與漲跌停：不是當天的，或超出範圍時，以重新查到的為準
    const now = Date.now();
    if (limitsCurrent(contract, now) && !limitProblem(contract, price, now)) return null;
    return limitProblem(await resolveContract(code, type), price, now);
}

/** 不能送出的原因；null＝可以送出（或無法確定，交給券商判斷） */
export async function repriceProblem(trade: Pick<Trade, 'contract'>, price: number): Promise<string | null> {
    if (!Number.isFinite(price) || price <= 0) return '請輸入有效的正數價格，未送出改價';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            contractProblem(trade, price),
            new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), REPRICE_CHECK_MS); }),
        ]);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
