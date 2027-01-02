// src/lib/grid-order-scope.ts — 網格送出的一筆：在哪個帳戶、實際合約與環境。結果可能在停止、
// 切換、重新啟動之後才回來，要用送出時的這一份判斷和目前的是不是同一筆、同一個範圍。
//
// 分兩個方向，分不出來時的答案相反：
// - 擋送單（停止跟隨、不再送那一檔）：分不出來就當作相同（maySameContract、maySameSim）。
// - 自動刪單：分不出來就不刪（isSurelyOwn）。
//
// 委託列表上的一列是不是某一筆，也分成兩種結果，用型別分開（Sure、Maybe），不能混用：
// - 確定是自己的（Sure）：可以補記書號；再通過 isSurelyOwn 才能自動刪。
// - 可能是自己的（Maybe）：只能多擋一次送單，或在提醒裡多列一筆。不能解除任何保護（原本那一筆
//   仍算待核對，原價位照樣不送）、不能補記書號或單位、不能刪單。

import { orderQtyUnit } from './odd-lot';
import { secretAccount } from './privacy';
import { fmtPrice } from './utils/format';
import type { Action } from './types/order';
import type { Account } from './types/portfolio';

type Product = { code: string; target_code?: string | null };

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

/** 可能是同一個實際合約。連續月還不知道實際月份：同一個商品（TXFR1、TXFA7 都是 TXF）就當作相同 */
export function maySameContract(a: Product, b: Product): boolean {
    const [x, y] = [sentCode(a), sentCode(b)];
    return x === y || ((isAlias(x) || isAlias(y)) && x.slice(0, -2) === y.slice(0, -2));
}
/** 確定是同一個實際合約：兩邊都知道實際月份 */
const surelySameContract = (a: Product, b: Product) => sentCode(a) === sentCode(b) && !isAlias(sentCode(a));
/** 可能是同一個環境：任一邊還不知道就當作相同 */
export const maySameSim = (a: boolean | undefined, b: boolean | undefined) => a === undefined || b === undefined || a === b;

/** 編號相符，列表的代碼也和送出時的對得起來 */
export type Sure<T> = T & { match: 'sure' };
/** 編號相符，但列表的代碼和送出時的對不起來，只是可能同一個合約 */
export type Maybe<T> = T & { match: 'maybe' };

interface SentRecord { code?: string; target?: string; sim?: boolean }
/** 委託的合約：列表只寫連續月代碼時，用送出時記下的實際月份 */
export const orderContract = (row: Product, sent?: Sure<SentRecord>): Product =>
    isAlias(sentCode(row)) && sent?.code && maySameContract(row, { code: sent.code, target_code: sent.target })
        ? { code: sent.code, target_code: sent.target } : row;

/** 認出來的委託，確定是在目前的環境、這個實際合約送出的。自動刪單只刪這種 */
export const isSurelyOwn = (sent: Sure<SentRecord>, row: Product, contract: Product, sim: boolean | undefined) =>
    sent.sim !== undefined && sent.sim === sim
    && surelySameContract(orderContract(row, sent), contract)
    && (!sent.code || surelySameContract({ code: sent.code, target_code: sent.target }, contract));

/** 可能是同一個帳戶、實際合約與環境（擋送單用） */
export const sameGridScope = (a: GridScope, b: GridScope) =>
    a.account.account_type === b.account.account_type && a.account.broker_id === b.account.broker_id && a.account.account_id === b.account.account_id
    && maySameContract(a.contract, b.contract) && maySameSim(a.sim, b.sim);

/** 通知用，例：「TXFR1（TXFA7）買 3 口 @99.00 」；後面直接接文字。withAccount 時加上遮蔽後的帳戶；
 * 送出時的環境不是 sim（目前的）就寫出來，例：「…@99.00（模擬環境的委託）」 */
export function gridSendText(s: GridSend, withAccount: boolean, sim: boolean | undefined): string {
    const code = sentCode(s.contract);
    const product = code === s.contract.code ? `${code} ` : `${s.contract.code}（${code}）`;
    const unit = orderQtyUnit(s.account.account_type === 'F', s.odd ? 'IntradayOdd' : 'Common');
    const id = s.account.account_id;
    const notes = [
        s.sim === undefined ? '送出時的環境未確認' : s.sim !== sim && `${s.sim ? '模擬' : '正式'}環境的委託`,
        withAccount && `帳戶 ${s.account.broker_id}-${secretAccount(id.length > 4 ? `***${id.slice(-4)}` : id)}`,
    ].filter(Boolean);
    return `${product}${s.side === 'Buy' ? '買' : '賣'} ${s.quantity} ${unit} @${fmtPrice(s.price)}${notes.length ? `（${notes.join('，')}）` : ' '}`;
}
