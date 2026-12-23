import { canReleaseOrder, releaseUnconfirmedOrder } from '../lib/trading-state';
import { orderRowStatusLabel, remainingWorkingOrderQuantity } from '../lib/working-order-quantity';
import { canUpdateOrderPrice, isOddLot, lotLabel } from '../lib/odd-lot';
import { SharedOrderLock } from './shared-order-lock';
import { isSharedOrder, isUnidentified, orderRowId, SHARED_ORDERS_PARTIAL } from '../lib/shared-order';
import { CANCEL_ALL_WAITING_NOTICE, CANCEL_WAITING_NOTICE, cancelEligible, cancelErrorNotice, cancellationSummary } from '../lib/trade-mutations';
import { noteOrderTraceEntry } from '../lib/order-trace';
import { isNoTradePermissionError, noTradePermissionNotice } from '../lib/trade-permission';
import { classifyOrderError, reconcileAfterUnknownOutcome, reportOrderError, UPDATE_UNKNOWN_GUIDANCE } from '../lib/order-outcome';
// src/components/bottom-dock-orders.tsx — 委託 tab：成交進度圈、狀態篩選、
// 分帳戶區段、批次刪單（arm-lock 防誤觸）；inline 改價/減量沿用

import { ChevronDown, ChevronRight, Download } from 'lucide-react';
import { buildDealsCsv, contractsMissingName, dealsFileName, lookupContractNames, saveDealsCsv, sortDeals, twDealRows, twDealsIncomplete, usDealRows, usDealsIncomplete } from '../lib/deals-export';
import { ensureContract } from '../lib/contracts-cache';
import { useEffect, useMemo, useState } from 'react';
import {
    cancelOrder,
    cancelOrders,
    updateOrderPrice,
    updateOrderQty,
} from '../lib/shioaji';
import { changeResult, changeUnconfirmedNotice } from '../lib/change-confirm';
import { maskAccountId, usePrivacyMode } from '../lib/privacy';
import { notify } from '../lib/trade';
import type { Trade } from '../lib/types/order';
import { fmtInt, fmtPrice } from '../lib/utils/format';
import { vars } from '../theme.css';
import { Orb } from './orb';
import { AsyncStatus } from './async-status';
import * as panel from './panel.css';
import * as styles from './bottom-dock.css';
import * as controls from './controls.css';
import {
    accountRefLabel,
    ACTIVE_STATUSES,
    ArmLockButton,
    ConfirmButton,
    refKey,
    sizeClassOf,
    statusKind,
    tradeAccountRef,
    tradeMarket,
    useDockPref,
    useMeasuredWidth,
    type AccountFallback,
    type MarketFilter,
    type ViewMode,
    usInScope,
    usScopeVisible,
} from './bottom-dock-shared';
import { endedInPart, orderStatusLabel, tradeStatusLabel, unbookedKind } from '../lib/order-status-label';
import { usLinkKey } from '../lib/contract-key';
import type { AccountedUsTrade } from '../lib/types/us';
import { fmtDec, fmtUsAvgPrice } from '../lib/us/decimal';
import { usRemaining } from '../lib/us/us-trading-state';
import {
    usAccountGroupKey,
    UsOrderActions,
    usOrderPriceText,
    usOrderRowKey,
    usStatusBucket,
    UsTag,
} from './bottom-dock-us';

type StatusFilter = 'active' | 'filled' | 'dead' | 'all';
const STATUS_FILTERS = ['active', 'filled', 'dead', 'all'] as const;

function statusBucket(t: Trade): Exclude<StatusFilter, 'all'> {
    const st = t.status.status;
    if (remainingWorkingOrderQuantity(t) > 0) return 'active';
    if (st === 'Filled') return 'filled';
    return 'dead';
}

/** 台股委託列的 React key。SDK 1.8.1（!527）起，還沒拿到委託序號就被拒的單
 *  （如 74009 非委託時間）每筆各自一列、序號都是空字串：用列表位置區分，
 *  不讓多筆空序號共用同一個 key。 */
export function twOrderRowKey(t: Trade, index: number): string {
    return isUnidentified(t) ? `idless:${index}:${t.contract.code}` : orderRowId(t);
}

/** 委託表的一列：台股 Trade 或美股（H 帳戶）Trade；美股數量價格是 decimal 字串 */
export type OrderRow =
    | { kind: 'tw'; key: string; ts?: number; t: Trade }
    | { kind: 'us'; key: string; ts?: number; t: AccountedUsTrade };

/** 美股委託資料（dock 決定要不要顯示；null = 不顯示美股） */
export interface UsOrdersInput {
    trades: AccountedUsTrade[];
    hint?: string | null;
    error?: string | null;
}

const rowBucket = (r: OrderRow) => r.kind === 'us' ? usStatusBucket(r.t) : statusBucket(r.t);

// order_ts 秒或毫秒都可能出現，統一成秒
function normTs(v: number | undefined): number | undefined {
    if (v === undefined || !Number.isFinite(v) || v <= 0) return undefined;
    return v > 1e12 ? v / 1000 : v;
}

/** 兩串各自「新到舊」的列依委託時間合併；台股沒有時間就維持原順序在前 */
export function mergeNewestFirst(tw: OrderRow[], us: OrderRow[]): OrderRow[] {
    const out: OrderRow[] = [];
    let i = 0;
    let j = 0;
    while (i < tw.length && j < us.length) {
        const ta = tw[i]!.ts;
        const tb = us[j]!.ts;
        if (ta !== undefined && tb !== undefined && tb > ta) out.push(us[j++]!);
        else out.push(tw[i++]!);
    }
    return out.concat(tw.slice(i), us.slice(j));
}

