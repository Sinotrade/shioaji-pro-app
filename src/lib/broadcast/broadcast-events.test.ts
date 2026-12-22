import { describe, expect, it } from 'vitest';
import type { DealReport, OrderEventReport, OrderReport } from '../order-report';
import {
    describeNoticeVoice,
    describeOrderVoice,
    isMarketNewOrder,
    stripSpeechSymbols,
} from './broadcast-events';

function deal(over: Partial<DealReport> = {}): DealReport {
    return {
        kind: 'deal',
        market: 'stock',
        code: '2330',
        action: 'Buy',
        price: 1900,
        quantity: 1000,
        seqno: '1',
        ordno: 'A1',
        tradeId: 'T1',
        orderLot: 'Common',
        eventId: 'e1',
        raw: {},
        ...over,
    };
}

function order(over: Partial<OrderReport> = {}): OrderReport {
    return {
        kind: 'order',
        market: 'stock',
        opType: 'New',
        opCode: '00',
        opMsg: '',
        failed: false,
        code: '2330',
        name: '台積電',
        action: 'Buy',
        price: 1900,
        quantity: 1000,
        orderType: 'ROD',
        priceType: 'LMT',
        ocType: 'Auto',
        orderCond: 'Cash',
        orderLot: 'Common',
        id: 'o1',
        seqno: '1',
        ordno: 'A1',
        orderQuantity: 1000,
        cancelQuantity: 0,
        modifiedPrice: 0,
        eventId: 'e1',
        raw: {},
        ...over,
    };
}

describe('商品文字（codeText）', () => {
    // 股票回報的 name 是空的（sidecar 沒帶 contract.name），播報要念合約名稱
    // 只能靠 hub 解析後傳進來。實測 2026-12-07 10:15：cache=長榮。
    it('委託句用傳入的名稱', () => {
        expect(describeOrderVoice(order(), { codeText: '長榮' })).toBe(
            '委託 買進 長榮 1000 張 1900',
        );
    });

    it('成交句也用傳入的名稱', () => {
        expect(describeOrderVoice(deal({ price: 262.5 }), { codeText: '長榮' })).toBe(
            '買進 長榮 1000 張 262.5',
        );
    });

    it('委託失敗句用傳入的名稱', () => {
        expect(
            describeOrderVoice(order({ failed: true }), { codeText: '長榮' }),
        ).toBe('委託失敗 長榮 買進，請檢查');
    });

    it('沒有 codeText 時維持代號（期貨與 fallback 路徑）', () => {
        expect(describeOrderVoice(order())).toBe('委託 買進 2330 1000 張 1900');
        expect(describeOrderVoice(order(), { codeText: '  ' })).toBe(
            '委託 買進 2330 1000 張 1900',
        );
    });
});

describe('成交語音', () => {
    it('說出方向、代碼、數量與價格（不念「成交價」三個字）', () => {
        expect(describeOrderVoice(deal())).toBe('買進 2330 1000 張 1900');
    });

    it('賣出用「賣出」而不是買進', () => {
        expect(describeOrderVoice(deal({ action: 'Sell' }))).toBe(
            '賣出 2330 1000 張 1900',
        );
    });

    it('期貨的單位是口', () => {
            expect(
                describeOrderVoice(deal({ market: 'futures', code: 'TXFR1' })),
            ).toBe('買進 TXFR1 1000 口 1900');
        });

        it('美股的單位是股', () => {
            // OrderMarket 在上游 rebase 後多了 'us'；美股沒有「張」，一律念股
            expect(
                describeOrderVoice(deal({ market: 'us', code: 'AAPL' })),
            ).toBe('買進 AAPL 1000 股 1900');
        });

    it('盤後零股的單位是股', () => {
        expect(
            describeOrderVoice(deal({ orderLot: 'Odd', quantity: 55 })),
        ).toBe('買進 2330 55 股 1900');
    });

    it('沒有代號就不播報', () => {
        expect(describeOrderVoice(deal({ code: '' }))).toBeNull();
    });

    it('小數價格不帶千分位', () => {
        expect(describeOrderVoice(deal({ price: 1900.5 }))).toBe(
            '買進 2330 1000 張 1900.5',
        );
    });
});

