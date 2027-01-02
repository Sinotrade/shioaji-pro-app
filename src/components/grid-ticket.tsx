// src/components/grid-ticket.tsx — 鋪單 (order grid): lay N limit orders
// at stepped price levels in one click, cancel them in one click, and an
// optional 動態跟隨 mode that cancel/replaces the grid as the last price
// moves so the ladder keeps its distance. Only orders this panel recorded as
// its own are touched (lib/grid-own-orders.ts); the custom_field tag is only a
// hint, futures and options never return it.

import { classifyOrderError, reportOrderError } from '../lib/order-outcome';
import { isNoTradePermissionError, NO_TRADE_PERMISSION_TEXT } from '../lib/trade-permission';
import { captureServerMode, lastConfirmedMode, knownServerInfo, SERVER_MODE_CHANGED_MESSAGE, type ServerModeGuard } from '../lib/server-info-store';
import { ensureServerMode } from '../lib/server-mode-ready';
import { AUTO_SEND_MODE_CHANGED, pinAutoSendMode } from '../lib/auto-send-mode';
import { canTrade } from '../lib/account-tradable';

import { RefreshCw, Zap } from 'lucide-react';
import { mayBeWorking, unknownOrderId } from '../lib/order-refusal';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuote, useTradingLive } from '../hooks/use-stream';
import { ORDER_CONTEXT_CHANGED_MESSAGE, useOrderContext } from '../hooks/use-order-context';
import { accountConfirmLabel, requestOrderConfirm } from '../lib/order-confirm';
import {
    ACCOUNT_CHANGED_MESSAGE,
    captureSelectedAccount,
    isSelectedAccountUnchanged,
    usableCapturedAccount,
} from '../lib/order-account';
import { accountMatches } from '../lib/flash-account';
import { getAccountState, useAccounts } from '../lib/account-store';
import { maskAccountId, usePrivacyMode } from '../lib/privacy';
import type { Account } from '../lib/types/portfolio';
import { isSharedOrder, SHARED_ORDER_REASON, SharedOrderError } from '../lib/shared-order';
import { CANCEL_ALL_WAITING_NOTICE, cancelEligible, cancellationSummary } from '../lib/trade-mutations';
import { checkOrderAllowed, getRiskSettings } from '../lib/risk';
import {
    cancelOrder,
    cancelOrders,
    placeFuturesOrder,
    placeStockOrder,
} from '../lib/shioaji';
import { getAliasFor } from '../lib/stream';
import { isFuturesContract, notify } from '../lib/trade';
import type { ContractInfo } from '../lib/types/contract';
import {
    type Action,
    type Trade,
} from '../lib/types/order';
import { unconfirmedOver } from '../lib/working-order-quantity';
import { fmtPrice } from '../lib/utils/format';
import { changedFollowParam, followChangedMessage, type FollowParams } from '../lib/grid-follow-params';
import { gridSendText, isSurelyOwn, maySameContract, orderContract, sameGridScope, type GridScope, type GridSend } from '../lib/grid-order-scope';
import { matchGridOrders, noteGridOrderNumbers, recordGridOwner, type GridMatch, type OwnerStore } from '../lib/grid-own-orders';
export { gridOwnerOf, recordGridOwner } from '../lib/grid-own-orders';
import { isOddLot, ODD_LOT_MAX_SHARES, oddLotReferencePrice, orderQtyUnit, type OddBaseQuote } from '../lib/odd-lot';
import { nextSessionChange, sessionLimits, sessionStart } from '../lib/limit-state';
import { marketTime } from '../lib/display-book';
import { taipeiParts } from '../lib/conditional/session';
import { useSnapshotBaseline } from '../hooks/use-display-book';
import { useSessionValues } from '../hooks/use-session-values';
import { roundToTick, stepPrice } from '../lib/utils/ticksize';
import { loadOrderLotPreference, saveOrderLotPreference, QUICK_ORDER_LOTS } from '../lib/order-lot-preference';
import * as styles from './order-ticket.css';
import * as flash from './flash-order.css';
import * as panel from './panel.css';

const GRID_TAG = 'sjgrid';
const MAX_LEVELS = 15;
const FOLLOW_INTERVAL_MS = 2500;
const MAX_OPS_PER_CYCLE = 4;

const keyOf = (p: number) => p.toFixed(2);

/** 自己送出的，列表上還是空白佔位（沒有代碼也沒有訊息）：結果不明，不刪，只擋那一檔並提醒 */
const isBlank = (t: Trade, m: GridMatch) =>
    (m.owned.has(t) || m.maybe.has(t)) && t.status.status === 'Inactive' && !t.status.status_code && !t.status.msg;
/** 委託列可能是這個實際合約；確定是哪一筆的，用送出時記下的月份 */
const maybeListed = (t: Trade, m: GridMatch, c: ContractInfo) => maySameContract(orderContract(t.contract, m.owned.get(t)), c);
/** 可能是這個面板在這個實際合約送出的那一筆 */
const maybeOwn = (t: Trade, m: GridMatch, owner: string, c: ContractInfo) => {
    const e = m.maybe.get(t);
    return e?.owner === owner && !!e.code && maySameContract({ code: e.code, target_code: e.target }, c) ? e : undefined;
};

// 每個面板只撤、只取代自己記錄過的委託。沒有擁有者的網格單只用來避免重複補單，
// 永遠不會被跟隨撤掉或取代。
let gridInstanceSeq = 0;

export type GridBaseQuote = OddBaseQuote;

/** 鋪單基準價：整股取整股成交價（沒有則參考價）；盤中零股只看零股行情
 * （oddLotReferencePrice），沒有零股行情回 null（等待零股行情）。 */
export function gridBasePrice(
    odd: boolean,
    quote: GridBaseQuote | undefined,
    oddQuote: GridBaseQuote | undefined,
    reference: number | null | undefined,
    round: (p: number) => number,
): number | null {
    if (!odd) return quote?.tick ? Number(quote.tick.close) : reference || null;
    return oddLotReferencePrice(oddQuote, round);
}

