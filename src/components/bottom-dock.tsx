import { canTrade } from '../lib/account-tradable';
import { remainingWorkingOrderQuantity } from '../lib/working-order-quantity';
// src/components/bottom-dock.tsx — positions / orders / account tabs.
// 標題列常駐：帳戶範圍選單、合併｜分帳戶切換、市場篩選 chips、摘要列；
// 持倉/委託表本體在 bottom-dock-positions.tsx / bottom-dock-orders.tsx、
// 帳務/交割 tab 在 bottom-dock-account.tsx

import { useEffect, useState } from 'react';
import { AsyncStatus } from './async-status';
import { RefreshButton } from './refresh-button';
import {
    ensureAccounts,
    selectAccount,
    useAccounts,
} from '../lib/account-store';
import { UNSIGNED_LABEL, UNSIGNED_TITLE } from '../lib/account-signing';
import {
    maskAccountId,
    maskMoney,
    usePrivacyMode,
    usePrivacyMoney,
} from '../lib/privacy';
import { getTradingState, RECONCILE_REASON_LABELS, refreshTradingState, useTradingState, type ReconcileReason } from '../lib/trading-state';
import { queryDisplayState } from '../lib/query-display-state';

// 待對帳 names its distinct causes (#85); the tooltip keeps the full messages.
function reconcileLabel(reasons: readonly ReconcileReason[] | undefined) {
    const labels = (reasons ?? []).map(r => RECONCILE_REASON_LABELS[r]).filter(Boolean);
    if (!labels.length) return '待對帳';
    return `待對帳：${labels.slice(0, 2).join('、')}${labels.length > 2 ? ` 等 ${labels.length} 項` : ''}`;
}
import type { Trade } from '../lib/types/order';
import type {
    AccountBalance,
    AccountedPosition,
    Margin,
} from '../lib/types/portfolio';
import { fmtMoney, fmtSigned } from '../lib/utils/format';
import { vars } from '../theme.css';
import { AccountPane, UsAccountSection, UsTodayPnlSection, type AccountRefreshControls } from './bottom-dock-account';
import type { UsAccountQueryStatus } from './us-account-panels';
import { OrdersPane } from './bottom-dock-orders';
import { useUsDockSummary } from './bottom-dock-us';
import { refreshUsPositions, refreshUsTrades } from '../lib/us/us-trading-state';
import { requestUsAccountRefresh } from '../lib/us/us-account-batch';
import { decIsPositive as decIsPositiveText, fmtDec } from '../lib/us/decimal';
import { PositionsPane } from './bottom-dock-positions';
import {
    isStockPosition,
    positionAccountRef,
    positionMarket,
    refKey,
    tradeAccountRef,
    tradeMarket,
    useDockPref,
    dockScopeKey,
    MARKET_FILTERS,
    usInScope,
    usOnlyScope,
    type MarketFilter,
    type ViewMode,
} from './bottom-dock-shared';
import * as styles from './bottom-dock.css';
import * as c from './controls.css';
import * as panel from './panel.css';
import { Segmented, Tabs } from '../ui';
import { useOpenOrdersTabRequest } from '../lib/dock-events';
import { useDockTabRequest } from '../lib/shortcuts/panels';
import { useLastingQuery } from '../hooks/use-lasting-query';

type TabKey = 'positions' | 'orders' | 'account';

// 帳戶範圍選單的類別前綴；H（複委託）沿用 dock 分帳戶標題的 [美]
const SCOPE_TAG: Record<string, string> = { S: '[證]', F: '[期]', H: '[美]' };

