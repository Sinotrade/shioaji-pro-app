// src/hooks/use-odd-spread-feed.ts — 整零價差面板的行情轉接層。
//
// 面板只吃 OddSpreadFeed（兩邊五檔＋最後成交），不直接碰行情 store，
// 方便測試與截圖時以固定資料餵入。
//
// - 整股：一般 quote store（useDisplayBook；尚無串流五檔時以快照一檔補）
// - 零股：#204 的盤中零股 store（useQuote(code, { oddLot: true })，
//   intraday_odd 訂閱，量以股計）。零股約每 5 秒撮合一次，最後成交與五檔
//   只在撮合時更新；尚未收到零股行情前 oddAvailable=false，面板顯示
//   「等待零股行情」並停用送出。零股不以快照補，避免把整股快照當零股。
// - 試撮不是成交：最後成交與撮合時間只看真成交，試撮價另外給；整股、零股各自判斷。

import { useMemo } from 'react';
import { displayBook } from '../lib/display-book';
import type { SideBook } from '../lib/odd-spread';
import type { ContractInfo } from '../lib/types/contract';
import type { Snapshot, SseTick } from '../lib/types/market';
import { realTrade, trialTick } from '../lib/trial-frame';
import { fmtClock } from '../lib/utils/format';
import { useDisplayBook } from './use-display-book';
import { useQuote } from './use-stream';

/** 試撮揭示價（只顯示，不是成交） */
export interface TrialPrice { price: number; change: number | null }

export interface OddSpreadFeed {
    round: SideBook;
    odd: SideBook;
    roundLast: number | null;
    roundChange: number | null;
    oddLast: number | null;
    oddChange: number | null;
    /** 零股最近一次撮合時間（HH:MM:SS） */
    oddTime: string | null;
    /** 是否已收到零股行情 */
    oddAvailable: boolean;
    /** 正在試撮的那個市場的試撮價；不在試撮＝null */
    roundTrial: TrialPrice | null;
    oddTrial: TrialPrice | null;
    /** 五檔是試撮的揭示：照樣顯示，不拿來算價差 */
    roundBookTrial: boolean;
    oddBookTrial: boolean;
}

export const EMPTY_BOOK: SideBook = { bids: [], asks: [] };

function num(v: string | number | undefined | null): number | null {
    const n = Number(v);
    return v !== undefined && v !== null && v !== '' && Number.isFinite(n) ? n : null;
}

function change(last: number | null, priceChg: string | undefined, reference: number | undefined): number | null {
    return num(priceChg) ?? (last !== null && reference ? Math.round((last - reference) * 100) / 100 : null);
}

function trialPrice(tick: SseTick | undefined, reference: number | undefined): TrialPrice | null {
    const price = num(tick?.close);
    return price === null ? null : { price, change: change(price, tick?.price_chg, reference) };
}

export function useOddSpreadFeed(contract: ContractInfo, snapshot?: Snapshot): OddSpreadFeed {
    const { quote, snapshot: baseline, book } = useDisplayBook(contract.code, snapshot, contract);
    const oddQuote = useQuote(contract.security_type === 'STK' ? contract.code : null, { oddLot: true });
    const tick = realTrade(quote);
    const roundLast = num(tick?.close) ?? (baseline?.close || null);
    const roundChange = change(roundLast, tick?.price_chg, contract.reference);
    const oddBook = useMemo(
        () => displayBook(contract.code, undefined, oddQuote?.bidask, contract.target_code),
        [contract.code, contract.target_code, oddQuote?.bidask],
    );
    const oddTick = realTrade(oddQuote);
    const oddLast = num(oddTick?.close);
    const oddChange = change(oddLast, oddTick?.price_chg, contract.reference);
    const roundBookTrial = !!book?.simtrade;
    const oddBookTrial = !!oddBook?.simtrade;
    const oddTime = fmtClock(oddTick?.time ?? (oddBookTrial ? undefined : oddQuote?.bidask?.time)) || null;
    const oddAvailable = !!oddQuote && (!!oddQuote.bidask || !!oddQuote.tick);
    const roundTrialTick = trialTick(quote);
    const oddTrialTick = trialTick(oddQuote);
    const roundTrial = useMemo(() => trialPrice(roundTrialTick, contract.reference), [roundTrialTick, contract.reference]);
    const oddTrial = useMemo(() => trialPrice(oddTrialTick, contract.reference), [oddTrialTick, contract.reference]);
    return useMemo(() => ({
        round: { bids: book?.bids ?? [], asks: book?.asks ?? [] },
        odd: oddBook ? { bids: oddBook.bids, asks: oddBook.asks } : EMPTY_BOOK,
        roundLast,
        roundChange,
        oddLast,
        oddChange,
        oddTime,
        oddAvailable,
        roundTrial,
        oddTrial,
        roundBookTrial,
        oddBookTrial,
    }), [book, oddBook, roundLast, roundChange, oddLast, oddChange, oddTime, oddAvailable, roundTrial, oddTrial, roundBookTrial, oddBookTrial]);
}
