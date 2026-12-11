// src/lib/market-order-text.test.ts：市價委託量、合計、鎖漲停／鎖跌停的字樣與提示（PM 定稿的措辭）

import { describe, expect, it } from 'vitest';
import { MARKET_LOCK_MIN } from './book-lock';
import {
    depthTotalTitle,
    flashTotalTitle,
    LOCK_LABEL,
    LOCK_TITLE,
    lockTitle,
    MARKET_ROW_NO_DATA,
    marketIncludedNote,
    marketRowTitle,
    TRIAL_LOCK_NOTE,
    TRIAL_WORD,
} from './market-order-text';

describe('市價列', () => {
    it('買賣兩邊；量用千分位，0 張也照寫', () => {
        expect(marketRowTitle('buy', 1539)).toBe('市價買進委託 1,539 張（依交易所撮合規則，市價委託優先於同價位的限價委託）。本列僅供顯示，無法點選下單。');
        expect(marketRowTitle('sell', 0)).toBe('市價賣出委託 0 張（依交易所撮合規則，市價委託優先於同價位的限價委託）。本列僅供顯示，無法點選下單。');
    });

    it('只有快照一檔：不寫張數', () => {
        expect(MARKET_ROW_NO_DATA).toBe('目前只有快照一檔，沒有市價委託資料。本列僅供顯示，無法點選下單。');
    });
});

describe('合計', () => {
    it('五檔 Σ：有市價量才註明含多少；單位跟著商品（期貨寫口）', () => {
        expect(depthTotalTitle('buy', 1913, 1539, '張')).toBe('買量合計 1,913 張（含市價買進委託 1,539 張）');
        expect(depthTotalTitle('sell', 530, 500, '張')).toBe('賣量合計 530 張（含市價賣出委託 500 張）');
        expect(depthTotalTitle('sell', 30, 0, '張')).toBe('賣量合計 30 張');
        expect(depthTotalTitle('buy', 1386, 0, '口')).toBe('買量合計 1,386 口');
    });

    it('閃電合計列：整股不寫單位、零股寫股', () => {
        expect(flashTotalTitle('buy', 1913, false, 1539)).toBe('五檔買量合計 1,913（含市價買進委託 1,539 張）');
        expect(flashTotalTitle('sell', 23, false, 20)).toBe('五檔賣量合計 23（含市價賣出委託 20 張）');
        expect(flashTotalTitle('buy', 12000, true, 0)).toBe('五檔買量合計 12,000 股');
        expect(marketIncludedNote('buy', 0)).toBe('');
    });
});

describe('鎖漲停／鎖跌停', () => {
    it('字樣：試撮是徽章接在前面（標示元件把兩段並排）', () => {
        expect(LOCK_LABEL).toEqual({ up: '鎖漲停', down: '鎖跌停' });
        expect(TRIAL_WORD).toBe('試撮');
    });

    it('提示的張數門檻和判定用同一個 MARKET_LOCK_MIN；試撮另起一行加註', () => {
        expect(MARKET_LOCK_MIN).toBe(2);
        expect(lockTitle({ side: 'up', trial: false })).toBe('依交易所揭示五檔，由系統自動判定：買一價等於漲停價、賣方五檔無掛單、市價買單達 2 張以上。本標示僅為行情狀態，不構成買賣建議。');
        expect(lockTitle({ side: 'down', trial: false })).toBe('依交易所揭示五檔，由系統自動判定：賣一價等於跌停價、買方五檔無掛單、市價賣單達 2 張以上。本標示僅為行情狀態，不構成買賣建議。');
        expect(lockTitle({ side: 'up', trial: true })).toBe(`${LOCK_TITLE.up}\n試撮為交易所依當下委託模擬撮合的揭示結果，不代表實際成交價量，開盤或收盤時可能變動。`);
        expect(lockTitle({ side: 'down', trial: true })).toBe(`${LOCK_TITLE.down}\n${TRIAL_LOCK_NOTE}`);
    });
});

it('所有字串都沒有破折號', () => {
    const all = [
        marketRowTitle('buy', 1), marketRowTitle('sell', 1), MARKET_ROW_NO_DATA, depthTotalTitle('buy', 2, 1, '張'), depthTotalTitle('sell', 2, 1, '口'),
        flashTotalTitle('buy', 2, false, 1), flashTotalTitle('sell', 2, true, 1),
        ...Object.values(LOCK_LABEL), TRIAL_WORD, ...Object.values(LOCK_TITLE), TRIAL_LOCK_NOTE,
    ];
    // 破折號 U+2014、連接號 U+2013、水平線 U+2015
    for (const s of all) expect(s).not.toMatch(/[—–―]/);
});
