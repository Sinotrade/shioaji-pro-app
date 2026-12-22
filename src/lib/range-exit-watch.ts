// src/lib/range-exit-watch.ts — 平倉改用範圍市價 IOC 送出後，看它成交多少。
// 範圍市價可能只成交一部分，或送達後才被期交所退回（同方向沒有限價委託）；沒平掉的
// 要馬上告訴使用者還有幾口。只讀本機的委託快取，不送單、不補送。

import { RANGE_REFUSED_HINT, stillOpenText } from './taifex-order-limit';
import { secretMoney } from './privacy';
import type { Account } from './types/portfolio';

export const RANGE_READ_DELAYS_MS = [0, 700, 1300, 2000, 3000, 4000];

/** `held`：送單時持有的口數；反手送出 2 倍，先平掉 `held` 口才開新倉。 */
export async function watchRangeExit(o: { account: Account; orderId: string | undefined; code: string; held: number; sent: number },
    notify: (n: { kind: 'err'; title: string; body: string }) => void,
    sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))): Promise<void> {
    const { flashReadClose } = await import('./flash-conditional');
    for (const ms of RANGE_READ_DELAYS_MS) {
        if (ms) await sleep(ms);
        const state = o.orderId ? await flashReadClose(o.account, o.orderId).catch(() => null) : null;
        if (!state?.final) continue;
        if (state.filled >= o.sent) return;
        const filled = secretMoney(`${state.filled} 口`);
        const why = state.filled === 0 ? `（${RANGE_REFUSED_HINT}）` : '';
        const left = o.held - state.filled;
        if (left > 0) {
            notify({ kind: 'err', title: '平倉沒有全部成交，部位還在', body: `${o.code} 範圍市價成交 ${filled}${why}；${stillOpenText(secretMoney(`${left} 口`))}` });
        } else {
            notify({ kind: 'err', title: '反手沒有全部成交', body: `${o.code} 範圍市價成交 ${filled}，原部位已平掉，新部位只建立 ${secretMoney(`${-left} 口`)}（原本要 ${secretMoney(`${o.sent - o.held} 口`)}）；不會自動補送` });
        }
        return;
    }
    notify({ kind: 'err', title: '平倉結果還沒確認', body: `${o.code} 已用範圍市價送出 ${secretMoney(`${o.sent} 口`)}，還查不到最終結果；部位可能沒有全部平掉，請到委託與持倉確認，不要直接重送` });
}

/** 改用範圍市價的平倉確定沒送出（或被退）時，補上部位還在與口數；使用者自己取消不補。 */
export function openAfterRefusal(e: unknown, held: number): string {
    const message = e instanceof Error ? e.message : String(e);
    if (e instanceof Error && e.name === 'OrderConfirmCancelled') return message;
    return `${message}；${stillOpenText(secretMoney(`${held} 口`))}`;
}
