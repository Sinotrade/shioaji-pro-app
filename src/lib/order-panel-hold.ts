// src/lib/order-panel-hold.ts — 下單面板「正在處理，先不要切換」的登記
//
// 同一格切換一般／閃電時，被換掉的那一邊會卸載，它還沒完成的動作會被各自的送出前
// 檢查擋下。大多數動作停在中間沒有關係，但平倉、全刪會先取消停損停利再送單／刪單，
// 分倉是逐戶送出 — 停在中間會留下沒有保護的部位或只送一半。所以處理期間不能切換。
// 一般／閃電切換與閃電彈出視窗的換商品共用。沒有提供者的單獨面板登記不做事。

import { createContext, useContext, useLayoutEffect } from 'react';

/** 登記一個進行中的動作；回傳的函式解除（重複呼叫只算一次） */
export type OrderPanelHold = () => () => void;

const noHold: OrderPanelHold = () => () => {};

export const OrderPanelHoldContext = createContext<OrderPanelHold>(noHold);

export function useOrderPanelHold(): OrderPanelHold {
    return useContext(OrderPanelHoldContext);
}

/** 用元件自己的 busy 狀態登記 */
export function useOrderPanelBusy(busy: boolean) {
    const hold = useOrderPanelHold();
    useLayoutEffect(() => (busy ? hold() : undefined), [busy, hold]);
}