// 成交均價：OrderStatusInfo 無 avg_price 欄位，由 deals 加權平均回推；
// 沒有成交明細時回 null（呼叫端退回單行委託價）
function avgFillPrice(t: Trade): number | null {
    const deals = t.status.deals ?? [];
    const qty = deals.reduce((s, d) => s + d.quantity, 0);
    if (qty <= 0) return null;
    return deals.reduce((s, d) => s + d.price * d.quantity, 0) / qty;
}

// 成交進度圈：PartFilled 部分填色、Filled 全填、其餘空圈
function FillRing({ t }: { t: Trade }) {
    const st = t.status.status;
    const total = Math.max(0, t.order.quantity - t.status.cancel_quantity);
    const pct = total > 0 ? Math.min(1, t.status.deal_quantity / total) : 0;
    const r = 5;
    const c = 2 * Math.PI * r;
    const color =
        st === 'Filled'
            ? vars.color.foreground // 成功不是顏色，同 statusChip.ok
            : vars.color.warning;
    return (
        <svg width={14} height={14} viewBox='0 0 14 14' aria-hidden>
            <circle
                cx={7}
                cy={7}
                r={r}
                fill='none'
                strokeWidth={2.2}
                style={{ stroke: vars.color.muted }}
            />
            {pct > 0 && (
                <circle
                    cx={7}
                    cy={7}
                    r={r}
                    fill='none'
                    strokeWidth={2.2}
                    strokeLinecap='round'
                    strokeDasharray={`${c * pct} ${c}`}
                    transform='rotate(-90 7 7)'
                    style={{ stroke: color }}
                />
            )}
        </svg>
    );
}

export function OrderQuantity({ trade }: { trade: Trade }) {
    const remaining = remainingWorkingOrderQuantity(trade);
    // 零股委託以股計（#204）；整股／期貨維持原本不加單位
    const unit = isOddLot(trade.order.order_lot) ? ' 股' : '';
    return (
        <span
            className={styles.ringWrap}
            title={`原始委託 ${fmtInt(trade.order.quantity)}；已成交 ${fmtInt(trade.status.deal_quantity)}；已取消 ${fmtInt(trade.status.cancel_quantity)}；未成交 ${fmtInt(remaining)}`}
        >
            <FillRing t={trade} />
            <span className={styles.priceDual}>
                <span>未成交 {fmtInt(remaining)}{unit}</span>
                <span className={styles.priceDualSub}>
                    成交 {fmtInt(trade.status.deal_quantity)} · 取消 {fmtInt(trade.status.cancel_quantity)}{unit}
                </span>
            </span>
        </span>
    );
}

// inline editor for a working order's qty (減量) or price (改價)
export function OrderEditor({
    trade,
    field,
    onChanged,
}: {
    trade: Trade;
    field: 'qty' | 'price';
    onChanged: () => void;
}) {
    const [editing, setEditing] = useState(false);
    const [val, setVal] = useState('');
    if (!editing) {
        return (
            <button
                className={styles.cancelBtn}
                title={field === 'qty' ? '減量（輸入新的剩餘數量）' : '改價（輸入新價格）'}
                onClick={() => {
                    setVal(
                        field === 'qty'
                            ? String(
                                  remainingWorkingOrderQuantity(trade),
                              )
                            : String(
                                  trade.status.modified_price ||
                                      trade.order.price,
                              ),
                    );
                    setEditing(true);
                }}
            >
                {field === 'qty' ? '改量' : '改價'}
            </button>
        );
    }
    const submit = () => {
        const n = Number(val);
        const remaining = remainingWorkingOrderQuantity(trade);
        const valid = field === 'qty'
            ? Number.isInteger(n) && n > 0 && n < remaining
            : Number.isFinite(n) && n > 0;
        if (!valid) {
            notify({ kind: 'err', title: field === 'qty' ? '未送出減量' : '未送出改價',
                body: field === 'qty'
                    ? `新的剩餘數量必須是大於 0 且小於目前剩餘 ${remaining} 的整數；全部取消請使用刪單`
                    : '請輸入有效的正數價格' });
            return;
        }
        if (valid) {
            noteOrderTraceEntry([trade.order.id], 'orders tab');
            const sentAt = Date.now();
            const req =
                field === 'qty'
                    ? updateOrderQty(trade.order.id, remaining - n)
                    : updateOrderPrice(trade.order.id, n);
            req.then(() => {
                notify({
                    kind: 'info',
                    title: field === 'qty' ? '改量已送出' : '改價已送出',
                    body: `${trade.contract.code} → ${n}；等待確認`,
                });
                onChanged();
                void changeResult(trade, field === 'qty' ? { kind: 'qty', quantity: remaining - n } : { kind: 'price', price: n }, sentAt)
                    .then(r => { if (r === 'unconfirmed') notify(changeUnconfirmedNotice(field === 'qty' ? '減量' : '改價', `${trade.contract.code} → ${n}`)); });
            }).catch((err) => {
                if (classifyOrderError(err) === 'unknown') {
                    reportOrderError(field === 'qty' ? '改量' : '改價', err, notify, UPDATE_UNKNOWN_GUIDANCE);
                    return;
                }
                if ((err as { orderRefused?: boolean } | null)?.orderRefused) {
                    reconcileAfterUnknownOutcome(); // 清掉「改單結果待確認」
                    notify({ kind: 'err', title: field === 'qty' ? '減量被拒' : '改價被拒', body: (err instanceof Error ? err.message : String(err)).replace(/^400\s+/, '') });
                    return;
                }
                notify(isNoTradePermissionError(err) ? noTradePermissionNotice(field === 'qty' ? '改量' : '改價') : classifyOrderError(err) === 'not-sent' ? {
                    // 送出前就擋下（價格超出漲跌停、不在跳動點…）：確定沒送出，不寫「結果未知」
                    kind: 'err',
                    title: field === 'qty' ? '未送出減量' : '未送出改價',
                    body: err instanceof Error ? err.message : String(err),
                } : {
                    kind: 'err',
                    title: field === 'qty' ? '改量失敗或結果未知' : '改價失敗或結果未知',
                    body: `${err instanceof Error ? err.message : String(err)}；請手動更新委託確認，勿自動重送`,
                });
            });
        }
        setEditing(false);
    };
    return (
        <input
            autoFocus
            aria-label={field === 'qty' ? '新的剩餘數量' : '新的委託價格'}
            className={styles.qtyInline}
            value={val}
            inputMode={field === 'qty' ? 'numeric' : 'decimal'}
            onChange={(e) => setVal(e.target.value)}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => {
                if (e.key === 'Escape') setEditing(false);
                if (e.key === 'Enter') submit();
            }}
        />
    );
}