export function BottomDock({
    positions,
    trades,
    balance,
    margin,
    onTradesChanged,
    onSelectCode,
}: {
    positions: AccountedPosition[];
    trades: Trade[];
    balance?: AccountBalance;
    margin?: Margin;
    onTradesChanged: () => void;
    onSelectCode: (code: string) => void;
}) {
    const portfolio = useTradingState();
    const [tab, setTab] = useState<TabKey>('positions');
    // 待確認卡「開啟委託查詢」(#201 ③)：委託分頁、全部狀態與帳戶、更新一次
    const [showAllOrders, setShowAllOrders] = useState(0);
    const [accountRefresh, setAccountRefresh] = useState<AccountRefreshControls | null>(null);
    const [usAccountStatus, setUsAccountStatus] = useState<UsAccountQueryStatus | null>(null);
    const positionsQuery = useLastingQuery(portfolio.queries.positions);
    const positionsStatus = queryDisplayState(positionsQuery);
    // 持倉只因券商暫時性／未開放失敗、沒有其他待對帳原因時，空表顯示灰字而非紅字
    const positionsFailure = positionsQuery.failure && positionsQuery.reasons.every(r => r === 'query-failed')
        ? positionsQuery.failure : null;
    const ordersQuery = useLastingQuery(portfolio.queries.orders);
    const queryStatus = { positions: positionsQuery, orders: ordersQuery, account: portfolio.queries.account }[tab];
    const ordersStatus = queryDisplayState(ordersQuery);
    // 操作通知已呈現改刪單結果；不在委託表重複常駐通用提示。
    const queryError = tab === 'orders'
        && queryStatus.error === '刪單／改單結果待確認；請手動更新委託，不要自動重送'
        ? null : queryStatus.error;
    useDockTabRequest(setTab);
    const tabLabel = { positions: '持倉', orders: '委託', account: '帳務' }[tab];
    const refreshTab = () => {
        void refreshTradingState(tab);
        if (tab === 'account') void accountRefresh?.refresh();
        // 美股列併在同一張表：同一顆更新按鈕也更新美股
        if (us.shown && tab === 'orders') void refreshUsTrades();
        if (us.shown && tab === 'positions') void refreshUsPositions();
        // 帳務分頁的美股餘額／交割也跟著同一顆更新
        if (us.shown && tab === 'account') requestUsAccountRefresh();
    };
    const { accounts, selectedStock, selectedFutures } = useAccounts();
    useEffect(ensureAccounts, []);
    const priv = usePrivacyMode();
    const privMoney = usePrivacyMoney();
    const [mode, setMode] = useDockPref<ViewMode>(
        'mode',
        ['merged', 'grouped'],
        'merged',
    );
    const [market, setMarket] = useDockPref<MarketFilter>(
        'market',
        MARKET_FILTERS,
        'all',
    );
    // 帳戶範圍：'' = 全部帳戶，S/F 為 broker_id-account_id，H（美股複委託）為
    // H:broker_id-account_id（dockScopeKey；H 和 S 可能共用帳號，要帶類別）。
    // scope 選項/持倉 fan-out 使用可交易帳戶；被擋的帳戶（issue #16）
    // 另外灰字列出。模擬模式允許未簽署帳戶。
    const [scope, setScope] = useState('');
    useOpenOrdersTabRequest(() => {
        setTab('orders');
        setMarket('all');
        setScope('');
        setShowAllOrders(n => n + 1);
        void refreshTradingState('orders'); // same as the dock's own 更新委託
    });
    const scopable = accounts.filter(
        (a) => a.account_type === 'S' || a.account_type === 'F' || a.account_type === 'H',
    );
    const tradable = scopable.filter(canTrade);
    const unsigned = scopable.filter((a) => !canTrade(a));
    const scopeSelected = tradable.find((a) => dockScopeKey(a) === scope) ?? null;
    // A missing individual scope must not broaden into 全部帳戶.
    const missingScope = !!scope && !scopeSelected;
    // 台股帳務／摘要用的範圍帳戶（選 H 帳戶時台股區塊不顯示，見 usOnly）
    const scopeAccount = scopeSelected?.account_type === 'H' ? null : scopeSelected;
    // 範圍或 chip 只看美股：台股摘要與帳務區塊不顯示
    const usOnly = usOnlyScope(market, scope);
    const refreshing = portfolio.loading || (tab === 'account' && (!!accountRefresh?.loading || (usOnly && !!usAccountStatus?.loading)));
    // 只看美股時台股查詢狀態不影響計數與空表（台股列本來就不顯示）
    const posStatus = usOnly ? 'ready' : positionsStatus;
    const ordStatus = usOnly ? 'ready' : ordersStatus;
    const fallback = { stock: selectedStock, futures: selectedFutures };

    // 計數器必須跟委託清單看同一份（市場/帳戶範圍過濾後）— 否則
    // 「[0/4] 但清單顯示無委託」自相矛盾（issue #19）
    const scopedTrades = trades.filter((t) => {
        if (market !== 'all' && tradeMarket(t) !== market) return false;
        if (scope) return refKey(tradeAccountRef(t, fallback)) === scope;
        return true;
    });
    const activeOrders = scopedTrades.filter((t) =>
        remainingWorkingOrderQuantity(t) > 0,
    ).length;

    // 美股（H 帳戶）列併入委託／持倉表、計數併入分頁標籤；損益不併：台幣與美元分開顯示
    const us = useUsDockSummary(market, scope);
    // 切到持倉分頁時查一次美股庫存（原本由獨立區段掛載時觸發）
    useEffect(() => {
        if (tab === 'positions' && us.has) void refreshUsPositions();
    }, [tab, us.has]);
    const usPositions = us.shown ? us.positions ?? 0 : 0;
    const usPending = us.shown && us.positions === null;
    // ---- 摘要列：scope＋市場篩選後的彙總；持倉計數也看同一份（issue #19、#502） ----
    const sumRows = positions.filter((p) => {
        if (market !== 'all' && positionMarket(p) !== market) return false;
        if (scope) return refKey(positionAccountRef(p, fallback)) === scope;
        return true;
    });
    const posCount = sumRows.length + usPositions;
    const ordActive = activeOrders + (us.shown ? us.activeOrders : 0);
    const ordTotal = scopedTrades.length + (us.shown ? us.totalOrders : 0);
    const tabs: { value: TabKey; label: string }[] = [
        { value: 'positions', label: `持倉 Positions [${missingScope ? '—' : posStatus === 'ready' && !usPending ? posCount : posCount > 0 ? `${posCount}+` : '…'}]` },
        {
            value: 'orders',
            label: `委託 Orders [${missingScope ? '—' : ordStatus === 'ready' ? `${ordActive}/${ordTotal}` : ordTotal > 0 ? `${ordActive}/${ordTotal}+` : '…'}]`,
        },
        { value: 'account', label: '帳務/交割 Account' },
    ];

    const totalPnl = sumRows.reduce((s, p) => s + p.pnl, 0);
    const stockRows = sumRows.filter(isStockPosition);
    const hasFutRows = sumRows.length !== stockRows.length;
    const stockValue = stockRows.reduce(
        (s, p) =>
            s + (p.direction === 'Sell' ? -1 : 1) * p.last_price * p.quantity,
        0,
    );
    const stockCost = stockRows.reduce(
        (s, p) => s + p.price * p.quantity,
        0,
    );
    // 期貨是保證金交易、無成本基礎 — 只有純股票視圖才給報酬率%
    const pnlPct =
        !hasFutRows && stockCost > 0 ? (totalPnl / stockCost) * 100 : null;
    const pnlDir = totalPnl > 0 ? 'up' : totalPnl < 0 ? 'down' : 'flat';
    // 期貨帳戶指標只在範圍含期貨帳戶時顯示
    const showFut =
        !usOnly &&
        market !== 'S' &&
        (scope === '' || scopeAccount?.account_type === 'F') &&
        !!margin;
    // margin 全 0（模擬帳戶）或沒押保證金時 risk_indicator=0 不代表「快被
    // 斷頭」— 顯示 — 且不上色；真的有部位才照 <100% 紅 / <200% 琥珀
    const riskMeaningful =
        !!margin && margin.initial_margin > 0 && margin.risk_indicator > 0;
    const riskColor =
        margin && riskMeaningful
            ? margin.risk_indicator < 100
                ? vars.color.danger
                : margin.risk_indicator < 200
                  ? vars.color.warning
                  : undefined
            : undefined;

    // ---- 標題列狀態：只看美股時用美股自己的查詢狀態，不顯示台股查詢的時間與待對帳 ----
    const usQuery = tab === 'positions'
        ? { updatedAt: us.state.positionsUpdatedAt, problem: us.state.positionsStatus === 'error' ? us.state.positionsError : null }
        : tab === 'orders'
          ? { updatedAt: us.state.updatedAt, problem: us.state.error ?? us.state.hint }
          : { updatedAt: usAccountStatus?.updatedAt ?? null, problem: usAccountStatus?.error ?? null };
    const modeLabel = tab === 'positions' ? '即時估算' : tab === 'orders' ? '即時回報' : '帳務快照';
    const modeTitle = tab === 'positions' ? '持倉依成交與行情在本機估算' : tab === 'orders' ? '委託依主動回報更新' : '帳務為上次查詢快照';
    const statusLabel = usOnly
        ? (usQuery.problem ? '待對帳' : modeLabel)
        : queryStatus.needsReconcile || (tab === 'account' && accountRefresh?.error) ? reconcileLabel(queryStatus.reasons) : modeLabel;
    // 狀態的說明寫在摘要列尾端（看得到的提示，不用 title）。台股查詢錯誤已在下方的錯誤列顯示，這裡只寫估算方式；
    // 只看美股時寫美股查詢的問題（沒有問題時寫估算方式）
    const statusHint = usOnly ? usQuery.problem ?? modeTitle : modeTitle;
    const statusUpdatedAt = usOnly ? usQuery.updatedAt : queryStatus.updatedAt;

    // 帳務分頁的美股區只查範圍內的 H 帳戶
    const usScopeAccounts = tradable.filter((a) => a.account_type === 'H' && usInScope(a, market, scope));

    const marketChips: { value: MarketFilter; label: string }[] = [
        { value: 'all', label: '全部' },
        { value: 'S', label: '證券' },
        { value: 'F', label: '期貨' },
        { value: 'H', label: '美股' },
    ];

    const statusText = `${statusLabel}${statusUpdatedAt ? ` · 查詢 ${new Date(statusUpdatedAt).toLocaleTimeString()}` : ' · 尚未查詢'}`;

    // 分頁列與篩選同一列（Tabs 的 actions）；委託分頁有刪改單，換頁時內容只淡入（slide={false}，UX-TRADE-10）
    return (
        <Tabs
            label='持倉、委託與帳務'
            orientation='horizontal'
            slide={false}
            value={tab}
            onChange={setTab}
            items={tabs}
            className={styles.dock}
            headerClassName={styles.tabBar}
            listClassName={`${c.tabList} ${styles.tabList}`}
            // 不用滑動的 indicatorClassName：這個元件跟著持倉報價重畫，指示線每次 render 都會量版面（UX-PERF-1）；選中的外框與淡底由 tabOn 畫
            tabClassName={(on) => `${c.tab({ on, size: 'sm' })} ${styles.tabOn}`}
            panelClassName={styles.dockPanel}
            actions={<>
                <span className={styles.tabStatus}>{statusText}</span>
                <span className={styles.tabSpacer} />
                <select
                    className={styles.scopeSelect}
                    aria-label='帳戶範圍'
                    title='帳戶範圍（選個別帳戶會同步下單面板）'
                    value={scopeSelected ? String(tradable.indexOf(scopeSelected)) : missingScope ? 'missing' : ''}
                    onChange={(e) => {
                        const v = e.target.value;
                        if (!v) { setScope(''); return; }
                        const acc = tradable[Number(v)];
                        if (acc) {
                            setScope(dockScopeKey(acc));
                            // 個別帳戶：同步 account-store，下單面板跟著切
                            // （H 帳戶同步美股下單面板的 selectedIntl）
                            selectAccount(acc);
                            onTradesChanged();
                        }
                    }}
                >
                    <option value=''>全部帳戶</option>
                    {missingScope && <option value='missing' disabled>請選擇帳戶</option>}
                    {tradable.map((a, i) => {
                        const key = dockScopeKey(a);
                        return (
                            <option key={key} value={i}>
                                {SCOPE_TAG[a.account_type]}{' '}
                                {a.broker_id}-
                                {maskAccountId(a.account_id, priv)}
                            </option>
                        );
                    })}
                    {unsigned.map((a) => {
                        const key = dockScopeKey(a);
                        return (
                            <option
                                key={key}
                                value='unsigned'
                                disabled
                                title={UNSIGNED_TITLE}
                            >
                                {SCOPE_TAG[a.account_type]}{' '}
                                {a.broker_id}-
                                {maskAccountId(a.account_id, priv)} · {UNSIGNED_LABEL}
                            </option>
                        );
                    })}
                </select>
                <Segmented
                    label='帳戶顯示方式'
                    size='sm'
                    value={mode}
                    onChange={setMode}
                    options={[{ value: 'merged', label: '合併' }, { value: 'grouped', label: '分帳戶' }]}
                />
                <Segmented label='市場' size='sm' value={market} onChange={setMarket} options={marketChips} />
                <RefreshButton label={`更新${tabLabel}`} loading={refreshing} onClick={refreshTab} />
            </>}
        >
            {missingScope && <AsyncStatus phase='idle' text='請選擇帳戶' />}
            {!missingScope && <div className={styles.summaryRow}>
                {!usOnly && <span className={styles.sumItem}>
                    <span className={styles.sumLabel}>{us.shown ? '總損益（台幣）' : '總損益'}</span>
                    <span
                        className={`${styles.sumValue} ${panel.dirText[pnlDir]}`}
                    >
                        {positionsStatus === 'ready' ? maskMoney(fmtSigned(totalPnl, 0), privMoney) : '—'}
                        {positionsStatus === 'ready' && pnlPct !== null && (
                            <span className={styles.sumSub}>
                                {' '}
                                ({pnlPct > 0 ? '+' : ''}
                                {pnlPct.toFixed(2)}%)
                            </span>
                        )}
                    </span>
                </span>}
                {us.shown && us.pnlUsd !== null && (
                    <span className={styles.sumItem}>
                        <span className={styles.sumLabel} title={us.pnlPartial ? '部分美股庫存沒有市價，未計入損益' : undefined}>
                            美股損益（USD）{us.pnlPartial ? '（部分無市價）' : ''}
                        </span>
                        <span className={`${styles.sumValue} ${panel.dirText[us.pnlUsd.trim().startsWith('-') ? 'down' : decIsPositiveText(us.pnlUsd) ? 'up' : 'flat']}`}>
                            {maskMoney(`${decIsPositiveText(us.pnlUsd) ? '+' : ''}${fmtDec(us.pnlUsd, { minFraction: 2, maxFraction: 2 })}`, privMoney)}
                        </span>
                    </span>
                )}
                {!usOnly && market !== 'F' && stockRows.length > 0 && (
                    <span className={styles.sumItem}>
                        <span className={styles.sumLabel}>總市值</span>
                        <span className={styles.sumValue}>
                            {positionsStatus === 'ready' ? maskMoney(
                                fmtMoney(Math.round(stockValue)),
                                privMoney,
                            ) : '—'}
                        </span>
                    </span>
                )}
                {showFut && margin && (
                    <span className={styles.sumItem}>
                        <span className={styles.sumLabel}>期貨權益</span>
                        <span className={styles.sumValue}>
                            {maskMoney(fmtMoney(margin.equity), privMoney)}
                        </span>
                    </span>
                )}
                {showFut && margin && (
                    <span className={styles.sumItem}>
                        <span className={styles.sumLabel}>風險指標</span>
                        <span
                            className={styles.sumValue}
                            style={riskColor ? { color: riskColor } : undefined}
                        >
                            {riskMeaningful
                                ? `${margin.risk_indicator.toFixed(0)}%`
                                : '—'}
                        </span>
                    </span>
                )}
                <span className={styles.statusHint}>{statusHint}</span>
            </div>}
            {!missingScope && queryError && !usOnly && <div role="status" title={queryStatus.failure?.raw} className={styles.queryError}>{queryError}</div>}
            {!missingScope && tab === 'positions' && (
                <PositionsPane
                    positions={positions}
                    latestPositions={() => getTradingState().positions}
                    initialStatus={posStatus}
                    failure={usOnly ? null : positionsFailure}
                    onRetry={() => void refreshTradingState('positions')}
                    twVersion={positionsQuery.updatedAt ?? 0}
                    mode={mode}
                    market={market}
                    scopeKey={scope}
                    fallback={fallback}
                    onChanged={onTradesChanged}
                    onSelectCode={onSelectCode}
                    // 美股列由 pane 依市場／帳戶範圍篩選（只篩期貨或選單一台股帳戶時不顯示）
                    us={us.has ? { positions: us.state.positions, status: us.state.positionsStatus, error: us.state.positionsError, version: us.state.positionsVersion } : null}
                />
            )}
            {!missingScope && tab === 'orders' && (
                <OrdersPane
                    trades={trades}
                    initialStatus={ordStatus}
                    mode={mode}
                    market={market}
                    scopeKey={scope}
                    fallback={fallback}
                    onChanged={onTradesChanged}
                    onSelectCode={onSelectCode}
                    onShowAll={() => {
                        setMarket('all');
                        setScope('');
                    }}
                    showAllRequest={showAllOrders}
                    onShowAllRequestHandled={() => setShowAllOrders(0)}
                    us={us.has ? { trades: us.state.trades, hint: us.state.hint, error: us.state.error } : null}
                />
            )}
            {!missingScope && tab === 'account' && (
                <div className={panel.panelBody}>
                    {/* 範圍或 chip 只看美股時不畫台股帳務（否則會顯示「無符合範圍的帳戶」） */}
                    {!usOnly && <AccountPane
                        mode={mode}
                        funds={portfolio.funds}
                        onRetryFunds={() => void refreshTradingState('account')}
                        // 股票市值估算要跟摘要列一樣尊重帳戶範圍 — 多帳戶時
                        // 選單一帳戶不能把別的帳戶持倉算進來
                        positions={
                            scope
                                ? positions.filter(
                                      (p) =>
                                          refKey(
                                              positionAccountRef(p, fallback),
                                          ) === scope,
                                  )
                                : positions
                        }
                        balance={balance}
                        margin={margin}
                        market={market}
                        scopeAccount={scopeAccount}
                        onRefreshControls={setAccountRefresh}
                    />}
                    {us.shown && <UsAccountSection accounts={usScopeAccounts} onStatus={setUsAccountStatus} />}
                    {us.shown && <UsTodayPnlSection accounts={usScopeAccounts} />}
                </div>
            )}
        </Tabs>
    );
}
