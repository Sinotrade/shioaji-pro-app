// 自選清單的寫入要看回應才算數：伺服器出錯時可能回 200、清單 id 空白、內容空白，
// 不能把它當成「清單空了」或「寫好了」。

import type { ServerWatchlist, ServerWatchlistContract } from './shioaji';
import { memberType } from './watchlist-member-type';

/**
 * duplicate：同名清單已存在，沒有寫入；changed：清單剛在別處變更，沒有寫入；
 * unconfirmed：送出了，但回應或重讀無法證明已完成
 */
export type WatchlistDoubt = 'duplicate' | 'changed' | 'unconfirmed';

export class WatchlistWriteError extends Error {
    constructor(readonly reason: WatchlistDoubt, message: string) {
        super(message);
        this.name = 'WatchlistWriteError';
    }
}
export const watchlistDoubt = (error: unknown): WatchlistDoubt | null =>
    error instanceof WatchlistWriteError ? error.reason : null;

/** 清單寫入出錯的通知：不知道結果時不說失敗，也說明正在重新讀取 */
export const watchlistErrorNotice = (error: unknown, action: string, body = '與伺服器同步時發生錯誤') =>
    watchlistDoubt(error) === 'unconfirmed'
        ? { kind: 'err' as const, title: `${action}結果未確認`, body: '正在重新讀取清單，請核對後再操作' }
        : { kind: 'err' as const, title: `${action}失敗`, body };

type Member = Pick<ServerWatchlistContract, 'code'> & { security_type?: string | null; region?: string | null };
type StoredMember = Member & { exchange?: string | null; target_code?: string | null };

/** 同一檔：美股與台股分開；同代碼的股票與指數分開（台股權證與股票同類），但舊清單可能沒有存型別 */
export function sameMember(a: Member, b: Member): boolean {
    return a.code === b.code && (a.region === 'US') === (b.region === 'US') &&
        (!a.security_type || !b.security_type || memberType(a) === memberType(b));
}
export const sameMembers = (a: readonly Member[], b: readonly Member[]): boolean =>
    a.length === b.length && a.every((member, i) => sameMember(member, b[i]!));

/** 同上，並比對交易所與 target_code（伺服器可能不回某些欄位：兩邊都有才比） */
export const sameStored = (a: readonly ServerWatchlistContract[], b: readonly StoredMember[]): boolean =>
    sameMembers(a, b) && a.every((member, i) => {
        const other = b[i]!;
        return (!member.exchange || !other.exchange || member.exchange === other.exchange) &&
            (!member.target_code || !other.target_code || member.target_code === other.target_code);
    });

/** 移除後還在：型別不同就不會被移除，也不會報錯，所以同代碼都算；只有股票與指數是不同的兩檔 */
export const stillListed = (members: readonly Member[], removed: Member): boolean =>
    members.some((member) => member.code === removed.code && (member.region === 'US') === (removed.region === 'US') &&
        (sameMember(member, removed) || (member.security_type === 'IND') === (removed.security_type === 'IND')));

/** 回應必須是這份清單；`check` 比對內容 */
export function confirmedAnswer(answer: ServerWatchlist | null | undefined, id: string,
    check: (contracts: ServerWatchlistContract[]) => boolean = () => true): ServerWatchlist {
    if (!answer?.id || answer.id !== id || !Array.isArray(answer.contracts) || !check(answer.contracts)) {
        throw new WatchlistWriteError('unconfirmed', '伺服器沒有確認這次的清單變更');
    }
    return answer;
}