describe('委託語音', () => {
    it('新委託說出方向與內容', () => {
        expect(describeOrderVoice(order())).toBe('委託 買進 2330 1000 張 1900');
    });

    it('市價單（price 0）念「市價」而不是 0', () => {
        expect(describeOrderVoice(order({ price: 0, priceType: 'MKT' }))).toBe(
            '委託 買進 2330 1000 張 市價',
        );
    });

    it('限價單仍然念出價格', () => {
        expect(describeOrderVoice(order({ price: 40530 }))).toBe('委託 買進 2330 1000 張 40530');
    });

    it('撤單', () => {
        expect(
            describeOrderVoice(order({ opType: 'Cancel', cancelQuantity: 1000 })),
        ).toBe('取消買進 2330 1000 張');
    });

    it('改價說出新價格', () => {
        expect(
            describeOrderVoice(
                order({ opType: 'UpdatePrice', modifiedPrice: 1950 }),
            ),
        ).toBe('改價買進 2330 1000 張 1950');
    });

    // 實測 2026-12-10（shioaji 1.8.0，回報 24E3B0）：5 口 → 改量 3 口 → 再改價。
    // 改價回報的 order.quantity 仍是原始委託量 5，status.order_quantity 才是當下有效量 3
    // （同筆最終狀態：order.quantity=5、cancel_quantity=2、deal_quantity=0）。
    // 用 quantity 會念成「改價 5 口」—— 使用者聽到的是已經不存在的數量。
    it('改價用「當下有效口數」，不是原始委託量（改量後再改價）', () => {
        expect(
            describeOrderVoice(
                order({
                    market: 'futures',
                    code: 'TXFL6',
                    quantity: 5,
                    orderQuantity: 3,
                    cancelQuantity: 2,
                    opType: 'UpdatePrice',
                    modifiedPrice: 38899,
                }),
            ),
        ).toBe('改價買進 TXFL6 3 口 38899');
    });

    it('改量說出「改完剩多少」，與改價句一致', () => {
        // 實測：5 口 → 改量 3 口，
        // 回報帶 quantity=5、order_quantity=3、cancel_quantity=2。
        // 念有效口數（3）而不是差額（2），同一筆單才不會出現 5 / 2 / 3 / 3 四種數字。
        expect(
            describeOrderVoice(
                order({
                    market: 'futures',
                    code: 'MXFL6',
                    opType: 'UpdateQty',
                    quantity: 5,
                    orderQuantity: 3,
                    cancelQuantity: 2,
                }),
            ),
        ).toBe('改量買進 MXFL6 3 口');
    });

    it('正式期貨的回報不含剩餘口數：改量念減掉的口數，改價不念口數', () => {
        // 正式一般連線 12 口減 4 口：UpdateQty 三個數量都是 4，之後 UpdatePrice 都是原委託 12
        const tx = { market: 'futures', code: 'TXFL6' } as const;
        expect(describeOrderVoice(order({ ...tx, opType: 'UpdateQty', quantity: 4, orderQuantity: 4, cancelQuantity: 4 }))).toBe('減量買進 TXFL6 4 口');
        expect(describeOrderVoice(order({ ...tx, opType: 'UpdatePrice', quantity: 12, orderQuantity: 12, modifiedPrice: 38899 }))).toBe('改價買進 TXFL6 38899');
    });

    it('改量：事件沒帶 order_quantity 時，不自己算（退回既有中性句）', () => {
        // 回報的 cancel_quantity 是「這一次減了多少」，不是累計取消量
        // （order-projection.ts:55-62 記的 Native 1.7.5／1.7.6 行為，成交後的語意未 wire 驗證），
        // 拿去算 quantity − cancelQuantity 會在第二次減量算錯；成交後的剩餘量需要
        // deal_quantity，OrderEventReport 沒有這個欄位。所以不確定就不念數字。
        expect(
            describeOrderVoice(
                order({ opType: 'UpdateQty', quantity: 1000, orderQuantity: 0, cancelQuantity: 400 }),
            ),
        ).toBe('數量已更新 買進 2330');
    });

    it('改價：事件沒帶 order_quantity 時，不念口數（只念價格）', () => {
        // 退回 quantity 會念出「改價 5 口」＝這個修正要消掉的錯誤數字（見上一個測試的說明）
        expect(
            describeOrderVoice(
                order({
                    market: 'futures',
                    code: 'TXFL6',
                    opType: 'UpdatePrice',
                    quantity: 5,
                    orderQuantity: 0,
                    modifiedPrice: 38899,
                }),
            ),
        ).toBe('改價買進 TXFL6 38899');
    });

    it('失敗或被拒絕時只說失敗並提醒檢查', () => {
        expect(describeOrderVoice(order({ failed: true }))).toBe(
            '委託失敗 2330 買進，請檢查',
        );
        expect(describeOrderVoice(order({ opType: 'Reject' }))).toBe(
            '委託失敗 2330 買進，請檢查',
        );
    });
});