const RELEASE_CONFIRM_MS = 4_000;
const RELEASE_GUARD_MS = 400;
/** 結果未確認的委託：使用者到券商核對後放開它佔的股數。按兩次才生效（連點不算），
 * 和刪單隔開，避免按錯。 */
export function ReleaseOrderButton({ trade }: { trade: Trade }) {
    const [armedAt, setArmedAt] = useState(0);
    useEffect(() => {
        if (!armedAt) return;
        const timer = setTimeout(() => setArmedAt(0), RELEASE_CONFIRM_MS);
        return () => clearTimeout(timer);
    }, [armedAt]);
    const sell = trade.order.action === 'Sell';
    return (
        <button
            className={styles.releaseBtn}
            title={`更新委託後仍沒有結果（${trade.status.msg}）。到券商確認這筆沒有成立後再按；只改這裡的計算，不會送出或刪除委託`}
            onClick={(e) => {
                e.stopPropagation();
                if (!armedAt) setArmedAt(Date.now());
                else if (Date.now() - armedAt >= RELEASE_GUARD_MS) { setArmedAt(0); releaseUnconfirmedOrder(trade); }
            }}
        >
            {armedAt ? (sell ? '再按一次釋放' : '再按一次確認') : sell ? '我已核對，釋放股數' : '我已核對，不再計入'}
        </button>
    );
}

// compact order-detail chip: 價別/效期 + 倉別(futures) / 單位(stocks)
function orderDetail(t: Trade): string {
    const parts: string[] = [];
    if (t.order.price_type) parts.push(t.order.price_type);
    if (t.order.order_type) parts.push(t.order.order_type);
    if (t.order.octype && t.order.octype !== 'Auto') {
        parts.push(
            { New: '新倉', Cover: '平倉', DayTrade: '當沖' }[
                t.order.octype
            ] ?? t.order.octype,
        );
    }
    if (t.order.order_lot && t.order.order_lot !== 'Common') {
        parts.push(lotLabel(t.order.order_lot));
    }
    return parts.join(' ');
}

function usOrderDetail(t: AccountedUsTrade): string {
    const parts: string[] = [];
    if (t.order.price_type) parts.push(t.order.price_type);
    if (t.order.time_in_force) parts.push(t.order.time_in_force);
    if (t.order.session && t.order.session !== 'Regular') parts.push(t.order.session);
    return parts.join(' ');
}

interface OrderGroup {
    key: string;
    label: string;
    rows: OrderRow[];
}

