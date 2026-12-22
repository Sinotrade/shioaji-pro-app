// src/components/order-confirm-dialog.tsx — 可視化委託確認 host
//
// App 掛載一次；lib/order-confirm 服務有待確認委託時渲染 modal。
// 第一級只有交易員要看的東西：方向、商品、價格、數量、環境 —
// 不是 raw payload（docs/design/order-confirm-split.md）。

import { useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../hooks/use-dialog-focus';
import { useEscClose } from '../hooks/use-esc-close';
import {
    getPendingOrderConfirm,
    privacyAccountLabel,
    resolveOrderConfirm,
    subscribeOrderConfirm,
    type OrderConfirmRequest,
} from '../lib/order-confirm';
import { partsList, planSummary } from '../lib/order-split';
import { usePrivacyMode } from '../lib/privacy';
import { usePendingPrices } from '../lib/trigger-engine';
import { fmtNum, fmtPrice } from '../lib/utils/format';
import * as styles from './order-confirm-dialog.css';

function ConfirmModal({ request }: { request: OrderConfirmRequest }) {
    // Esc＝取消，走 modal stack（不誤武裝 Esc-Esc 全刪單）
    useEscClose(() => resolveOrderConfirm(false));
    const dialogRef = useRef<HTMLDivElement>(null);
    useDialogFocus(dialogRef, true);
    const pendingPrices = usePendingPrices();
    const priv = usePrivacyMode();
    const livePrice = request.livePriceCode ? pendingPrices[request.livePriceCode] : undefined;
    const dir = request.action === 'Buy' ? ('up' as const) : ('down' as const);
    // 信用條件寫進動作：融資買進／融券賣出／現沖賣出，不會看起來像現股
    const actionText = `${request.credit ?? ''}${request.action === 'Buy' ? '買進' : '賣出'}`;
    return createPortal(
        <div
            className={styles.overlay}
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) resolveOrderConfirm(false);
            }}
        >
            <div
                ref={dialogRef}
                className={styles.dialog}
                role="dialog"
                tabIndex={-1}
                aria-modal="true"
                aria-labelledby="order-confirm-title"
            >
                <div className={styles.header}>
                    <span id="order-confirm-title">委託確認</span>
                    {request.simulation !== null && (
                        <span
                            className={
                                styles.envBadge[
                                    request.simulation ? 'sim' : 'prod'
                                ]
                            }
                        >
                            {request.simulation ? '模擬環境' : '正式環境'}
                        </span>
                    )}
                    {request.serverChanged && <span className={styles.note}>伺服器或模式已變更，這筆不會送出，請取消後重新下單</span>}
                    {request.awaitingMode && <span className={styles.note}>{request.modeUnavailable ? '無法確認伺服器模式（模擬／正式），請取消後重試' : '確認伺服器模式中…'}</span>}
                </div>
                <div className={styles.body}>
                    <div className={styles.actionLine[dir]}>
                        {request.reverse ? `反手 ${actionText}` : actionText}
                        <span className={styles.contractName}>
                            {request.name || request.code}
                        </span>
                        {request.name && (
                            <span className={styles.note}>{request.code}</span>
                        )}
                    </div>
                    <div className={styles.detailRow}>
                        <span>價格</span>
                        <span className={styles.detailValue}>
                            {request.priceLabel ??
                                (request.price === null
                                    ? '市價'
                                    : fmtPrice(request.price))}
                        </span>
                    </div>
                    {request.livePriceCode && (
                        <div className={styles.detailRow} aria-live="polite">
                            <span>最新成交價</span>
                            <span className={styles.detailValue}>{livePrice === undefined ? '行情中斷' : fmtPrice(livePrice)}</span>
                        </div>
                    )}
                    {request.accountLabel && (
                        <div className={styles.detailRow}>
                            <span>帳戶</span>
                            <span className={styles.detailValue}>
                                {privacyAccountLabel(request.accountLabel, priv)}
                            </span>
                        </div>
                    )}
                    <div className={styles.detailRow}>
                        <span>數量</span>
                        <span className={styles.detailValue}>
                            {fmtNum(request.quantity)} {request.unit}
                        </span>
                    </div>
                    {request.reverse && (
                        <div className={styles.detailRow}>
                            <span>部位</span>
                            <span className={styles.detailValue}>{request.reverse.result}</span>
                        </div>
                    )}
                    {request.plan && (
                        <div className={styles.plan} data-testid='order-confirm-plan'>
                            {request.plan.steps.map((s, i) => (
                                <div key={i} className={styles.detailRow}>
                                    <span>{request.plan!.steps.length > 1 ? `${i + 1}. ` : ''}{privacyAccountLabel(s.label, priv)}</span>
                                    <span className={styles.planParts}>{partsList(s.parts)}</span>
                                </div>
                            ))}
                            <span className={styles.planNote}>{planSummary(request.plan)}</span>
                        </div>
                    )}
                    {request.note && (
                        <span className={styles.note}>{request.note}</span>
                    )}
                </div>
                <div className={styles.footer}>
                    <button
                        className={styles.cancelBtn}
                        autoFocus
                        onClick={() => resolveOrderConfirm(false)}
                    >
                        取消
                    </button>
                    <button
                        className={styles.confirmBtn[dir]}
                        disabled={(!!request.livePriceCode && livePrice === undefined) || !!request.awaitingMode || request.simulation === null || !!request.serverChanged}
                        title={request.awaitingMode ? '正在確認伺服器模式（模擬／正式），請稍候' : undefined}
                        onClick={() => resolveOrderConfirm(true)}
                    >
                        {request.reverse ? '確認反手' : `確認${actionText}`}
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    );
}

export function OrderConfirmHost() {
    const request = useSyncExternalStore(
        subscribeOrderConfirm,
        getPendingOrderConfirm,
    );
    if (!request) return null;
    return <ConfirmModal request={request} />;
}
