// src/lib/book-lock.test.ts：鎖漲停／鎖跌停判定（驗證組：每次只拿掉一個條件）

import { describe, expect, it } from 'vitest';
import { bookLockState, MARKET_LOCK_MIN } from './book-lock';
import type { DisplayBook } from './display-book';
import type { ContractInfo } from './types/contract';

const ok = { live: true, sameDay: true };
const contract = (over: Partial<ContractInfo>) => ({ exchange: 'TSE', security_type: 'STK', target_code: null, ...over }) as ContractInfo;

// 7765 2026-12-03 鎖漲停 369 的五檔（參考 335.5、跌停 302 是依漲停推算的測試值）
const stk7765 = contract({ code: '7765', reference: 335.5, limit_up: 369, limit_down: 302 });
const up = (over: Partial<DisplayBook> = {}): DisplayBook => ({ source: 'stream', time: '2026-12-03 13:00:00', bidMarket: 1539,
    bids: [{ price: 369, vol: 368 }, { price: 368.5, vol: 1 }, { price: 367, vol: 1 }, { price: 366, vol: 4 }], asks: [], ...over });

// 2316 跌停 110.5：市價賣 500、賣一 110.5（參考 122.5、漲停 134.5 是推算的測試值）
const stk2316 = contract({ code: '2316', reference: 122.5, limit_up: 134.5, limit_down: 110.5 });
const down = (over: Partial<DisplayBook> = {}): DisplayBook => ({ source: 'stream', time: '2026-12-03 13:00:00', askMarket: 500,
    bids: [], asks: [{ price: 110.5, vol: 30 }, { price: 111, vol: 2 }], ...over });

describe('鎖漲停', () => {
    it('條件都成立 → up', () => {
        expect(bookLockState(up(), stk7765, ok)).toEqual({ side: 'up', trial: false });
    });

    it('買一價比漲停低一檔 → null', () => {
        expect(bookLockState(up({ bids: [{ price: 368.5, vol: 368 }, { price: 368, vol: 1 }] }), stk7765, ok)).toBeNull();
    });

    it('賣方有 1 張掛單或有市價賣 → null', () => {
        expect(bookLockState(up({ asks: [{ price: 369, vol: 1 }] }), stk7765, ok)).toBeNull();
        expect(bookLockState(up({ askMarket: 1 }), stk7765, ok)).toBeNull();
    });

    it(`市價買 1 張（門檻 ${MARKET_LOCK_MIN} 張）或沒有市價買 → null；剛好達門檻 → up`, () => {
        expect(bookLockState(up({ bidMarket: 1 }), stk7765, ok)).toBeNull();
        expect(bookLockState(up({ bidMarket: undefined }), stk7765, ok)).toBeNull();
        expect(bookLockState(up({ bidMarket: MARKET_LOCK_MIN }), stk7765, ok)).toEqual({ side: 'up', trial: false });
    });

    it('快照、沒有五檔 → null', () => {
        expect(bookLockState(up({ source: 'snapshot' }), stk7765, ok)).toBeNull();
        expect(bookLockState(undefined, stk7765, ok)).toBeNull();
    });

    it('串流不是 live → null', () => {
        expect(bookLockState(up(), stk7765, { live: false, sameDay: true })).toBeNull();
    });

    it('漲跌停不是今天的 → null', () => {
        expect(bookLockState(up(), stk7765, { live: true, sameDay: false })).toBeNull();
    });

    it('興櫃、沒有漲跌停（權證、美股 0／0） → null', () => {
        expect(bookLockState(up(), { ...stk7765, exchange: 'OES' }, ok)).toBeNull();
        expect(bookLockState(up(), { ...stk7765, limit_up: 0, limit_down: 0 }, ok)).toBeNull();
    });

    it('試撮 → trial', () => {
        expect(bookLockState(up({ simtrade: true }), stk7765, ok)).toEqual({ side: 'up', trial: true });
    });

    it('試撮沒有市價量 → 仍是 up；賣方有掛單 → null', () => {
        expect(bookLockState(up({ simtrade: true, bidMarket: undefined }), stk7765, ok)).toEqual({ side: 'up', trial: true });
        expect(bookLockState(up({ simtrade: true, bidMarket: undefined, asks: [{ price: 369, vol: 1 }] }), stk7765, ok)).toBeNull();
    });
});

describe('鎖跌停', () => {
    it('條件都成立 → down', () => {
        expect(bookLockState(down(), stk2316, ok)).toEqual({ side: 'down', trial: false });
    });

    it('賣一價比跌停高一檔 → null', () => {
        expect(bookLockState(down({ asks: [{ price: 111, vol: 30 }] }), stk2316, ok)).toBeNull();
    });

    it('買方有 1 張掛單或有市價買 → null', () => {
        expect(bookLockState(down({ bids: [{ price: 110.5, vol: 1 }] }), stk2316, ok)).toBeNull();
        expect(bookLockState(down({ bidMarket: 1 }), stk2316, ok)).toBeNull();
    });

    it(`市價賣 1 張（門檻 ${MARKET_LOCK_MIN} 張）或沒有市價賣 → null；剛好達門檻 → down`, () => {
        expect(bookLockState(down({ askMarket: 1 }), stk2316, ok)).toBeNull();
        expect(bookLockState(down({ askMarket: undefined }), stk2316, ok)).toBeNull();
        expect(bookLockState(down({ askMarket: MARKET_LOCK_MIN }), stk2316, ok)).toEqual({ side: 'down', trial: false });
    });

    it('快照、串流不是 live、漲跌停不是今天的 → null', () => {
        expect(bookLockState(down({ source: 'snapshot' }), stk2316, ok)).toBeNull();
        expect(bookLockState(down(), stk2316, { live: false, sameDay: true })).toBeNull();
        expect(bookLockState(down(), stk2316, { live: true, sameDay: false })).toBeNull();
    });

    it('興櫃、沒有漲跌停 → null', () => {
        expect(bookLockState(down(), { ...stk2316, exchange: 'OES' }, ok)).toBeNull();
        expect(bookLockState(down(), { ...stk2316, limit_up: 0, limit_down: 0 }, ok)).toBeNull();
    });

    it('試撮 → trial', () => {
        expect(bookLockState(down({ simtrade: true }), stk2316, ok)).toEqual({ side: 'down', trial: true });
    });

    it('試撮沒有市價量 → 仍是 down；買方有掛單或賣一不是跌停 → null', () => {
        expect(bookLockState(down({ simtrade: true, askMarket: undefined }), stk2316, ok)).toEqual({ side: 'down', trial: true });
        expect(bookLockState(down({ simtrade: true, askMarket: undefined, bids: [{ price: 110.5, vol: 1 }] }), stk2316, ok)).toBeNull();
        expect(bookLockState(down({ simtrade: true, askMarket: undefined, asks: [{ price: 111, vol: 30 }] }), stk2316, ok)).toBeNull();
    });
});