export function OrdersPane({
    trades,
    initialStatus,
    mode,
    market,
    scopeKey,
    fallback,
    onChanged,
    onSelectCode,
    onShowAll,
    showAllRequest,
    onShowAllRequestHandled,
    us = null,
}: {
    trades: Trade[];
    /** 美股（H 帳戶）委託；併入同一張表。null = 不顯示 */
    us?: UsOrdersInput | null;
    initialStatus: 'loading' | 'failed' | 'ready';
    mode: ViewMode;
    market: MarketFilter;
    scopeKey: string; // '' = 全部帳戶
    fallback: AccountFallback;
    onChanged: () => void;
    onSelectCode: (code: string) => void;
    // 重設市場/帳戶範圍（由 dock 持有那兩個 state）
    onShowAll?: () => void;
    /** non-zero: show every status once (待確認卡「開啟委託查詢」, #201 ③) */
    showAllRequest?: number;
    onShowAllRequestHandled?: () => void;
}) {
    const { ref: measureRef, width } = useMeasuredWidth();
    const size = sizeClassOf(width);
    const priv = usePrivacyMode();
    const [statusFilter, setStatusFilter] = useDockPref<StatusFilter>(
        'order-status',
        STATUS_FILTERS,
        'active',
    );
    useEffect(() => {
        if (!showAllRequest) return;
        setStatusFilter('all');
        onShowAllRequestHandled?.();
    }, [showAllRequest, setStatusFilter, onShowAllRequestHandled]);
    const [armed, setArmed] = useState(false);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [busy, setBusy] = useState<{ done: number; total: number } | null>(
        null,
    );
    const [cancelling, setCancelling] = useState<string | null>(null);
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());

    // scope（帳戶範圍）＋市場篩選
    const scoped = useMemo(() => {
        return trades.filter((t) => {
            if (market !== 'all' && tradeMarket(t) !== market) return false;
            if (scopeKey) {
                return refKey(tradeAccountRef(t, fallback)) === scopeKey;
            }
            return true;
        });
    }, [trades, market, scopeKey, fallback]);

    // 委託可能不完整的帳戶（#563）：不看狀態篩選，看得到的那一筆可能已成交，沒回來的還掛著
    const partialAccounts = useMemo(() => new Map(scoped.filter(isSharedOrder).map(t => {
        const ref = tradeAccountRef(t, fallback);
        return [refKey(ref), accountRefLabel(ref, priv)] as const;
    })), [scoped, fallback, priv]);

    // 美股列：全部／美股 chip，且帳戶範圍是全部或該 H 帳戶（usInScope）；
    // 篩證券／期貨或選了單一台股帳戶時不顯示
    const usRows = useMemo<OrderRow[]>(() => {
        if (!us || !usScopeVisible(market, scopeKey)) return [];
        return us.trades
            .filter(t => usInScope(t.account, market, scopeKey))
            .map((t): OrderRow => ({ kind: 'us', key: usOrderRowKey(t), ts: normTs(t.status.order_ts), t }))
            .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0));
    }, [us, market, scopeKey]);
    const totalCount = trades.length + (us?.trades.length ?? 0);
    const scopedCount = scoped.length + usRows.length;

    const allRows = useMemo<OrderRow[]>(() => {
        const tw = [...scoped].reverse().map((t, i): OrderRow => ({ kind: 'tw', key: twOrderRowKey(t, i), ts: normTs(t.status.order_ts), t }));
        return mergeNewestFirst(tw, usRows);
    }, [scoped, usRows]);

    // 匯出成交明細（#334）：目前帳戶範圍與市場內所有委託的成交，一筆成交一列；
    // 不受狀態篩選影響（部分成交後取消的單也有成交）。按下才展開，平常不重算
    const [exporting, setExporting] = useState(false);
    const exportDeals = async () => {
        if (exporting) return;
        const usTrades = usRows.flatMap(r => r.kind === 'us' ? [r.t] : []);
        // 成交量和明細對不上（明細還沒讀齊）就不匯出，免得檔案少了成交
        const incomplete = scoped.filter(twDealsIncomplete).length + usTrades.filter(usDealsIncomplete).length;
        if (initialStatus !== 'ready' || incomplete > 0) {
            notify({ kind: 'warn', title: '成交明細尚未齊全，未匯出',
                body: initialStatus !== 'ready' ? '委託還沒查詢完成，請更新委託後再匯出' : `${fmtInt(incomplete)} 筆委託的成交量和成交明細對不上，請更新委託後再匯出` });
            return;
        }
        setExporting(true);
        try {
            const twTrades = scoped.map(t => ({ t, market: tradeMarket(t), account: tradeAccountRef(t, fallback) }));
            // 期貨委託常沒帶合約名稱（#542）：用合約快取補，快取沒有的代碼查一次，查不到留空
            const names = await lookupContractNames(contractsMissingName(twTrades), (code, type) => ensureContract(code, type ?? undefined));
            const dealRows = sortDeals([...twDealRows(twTrades, names), ...usDealRows(usTrades)]);
            if (dealRows.length === 0) {
                notify({ kind: 'info', title: '沒有成交可匯出', body: '目前帳戶範圍與市場沒有成交' });
                return;
            }
            const saved = await saveDealsCsv(buildDealsCsv(dealRows), dealsFileName(new Date()));
            if (saved) notify({ kind: 'ok', title: `已匯出成交明細 ${fmtInt(dealRows.length)} 筆`, body: saved });
        } catch (reason) {
            notify({ kind: 'err', title: '成交明細匯出失敗', body: reason instanceof Error ? reason.message : String(reason) });
        } finally {
            setExporting(false);
        }
    };

    const bucketCounts = useMemo(() => {
        const counts = { active: 0, filled: 0, dead: 0 };
        for (const r of allRows) counts[rowBucket(r)]++;
        return counts;
    }, [allRows]);

    // 最新在前；全部檢視時有效單置頂
    const rows = useMemo(() => {
        const filtered =
            statusFilter === 'all'
                ? allRows
                : allRows.filter((r) => rowBucket(r) === statusFilter);
        if (statusFilter === 'all') {
            return [
                ...filtered.filter((r) => rowBucket(r) === 'active'),
                ...filtered.filter((r) => rowBucket(r) !== 'active'),
            ];
        }
        return filtered;
    }, [allRows, statusFilter]);

    const groups = useMemo<OrderGroup[]>(() => {
        if (mode !== 'grouped') return [{ key: '', label: '', rows }];
        const map = new Map<string, OrderGroup>();
        for (const r of rows) {
            let key: string;
            let label: string;
            if (r.kind === 'us') {
                key = usAccountGroupKey(r.t.account);
                label = `[美] ${r.t.account.broker_id}-${maskAccountId(r.t.account.account_id, priv)}`;
            } else {
                const ref = tradeAccountRef(r.t, fallback);
                key = refKey(ref) || `type-${tradeMarket(r.t)}`;
                label = accountRefLabel(ref, priv);
            }
            let g = map.get(key);
            if (!g) {
                g = { key, label, rows: [] };
                map.set(key, g);
            }
            g.rows.push(r);
        }
        return [...map.values()];
    }, [rows, mode, fallback, priv]);

    // 帳戶範圍/市場/狀態篩選切換時清空選取 — 不讓被篩掉的委託以隱形選取
    // 殘留，切回時也不會突然「還原」一批已勾選的單
    useEffect(() => {
        setSelected(new Set());
    }, [scopeKey, market, statusFilter]);

    // 全選按列計數（含略過的委託）；美股逐筆走美股刪單。
    const activeIds = useMemo(() => new Map(rows.flatMap(r =>
        r.kind === 'tw' && remainingWorkingOrderQuantity(r.t) > 0 ? [[r.key, r.t] as const] : [])), [rows]);
    const selCount = [...selected].filter((id) => activeIds.has(id)).length;
    const allSelected = activeIds.size > 0 && selCount === activeIds.size;
    const toggleAll = () => {
        setSelected(allSelected ? new Set() : new Set(activeIds.keys()));
    };

    const doCancel = async (id: string) => {
        if (cancelling !== null || busy !== null) return;
        setCancelling(id);
        try {
            noteOrderTraceEntry([id], 'orders tab');
            const trade = await cancelOrder(id, { waitForUpdate: { onWaiting: () => notify(CANCEL_WAITING_NOTICE) } });
            notify({ title: '刪單結果', ...cancellationSummary([{ status: 'fulfilled', value: trade }]) });
            onChanged();
        } catch (error) {
            notify(cancelErrorNotice(error));
        } finally {
            setCancelling(null);
        }
    };

    // 批次刪單：同時送出各筆 cancelOrder（每筆各自回讀確認，同帳戶讀取共用），
    // 逐筆完成時更新進度，最後回報確認筆數
    const runBatchCancel = async (targets: Trade[], partial = false) => {
        if (targets.length === 0 || busy || cancelling) return;
        setBusy({ done: 0, total: targets.length });
        const results = await cancelEligible(targets, ids => {
            noteOrderTraceEntry(ids, 'orders tab');
            return cancelOrders(ids, () => setBusy(b => b ? { done: b.done + 1, total: ids.length } : b),
                undefined, undefined, () => notify(CANCEL_ALL_WAITING_NOTICE));
        });
        setBusy(null);
        setSelected(new Set());
        notify({
            title: '批次刪單結果',
            ...cancellationSummary(results, partial),
        });
        onChanged();
    };

    const priceCell = (t: Trade) => {
        const isMkt = (t.order.price_type ?? 'LMT') !== 'LMT';
        const ordPrice = t.status.modified_price || t.order.price;
        const avg = avgFillPrice(t);
        return (
            <span className={styles.priceDual}>
                <span>{isMkt && !ordPrice ? '市價' : fmtPrice(ordPrice)}</span>
                {avg !== null && (
                    <span className={styles.priceDualSub}>
                        成 {fmtPrice(avg)}
                    </span>
                )}
            </span>
        );
    };

    const fillCell = (t: Trade) => <OrderQuantity trade={t} />;

    // 美股：價格 USD（decimal 字串），成交均價取回報的 avg_price
    const usPriceCell = (t: AccountedUsTrade) => (
        <span className={styles.priceDual}>
            <span>
                {usOrderPriceText(t)}
                {t.order.price_type !== 'MKT' && <span className={styles.usUnit}>USD</span>}
            </span>
            {t.status.avg_price && (
                <span className={styles.priceDualSub}>
                    成 {fmtUsAvgPrice(t.status.avg_price)}
                </span>
            )}
        </span>
    );

    // 美股：數量一律以股計（decimal 字串，不 ×1000）
    const usFillCell = (t: AccountedUsTrade, remaining: string) => (
        <span
            className={styles.priceDual}
            title={`原始委託 ${fmtDec(t.order.quantity)} 股；已成交 ${fmtDec(t.status.deal_quantity)}；已取消 ${fmtDec(t.status.cancel_quantity)}；未成交 ${fmtDec(remaining)}`}
        >
            <span>未成交 {fmtDec(remaining)} 股</span>
            <span className={styles.priceDualSub}>
                成交 {fmtDec(t.status.deal_quantity)} · 取消 {fmtDec(t.status.cancel_quantity)} 股
            </span>
        </span>
    );

    const usStatusChip = (t: AccountedUsTrade, remaining: string) => {
        const st = t.status.status;
        const label = endedInPart(t) ?? orderStatusLabel(st, t.order.ordno);
        return (
            <span
                title={t.status.msg || `狀態 ${label}`}
                className={styles.statusChip[statusKind(st)]}
            >
                {ACTIVE_STATUSES.has(st) && fmtDec(remaining) === '0' ? '無未成交量' : label}
            </span>
        );
    };

    const selectionCell = (t: Trade, key: string) => {
        const active = remainingWorkingOrderQuantity(t) > 0;
        return (
            <input
                type='checkbox'
                className={styles.chk}
                disabled={!armed || !active || busy !== null || isSharedOrder(t)}
                checked={active && selected.has(key)}
                onClick={(e) => e.stopPropagation()}
                onChange={() =>
                    setSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                    })
                }
                title={
                    !active
                        ? '非有效單，不可刪'
                        : armed
                          ? '選取加入批次刪單'
                          : '批次刪單已鎖定 — 先解鎖'
                }
            />
        );
    };

    const actionsCell = (t: Trade, withEditors: boolean) => {
        if (remainingWorkingOrderQuantity(t) <= 0) return null;
        if (isSharedOrder(t)) return <span onClick={e => e.stopPropagation()}><SharedOrderLock /></span>;
        return (
            <>
                {withEditors && (
                    <>
                        <span onClick={(e) => e.stopPropagation()}>
                            {/* 零股只能減量／刪單，不提供改價（#204） */}
                            {canUpdateOrderPrice(t.order) && (
                                <>
                                    <OrderEditor
                                        trade={t}
                                        field='price'
                                        onChanged={onChanged}
                                    />{' '}
                                </>
                            )}
                            <OrderEditor
                                trade={t}
                                field='qty'
                                onChanged={onChanged}
                            />
                        </span>{' '}
                    </>
                )}
                <button
                    className={styles.cancelBtn}
                    disabled={cancelling !== null || busy !== null}
                    onClick={(e) => {
                        e.stopPropagation();
                        void doCancel(t.order.id);
                    }}
                >
                    {cancelling === t.order.id ? '…' : 'CANCEL'}
                </button>
                {canReleaseOrder(t) && <ReleaseOrderButton trade={t} />}
            </>
        );
    };

    const twTableRow = (t: Trade, key: string) => {
                    const st = t.status.status;
                    return (
                        <tr
                            key={key}
                            className={styles.clickableRow}
                            onClick={() => onSelectCode(t.contract.code)}
                            title='點擊連動圖表與下單面板'
                        >
                            <td
                                className={styles.td}
                                onClick={(e) => e.stopPropagation()}
                            >
                                {selectionCell(t, key)}
                            </td>
                            <td className={styles.td}>{t.contract.code}</td>
                            <td
                                className={`${styles.td} ${panel.dirText[t.order.action === 'Buy' ? 'up' : 'down']}`}
                            >
                                {t.order.action === 'Buy' ? '買' : '賣'}
                            </td>
                            {size === 'wide' && (
                                <td
                                    className={`${styles.td} ${styles.detailCell}`}
                                >
                                    {orderDetail(t) || '—'}
                                </td>
                            )}
                            <td className={styles.td}>{priceCell(t)}</td>
                            <td className={styles.td}>{fillCell(t)}</td>
                            <td className={styles.td}>
                                <span
                                    title={`${t.status.msg && unbookedKind(t) === 'unconfirmed' ? `${t.status.msg}；` : ''}狀態 ${tradeStatusLabel(t)}；原始量 ${t.order.quantity}；成交 ${t.status.deal_quantity}；取消 ${t.status.cancel_quantity}`}
                                    className={
                                        styles.statusChip[statusKind(st)]
                                    }
                                >
                                    {orderRowStatusLabel(t)}
                                </span>
                            </td>
                            {size === 'wide' && (
                                <td
                                    className={styles.td}
                                    style={{
                                        maxWidth: '14rem',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {t.status.msg || '—'}
                                </td>
                            )}
                            <td className={styles.td}>
                                {actionsCell(t, true)}
                            </td>
                        </tr>
                    );
    };

    // 美股列：同欄位，數量以股、價格為 USD decimal 字串；點擊連動 US:CODE
    const usTableRow = (t: AccountedUsTrade, key: string) => {
        const st = t.status.status;
        const remaining = usRemaining(t);
        return (
            <tr
                key={key}
                className={styles.clickableRow}
                onClick={() => onSelectCode(usLinkKey(t.contract.code))}
                title='點擊連動圖表與下單面板（美股請逐筆刪單，不參加批次刪單）'
            >
                <td className={styles.td} />
                <td className={styles.td}>
                    {t.contract.code}
                    <UsTag />
                </td>
                <td
                    className={`${styles.td} ${panel.dirText[t.order.action === 'Buy' ? 'up' : 'down']}`}
                >
                    {t.order.action === 'Buy' ? '買' : '賣'}
                </td>
                {size === 'wide' && (
                    <td className={`${styles.td} ${styles.detailCell}`}>
                        {usOrderDetail(t) || '—'}
                    </td>
                )}
                <td className={styles.td}>{usPriceCell(t)}</td>
                <td className={styles.td}>{usFillCell(t, remaining)}</td>
                <td className={styles.td}>{usStatusChip(t, remaining)}</td>
                {size === 'wide' && (
                    <td
                        className={styles.td}
                        style={{
                            maxWidth: '14rem',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {t.status.msg || '—'}
                    </td>
                )}
                <td className={styles.td}>
                    <UsOrderActions t={t} />
                </td>
            </tr>
        );
    };

    const renderTable = (list: OrderRow[]) => (
        <table className={styles.table}>
            <thead>
                <tr>
                    <th className={styles.th} style={{ width: '1.4rem' }}>
                        <input
                            type='checkbox'
                            className={styles.chk}
                            disabled={
                                !armed || activeIds.size === 0 || busy !== null
                            }
                            checked={allSelected}
                            onChange={toggleAll}
                            title='全選有效單（批次刪單）'
                        />
                    </th>
                    <th className={styles.th}>代碼</th>
                    <th className={styles.th}>買賣</th>
                    {size === 'wide' && <th className={styles.th}>類別</th>}
                    <th className={styles.th}>價格</th>
                    <th className={styles.th}>數量</th>
                    <th className={styles.th}>狀態</th>
                    {size === 'wide' && <th className={styles.th}>訊息</th>}
                    <th className={styles.th} />
                </tr>
            </thead>
            <tbody>
                {list.map((r) =>
                    r.kind === 'us' ? usTableRow(r.t, r.key) : twTableRow(r.t, r.key),
                )}
            </tbody>
        </table>
    );

    const twCard = (t: Trade, key: string) => {
                const st = t.status.status;
                return (
                    <div
                        key={key}
                        className={styles.cardRow}
                        onClick={() => onSelectCode(t.contract.code)}
                        title='點擊連動圖表與下單面板'
                    >
                        <div className={styles.cardLine}>
                            <span onClick={(e) => e.stopPropagation()}>
                                {selectionCell(t, key)}
                            </span>
                            <span className={styles.cardCode}>
                                {t.contract.code}
                            </span>
                            <span
                                className={
                                    styles.dirBadge[
                                        t.order.action === 'Buy'
                                            ? 'up'
                                            : 'down'
                                    ]
                                }
                            >
                                {t.order.action === 'Buy' ? '買' : '賣'}
                            </span>
                            <span className={styles.cardSpacer} />
                            <span
                                title={`${t.status.msg && unbookedKind(t) === 'unconfirmed' ? `${t.status.msg}；` : ''}狀態 ${tradeStatusLabel(t)}；原始量 ${t.order.quantity}；成交 ${t.status.deal_quantity}；取消 ${t.status.cancel_quantity}`}
                                className={styles.statusChip[statusKind(st)]}
                            >
                                {orderRowStatusLabel(t)}
                            </span>
                        </div>
                        <div className={styles.cardLine}>
                            {priceCell(t)}
                            {fillCell(t)}
                            <span className={styles.cardSpacer} />
                            <span onClick={(e) => e.stopPropagation()}>
                                {actionsCell(t, false)}
                            </span>
                        </div>
                        {unbookedKind(t) === 'unconfirmed' && (
                            <div className={styles.cardLine}>
                                <span className={styles.priceDualSub}>{t.status.msg}</span>
                            </div>
                        )}
                    </div>
                );
    };

    const usCard = (t: AccountedUsTrade, key: string) => {
        const remaining = usRemaining(t);
        return (
            <div
                key={key}
                className={styles.cardRow}
                onClick={() => onSelectCode(usLinkKey(t.contract.code))}
                title='點擊連動圖表與下單面板'
            >
                <div className={styles.cardLine}>
                    <span className={styles.cardCode}>
                        {t.contract.code}
                        <UsTag />
                    </span>
                    <span
                        className={
                            styles.dirBadge[
                                t.order.action === 'Buy' ? 'up' : 'down'
                            ]
                        }
                    >
                        {t.order.action === 'Buy' ? '買' : '賣'}
                    </span>
                    <span className={styles.cardSpacer} />
                    {usStatusChip(t, remaining)}
                </div>
                <div className={styles.cardLine}>
                    {usPriceCell(t)}
                    {usFillCell(t, remaining)}
                    <span className={styles.cardSpacer} />
                    <UsOrderActions t={t} />
                </div>
            </div>
        );
    };

    // 窄版：兩行卡片式 row（代碼＋買賣＋狀態 / 價格＋進度圈＋刪單）
    const renderCards = (list: OrderRow[]) => (
        <div>
            {list.map((r) =>
                r.kind === 'us' ? usCard(r.t, r.key) : twCard(r.t, r.key),
            )}
        </div>
    );

    const renderRows = (list: OrderRow[]) =>
        size === 'narrow' ? renderCards(list) : renderTable(list);

    const filterChips: { key: StatusFilter; label: string; n?: number }[] = [
        { key: 'active', label: '有效', n: bucketCounts.active },
        { key: 'filled', label: '已成交', n: bucketCounts.filled },
        { key: 'dead', label: '已取消/失敗', n: bucketCounts.dead },
    ];

    return (
        <div className={styles.dockBody} ref={measureRef}>
            <div className={styles.filterRow}>
                {filterChips.map((c) => (
                    <button
                        key={c.key}
                        className={
                            styles.ctrlOpt[
                                statusFilter === c.key ? 'on' : 'off'
                            ]
                        }
                        title={
                            statusFilter === c.key
                                ? '再點一次顯示全部'
                                : '只看此狀態'
                        }
                        onClick={() =>
                            setStatusFilter(
                                statusFilter === c.key ? 'all' : c.key,
                            )
                        }
                    >
                        {c.label} {c.n ?? 0}
                    </button>
                ))}
                <span className={styles.batchSpacer} />
                <button
                    type='button'
                    className={controls.button({ tone: 'ghost', size: 'sm' })}
                    disabled={exporting}
                    aria-busy={exporting}
                    onClick={() => void exportDeals()}
                >
                    <Download className={controls.icon.inline} aria-hidden /> 匯出成交
                </button>
            </div>
            <div className={styles.paneScroll}>
                {us && market !== 'F' && !scopeKey && us.hint && (
                    <div className={styles.usNote} role='status'>
                        <UsTag />
                        {us.hint}
                    </div>
                )}
                {us && market !== 'F' && !scopeKey && us.error && (
                    <div className={`${styles.usNote} ${panel.statusText.err}`} role='status'>
                        <UsTag />
                        {us.error}
                    </div>
                )}
                {[...partialAccounts].map(([key, label]) => (
                    <div key={key} className={styles.usNote} role='status'>{label} {SHARED_ORDERS_PARTIAL}</div>
                ))}
                {rows.length === 0 ? (
                    <div className={styles.emptyState}>
                        {initialStatus !== 'ready' ? (
                            <AsyncStatus
                                phase={initialStatus === 'loading' ? 'loading' : 'error'}
                                text={initialStatus === 'loading' ? '載入委託…' : '委託尚未確認，請更新'}
                            />
                        ) : totalCount === 0 ? (
                            <AsyncStatus phase='empty' text='NO ORDERS · 無委託' />
                        ) : (
                            // 有抓到委託但被篩選隱藏 — 不講清楚會被當成
                            // 「委託消失」回報（issue #19：持久化的狀態/
                            // 市場偏好讓清單長期空白）
                            <>
                                {totalCount} 筆委託被
                                {scopedCount === 0
                                    ? '市場/帳戶範圍'
                                    : '狀態'}
                                篩選隱藏{' '}
                                <button
                                    className={styles.cancelBtn}
                                    onClick={() => {
                                        setStatusFilter('all');
                                        onShowAll?.();
                                    }}
                                >
                                    顯示全部
                                </button>
                            </>
                        )}
                    </div>
                ) : mode === 'grouped' ? (
                    groups.map((g) => {
                        // 群組全刪只含台股有效單；美股群組逐筆刪
                        const gActive = g.rows.flatMap((r) =>
                            r.kind === 'tw' && remainingWorkingOrderQuantity(r.t) > 0 ? [r.t] : [],
                        );
                        const gWorking = g.rows.filter((r) =>
                            r.kind === 'us' ? rowBucket(r) === 'active' : remainingWorkingOrderQuantity(r.t) > 0,
                        ).length;
                        const isCollapsed = collapsed.has(g.key);
                        return (
                            <div key={g.key}>
                                <div className={styles.groupHeader}>
                                    <button
                                        className={styles.groupHeader}
                                        style={{
                                            border: 'none',
                                            background: 'transparent',
                                            padding: 0,
                                            width: 'auto',
                                            flex: '0 1 auto',
                                            minWidth: 0,
                                        }}
                                        onClick={() =>
                                            setCollapsed((prev) => {
                                                const next = new Set(prev);
                                                if (next.has(g.key)) {
                                                    next.delete(g.key);
                                                } else next.add(g.key);
                                                return next;
                                            })
                                        }
                                    >
                                        {isCollapsed ? (
                                            <ChevronRight size={11} />
                                        ) : (
                                            <ChevronDown size={11} />
                                        )}
                                        <span className={styles.groupTitle}>
                                            {g.label}
                                        </span>
                                        <span className={styles.groupStat}>
                                            {g.rows.length} 筆
                                        </span>
                                        <span className={styles.groupStat}>
                                            有效 {gWorking}
                                        </span>
                                    </button>
                                    <span className={styles.groupSpacer} />
                                    {gActive.length > 0 && (
                                        <span
                                            onClick={(e) =>
                                                e.stopPropagation()
                                            }
                                        >
                                            <ConfirmButton
                                                label={`全刪 ${gActive.length}`}
                                                confirmLabel={`確認刪 ${gActive.length} 筆？`}
                                                disabled={
                                                    !armed ||
                                                    busy !== null ||
                                                    cancelling !== null
                                                }
                                                title={
                                                    armed
                                                        ? '刪除此帳戶所有有效單'
                                                        : '已鎖定 — 點下方鎖頭解鎖批次刪單'
                                                }
                                                onConfirm={() =>
                                                    void runBatchCancel(gActive, partialAccounts.has(g.key))
                                                }
                                            />
                                        </span>
                                    )}
                                </div>
                                {!isCollapsed && renderRows(g.rows)}
                            </div>
                        );
                    })
                ) : (
                    renderRows(rows)
                )}
            </div>
            <div className={styles.batchBar}>
                <ArmLockButton
                    armed={armed}
                    onToggle={() => setArmed((v) => !v)}
                    hint='批次刪單'
                />
                {size === 'narrow' && (
                    <input
                        type='checkbox'
                        className={styles.chk}
                        disabled={
                            !armed || activeIds.size === 0 || busy !== null
                        }
                        checked={allSelected}
                        onChange={toggleAll}
                        title='全選有效單（批次刪單）'
                    />
                )}
                <span>
                    已選{' '}
                    <span className={styles.batchCount}>{selCount}</span> 筆
                </span>
                {busy ? (
                    <span className={styles.busyRow}>
                        <Orb size={12} variant='ring' />
                        刪單中 {busy.done}/{busy.total}
                    </span>
                ) : (
                    <ConfirmButton
                        label='刪除已選'
                        confirmLabel={`確認刪除 ${selCount} 筆？`}
                        disabled={
                            !armed || selCount === 0 || cancelling !== null
                        }
                        title={
                            !armed
                                ? '已鎖定 — 點鎖頭解鎖批次刪單'
                                : `刪除已選 ${selCount} 筆有效委託`
                        }
                        onConfirm={() =>
                            void runBatchCancel(
                                [...selected].flatMap(id => activeIds.get(id) ?? []),
                            )
                        }
                    />
                )}
                <span className={styles.batchSpacer} />
            </div>
        </div>
    );
}
