// src/components/ticket-submit-bar.tsx — 下單面板（台股、期貨、美股）最下面的一列：送出鈕和結果訊息。
// 面板放不下時欄位自己捲動，這一列留在底部；放得下時就接在最後一欄下面。

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import * as styles from './order-ticket.css';

export function TicketSubmitBar({ message, children }: { message: ReactNode; children: ReactNode }) {
    const bar = useRef<HTMLDivElement>(null);
    const result = useRef<HTMLDivElement>(null);
    // 按第一下會清掉上一則訊息：留著它的高度到下一則出現，按鈕和欄位不會在游標下移動
    const [heldPx, setHeldPx] = useState<number>();
    if (message && heldPx !== undefined) setHeldPx(undefined);

    // 用鍵盤移到被這一列擋住的欄位時要捲到它上面：把這一列的高度交給樣式
    useLayoutEffect(() => {
        const el = bar.current;
        const scroller = el?.parentElement;
        if (!el || !scroller || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => { scroller.style.setProperty('--submit-bar-height', `${el.offsetHeight}px`); });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // 高度在 onClick 記：和按鈕清掉訊息是同一次更新。改用 onClickCapture 會在訊息還在時先更新，記到的高度隨即被清掉
    return (
        <div ref={bar} className={styles.submitBar} onClick={() => setHeldPx(result.current?.offsetHeight)}>
            {children}
            <div ref={result} className={styles.submitResult} style={message ? undefined : { minHeight: heldPx }}>{message}</div>
        </div>
    );
}
