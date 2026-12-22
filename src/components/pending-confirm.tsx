// src/components/pending-confirm.tsx — 委託待確認卡 (#201 ③, A 方案). After a
// crash / restart the background engine may hold orders it sent but could not
// confirm (no response, no trade_id, never seen in the order listing). Each
// one gets a card: what was sent, a way to the order list, and the user's
// decision — 已送出 or 確認沒有送出（取消這筆）. The card never sends or
// resends an order; to order again the user uses an order ticket. Orders
// whose trading session already changed are shown as 已失效 only.
// The main window shows the cards; popouts only a badge.

import { CalendarX2, ChevronDown, ChevronUp, CircleHelp, ListChecks, RefreshCw, RotateCcw, Trash2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { requestOpenOrdersTab } from '../lib/dock-events';
import { refreshPendingConfirm, resolvePendingConfirm, usePendingConfirm } from '../lib/execution/pending-confirm';
import { useBackgroundSetting } from '../lib/execution/background';
import { canMarkHandled, canRearm, marketName, UNIT_LABEL, type PendingConfirmItem, type PendingResolution, type UnreadableItem } from '../lib/execution/pending-confirm-contract';
import { checkRearmQuantity, fetchAccountPositions, rearmPlan, type PositionView, type RearmPlan } from '../lib/execution/rearm';
import { maskAccountId, usePrivacyMode } from '../lib/privacy';
import { currentProtectionEnv, protectionEnvLabel } from '../lib/protection-env';
import { useServerInfo } from '../lib/server-info-store';
import { fmtPrice } from '../lib/utils/format';
import { focusMainWindow } from '../lib/window-role';
import { usePressGuard } from './confirm-press';
import * as styles from './pending-confirm.css';

const pad = (n: number) => String(n).padStart(2, '0');

/** HH:MM:SS today, otherwise M/D HH:MM:SS. */
export function sentAtLabel(at: number, now = new Date()): string {
    const d = new Date(at);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    return d.toDateString() === now.toDateString() ? time : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

export function sessionLabel(item: PendingConfirmItem): string {
    const [, m, d] = item.session.tradingDay.split('-').map(Number);
    return `${m}/${d} ${item.session.period === 'night' ? '夜盤' : '日盤'}`;
}

export function ownerLabel(item: PendingConfirmItem): string {
    const leg = item.owner.leg === 'stop' ? '停損' : item.owner.leg === 'take' ? '停利' : '';
    return item.owner.kind === 'bracket' ? `括號單${leg || ''}` : `${leg}觸價單`;
}

export function priceLabel(item: PendingConfirmItem): string {
    return marketName(item.order.priceType) ?? (item.order.price === null ? '限價' : `限價 ${fmtPrice(item.order.price)}`);
}

function Facts({ item }: { item: PendingConfirmItem }) {
    const priv = usePrivacyMode();
    const { order } = item;
    return (
        <>
            <div className={styles.product}>
                <span className={styles.productName}>{order.name ?? order.code}</span>
                {order.name && <span className={styles.code}>{order.code}</span>}
            </div>
            <div className={styles.chips}>
                <span className={order.action === 'Buy' ? styles.chipBuy : styles.chipSell}>
                    {order.action === 'Buy' ? '買進' : '賣出'} {order.quantity} {UNIT_LABEL[order.quantityUnit]}
                </span>
                <span className={styles.chip}>{priceLabel(item)} · {order.orderType}</span>
                <span className={styles.chip}>送出 {sentAtLabel(item.submittedAt)}</span>
                <span className={styles.chip}>
                    {ownerLabel(item)}{order.triggerPrice !== null ? ` · 觸發價 ${fmtPrice(order.triggerPrice)}` : ''}
                </span>
            </div>
            <div className={styles.note.muted}>
                {item.account.accountType === 'F' ? '期貨' : '證券'}帳戶 {maskAccountId(item.account.accountId, priv)}
                {' · '}{protectionEnvLabel(item.env)}環境 · {sessionLabel(item)}
            </div>
        </>
    );
}

/** 開啟委託查詢 + a note when this layout has no orders dock. */
function OpenOrdersButton() {
    const [missing, setMissing] = useState(false);
    return (
        <>
            <button type='button' className={styles.button} onClick={() => setMissing(!requestOpenOrdersTab())}
                title='切到下方「委託」分頁（全部狀態、全部帳戶）並更新一次'>
                <ListChecks size={12} aria-hidden />開啟委託查詢
            </button>
            {missing && (
                <span className={styles.note.warn}>目前版面沒有委託區，請從面板庫加入下方 Dock 後再核對</span>
            )}
        </>
    );
}

/** A row this window cannot read: nothing to decide here, only where to look. */
function UnreadableCard({ row }: { row: UnreadableItem }) {
    return (
        <div className={styles.cardConfirm}>
            {row.code && <div className={styles.product}><span className={styles.productName}>{row.code}</span></div>}
            <div className={styles.stepRow}>
                <span className={`${styles.note.err} ${styles.grow}`}>無法顯示，請在委託頁確認</span>
                <OpenOrdersButton />
            </div>
        </div>
    );
}

function useRun() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const run = async (fn: () => Promise<unknown>) => {
        setBusy(true);
        setError(null);
        try {
            await fn();
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setBusy(false);
        }
    };
    return { busy, error, run };
}

type Choice = Extract<PendingResolution, 'confirmedSent' | 'confirmedNotSent'>;

const HANDLED_TEXT = '刪除這張條件單，不送任何委託、不動持倉';

/** 「我已自行處理」 (v3): always available; asks once before it records. */
function HandledButton({ item, envNow }: { item: PendingConfirmItem; envNow: string | null }) {
    const [asking, setAsking] = useState(false);
    const { busy, error, run } = useRun();
    const settled = usePressGuard(String(asking));
    void envNow;
    if (!asking) {
        return (
            // 「我已自行處理」 as an icon; the next step still explains and asks once
            <button type='button' className={styles.iconButton} disabled={busy} data-testid='pending-handled'
                title={HANDLED_TEXT} aria-label={HANDLED_TEXT} onClick={() => setAsking(true)}>
                <Trash2 size={13} aria-hidden />
            </button>
        );
    }
    return (
        <div className={styles.cardConfirm} role='group' aria-label='確認已自行處理'>
            <div className={styles.note.muted}>
                {item.owner.kind === 'bracket'
                    ? '背景執行會停止追蹤這張括號單（包含它的部位與保護），不會送出或刪除任何委託；仍在委託中的單、持有的部位請你自行處理。'
                    : '背景執行會停止追蹤這筆委託，不會送出或刪除任何委託；請你自行到委託查詢處理。'}
            </div>
            {error && <div className={styles.note.err} role='alert'>{error}</div>}
            <div className={styles.stepRow}>
                <button type='button' className={styles.button} disabled={busy} onClick={() => setAsking(false)}>返回</button>
                <button type='button' className={styles.primary} disabled={busy}
                    onClick={() => { if (settled()) void run(() => resolvePendingConfirm(item, 'handledByUser')); }}>
                    {busy ? '處理中…' : '確認我已自行處理'}
                </button>
            </div>
        </div>
    );
}

function ConfirmCard({ item, envNow, handled }: { item: PendingConfirmItem; envNow: string | null; handled: boolean }) {
    const [why, setWhy] = useState(false);
    const [choice, setChoice] = useState<Choice | null>(null);
    const { busy, error, run } = useRun();
    const here = item.env === envNow;
    const locked = busy || !here;
    const primaryLabel = choice === 'confirmedSent' ? '確認已送出，結束追蹤'
        : choice === 'confirmedNotSent' ? '確認沒有送出，取消這筆' : '請先選擇核對結果';
    return (
        <div className={styles.cardConfirm} role='group' aria-label={`${item.order.code} 送出結果待確認`}>
            <div className={styles.cardTitle}>
                <TriangleAlert size={13} aria-hidden />
                <span className={styles.grow}>送出結果不明，請核對委託</span>
                <button type='button' className={styles.iconButton} aria-label='為什麼要確認'
                    aria-expanded={why} onClick={() => setWhy(w => !w)}>
                    <CircleHelp size={13} aria-hidden />
                </button>
            </div>
            {why && (
                <div className={styles.note.muted}>
                    {`背景執行送出這筆委託後沒有收到券商回應，也沒有委託編號；之後完整查詢委託清單 ${item.listingChecks} 次都沒有找到它（自訂欄位 ${item.tag}）。`}
                    查不到不代表沒有送出：它可能已送達券商甚至已成交。為了避免重複下單，系統不會自動重送；
                    請一併核對委託、成交與持倉後再選擇。
                </div>
            )}
            <Facts item={item} />
            <div className={styles.stepRow}>
                <span className={styles.stepLabel}>① 核對委託、成交與持倉</span>
                <OpenOrdersButton />
            </div>
            <div className={styles.stepRow}>
                <span className={styles.stepLabel}>② 核對結果</span>
            </div>
            <div className={styles.choices} role='radiogroup' aria-label='核對結果'>
                <label className={styles.choice}>
                    <input type='radio' name={`pc-${item.id}`} checked={choice === 'confirmedSent'} disabled={locked}
                        onChange={() => setChoice('confirmedSent')} />
                    <span>已確認已送出或已成交<span className={styles.note.muted}>（委託、成交或持倉找得到）</span></span>
                </label>
                <label className={styles.choice}>
                    <input type='radio' name={`pc-${item.id}`} checked={choice === 'confirmedNotSent'} disabled={locked}
                        onChange={() => setChoice('confirmedNotSent')} />
                    <span>確認沒有送出，取消這筆<span className={styles.note.muted}>（已確定券商沒有收到；無法確定就先不要選）</span></span>
                </label>
            </div>
            {!here && (
                <div className={styles.note.warn}>
                    {envNow ? `這筆屬於${protectionEnvLabel(item.env)}環境，切回${protectionEnvLabel(item.env)}環境才能核對與確認`
                        : '伺服器模式尚未確認，暫時不能確認'}
                </div>
            )}
            {error && <div className={styles.note.err} role='alert'>{error}</div>}
            <button
                type='button'
                className={styles.primary}
                disabled={locked || choice === null}
                title='只記錄你的核對結果；不會送出、重送或刪除任何委託'
                onClick={() => { if (choice) void run(() => resolvePendingConfirm(item, choice)); }}
            >
                {busy ? '處理中…' : primaryLabel}
            </button>
            <div className={styles.note.muted}>這張卡不會送出任何委託，也不會自動重送。若要重新下單，請到下單面板自行下單。</div>
            {handled && <HandledButton item={item} envNow={envNow} />}
        </div>
    );
}

type Positions = { state: 'loading' } | { state: 'ok'; view: PositionView } | { state: 'failed' };
const UNKNOWN: PositionView = { known: false, positions: [] };

function planOf(item: PendingConfirmItem, pos: Positions): RearmPlan {
    if (pos.state === 'loading') return { quantity: null, closable: null, notes: ['正在查詢這個帳戶的持倉…'] };
    if (pos.state === 'failed') return { quantity: null, closable: null, notes: ['無法確認持倉：請到持倉核對後自行輸入數量'] };
    return rearmPlan(item, pos.view);
}

/** 在新盤別重新啟用: the same trigger, watched again in this session with a
 * quantity checked against this account's positions, read when the
 * confirmation opens (the only basis for the suggestion and the cap). The
 * second step shows what will be created; nothing is sent then. */
function Rearm({ item, envNow }: { item: PendingConfirmItem; envNow: string | null }) {
    const on = useBackgroundSetting();
    const [pos, setPos] = useState<Positions | null>(null);
    const [qty, setQty] = useState<string | null>(null);
    const { busy, error, run } = useRun();
    const settled = usePressGuard(pos?.state ?? '');
    const here = item.env === envNow;
    const unit = UNIT_LABEL[item.order.quantityUnit];
    const act = item.order.action === 'Buy' ? '買進' : '賣出';
    const blocked = on !== true ? '要先在設定開啟「背景持續執行（實驗）」才能重新啟用'
        : !here ? `切回${protectionEnvLabel(item.env)}環境才能重新啟用` : null;
    const openIt = () => {
        const mine: Positions = { state: 'loading' };
        setPos(mine);
        setQty(null);
        fetchAccountPositions(item).then(
            view => setPos(cur => (cur === mine ? { state: 'ok', view } : cur)),
            () => setPos(cur => (cur === mine ? { state: 'failed' } : cur)),
        );
    };
    if (!pos) {
        return (
            <>
                <button type='button' className={styles.button} disabled={busy || !!blocked} title={blocked ?? undefined}
                    onClick={openIt}>
                    <RotateCcw size={12} aria-hidden /> 在新盤別重新啟用
                </button>
                {blocked && <div className={styles.note.muted}>{blocked}</div>}
            </>
        );
    }
    const plan = planOf(item, pos);
    const loading = pos.state === 'loading';
    const value = qty ?? (plan.quantity === null ? '' : String(plan.quantity));
    const n = Number(value);
    const valid = value !== '' && Number.isSafeInteger(n) && n > 0;
    return (
        <div className={styles.cardConfirm} role='group' aria-label='重新啟用內容'>
            <div className={styles.cardTitle}><RotateCcw size={13} aria-hidden /><span className={styles.grow}>確認重新啟用的內容</span></div>
            <div className={styles.note.muted}>
                {`${item.order.code} · 觸發價 ${item.order.triggerCondition === 'below' ? '≤' : '≥'} ${fmtPrice(item.order.triggerPrice ?? 0)} · 觸發後${marketName(item.order.priceType) ?? '限價'}${act}`}
            </div>
            {plan.notes.map(t => <div key={t} className={styles.note.warn}>{t}</div>)}
            {qty !== null && plan.quantity !== null && qty !== String(plan.quantity) && (
                <div className={styles.note.warn}>{`建議 ${plan.quantity} ${unit}，目前輸入 ${qty || '?'} ${unit}`}</div>
            )}
            <label className={styles.stepRow}>
                <span className={styles.stepLabel}>數量（{unit}）</span>
                <input aria-label='重新啟用口數' inputMode='numeric' value={value} disabled={busy || loading}
                    onChange={e => setQty(e.target.value.trim())} />
            </label>
            <div className={styles.note.muted}>
                不會立即送單：只在這個盤別重新開始盯價，價格穿過觸發價時才照一般流程送出。若現在價格已經穿過，會先列在「觸價單待確認」由你決定。
                重新啟用為單次觸價；若要循環，請到觸價單設定另行開啟。
            </div>
            {error && <div className={styles.note.err} role='alert'>{error}</div>}
            <div className={styles.stepRow}>
                <button type='button' className={styles.button} disabled={busy} onClick={() => { setPos(null); setQty(null); }}>返回</button>
                <button type='button' className={styles.primary} disabled={busy || loading || !valid || !!blocked}
                    onClick={() => {
                        if (!settled()) return;
                        void run(async () => {
                            // the cap comes from the same read the suggestion did
                            const over = checkRearmQuantity(item, n, pos.state === 'ok' ? pos.view : UNKNOWN);
                            if (over) throw new Error(over);
                            await resolvePendingConfirm(item, 'rearmInNewSession', { quantity: n });
                        });
                    }}>
                    {busy ? '處理中…' : `確認重新啟用（${act} ${valid ? n : '?'} ${unit}）`}
                </button>
            </div>
        </div>
    );
}

function ExpiredCard({ item, rearm, envNow, handled }: { item: PendingConfirmItem; rearm: boolean; envNow: string | null;
    handled: boolean }) {
    const { busy, error, run } = useRun();
    return (
        <div className={styles.cardExpired} role='group' aria-label={`${item.order.code} 委託已失效`}>
            <div className={styles.cardTitleQuiet}>
                <CalendarX2 size={13} aria-hidden />
                <span className={styles.grow}>盤別已更換，不需確認</span>
                <span className={styles.chipExpired}>已失效</span>
            </div>
            <Facts item={item} />
            <div className={styles.note.muted}>
                {`${sessionLabel(item)}結束時仍查不到這筆的結果。委託不跨盤別，已自動失效，不會再成交，系統也不會重送。若失效前可能已成交，請到成交查詢與持倉核對。`}
                {rearm ? '觸價單不會自動延續到新盤別；需要的話可以在新盤別重新啟用。' : ''}
                {item.owner.kind === 'bracket' ? '括號單的保護不會延續到新盤別；按「知道了」後，可以在括號單清單重新啟用。' : ''}
            </div>
            {error && <div className={styles.note.err} role='alert'>{error}</div>}
            <div className={styles.stepRow}>
                <OpenOrdersButton />
                <button type='button' className={styles.button} disabled={busy}
                    onClick={() => void run(() => resolvePendingConfirm(item, 'acknowledgeExpired'))}>
                    {busy ? '處理中…' : '知道了，移除'}
                </button>
                {handled && <HandledButton item={item} envNow={envNow} />}
            </div>
            {item.rearmed && (
                <div className={item.rearmed.working ? styles.note.warn : styles.note.muted}>
                    {item.rearmed.working
                        ? `先前重新啟用的觸價單（${item.rearmed.quantity} ${UNIT_LABEL[item.order.quantityUnit]}）已經送出委託，不能再重新啟用；請到觸價單清單與委託查詢處理`
                        : `先前重新啟用沒有完成（已建立 ${item.rearmed.quantity} ${UNIT_LABEL[item.order.quantityUnit]} 的觸價單，尚未送單）；再確認一次會以這次的數量完成`}
                </div>
            )}
            {rearm && <Rearm item={item} envNow={envNow} />}
        </div>
    );
}

export function PendingConfirmPanel({ compact = false }: { compact?: boolean }) {
    const { snapshot, error, subscriptionError, generation } = usePendingConfirm();
    const [open, setOpen] = useState(true);
    useServerInfo(); // re-render when the server mode becomes known / changes
    const items = snapshot?.items ?? [];
    const confirm = items.filter(i => i.state === 'needsConfirm');
    const expired = items.filter(i => i.state === 'expired');
    const unreadable = snapshot?.unreadable ?? [];
    if (items.length === 0 && unreadable.length === 0 && !error && !subscriptionError) return null;
    if (compact) {
        return (
            <div className={styles.badgeWrap} role='status'>
                <button type='button' className={styles.badge} title='在主視窗處理待確認委託'
                    onClick={() => void focusMainWindow().catch(() => undefined)}>
                    <TriangleAlert size={12} aria-hidden />
                    {!snapshot || error ? '委託待確認狀態無法取得'
                        : confirm.length + unreadable.length === 0 && expired.length > 0 ? `委託已失效 ${expired.length} 筆`
                            : `委託待確認 ${confirm.length + unreadable.length} 筆`}
                    {subscriptionError ? '（不會自動更新）' : ''} · 請在主視窗處理
                </button>
            </div>
        );
    }
    const envNow = currentProtectionEnv();
    const quiet = confirm.length === 0 && unreadable.length === 0 && !error && !subscriptionError;
    const counts = [confirm.length > 0 && `待確認 ${confirm.length} 筆`, expired.length > 0 && `已失效 ${expired.length} 筆`,
        unreadable.length > 0 && `無法顯示 ${unreadable.length} 筆`]
        .filter(Boolean).join(' · ');
    return (
        <div className={!open ? styles.panelCollapsed : quiet ? styles.panelQuiet : styles.panel} role='region' aria-label='委託待確認'>
            <div className={styles.header}>
                <span className={quiet ? styles.titleQuiet : styles.title} role={quiet ? 'status' : 'alert'}>
                    <TriangleAlert size={14} aria-hidden />{quiet ? '委託已失效' : '委託待確認'}
                    {counts && <span className={styles.count}>{counts}</span>}
                </span>
                <button type='button' className={styles.button} onClick={() => setOpen(o => !o)} aria-expanded={open}>
                    {open ? <ChevronDown size={12} aria-hidden /> : <ChevronUp size={12} aria-hidden />}
                    {open ? '收合' : '展開'}
                </button>
            </div>
            {open && (
                <>
                    {snapshot?.uncleanShutdown && confirm.length > 0 && (
                        <div className={styles.banner}>
                            <TriangleAlert size={13} aria-hidden />
                            <span>上次 App 沒有正常關閉，以下委託的送出結果需要你確認。系統不會自動重送。</span>
                        </div>
                    )}
                    {(error || subscriptionError) && (
                        <div className={styles.stepRow}>
                            <span className={`${styles.note.err} ${styles.grow}`} role='alert'>
                                {[error, subscriptionError].filter(Boolean).join('；')}
                            </span>
                            <button type='button' className={styles.button} onClick={() => void refreshPendingConfirm()}>
                                <RefreshCw size={12} aria-hidden />重新整理
                            </button>
                        </div>
                    )}
                    {unreadable.map((row, i) => <UnreadableCard key={`${snapshot?.runId}:${row.id ?? i}:${i}`} row={row} />)}
                    {confirm.map(i => <ConfirmCard key={`${generation}:${snapshot?.runId}:${i.id}:${i.revision}`} item={i} envNow={envNow}
                        handled={!!snapshot && canMarkHandled(snapshot)} />)}
                    {expired.map(i => <ExpiredCard key={`${generation}:${snapshot?.runId}:${i.id}:${i.revision}`} item={i}
                        rearm={!!snapshot && canRearm(snapshot, i)} envNow={envNow} handled={!!snapshot && canMarkHandled(snapshot)} />)}
                </>
            )}
        </div>
    );
}

/** One 委託待確認 item (#226 management panel's 確認成交… dialog). The same
 * cards and resolutions as the list above; null once the item is gone. */
export function PendingConfirmItemCard({ id }: { id: string }) {
    const { snapshot, generation } = usePendingConfirm();
    useServerInfo();
    const item = snapshot?.items.find(i => i.id === id);
    if (!item) return null;
    const envNow = currentProtectionEnv();
    const key = `${generation}:${snapshot?.runId}:${item.id}:${item.revision}`;
    const handled = !!snapshot && canMarkHandled(snapshot);
    return item.state === 'needsConfirm'
        ? <ConfirmCard key={key} item={item} envNow={envNow} handled={handled} />
        : <ExpiredCard key={key} item={item} rearm={!!snapshot && canRearm(snapshot, item)} envNow={envNow} handled={handled} />;
}
