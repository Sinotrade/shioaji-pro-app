// src/components/event-toasts.tsx — order/deal/notice toasts.
// Prominent, kind-coded cards (成交/委託/錯誤/訊息) with clean formatted
// content instead of raw event dumps; size follows the 通知大小 setting.
// notify() 給了 ttlMs 的通知照它的時間收（0＝不會自己消失），右上角有關閉鈕；
// 超過 5 則時先收會自己消失的，不會自己消失的留到使用者按關閉。

import {
    CircleAlert,
    CircleCheck,
    Info,
    Receipt,
    TriangleAlert,
    X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { describeOrderReport } from '../lib/order-report';
import { playAlert, playDeal, playError, playOrder } from '../lib/sounds';
import { onOrderEvent } from '../lib/stream';
import { useRevealText } from '../lib/privacy-text';
import { useToastScale } from '../lib/toast-prefs';
import { onNotice } from '../lib/trade';
import { reportedOrderRemaining } from '../lib/trading-state';
import { Tooltip } from '../ui';
import * as styles from './event-toasts.css';
import { icon, iconButton } from './controls.css';

type ToastKind = 'deal' | 'ok' | 'err' | 'warn' | 'info';

interface ToastItem {
    id: number;
    kind: ToastKind;
    title: string;
    lines: { text: string; dir?: 'up' | 'down' }[];
    /** 有關閉鈕（notify 給了 ttlMs） */
    closable: boolean;
    /** 不會自己消失（ttlMs 0）：超過 5 則時最後才收 */
    sticky: boolean;
}

const MAX_TOASTS = 5;

/** 超過 5 則：先收最舊的、會自己消失的；全部都不會自己消失時才收最舊的 */
function trimToasts(list: ToastItem[]): ToastItem[] {
    const out = [...list];
    while (out.length > MAX_TOASTS) {
        const i = out.findIndex((t) => !t.sticky);
        out.splice(i >= 0 ? i : 0, 1);
    }
    return out;
}

const KIND_ICON: Record<ToastKind, React.ReactNode> = {
    deal: <Receipt size={15} />,
    ok: <CircleCheck size={16} />,
    err: <CircleAlert size={15} />,
    warn: <TriangleAlert className={icon.md} />,
    info: <Info size={15} />,
};

export function EventToasts({ onEvent }: { onEvent?: () => void }) {
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const nextId = useRef(1);
    const onEventRef = useRef(onEvent);
    onEventRef.current = onEvent;
    const scale = useToastScale();
    // toast 顯示期間才打開隱私／遮金額也要立即遮（#268）
    const reveal = useRevealText();

    useEffect(() => {
        const push = (
            kind: ToastKind,
            title: string,
            lines: ToastItem['lines'],
            ttlMs?: number,
        ) => {
            const id = nextId.current++;
            const ms = ttlMs ?? (kind === 'err' || kind === 'warn' ? 9000 : 6000);
            setToasts((prev) => trimToasts([...prev, { id, kind, title, lines, closable: ttlMs !== undefined, sticky: ms <= 0 }]));
            if (ms > 0) setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), ms);
        };
        const offOrder = onOrderEvent((ev) => {
            const d = describeOrderReport(ev, reportedOrderRemaining(ev));
            push(d.kind, d.title, d.lines);
            if (d.kind === 'deal') playDeal();
            else if (d.kind === 'err') playError();
            else playOrder();
            onEventRef.current?.();
        });
        const offNotice = onNotice((n) => {
            const kind: ToastKind =
                n.kind === 'err' ? 'err' : n.kind === 'warn' ? 'warn' : n.kind === 'ok' ? 'ok' : 'info';
            push(kind, n.title, n.body ? [{ text: n.body }] : [], n.ttlMs);
            if (n.kind === 'err') playError();
            else if (n.kind === 'warn' || n.title.includes('警示')) playAlert();
            else if (n.kind === 'ok') playOrder();
            if (n.kind === 'ok') onEventRef.current?.();
        });
        return () => {
            offOrder();
            offNotice();
        };
    }, []);

    return (
        <div
            className={styles.stack}
            style={{
                fontSize: `${scale}rem`,
                width: `${21 * scale}rem`,
            }}
        >
            {toasts.map((t) => (
                <div key={t.id} className={styles.toast[t.kind]}>
                    <span className={styles.icon[t.kind]}>
                        {KIND_ICON[t.kind]}
                    </span>
                    <div className={styles.content}>
                        <div className={styles.title}>{reveal(t.title)}</div>
                        {t.lines.map((l, i) => (
                            <div
                                key={i}
                                className={
                                    l.dir
                                        ? styles.line[l.dir]
                                        : styles.line.plain
                                }
                            >
                                {reveal(l.text)}
                            </div>
                        ))}
                    </div>
                    {t.closable && (
                        <Tooltip label='關閉通知'>
                            <button
                                type='button'
                                className={`${iconButton({ size: 'sm' })} ${styles.close}`}
                                aria-label='關閉通知'
                                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                            >
                                <X className={icon.sm} aria-hidden />
                            </button>
                        </Tooltip>
                    )}
                </div>
            ))}
        </div>
    );
}