describe('平倉（ocType=Cover）', () => {
    it('期貨委託就念得出平倉（ocType 在委託回報裡）', () => {
        expect(
            describeOrderVoice(
                order({
                    market: 'futures',
                    code: 'MXFL6',
                    action: 'Buy',
                    price: 0,
                    quantity: 1,
                    ocType: 'Cover',
                }),
            ),
        ).toBe('平倉委託 買進 MXFL6 1 口 市價');
    });

    it('成交回報靠呼叫端用 ordno 回查的 ocType（回報本身沒這個欄位）', () => {
        expect(
            describeOrderVoice(
                deal({
                    market: 'futures',
                    code: 'MXFL6',
                    action: 'Buy',
                    price: 40900,
                    quantity: 1,
                }),
                { ocType: 'Cover' },
            ),
        ).toBe('平倉買進 MXFL6 1 口 40900');
    });

    it('平倉賣出也一樣（不是只有買進）', () => {
        expect(
            describeOrderVoice(
                deal({
                    market: 'futures',
                    code: 'MXFL6',
                    action: 'Sell',
                    price: 40849,
                    quantity: 2,
                }),
                { ocType: 'Cover' },
            ),
        ).toBe('平倉賣出 MXFL6 2 口 40849');
    });

    it('新倉（Auto／未標記）不會多出平倉二字', () => {
        expect(
            describeOrderVoice(
                deal({
                    market: 'futures',
                    code: 'MXFL6',
                    action: 'Buy',
                    price: 40900,
                    quantity: 1,
                }),
            ),
        ).toBe('買進 MXFL6 1 口 40900');
    });
});

describe('下單端語意標記（反手／股票平倉）', () => {
    it('反手：委託句語序是「反手委託 買進」', () => {
        expect(
            describeOrderVoice(
                order({
                    market: 'futures',
                    code: 'MXFL6',
                    action: 'Buy',
                    price: 0,
                    quantity: 2,
                    ocType: 'Auto',
                }),
                { label: '反手' },
            ),
        ).toBe('反手委託 買進 MXFL6 2 口 市價');
    });

    it('反手：成交句沿用同一個標記', () => {
        expect(
            describeOrderVoice(
                deal({
                    market: 'futures',
                    code: 'MXFL6',
                    action: 'Buy',
                    price: 40849,
                    quantity: 2,
                }),
                { label: '反手' },
            ),
        ).toBe('反手買進 MXFL6 2 口 40849');
    });

    it('股票平倉：沒有 oc_type，靠標記才念得出平倉', () => {
        expect(
            describeOrderVoice(
                deal({
                    market: 'stock',
                    code: '2330',
                    action: 'Sell',
                    price: 1900,
                    quantity: 1000,
                    orderLot: 'Common',
                }),
                { label: '平倉' },
            ),
        ).toBe('平倉賣出 2330 1000 張 1900');
    });

    it('標記優先於 ocType（不會拼成「平倉反手」）', () => {
        expect(
            describeOrderVoice(
                deal({
                    market: 'futures',
                    code: 'MXFL6',
                    action: 'Buy',
                    price: 40849,
                    quantity: 2,
                }),
                { ocType: 'Cover', label: '反手' },
            ),
        ).toBe('反手買進 MXFL6 2 口 40849');
    });
});

