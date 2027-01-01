// src/lib/grid-order-scope.ts — 網格送出的一筆：在哪個帳戶、實際合約與環境。結果可能在停止、
// 切換、重新啟動之後才回來，要用送出時的這一份判斷和目前的跟隨是不是同一個範圍。分不出來就當作相同。

import { orderQtyUnit } from './odd-lot';
import { secretAccount } from './privacy';
import { fmtPrice } from './utils/format';
import type { ContractBase } from './types/contract';
import type { Action } from './types/order';
import type { Account } from './types/portfolio';

type Product = Pick<ContractBase, 'code' | 'target_code'>;

export interface GridScope {
    account: Pick<Account, 'account_type' | 'broker_id' | 'account_id'>;
    contract: Product;
    /** 送出時的環境；還不知道是 undefined */
    sim?: boolean;
}

export interface GridSend extends GridScope {
    side: Action;
    odd: boolean;
    price: number;
    quantity: number;
}

const isAlias = (code: string) => /R[12]$/.test(code);
/** 實際送出的合約代碼，和 shioaji.ts 的 orderableKey 相同 */
const sentCode = (c: Product) => (c.target_code && isAlias(c.code) ? c.target_code : c.code);

function sameContract(a: Product, b: Product): boolean {
    const [x, y] = [sentCode(a), sentCode(b)];
    // 連續月還不知道實際月份：同一個商品（TXFR1、TXFA7 都是 TXF）就當作相同
    return x === y || ((isAlias(x) || isAlias(y)) && x.slice(0, -2) === y.slice(0, -2));
}

/** 同一個帳戶、實際合約與環境 */
export const sameGridScope = (a: GridScope, b: GridScope) =>
    a.account.account_type === b.account.account_type && a.account.broker_id === b.account.broker_id && a.account.account_id === b.account.account_id
    && sameContract(a.contract, b.contract) && (a.sim === undefined || b.sim === undefined || a.sim === b.sim);

/** 通知用，例：「TXFR1（TXFA7）買 3 口 @99.00 」；後面直接接文字。withAccount 時加上遮蔽後的帳戶 */
export function gridSendText(s: GridSend, withAccount: boolean): string {
    const code = sentCode(s.contract);
    const product = code === s.contract.code ? `${code} ` : `${s.contract.code}（${code}）`;
    const unit = orderQtyUnit(s.account.account_type === 'F', s.odd ? 'IntradayOdd' : 'Common');
    const id = s.account.account_id;
    const account = withAccount ? `（帳戶 ${s.account.broker_id}-${secretAccount(id.length > 4 ? `***${id.slice(-4)}` : id)}）` : ' ';
    return `${product}${s.side === 'Buy' ? '買' : '賣'} ${s.quantity} ${unit} @${fmtPrice(s.price)}${account}`;
}