export function GridTicket({
    panelId,
    contract,
    trades = [],
    onOrdersChanged,
}: {
    /** workspace block id — the persisted owner of this panel's grid orders */
    panelId?: string;
    contract: ContractInfo;
    trades?: Trade[];
    onOrdersChanged?: () => void;
}) {
    const quote = useQuote(contract.code);
    const live = useTradingLive();
    const [side, setSide] = useState<Action>('Buy');
    const [startOff, setStartOff] = useState(1); // ticks from last
    const [levels, setLevels] = useState(5);
    const [step, setStep] = useState(1); // ticks between levels
    const [qtyPer, setQtyPer] = useState(1);
    // 股票：整股（張）或盤中零股（股）（#204）
    const [lot, setLot] = useState<'Common' | 'IntradayOdd'>(() => loadOrderLotPreference('grid', contract, QUICK_ORDER_LOTS, 'Common'));
    const lotPreferences = useRef(new Map<string, 'Common' | 'IntradayOdd'>());
    const futures = isFuturesContract(contract);
    const odd = !futures && lot === 'IntradayOdd';
    const unit = orderQtyUnit(futures, lot);
    const captureContext = useOrderContext(contract, lot);
    const [armed, setArmed] = useState(false);
    const [follow, setFollow] = useState(false);
    // 跟隨中但伺服器模式未知：暫停，確認後自己繼續
    const [followPaused, setFollowPaused] = useState(false);
    const [busy, setBusy] = useState(false);
    const unitLabelId = useId();
    // account pinned by the running 動態跟隨 loop (display only)
    const [followAccountShown, setFollowAccountShown] = useState<Account | null>(null);
    const priv = usePrivacyMode();

    // 盤中零股網格以零股行情為基準（另一個撮合市場，#204）；沒有零股
    // 成交也沒有零股五檔時等待，不用整股價格
    const oddQuote = useQuote(odd ? contract.code : null, { oddLot: true });
    // 選擇權夜盤：商品資料的參考價是日盤的，不當基準（#659）。只用這個時段的成交（即時或快照），都沒有就等
    const { known, reference } = useSessionValues(contract);
    const since = sessionStart();
    const current = quote?.tick && marketTime(quote.tick.date, quote.tick.time) >= since ? quote : undefined;
    const { snapshot } = useSnapshotBaseline(known || current ? '' : contract.code, undefined, known || current ? undefined : contract, since);
    const last = known
        ? gridBasePrice(odd, quote, oddQuote, reference, p => roundToTick(contract, p))
        : gridBasePrice(odd, current, oddQuote, snapshot?.close, p => roundToTick(contract, p));
    const waitingOdd = odd && last === null;
    const waitingTrade = !known && last === null;
    const night = taipeiParts(since).h === 15;
    const localId = useMemo(() => `grid-local-${Date.now().toString(36)}-${++gridInstanceSeq}`, []);
    const instanceId = panelId ? `grid:${panelId}` : localId;
    const instanceRef = useRef(instanceId);
    instanceRef.current = instanceId;
    const accountOf = (t: Trade) => (t as Trade & { account?: Account }).account ?? t.order.account;

    // refs for the follow loop
    const contractRef = useRef(contract);
    contractRef.current = contract;
    const tradesRef = useRef(trades);
    tradesRef.current = trades;
    const lastRef = useRef(last);
    lastRef.current = last;
    const sideRef = useRef(side);
    sideRef.current = side;
    const paramsRef = useRef({ startOff, levels, step, qtyPer, odd });
    paramsRef.current = { startOff, levels, step, qtyPer, odd };
    // 按下「動態跟隨現價」時的參數；跟隨只用這一份
    const followedRef = useRef<FollowParams | null>(null);
    const stopFollowRef = useRef<{ stop: (body: string) => void; account: Account; contract: ContractInfo; sim?: boolean } | null>(null);
    const followParamChanged = () => followedRef.current ? changedFollowParam(followedRef.current, paramsRef.current) : undefined;
    const onChangedRef = useRef(onOrdersChanged);
    onChangedRef.current = onOrdersChanged;
    const cycleBusy = useRef(false);
    // prices we placed recently — the trades poll may not reflect them yet,
    // and re-placing a level that's merely in flight would double the order
    const recentPlace = useRef(new Map<string, number>());
    const RECENT_MS = 15000;
    // Follow-mode cancels whose outcome is unknown (CANCEL_UNCONFIRMED or an
    // ambiguous failure). Never cancelled again automatically — that would be
    // a resend (ADR 0004); they stay until the user reconciles manually.
    const unresolvedCancels = useRef(new Set<string>());
    // 記錄了卻在委託列表找不到的單：第一次發現的時間
    const missingSince = useRef(new Map<string, number>());
    // 這個面板送出的，不靠 localStorage 也記得
    const sent = useRef<OwnerStore>({});
    // 結果不確定、沒有編號可以認的檔位：可能已成立。跟隨停一次讓使用者核對，
    // 之後那一檔不再送；全撤一直提醒
    type Unsure = { send: GridSend; at: number; told: boolean };
    const [unsure, setUnsure] = useState<readonly Unsure[]>([]);
    const unsureRef = useRef(unsure);
    const setUnsureAll = (next: readonly Unsure[]) => { unsureRef.current = next; setUnsure(next); };
    const markUnsure = (send: GridSend, told: boolean) => setUnsureAll([...unsureRef.current, { send, at: Date.now(), told }]);
    /** 同一個帳戶、實際合約與目前環境的；買賣邊、整股／零股由呼叫端再分 */
    const unsureNow = (account: Account, c: ContractInfo) => {
        const scope: GridScope = { account, contract: c, sim: knownServerInfo()?.simulation };
        return unsureRef.current.filter(u => sameGridScope(u.send, scope) && u.at >= sessionStart() - 20 * 60_000);
    };
    /** 通知裡的那一筆；已經不是目前的帳戶或環境就寫出來 */
    const sendText = (send: GridSend, account: Account) => gridSendText(send, !isSelectedAccountUnchanged(account), knownServerInfo()?.simulation);
    // 手動鋪單整批送出期間，跟隨不能同時補同一檔
    const laying = useRef(false);

    // reset on symbol change：每檔量只在輸入時的單位有效 — 之前是零股，或
    // 商品類別（股票／期貨）變了，都回 1（比對切換「之前」的單位；render 後
    // 的 odd 已經是新商品的值），500 股不會變成 500 口或 500 張（#204）
    const lotStateRef = useRef(lot);
    lotStateRef.current = lot;
    const unitClassRef = useRef(futures);
    useEffect(() => {
        setArmed(false);
        setFollow(false);
        recentPlace.current.clear();
        const classChanged = unitClassRef.current !== futures;
        unitClassRef.current = futures;
        const nextLot = futures ? 'Common' : lotPreferences.current.get(contract.code) ?? loadOrderLotPreference('grid', contract, QUICK_ORDER_LOTS, 'Common');
        if (lotStateRef.current !== 'Common' || lotStateRef.current !== nextLot || classChanged) setQtyPer(1);
        setLot(nextLot);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contract.code, futures]);

    // our working grid orders for this symbol
    // `sends`: what this panel placed is recorded outside React
    const [sends, setSends] = useState(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const matched = useMemo(() => matchGridOrders(trades, sent.current), [trades, sends]);
    useEffect(() => noteGridOrderNumbers(matched.owned, sent.current), [matched]);
    // 刪單的範圍只到這裡：委託列的代碼就是面板的商品，或是它的連續月別名
    const shownAs = (t: Trade, c: ContractInfo) => t.contract.code === c.code || getAliasFor(t.contract.code) === c.code;
    const gridOrdersOf = (rows: Trade[], found: GridMatch) => rows.filter(
        (t) =>
            mayBeWorking(t) && !unconfirmedOver(t) &&
            (t.order.custom_field === GRID_TAG || found.owned.has(t) || found.maybe.has(t)) &&
            (shownAs(t, contract) || maybeListed(t, found, contract)),
    );
    const gridOrders = gridOrdersOf(trades, matched);

    const desiredPrices = (base: number, p: FollowParams = paramsRef.current): number[] => {
        const c = contractRef.current;
        const s = sideRef.current;
        const out: number[] = [];
        const limits = sessionLimits(c);
        for (let i = 0; i < p.levels; i++) {
            const offset = p.startOff + i * p.step;
            const price = stepPrice(c, base, s === 'Buy' ? -offset : offset);
            if (price <= 0) break;
            if (limits.down > 0 && price < limits.down) break;
            if (limits.up > 0 && price > limits.up) break;
            out.push(price);
        }
        return out;
    };

    // batch: unit/quantity/side fixed at the start of a manual 鋪單 so a
    // mid-batch toggle can't change later orders after the risk check (#204)
    const placeAt = async (
        price: number,
        account: Account,
        batch: { qtyPer: number; odd: boolean; side: Action; contract: ContractInfo; sim: boolean | undefined; beforeDispatch: () => void },
    ) => {
        batch.beforeDispatch();
        recentPlace.current.set(keyOf(price), Date.now());
        const c = batch.contract;
        const p = batch;
        const s = batch.side;
        const req = {
            action: s,
            price,
            quantity: p.qtyPer,
            order_type: 'ROD' as const,
            custom_field: GRID_TAG,
        };
        const own = (order: { id: string; seqno?: string; ordno?: string }) => {
            recordGridOwner(account, order.id, instanceRef.current, { code: c.code, action: s, seqno: order.seqno, ordno: order.ordno, odd: p.odd, sim: p.sim, price,
                ...(c.target_code ? { target: c.target_code } : {}) }, sent.current);
            setSends(n => n + 1);
        };
        const trade = await (isFuturesContract(c)
            ? placeFuturesOrder(c, {
                ...req,
                price_type: 'LMT',
                octype: 'Auto',
            }, account, { beforeDispatch: batch.beforeDispatch })
            : placeStockOrder(c, {
                ...req,
                price_type: 'LMT',
                order_lot: p.odd ? 'IntradayOdd' : 'Common',
            }, account, { beforeDispatch: batch.beforeDispatch })
        ).catch((e: unknown) => {
            // 結果不確定但有編號：列表上會有這一筆，先記成自己的
            const id = unknownOrderId(e);
            if (id) own({ id });
            throw e;
        });
        const order = (trade as Trade | undefined)?.order;
        if (order?.id) own(order);
        return order?.id;
    };

    const layGrid = async () => {
        if (!armed || busy || last === null) return;
        const isContextCurrent = captureContext();
        // 整批一次確認：每一筆送出前都比對確認時的伺服器與模式，變了就停止後續
        const serverMode = captureServerMode();
        const batch = { qtyPer, odd, side, contract, serverMode, beforeDispatch: () => {
            if (!isContextCurrent()) throw Object.assign(new Error(ORDER_CONTEXT_CHANGED_MESSAGE), { tradingGateRejected: true });
            if (!serverMode()) throw Object.assign(new Error(`${SERVER_MODE_CHANGED_MESSAGE}；已停止後續鋪單`), { tradingGateRejected: true });
        } };
        const blocked = checkOrderAllowed(batch.qtyPer * levels, batch.odd ? 'IntradayOdd' : undefined);
        if (blocked) {
            notify({ kind: 'err', title: '風控阻擋', body: blocked });
            return;
        }
        const prices = desiredPrices(last);
        // 鋪單帳戶在確認前固定（#139），確認後比對，變了就整批不送
        const gridAccount = captureSelectedAccount(
            isFuturesContract(contract) ? 'F' : 'S',
        );
        if (!gridAccount) {
            notify({ kind: 'err', title: '鋪單未送出', body: '缺少有效的下單帳戶' });
            return;
        }
        if (cycleBusy.current) {
            notify({ kind: 'info', title: '鋪單未送出', body: '動態跟隨正在撤補委託，請稍後再按一次' });
            return;
        }
        // 從確認到送完都鎖住單位切換
        setBusy(true);
        laying.current = true;
        try {
            // 只有手動鋪單；動態跟隨的補單是自動的，由 pinAutoSendMode 檢查
            await ensureServerMode(serverMode, { notDone: '這批沒有送出', dialog: true });
            await sendBatch(prices, gridAccount, batch);
        } catch (e) {
            notify({ kind: 'err', title: '鋪單未送出', body: e instanceof Error ? e.message : String(e) });
        } finally {
            laying.current = false;
            setBusy(false);
        }
    };

    const sendBatch = async (
        prices: number[],
        gridAccount: Account,
        batch: { qtyPer: number; odd: boolean; side: Action; contract: ContractInfo; serverMode?: ServerModeGuard; beforeDispatch: () => void },
    ) => {
        const { qtyPer, odd, side } = batch;
        // 手動鋪單整批確認一次（動態跟隨的補單不屬手動，不再問）
        if (getRiskSettings().confirmManualOrders && prices.length > 0) {
            const priceRange = `${fmtPrice(Math.min(...prices))} ～ ${fmtPrice(
                Math.max(...prices),
            )} 限價`;
            const approved = await requestOrderConfirm({
                code: contract.code,
                name: contract.name,
                action: side,
                price: null,
                priceLabel: priceRange,
                quantity: qtyPer * prices.length,
                unit,
                note: `網格鋪單 ${prices.length} 檔 × ${qtyPer}${odd ? ' 股・盤中零股限價 ROD' : ''}`,
                accountLabel: accountConfirmLabel(gridAccount),
            }, batch.serverMode ? { serverMode: batch.serverMode } : undefined).catch((e: unknown) => {
                // 確認期間伺服器模式變更等：照實說未送出（不是取消）
                if ((e as { mutationNotStarted?: boolean } | null)?.mutationNotStarted) notify({ kind: 'err', title: '鋪單未送出', body: e instanceof Error ? e.message : String(e) });
                return false;
            });
            if (!approved) return;
        }
        if (!isSelectedAccountUnchanged(gridAccount)) {
            notify({ kind: 'err', title: '鋪單未送出', body: ACCOUNT_CHANGED_MESSAGE });
            return;
        }
        let ok = 0;
        for (const price of prices) {
            let send: GridSend | undefined;
            try {
                if (!canTrade(gridAccount) || !usableCapturedAccount(gridAccount)) {
                    throw Object.assign(new Error(`${ACCOUNT_CHANGED_MESSAGE}；已停止後續鋪單`), { tradingGateRejected: true });
                }
                send = { account: gridAccount, contract: batch.contract, side, odd, price, quantity: qtyPer, sim: knownServerInfo()?.simulation };
                const id = await placeAt(price, gridAccount, { ...batch, sim: send.sim, beforeDispatch: () => {
                    batch.beforeDispatch();
                    if (!canTrade(gridAccount) || !usableCapturedAccount(gridAccount) || !isSelectedAccountUnchanged(gridAccount)) {
                        throw Object.assign(new Error(ACCOUNT_CHANGED_MESSAGE), { tradingGateRejected: true });
                    }
                } });
                if (!id) markUnsure(send, false);
                ok += 1;
            } catch (e) {
                // 結果不確定就停止後續鋪單：先對帳，不在閘道異常時繼續送
                const what = send && classifyOrderError(e) === 'unknown' ? sendText(send, gridAccount) : `@${fmtPrice(price)} `;
                if (reportOrderError(`鋪單 ${what}`, e, notify) === 'unknown') {
                    if (send && !unknownOrderId(e)) markUnsure(send, false);
                    break;
                }
                // 金鑰沒有交易權限（403）：其餘價位也會被擋，不再逐筆送
                if (isNoTradePermissionError(e)) break;
                if ((e as { tradingGateRejected?: boolean })?.tradingGateRejected) break;
            }
        }
        notify({
            kind: ok === prices.length ? 'ok' : 'info',
            title: '🧱 鋪單完成',
            body: `${contract.code} ${odd ? '零股' : ''}${side === 'Buy' ? '買' : '賣'}邊 ${ok}/${prices.length} 筆`,
        });
        onChangedRef.current?.();
    };

    // 全撤只撤「本面板擁有、目前單位、目前帳戶」的網格單（#204）。按鈕上的
    // 筆數只是提示；實際要撤的清單在按下時依當下帳戶重新計算
    const ownRows = (account: Account | null | undefined, rows: Trade[], owned: typeof matched.owned) =>
        !account ? [] : rows.filter(
            (t) =>
                owned.get(t)?.owner === instanceId &&
                isOddLot(t.order.order_lot) === odd &&
                accountMatches(accountOf(t), account),
        );
    const ownOrders = (account: Account | null | undefined, rows = gridOrders, owned = matched.owned) =>
        ownRows(account, rows, owned).filter(t => shownAs(t, contract));
    // 全撤不刪、但要說出來的：用另一個代碼列出的（只是可能的也算），和還是空白佔位的
    const notCancelled = (account: Account, rows: Trade[], m: GridMatch) => {
        const at = rows.filter(t => (mayBeWorking(t) || isBlank(t, m)) && !unconfirmedOver(t)
            && isOddLot(t.order.order_lot) === odd && accountMatches(accountOf(t), account) && maybeListed(t, m, contract));
        const sure = at.filter(t => m.owned.get(t)?.owner === instanceId);
        const toCheck = new Set([...at.map(t => maybeOwn(t, m, instanceId, contract)), ...m.unsettled(account, instanceId, contract).filter(e => e.odd === undefined || e.odd === odd)]
            .flatMap(e => e ? [e.key] : []));
        return {
            elsewhere: sure.filter(t => !shownAs(t, contract)).length + toCheck.size,
            blank: sure.filter(t => shownAs(t, contract) && isBlank(t, m)).length,
        };
    };
    // re-render on account changes so the count follows the current account
    useAccounts();
    const accountPrompt = lastConfirmedMode() === undefined ? '帳戶載入中' : '請選擇帳戶';
    const shownAccount = captureSelectedAccount(futures ? 'F' : 'S');
    const ownGrid = ownOrders(shownAccount);
    const otherGrid = gridOrders.length - ownGrid.length;
    // 全撤撤不到的：找不到的、結果不確定的。有這些時不能說都撤完了
    const shownNot = shownAccount && notCancelled(shownAccount, trades, matched);
    const unmatched = shownAccount && shownNot ? matched.missing(shownAccount, instanceId, contract).length + shownNot.elsewhere + shownNot.blank : 0;
    const unsureLaid = (account: Account) => unsureNow(account, contract).filter(u => u.send.odd === odd).length;
    const cancelGrid = async () => {
        const account = captureSelectedAccount(futures ? 'F' : 'S');
        if (!account) {
            const eligible = getAccountState().accounts.some(a => a.account_type === (futures ? 'F' : 'S') && canTrade(a));
            notify({ kind: 'err', title: '鋪單全撤未執行', body: eligible ? accountPrompt : '無可用帳戶' });
            return;
        }
        setBusy(true);
        // 先停跟隨，送到一半的那一筆有結果後才算要撤哪些
        setFollow(false);
        for (let i = 0; cycleBusy.current && i < 100; i += 1) await new Promise(resolve => setTimeout(resolve, 100));
        const now = () => {
            const m = matchGridOrders(tradesRef.current, sent.current);
            return { own: ownOrders(account, gridOrdersOf(tradesRef.current, m), m.owned), ...notCancelled(account, tradesRef.current, m), missing: m.missing(account, instanceId, contract) };
        };
        try {
            const targets = now().own;
            const asked = new Set(targets.map(t => t.order.id));
            const results = targets.length
                ? await cancelEligible(targets, ids => cancelOrders(ids, undefined, undefined, undefined, () => notify(CANCEL_ALL_WAITING_NOTICE)))
                : [];
            const after = now();
            const later = after.own.filter(t => !asked.has(t.order.id)).length;
            const left = [
                after.missing.length > 0 && `${after.missing.length} 筆本面板送出的委託在委託列表找不到，沒有刪除`,
                after.elsewhere > 0 && `${after.elsewhere} 筆本面板送出的委託在列表上是另一個合約代碼，沒有刪除`,
                after.blank > 0 && `${after.blank} 筆本面板送出的委託還沒有確定的狀態，沒有刪除`,
                later > 0 && `${later} 筆在全撤期間才出現，沒有刪除`,
                unsureLaid(account) > 0 && `${unsureLaid(account)} 筆鋪單送出的結果不確定，可能還在`,
                cycleBusy.current && '跟隨送出的最後一筆還沒有結果',
            ].filter((x): x is string => !!x);
            const warning = left.length ? `${left.join('；')}。請到委託面板按「更新」核對並刪單。` : '';
            const summary = cancellationSummary(results);
            if (targets.length === 0 && !warning) notify({ kind: 'info', title: '鋪單全撤', body: '目前帳戶與單位沒有本面板送出的在途鋪單' });
            else notify({
                kind: warning ? 'err' : summary.kind,
                title: warning ? '鋪單沒有全部撤完' : '🧹 鋪單全撤',
                body: `${targets.length ? summary.body : ''}${warning}`,
            });
        } finally {
            setBusy(false);
        }
        onChangedRef.current?.();
    };

    // 動態跟隨: periodically diff the working grid against the desired
    // ladder around the CURRENT price; cancel strays, place missing —
    // capped per cycle so a fast market can't burst orders
    useEffect(() => {
        if (!follow || !armed) return;
        // 跟隨啟動時固定商品、帳戶與交易單位；等待回應期間切換或清理
        // 會讓整個週期失效，每次 dispatch 也必須重新核對。
        let active = true;
        const isContextCurrent = captureContext();
        const followContract = contractRef.current;
        const followOdd = paramsRef.current.odd;
        const followed = followedRef.current;
        if (!followed) return;
        const followAccount = captureSelectedAccount(
            isFuturesContract(contractRef.current) ? 'F' : 'S',
        );
        const stop = (body: string) => {
            if (!active) return;
            active = false;
            if (stopFollowRef.current?.stop === stop) stopFollowRef.current = null;
            setFollow(false);
            notify({ kind: 'err', title: '鋪單跟隨已停止', body });
        };
        // 等回應時這一輪已經停了，使用者可能又啟動了跟隨：同一個帳戶、實際合約與環境的也停掉（不分買賣邊
        // 與單位，寧可多停一次）。環境用那個跟隨啟動時確認的，現在可能暫時未知。沒有這樣的就回 false
        const stopSameScope = (send: GridSend, body: string) => {
            const running = stopFollowRef.current;
            if (!running || !(active || sameGridScope(send, { ...running, sim: running.sim ?? knownServerInfo()?.simulation }))) return false;
            running.stop(body);
            return true;
        };
        if (!followAccount) {
            stop('缺少有效的下單帳戶');
            return;
        }
        stopFollowRef.current = { stop, account: followAccount, contract: followContract, sim: knownServerInfo()?.simulation };
        setFollowAccountShown(followAccount);
        missingSince.current.clear();
        // 換時段就停：新時段的第一筆成交可能離很遠，不自動照它撤補，由使用者重新啟動
        const until = nextSessionChange(followContract.security_type);
        const sessionOver = () => {
            if (Date.now() < until) return false;
            stop('交易時段已經換了，跟隨不會延續到新的時段；要繼續請重新啟動');
            return true;
        };
        // 模式未知時整輪暫停（不撤也不補，梯子留在原處）；換成另一個模式就停止
        const mode = pinAutoSendMode(state => {
            if (state === 'changed') stop(AUTO_SEND_MODE_CHANGED);
            else if (active) setFollowPaused(state === 'unknown');
        });
        setFollowPaused(mode.state() === 'unknown');
        const timer = setInterval(async () => {
            if (!active || sessionOver()) return;
            // 模式未知時委託列表會先清空：恢復後重新計時
            if (mode.state() !== 'same') { missingSince.current.clear(); mode.ask(); return; }
            if (cycleBusy.current || laying.current) return;
            const untold = unsureNow(followAccount, followContract).filter(u => !u.told);
            if (untold.length > 0) {
                setUnsureAll(unsureRef.current.map(u => untold.includes(u) ? { ...u, told: true } : u));
                stop(`${sendText(untold[0]!.send, followAccount)}${untold.length > 1 ? `等 ${untold.length} 筆` : ''}送出的結果不確定，可能已成立，沒有再補單。請先到委託面板按「更新」核對；確認後可以重新啟動，那一檔不會再送`);
                return;
            }
            const base = lastRef.current;
            if (base === null) return;
            // 檔位與數量用啟動時的參數，單位／方向每個週期固定（#204）；進行中
            // 若使用者改了任何一項就立刻停止，不以新的內容送出任何一筆
            const cycle = { qtyPer: followed.qtyPer, odd: paramsRef.current.odd, side: sideRef.current };
            if (cycle.odd !== followOdd) return;
            const changed = () => {
                if (!active || sessionOver() || mode.state() !== 'same') return true;
                if (!isContextCurrent() || paramsRef.current.odd !== cycle.odd || sideRef.current !== cycle.side) {
                    stop(ORDER_CONTEXT_CHANGED_MESSAGE);
                    return true;
                }
                const param = followParamChanged();
                if (param) {
                    stop(followChangedMessage(param));
                    return true;
                }
                if (!isSelectedAccountUnchanged(followAccount)) {
                    stop(ACCOUNT_CHANGED_MESSAGE);
                    return true;
                }
                return false;
            };
            const beforeDispatch = () => {
                if (changed()) throw Object.assign(new Error(ORDER_CONTEXT_CHANGED_MESSAGE), { tradingGateRejected: true, mutationNotStarted: true });
                if (!canTrade(followAccount) || !usableCapturedAccount(followAccount)) {
                    stop('跟隨啟動時的帳戶已不可用');
                    throw Object.assign(new Error(ACCOUNT_CHANGED_MESSAGE), { tradingGateRejected: true, mutationNotStarted: true });
                }
            };
            if (changed()) return;
            if (!usableCapturedAccount(followAccount)) {
                stop('跟隨啟動時的帳戶已不可用');
                return;
            }
            cycleBusy.current = true;
            try {
                const desired = new Set(desiredPrices(base, followed).map(keyOf));
                const c = followContract;
                const found = matchGridOrders(tradesRef.current, sent.current);
                const { owned, maybe, missing, unsettled } = found;
                // 自己送的單一定要在委託列表看得到，才知道哪些檔位已經有了。看不到就不補；
                // 一直看不到就停止，不能當成缺單再送一次
                const lost = missing(followAccount, instanceRef.current, c);
                for (const id of [...missingSince.current.keys()]) if (!lost.some(e => e.key === id)) missingSince.current.delete(id);
                for (const e of lost) if (!missingSince.current.has(e.key)) missingSince.current.set(e.key, Date.now());
                if (lost.some(e => Date.now() - missingSince.current.get(e.key)! >= RECENT_MS)) {
                    stop(`有 ${lost.length} 筆本面板送出的委託在委託列表找不到，沒有再補單。請到委託面板按「更新」核對並刪單；列表上仍找不到時，這個時段不能再用跟隨`);
                    return;
                }
                // 沒有標記也沒有記錄、價格和這一檔相同的期權委託：可能是認不出來的鋪單，
                // 那一檔不再送（只避免重複，不會撤它）
                const looksLaid = (t: Trade) => futures && !t.order.custom_field;
                const same = tradesRef.current.filter(
                    (t) =>
                        (mayBeWorking(t) || isBlank(t, found)) && !unconfirmedOver(t) &&
                        (t.order.custom_field === GRID_TAG || owned.has(t) || maybe.has(t) || looksLaid(t)) &&
                        t.order.action === cycle.side &&
                        isOddLot(t.order.order_lot) === followOdd &&
                        accountMatches(accountOf(t), followAccount) &&
                        maybeListed(t, found, c),
                );
                // 撤單／取代只動確定是本面板在這個環境、這個實際合約送出的單；沒有擁有者的
                // 網格單只用來避免重複補單，其他面板的單完全不看
                const own = same.filter(t => mayBeWorking(t) && (owned.get(t)?.owner === instanceRef.current || !!maybeOwn(t, found, instanceRef.current, c)));
                const sim = knownServerInfo()?.simulation;
                const mine = own.filter(t => {
                    const sure = owned.get(t);
                    return !!sure && shownAs(t, c) && isSurelyOwn(sure, t.contract, c, sim);
                });
                // 該刪卻不能確定的：不刪，也不能多補一檔
                const doubtful = own.filter(t => !mine.includes(t) && !desired.has(keyOf(t.status.modified_price || t.order.price)));
                if (doubtful.length > 0) {
                    stop(`有 ${doubtful.length} 筆本面板送出的委託無法確認是目前的合約或環境，沒有自動刪除，也沒有再補單。請到委託面板核對並刪單，再重新啟動`);
                    return;
                }
                const counted = same.filter(t => {
                    const owner = owned.get(t)?.owner;
                    return owner === undefined || owner === instanceRef.current;
                });
                const have = new Set(
                    counted.map((t) =>
                        keyOf(t.status.modified_price || t.order.price),
                    ),
                );
                for (const { send } of unsureNow(followAccount, c)) if (send.side === cycle.side && send.odd === cycle.odd) have.add(keyOf(send.price));
                // 列表上只有「可能」的那一列：原本那一檔仍待核對，不送
                for (const e of unsettled(followAccount, instanceRef.current, c)) if (e.action === cycle.side && e.odd === cycle.odd) have.add(keyOf(e.price!));
                let ops = 0;
                let refused = false;
                for (const t of mine) {
                    if (ops >= MAX_OPS_PER_CYCLE || changed()) break;
                    if (!canTrade(followAccount) || !usableCapturedAccount(followAccount)) { stop('跟隨啟動時的帳戶已不可用'); return; }
                    const k = keyOf(t.status.modified_price || t.order.price);
                    if (!desired.has(k) && !unresolvedCancels.current.has(t.order.id)) {
                        ops += 1;
                        if (isSharedOrder(t)) { stop(SHARED_ORDER_REASON); return; }
                        const denied = await cancelOrder(t.order.id, { beforeSend: beforeDispatch }).then(() => false, (error: unknown) => {
                            // 403：金鑰沒有交易權限，sw 擋下、委託仍在；重試不會好 → 停止跟隨。
                            // 先於 mutationNotStarted 判斷：刪單前回讀委託被 403 擋下也會帶這個旗標
                            if (error instanceof SharedOrderError) { stop(error.message); return false; }
                            if (isNoTradePermissionError(error)) return true;
                            // A refusal before sending may be retried next
                            // cycle; anything else may have reached the broker.
                            if ((error as { mutationNotStarted?: unknown } | null)?.mutationNotStarted === true) { refused = true; return false; }
                            unresolvedCancels.current.add(t.order.id);
                            notify({
                                kind: 'err',
                                title: '鋪單跟隨：刪單未確認',
                                body: `${t.contract.code} @${fmtPrice(t.status.modified_price || t.order.price)}：${error instanceof Error ? error.message : String(error)}。此筆不再自動處理，確認前不補新的檔位；請手動更新委託核對`,
                            });
                            return false;
                        });
                        if (denied) { stop(NO_TRADE_PERMISSION_TEXT); return; }
                    }
                }
                const now = Date.now();
                for (const [k, ts] of recentPlace.current) {
                    if (now - ts > RECENT_MS) recentPlace.current.delete(k);
                }
                // one of ours may still work outside the range: another level
                // now would be one order too many (#654)
                const held = refused || lost.length > 0 || mine.some(t => unresolvedCancels.current.has(t.order.id));
                for (const k of held ? [] : desired) {
                    if (ops >= MAX_OPS_PER_CYCLE || changed()) break;
                    if (!canTrade(followAccount) || !usableCapturedAccount(followAccount)) { stop('跟隨啟動時的帳戶已不可用'); return; }
                    // skip levels visible in trades OR placed moments ago
                    // (the poll hasn't caught up — re-placing would double)
                    if (!have.has(k) && !recentPlace.current.has(k)) {
                        // 風控鎖／單筆上限／當日虧損上限同樣擋自動補單
                        const blocked = checkOrderAllowed(cycle.qtyPer, cycle.odd ? 'IntradayOdd' : undefined);
                        if (blocked) {
                            stop(blocked);
                            break;
                        }
                        ops += 1;
                        let id: string | undefined;
                        // 回應可能很晚：帳戶、合約與環境都用送出時的
                        const send: GridSend = { account: followAccount, contract: c, side: cycle.side, odd: cycle.odd, price: Number(k), quantity: cycle.qtyPer, sim: knownServerInfo()?.simulation };
                        const failure = await placeAt(Number(k), followAccount, { ...cycle, contract: c, sim: send.sim, beforeDispatch }).then(x => { id = x; return null; }, (e: unknown) => e);
                        if (failure === null && !id) {
                            markUnsure(send, true);
                            const sentText = `${sendText(send, followAccount)}已送出，但伺服器沒有回委託編號，之後認不出這一筆`;
                            if (!stopSameScope(send, `${sentText}，已停止跟隨；請到委託面板核對`)) {
                                notify({ kind: 'err', title: '鋪單跟隨：沒有委託編號', body: `${sentText}；請到委託面板核對` });
                            }
                            break;
                        }
                        // 送出前模式變成未知：沒有送，恢復後要能馬上補這一檔
                        if (failure !== null && mode.state() === 'unknown' && (failure as { mutationNotStarted?: unknown }).mutationNotStarted === true) recentPlace.current.delete(k);
                        // 金鑰沒有交易權限（403）：之後每輪都會被擋，停止跟隨並說明
                        if (failure !== null && isNoTradePermissionError(failure)) { stop(NO_TRADE_PERMISSION_TEXT); return; }
                        // 結果不確定：委託可能已成立。停止跟隨，不然 recentPlace 過期後會把它當成缺單再補一次
                        if (failure !== null && classifyOrderError(failure) === 'unknown') {
                            if (!unknownOrderId(failure)) markUnsure(send, true);
                            reportOrderError(`鋪單跟隨 ${sendText(send, followAccount)}`, failure, notify);
                            stopSameScope(send, `${sendText(send, followAccount)}結果不確定，已停止跟隨；請先核對委託`);
                            break;
                        }
                    }
                }
                if (ops > 0) onChangedRef.current?.();
            } finally {
                cycleBusy.current = false;
            }
        }, FOLLOW_INTERVAL_MS);
        return () => {
            active = false;
            stopFollowRef.current = null;
            clearInterval(timer);
            mode.stop();
            setFollowPaused(false);
            setFollowAccountShown(null);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [follow, armed, contract.code, futures, lot]);

    // 參數一變更就停，不等下一輪：改了又改回也算變更
    useEffect(() => {
        const param = followParamChanged();
        if (param) stopFollowRef.current?.stop(followChangedMessage(param));
    }, [startOff, levels, step, qtyPer]);

    const preview = last !== null ? desiredPrices(last) : [];
    const numField = (
        label: string,
        value: number,
        set: (v: number) => void,
        min: number,
        max: number,
    ) => (
        <div className={styles.fieldRow}>
            <span className={styles.fieldLabel}>{label}</span>
            <button
                className={styles.stepBtn}
                onClick={() => set(Math.max(min, value - 1))}
            >
                −
            </button>
            <input
                className={styles.numInput}
                value={value}
                inputMode='numeric'
                onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isInteger(v) && v >= min && v <= max) set(v);
                }}
            />
            <button
                className={styles.stepBtn}
                onClick={() => set(Math.min(max, value + 1))}
            >
                ＋
            </button>
        </div>
    );

    return (
        <div className={styles.body}>
            <div className={styles.sideTabs}>
                <button
                    className={styles.buyTab[side === 'Buy' ? 'on' : 'off']}
                    onClick={() => {
                        setSide('Buy');
                        setFollow(false);
                    }}
                >
                    買進鋪單
                </button>
                <button
                    className={styles.sellTab[side === 'Sell' ? 'on' : 'off']}
                    onClick={() => {
                        setSide('Sell');
                        setFollow(false);
                    }}
                >
                    賣出鋪單
                </button>
            </div>

            {numField('起始檔距', startOff, setStartOff, 1, 50)}
            {numField('檔數', levels, setLevels, 1, MAX_LEVELS)}
            {numField('間隔(檔)', step, setStep, 1, 10)}
            {!futures && (
                <div className={styles.fieldRow}>
                    <span className={styles.fieldLabel} id={unitLabelId}>單位</span>
                    <div className={styles.segGroup} role="radiogroup" aria-labelledby={unitLabelId}>
                        {([
                            ['Common', '整股'],
                            ['IntradayOdd', '盤中零股'],
                        ] as const).map(([value, label]) => (
                            <button
                                key={value}
                                className={styles.seg[lot === value ? 'on' : 'off']}
                                role="radio"
                                aria-checked={lot === value}
                                disabled={busy}
                                title={value === 'IntradayOdd' ? '盤中零股：每檔以股計（1～999 股），限價 ROD、僅現股' : '整股以張計'}
                                onClick={() => {
                                    if (lot === value) return;
                                    lotPreferences.current.set(contract.code, value);
                                    saveOrderLotPreference('grid', contract, value);
                                    setLot(value);
                                    setQtyPer(1);
                                    setFollow(false);
                                }}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                </div>
            )}
            {numField(`每檔量(${unit})`, qtyPer, setQtyPer, 1, odd ? ODD_LOT_MAX_SHARES : 99)}

            {preview.length > 0 && (
                <span className={styles.costRow}>
                    預覽：{fmtPrice(preview[0])} ~{' '}
                    {fmtPrice(preview[preview.length - 1])}（{preview.length}{' '}
                    檔 × {qtyPer} {unit}{odd ? '・盤中零股限價' : ''}）
                </span>
            )}

            {waitingTrade && (
                <span className={styles.costRow}>
                    {night
                        ? '夜盤還沒有成交，日盤的參考價不能當鋪單基準；有成交後就能鋪單'
                        : '還沒有今天的參考價，也還沒有成交；有成交後就能鋪單'}
                </span>
            )}

            <button
                className={flash.armBtn[armed ? 'on' : 'off']}
                onClick={() => {
                    setArmed((a) => !a);
                    if (armed) setFollow(false);
                }}
            >
                {armed ? (
                    <>
                        <Zap size={10} style={{ verticalAlign: '-1px' }} /> 已解鎖
                    </>
                ) : (
                    '解鎖鋪單'
                )}
            </button>

            <div className={styles.fieldRow}>
                <button
                    className={
                        styles.execBtn[side === 'Buy' ? 'buy' : 'sell']
                    }
                    style={{ flex: 1 }}
                    disabled={!armed || busy || last === null || !live || !shownAccount}
                    onClick={() => void layGrid()}
                >
                    {!live
                        ? '⚠ 未連線'
                        : !shownAccount ? accountPrompt
                        : waitingOdd
                          ? '等待零股行情'
                          : waitingTrade
                          ? night ? '等待夜盤成交' : '等待成交'
                          : busy
                          ? '處理中…'
                          : `鋪 ${preview.length} 檔`}
                </button>
                <button
                    className={flash.cancelAllBtn}
                    disabled={busy || (ownGrid.length === 0 && unmatched === 0 && (!shownAccount || unsureLaid(shownAccount) === 0))}
                    title={otherGrid > 0 ? `只撤本面板目前單位與帳戶的鋪單；另有 ${otherGrid} 筆其他鋪單請在委託面板處理` : '撤掉本面板送出的鋪單'}
                    onClick={() => void cancelGrid()}
                >
                    全撤 {ownGrid.length > 0 ? ownGrid.length : ''}
                </button>
            </div>

            <button
                className={flash.followBtn[follow ? 'on' : 'off']}
                disabled={!armed || (!follow && !shownAccount)}
                title='價格移動時自動撤舊補新，維持與現價的相對距離'
                onClick={() => {
                    if (!follow) followedRef.current = { startOff, levels, step, qtyPer };
                    setFollow((f) => !f);
                }}
            >
                {follow ? (
                    <>
                        <RefreshCw size={10} style={{ verticalAlign: '-1px' }} />{' '}
                        {followPaused ? '動態跟隨暫停中' : '動態跟隨中（每 2.5s 校正）'}
                    </>
                ) : (
                    '動態跟隨現價'
                )}
            </button>
            {follow && followPaused && (
                <span className={styles.costRow} role='status'>
                    <span className={panel.statusText.err}>
                        還無法確認伺服器是模擬還是正式環境，先不撤也不補；確認和啟動時相同後會自動繼續
                    </span>
                </span>
            )}
            {follow && followAccountShown && (
                <span className={styles.costRow} title='動態跟隨啟動時固定的下單帳戶'>
                    跟隨帳戶 {followAccountShown.broker_id}-{maskAccountId(followAccountShown.account_id, priv)}
                </span>
            )}

            {gridOrders.length > 0 && (
                <span className={styles.costRow}>
                    在途鋪單：
                    {gridOrders
                        .map(
                            (t) =>
                                `${isOddLot(t.order.order_lot) ? '零' : ''}${t.order.action === 'Buy' ? '買' : '賣'}${fmtPrice(
                                    t.status.modified_price || t.order.price,
                                )}`,
                        )
                        .join(' · ')}
                </span>
            )}

            <span className={styles.costRow}>
                <span className={panel.statusText.err}>
                    ⚠ 鋪單會一次送出多筆委託；動態跟隨會自動撤補，請確認風控上限並自行承擔風險
                </span>
            </span>
        </div>
    );
}
