// 自選成員的類型規則（#792）：自選伺服器回傳的類型可能和商品資料不同，權證可能標成 STK
import { isWarrantCode } from './contract-market';
import type { SecurityType } from './types/contract';

type Typed = { security_type?: string | null; region?: string | null };

/**
 * 比對成員用的類型：台股的 STK 與 WRT 是同一檔，其他（指數、期貨、選擇權、美股）照原本的。
 * 只用來比對：下單與行情用商品資料的類型，送回伺服器用它原本存的類型。
 */
export const memberType = (member: Typed): string | null =>
    member.region !== 'US' && member.security_type === 'WRT' ? 'STK' : member.security_type ?? null;

/** 以清單存的類型查商品：STK 確定查無（404）且代碼是權證時，改用權證再查一次；其他錯誤照原樣丟出 */
export function orWarrant<T>(code: string, type: SecurityType, lookup: (type: SecurityType) => Promise<T>): Promise<T> {
    if (type !== 'STK' || !isWarrantCode(code)) return lookup(type);
    return lookup(type).catch((error: unknown) => {
        if ((error as { status?: unknown } | null)?.status !== 404) throw error;
        return lookup('WRT');
    });
}

/**
 * 權證資料第一次查可能要等很久，不能擋住清單裡其他商品。`run` 開始查權證時呼叫傳入的函式；
 * `early` 在有結果或開始查權證時就回來（後者是 undefined），`full` 是最後的結果。
 */
export function splitWarrant<T>(run: (onWarrant: () => void) => Promise<T>): { early: Promise<T | undefined>; full: Promise<T> } {
    let onWarrant!: () => void;
    const waiting = new Promise<undefined>((resolve) => { onWarrant = () => resolve(undefined); });
    const full = run(onWarrant);
    return { early: Promise.race([full, waiting]), full };
}