describe('通知語音', () => {
    it('有標題就會播報', () => {
        expect(
            describeNoticeVoice({ kind: 'info', title: '條件單觸發', body: '' }),
        ).toBe('條件單觸發');
    });

    it('短內容會一起念', () => {
        expect(
            describeNoticeVoice({
                kind: 'ok',
                title: '觸價下單成交',
                body: '2330 買進 1000 股',
            }),
        ).toBe('觸價下單成交，2330 買進 1000 股');
    });

    it('太長的內容只念標題（念起來會太吵）', () => {
        const long = 'x'.repeat(41);
        expect(
            describeNoticeVoice({ kind: 'info', title: '收盤前平倉', body: long }),
        ).toBe('收盤前平倉');
    });

    it('錯誤通知只念標題（原因不念，留給畫面與 trace）', () => {
        // 回歸測試：實測 2026-12-05 00:38:38 這則通知的 body 剛好 40 字，
        // 命中舊的 40 字上限 → 整句念了 7.1 秒，期間的行情／成交都發不出聲。
        expect(
            describeNoticeVoice({
                kind: 'err',
                title: '平倉未送出',
                body: '背景執行的狀態尚未取得。為避免重複出場，這筆沒有送出；請到條件單面板處理後再平倉',
            }),
        ).toBe('平倉未送出');
        // 短的錯誤說明也不念：錯誤類一律只出標題
        expect(
            describeNoticeVoice({ kind: 'err', title: '平倉未送出', body: '結果未知' }),
        ).toBe('平倉未送出');
    });

    it('沒有標題就不播報', () => {
        expect(describeNoticeVoice({ kind: 'info', title: '  ', body: 'x' })).toBeNull();
    });
});

describe('語音文字去除 emoji 與裝飾符號', () => {
    it('去掉通知文案前面的 ⚡ 與 ⏹，中文與數字不動', () => {
        // 2026-12-05 起連「@」也去掉：TTS 念不出「at」，只會多一個停頓
        expect(stripSpeechSymbols('⚡ 賣出已送出，MXFR1 1 @ 40,499')).toBe(
            '賣出已送出，MXFR1 1 40,499',
        );
        expect(stripSpeechSymbols('⏹ 平倉單已送出，MXFL6 市價買 1 口')).toBe(
            '平倉單已送出，MXFL6 市價買 1 口',
        );
    });

    it('沒有符號、沒有單號時原樣回傳，不破壞括號與標點', () => {
        // 只去掉「帶單號」的括號；一般括號（畫面用的補充說明）要留著
        const t = '買進 MXFL6 1 口 成交價 40530（成交）';
        expect(stripSpeechSymbols(t)).toBe(t);
    });

    it('去掉「（送出中 #單號）」與 @ —— 念單號沒有任何意義', () => {
        // 實測 2026-12-05 01:25:10 這句念了 4.2 秒，其中一半是單號
        expect(stripSpeechSymbols('⏹ 賣出已送出，MXFR1 1 @ 市價（送出中 #0C805B）')).toBe(
            '賣出已送出，MXFR1 1 市價',
        );
    });

    it('去掉符號後不留多餘空白', () => {
        expect(stripSpeechSymbols('⚡   平倉未送出')).toBe('平倉未送出');
    });
});

describe('isMarketNewOrder（市價新委託不念委託句）', () => {
    // 實測依據：市價單送出後成交回報只晚 17ms／313ms，
    // 委託句不是 18ms 就被換掉，就是念到 316ms 被砍成半句 → 只念成交那一句。
    it('priceType 是 MKT／MKP → 算市價新委託', () => {
        expect(isMarketNewOrder(order({ priceType: 'MKT', price: 0 }))).toBe(true);
        expect(isMarketNewOrder(order({ priceType: 'MKP', price: 0 }))).toBe(true);
    });

    it('舊 server 只給 price=0 → 仍算市價（與 describeOrderVoice 的判定一致）', () => {
        expect(isMarketNewOrder(order({ priceType: 'LMT', price: 0 }))).toBe(true);
    });

    it('限價（price > 0）不算', () => {
        expect(isMarketNewOrder(order({ priceType: 'LMT', price: 38888 }))).toBe(false);
    });

    it('失敗／拒絕不算（那是結果，必須念）', () => {
        expect(isMarketNewOrder(order({ priceType: 'MKT', price: 0, failed: true }))).toBe(false);
        expect(isMarketNewOrder(order({ priceType: 'MKT', price: 0, opType: 'Reject' }))).toBe(false);
    });

    it('改價／改量／取消不算，成交回報也不算（只問新委託）', () => {
        expect(isMarketNewOrder(order({ priceType: 'MKT', price: 0, opType: 'UpdatePrice' }))).toBe(false);
        expect(isMarketNewOrder(order({ priceType: 'MKT', price: 0, opType: 'UpdateQty' }))).toBe(false);
        expect(isMarketNewOrder(order({ priceType: 'MKT', price: 0, opType: 'Cancel' }))).toBe(false);
        expect(isMarketNewOrder(deal({ price: 0 }))).toBe(false);
    });
});
