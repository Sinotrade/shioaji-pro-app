// src/components/order-switch.tsx — 閃電下單面板裡切換「一般／閃電」
//
// 一次只掛一種下單：切換＝卸載另一邊。閃電因此一定鎖回、還沒確認的單作廢，快捷鍵只到
// 看得到的那一邊；觸價單、括號單與委託回報由主視窗的引擎處理，不靠面板掛著。
// 有動作正在處理（lib/order-panel-hold）或確認視窗開著時不能切換；換完的一小段時間內
// 面板內容不收點擊與按鍵，連點或按著的鍵不會落在新出現的下單鈕上。

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { getPendingOrderConfirm, subscribeOrderConfirm } from '../lib/order-confirm';
import { OrderPanelHoldContext, type OrderPanelHold } from '../lib/order-panel-hold';
import { Segmented } from '../ui';
import * as styles from './order-switch.css';

export type OrderView = 'ticket' | 'flash';

/** 切換後面板內容不收操作的時間：涵蓋雙擊的第二下 */
export const ORDER_SWITCH_SETTLE_MS = 500;

const confirmOpen = () => getPendingOrderConfirm() !== null;

export interface OrderSwitchState {
    view: OrderView;
    /** 處理中或確認視窗開著：不能切換 */
    locked: boolean;
    /** 剛換完：內容不收操作 */
    settling: boolean;
    change: (next: OrderView) => void;
    hold: OrderPanelHold;
}

/** 同一格切換下單方式、獨立視窗換商品共用。每次重建都要防連點，即使選回同一檔。 */
export function useOrderPanelGuard(view: OrderView | number) {
    const holds = useRef(0);
    const [held, setHeld] = useState(false);
    const hold = useCallback<OrderPanelHold>(() => {
        holds.current += 1;
        setHeld(true);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            holds.current -= 1;
            if (holds.current === 0) setHeld(false);
        };
    }, []);
    const confirming = useSyncExternalStore(subscribeOrderConfirm, confirmOpen, confirmOpen);
    // 換了的那一次 render 就算進行中，不等 effect；每換一次重新計時（快速換過去又換回來也算兩次）
    const [turn, setTurn] = useState({ view, count: 0 });
    if (turn.view !== view) setTurn({ view, count: turn.count + 1 });
    const [settled, setSettled] = useState(0);
    const settling = settled !== turn.count;
    useEffect(() => {
        if (!settling) return;
        const timer = setTimeout(() => setSettled(turn.count), ORDER_SWITCH_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [settling, turn.count]);
    // 送單可能在這次 render 之後才開始：以當下的登記為準
    const canSwitch = useCallback(() => holds.current === 0 && !confirmOpen(), []);
    return { locked: held || confirming, settling, hold, canSwitch };
}

export function useOrderSwitch(view: OrderView, onChange: (next: OrderView) => void): OrderSwitchState {
    const { locked, settling, hold, canSwitch } = useOrderPanelGuard(view);
    const change = (next: OrderView) => {
        if (next === view || !canSwitch()) return;
        onChange(next);
    };
    return { view, locked, settling, change, hold };
}

const OPTIONS: { value: OrderView; label: string }[] = [{ value: 'ticket', label: '一般' }, { value: 'flash', label: '閃電' }];

/** 標題列：切換鈕＋來源代碼 */
export function OrderSwitchBar({ state, code }: { state: OrderSwitchState; code?: string }) {
    return (
        <span className={styles.bar} title={state.locked ? '委託處理中或等待確認，完成後才能切換' : undefined}>
            <Segmented label='下單方式' size='sm' value={state.view} options={OPTIONS} disabled={state.locked} onChange={state.change} />
            {code && <span className={styles.code}>{code}</span>}
        </span>
    );
}

export function OrderSwitchBody({ state, children }: { state: OrderSwitchState; children: ReactNode }) {
    const { hold } = state;
    return (
        <OrderPanelHoldContext.Provider value={hold}>
            <div className={styles.body} data-testid='order-switch-body' inert={state.settling}>{children}</div>
        </OrderPanelHoldContext.Provider>
    );
}
