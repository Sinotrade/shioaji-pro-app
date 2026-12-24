// src/lib/conditional/flatten-text.ts — 全平並取消 quantity wording (#226), pure.
import { secretMoney } from '../privacy';

/** 「8 張＋6 股」 / 「2 口」: whole lots and the odd remainder of a stock. */
export function quantityText(market: 'stock' | 'futures', quantity: number): string {
    if (market === 'futures') return `${quantity} 口`;
    const lots = Math.floor(quantity / 1000);
    const odd = quantity % 1000;
    return [lots > 0 ? `${lots} 張` : '', odd > 0 ? `${odd} 股` : ''].filter(Boolean).join('＋') || '0 股';
}

/** How a close goes out: futures 範圍市價; stocks 整股市價、零股限價. */
export function closeHowText(market: 'stock' | 'futures', quantity: number): string {
    if (market === 'futures') return '範圍市價';
    const lots = Math.floor(quantity / 1000);
    const odd = quantity % 1000;
    return lots > 0 && odd > 0 ? '整股市價、零股限價' : odd > 0 ? '零股限價' : '整股市價';
}

/** What stays unsure without a read from before the fills: the user may confirm
 * the shown quantity (true), or it stays closed off (false). */
export const CONFIRM_DOUBTFUL_CLOSE: boolean = true;

/** What pressing 再平倉 sends, and what happens when the fill is not in the
 * position yet: too many shares sold are refused as a whole, too many bought
 * back go through. */
export function doubtText(o: { market: 'stock' | 'futures'; action: 'Buy' | 'Sell'; quantity: number; doubt?: { over: number } }, confirm = CONFIRM_DOUBTFUL_CLOSE): string {
    const of = (n: number) => secretMoney(quantityText(o.market, n));
    const over = o.doubt!.over, sure = o.quantity - over;
    const risk = o.action === 'Sell' ? '這張委託可能整張被退回，不會平倉' : `可能多買最多 ${of(over)}`;
    return `持倉顯示${o.action === 'Sell' ? '多單' : '空單'} ${of(o.quantity)}，其中 ${of(over)} 還不能確定，可能是剛才的成交還沒更新。`
        + (!confirm ? sure ? `再平倉只會送確定的 ${of(sure)}，其餘不會送出；請等持倉更新後再平倉，或自行下單`
            : '現在按再平倉不會送出；請等持倉更新後再試，或自行下單'
            : sure ? `再平倉會先送確定的 ${of(sure)}，其餘再確認一次` : `再平倉會送出 ${of(o.quantity)}；如果還沒更新，${risk}`);
}

type ScopeAccount = { account_type: 'S' | 'F'; broker_id: string; account_id: string };

/** 再平倉: one scope per account (full key), each with only its remaining products. */
export function remainingScopes(remaining: readonly { account: ScopeAccount; code: string }[]): { type: 'code'; codes: string[]; account: ScopeAccount }[] {
    const byAccount = new Map<string, { account: ScopeAccount; codes: Set<string> }>();
    for (const o of remaining) {
        const key = `${o.account.account_type}:${o.account.broker_id}:${o.account.account_id}`;
        const g = byAccount.get(key) ?? { account: o.account, codes: new Set<string>() };
        g.codes.add(o.code);
        byAccount.set(key, g);
    }
    return [...byAccount.values()].map(g => ({ type: 'code' as const, codes: [...g.codes], account: g.account }));
}
