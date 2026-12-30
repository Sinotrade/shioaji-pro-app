// src/App.tsx — Shioaji Pro trading terminal
// Dynamic panel blocks on a draggable grid, with named layout profiles.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { watchUsTradingState } from './lib/us/us-trading-state';
import { usBlockRoute } from './lib/us-block-route';
import GridLayout, {
    useContainerWidth,
    type LayoutItem,
} from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import { bottom } from 'react-grid-layout/core';
import { useWorkspaceGrid } from './hooks/use-workspace-grid';
import { GRID_GAP, gridViewportRows } from './lib/workspace-grid';
import * as styles from './App.css';
import { BottomDock } from './components/bottom-dock';
import { AsyncStatus, type AsyncPhase } from './components/async-status';
import { BroadcastPanel } from './components/broadcast-panel';
import { LiveCandleChart } from './components/live-candle-chart';
import { ChainMap } from './components/chain-map';
import { PortfolioSectorPanel } from './components/portfolio-sector-panel';
import { ChipsCard } from './components/chips-card';
import { CompanyPanel } from './components/company-panel';
import { ComboListPanel } from './components/combo-list';
import { ComboTicket } from './components/combo-ticket';
import { CommandPalette } from './components/command-palette';
import { DebugPanel } from './components/debug-panel';
import { DepthLadder } from './components/depth-ladder';
import { DepthMap } from './components/depth-map';
import { EventToasts } from './components/event-toasts';
import { PendingTriggers } from './components/pending-triggers';
import { ConditionalPanel, OPEN_CONDITIONAL_PANEL_EVENT } from './components/conditional-panel';
import { PendingConfirmPanel } from './components/pending-confirm';
import { FeatureGate } from './components/feature-gate';
import { FlashOrder } from './components/flash-order';
import { FlashProductPicker } from './components/flash-product-picker';
import { GridTicket } from './components/grid-ticket';
import { OddSpread } from './components/odd-spread';
import { hasLiveSpreadExecution } from './lib/odd-spread-service';
import { HudHeader } from './components/hud-header';
import { IntradayChart } from './components/intraday-chart';
import { IntradayWallPanel } from './components/intraday-wall';
import {
    MarketPulsePanel,
    MarketSignalPanel,
} from './components/market-pulse-panel';
import { NoticeCenter } from './components/notice-center';
import { OptPayoff } from './components/opt-payoff';
import { OptionChain } from './components/option-chain';
import { OrderConfirmHost } from './components/order-confirm-dialog';
import { UsRepriceHost } from './components/bottom-dock-us';
import { primeOrderConfirmSimulation } from './lib/order-confirm';
import { OrderTicket, type TicketDraftRef } from './components/order-ticket';
import { SwitchedTicket } from './components/switched-ticket';
import { PanelChrome } from './components/panel-chrome';
import { useFuturesTitleTag } from './lib/futures-title';
import { PanelErrorBoundary } from './components/panel-error-boundary';
import { PanelLibrary } from './components/panel-library';
import * as libraryStyles from './components/panel-library.css';
import * as panel from './components/panel.css';
import { PnlPanel } from './components/pnl-panel';
import { QuoteBoard } from './components/quote-board';
import { ReplayPanel } from './components/replay-panel';
import { ScannerPanel } from './components/scanner-panel';
import { SectorHeatmap } from './components/sector-heatmap';
import { StockFuturesPanel } from './components/stock-futures-panel';
import { TickTape, UsTickDetailToggle } from './components/tick-tape';
import { TrayPanel } from './components/tray-panel';
import { VolProfile } from './components/vol-profile';
import { WarrantPanel } from './components/warrant-panel';
import { Watchlist } from './components/watchlist';
import * as grid from './grid.css';
import { useHotkeys } from './hooks/use-hotkeys';
import { ShortcutHelpHost } from './components/shortcuts/shortcut-help';
import { usePanelShortcuts } from './hooks/use-panel-shortcuts';
import { trackFocusedPanel } from './lib/shortcuts/guards';
import { useHoldingsSource } from './hooks/use-holdings-source';
import { useWatchlist } from './hooks/use-watchlist';
import { isExpiredMember } from './lib/watchlist-expired';
import { onListRenamed } from './lib/watchlist-sync';
import { markWorkspaceVisible } from './lib/frontend-ready';
import { trackActivity } from './lib/activity';
import { registerAgentAppCommandHost } from './lib/agent-app-command';
import { WorkspaceUndoHistory } from './lib/workspace-history';
import { requestedBacktestPanelId, selectBacktestPanelId } from './lib/backtest-link-routing';
import {
    isAgentHarnessEnabled,
    subscribeAgentHarnessEnabled,
} from './lib/agent-harness-state';
import {
    ensureContract,
    getCachedContract,
    useContract,
} from './lib/contracts-cache';
import { subscribeCustoms } from './lib/custom-indicators';
import { agentModule, backtestModule } from './lib/features';
import { registerIndicatorCommandHost } from './lib/indicator-command';
import { IndicatorInstanceContext } from './lib/indicator-instance-context';
import { IndicatorInstanceService, initializeIndicatorPanels } from './lib/indicator-instance-service';
import {
    broadcastSelectCode,
    onBroadcastSelectCode,
} from './lib/option-pick';
import { flashFocusFromUrl, onDepthFlashRequest, openDepthFlash, pickDepthPrice, useFlashFocus, type FlashFocus } from './lib/flash-focus';
import { OrderPanelHoldContext } from './lib/order-panel-hold';
import { popoutUrlWithCode } from './lib/flash-pick';
import { reportDailyPnl } from './lib/risk';
import {
    fetchSnapshots,
    isUsContract,
} from './lib/shioaji';
import { flashTileTitle, isTauri, openPopout } from './lib/tauri';
import { currentWindowLabel } from './lib/window-role';
import { notify } from './lib/trade';
import { tradingActionObserved, useTradingState } from './lib/trading-state';
import { quickOrderBlockMessage } from './lib/quick-order-support';
import { ensureStream } from './lib/stream';
import { contractLinkKey, isUsKey } from './lib/contract-key';
import { createPinSetter, resolveInputContract as resolvePinInput } from './lib/pin-input';
import { ensureAccounts } from './lib/account-store';
import type { ContractInfo, SecurityType } from './lib/types/contract';
import {
    BLOCK_META,
    GRID_LEGACY_SCALE,
    LAYOUT_PRESETS,
    loadProfiles,
    loadSavedWorkspace,
    loadWorkspace,
    newBlockId,
    saveProfiles,
    saveWorkspace,
    popoutSessionFromQuery,
    popoutSessionParam,
    unsupportedPanelCount,
    unsupportedPanelsNotice,
    takeRetiredPanelCount,
    RETIRED_US_PANEL_NOTICE,
    withBlockSessionConfig,
    withWallListRenamed,
    type SessionConfigPatch,
    type Block,
    type BlockType,
    PANORAMA_INDEX_LABELS,
    type PanoramaIndexCode,
    type Profile,
    type PulseSection,
    type PulseSectionWeights,
    type Workspace,
    withBlockPatch,
    blockLinkMode,
    blockSourceCode,
    linkGroupSummary,
    withGroupCode,
    withLinkMode,
    type LinkMode,
    STANDARD_PRESET_NAME,
    standardWorkspace,
} from './lib/workspace';
import { isLinkGroup, LINK_GROUPS, normalizeFlashLink, type FlashLink, type LinkGroupId } from './lib/flash-link';
import { OrderSwitchBar, OrderSwitchBody, useOrderPanelGuard, useOrderSwitch } from './components/order-switch';
import { FlashLinkHost } from './components/flash-link-host';
import { SettingsInfoRow } from './components/chart-order-popover';
import { mainFlashSelection } from './lib/order-account';
import {
    flashPopoutParams,
    reseedPopoutFlashAccounts,
    loadPopoutFlashAccounts,
    savePopoutFlashAccounts,
    loadPopoutFlashLot,
    savePopoutFlashLot,
    loadPopoutFlashQty,
    savePopoutFlashQty,
    loadPopoutFlashCredit,
    savePopoutFlashCredit,
    loadPopoutFlashOrder,
    savePopoutFlashOrder,
    touchPopoutFlashAccounts,
    type FlashAccountKeys,
    type FlashLot,
    type FlashCredit,
    type FlashOrderOpts,
    DEFAULT_ORDER_OPTS,
    CASH_CREDIT,
} from './lib/flash-account';
import { loadFlashOrderDefault } from './lib/chart-order-settings';
import type { FlashQtySetting } from './lib/flash-qty-memory';
import { useNumberGrouping } from './lib/number-format-prefs';

const POPOUT_TYPES: ReadonlySet<string> = new Set([
    'chart',
    'intraday',
    'depth',
    'ticket',
    'tape',
    'flash',
    'oddspread',
    'chips',
    'company',
    'volprofile',
    'optchain',
    'pnl',
    'holdingmap',
    'replay',
    'depthmap',
]);

// StrictMode 會跑兩次 mount effect；不支援面板的提示每次啟動只出一次
let unsupportedNoticeShown = false;

const popoutQuery = new URLSearchParams(window.location.search);
const POPOUT_TYPE = popoutQuery.get('popout');
const POPOUT_CODE = popoutQuery.get('code') || null;
// 彈出視窗繼承面板的時段選擇（只當初始值，之後各自獨立）
const popoutSession = popoutSessionFromQuery(popoutQuery);
const popoutChartSession = popoutSession.chartSession;
const popoutIntradaySession = popoutSession.intradaySession;
const popoutChartInterval = popoutSession.chartInterval;

// resolves a block's contract: pinned code (contract cache) or global selection
// sourceCode: the pinned code or the link group's code (null = follow selection)
function useBlockContract(
    block: Block,
    selected: ContractInfo | null,
    sourceCode: string | null,
): { contract: ContractInfo | null; pinFailed: boolean } {
    const pinned = useContract(sourceCode);
    const [failedPin, setFailedPin] = useState<string | null>(null);
    useEffect(() => {
        if (sourceCode && !pinned) {
            let active = true;
            setFailedPin(null);
            ensureContract(sourceCode).catch(() => {
                if (!active) return;
                setFailedPin(sourceCode);
                // 群組代碼在套用前已確認過；只有鎖定代碼在這裡提示
                if (block.pin) notify({
                    kind: 'err',
                    title: '找不到商品',
                    body: `代碼 ${sourceCode} 無法解析`,
                });
            });
            return () => { active = false; };
        }
    }, [sourceCode, pinned, block.pin]);
    return {
        contract: sourceCode ? (pinned ?? null) : blockLinkMode(block) === 'main' ? selected : null,
        pinFailed: !!sourceCode && !pinned && failedPin === sourceCode,
    };
}

function BlockBody({
    block,
    contract,
    missingContractPhase,
    startAlert,
    snapshot,
    watchlistProps,
    dockProps,
    onSelectCode,
    onPulseConfigChange,
    onPanoramaIndexChange,
    onWallConfigChange,
    onFlashAccountsChange,
    onFlashLotChange,
    onFlashQtyChange,
    onFlashCreditChange,
    onFlashOrderChange,
    onFlashLinkChange,
    ticketDraftRef,
    flashTargetRef,
    groupPending,
    onSessionConfigChange,
    onBroadcastCodesChange,
    refreshTrading,
    workspaceGen,
}: {
    block: Block;
    contract: ContractInfo | null;
    onFlashLinkChange: (id: string, link: FlashLink) => void;
    /** 閃電實際下單的合約（彈出視窗用）；暫停時為 null */
    flashTargetRef: React.MutableRefObject<string | null>;
    ticketDraftRef: TicketDraftRef;
    groupPending?: string;
    missingContractPhase: AsyncPhase;
    startAlert?: () => void;
    snapshot?: import('./lib/types/market').Snapshot;
    watchlistProps: React.ComponentProps<typeof Watchlist>;
    dockProps: React.ComponentProps<typeof BottomDock>;
    onSelectCode: (code: string) => void;
    onPulseConfigChange: (
        id: string,
        sections: PulseSection[],
        weights: PulseSectionWeights,
    ) => void;
    onPanoramaIndexChange: (id: string, index: PanoramaIndexCode) => void;
    onWallConfigChange: (
        id: string,
        list: string,
        cols: number,
        rows: number,
    ) => void;
    onFlashAccountsChange: (id: string, keys: FlashAccountKeys) => void;
    onFlashLotChange: (id: string, lot: FlashLot) => void;
    onFlashQtyChange: (id: string, qty: FlashQtySetting) => void;
    onFlashCreditChange: (id: string, credit: FlashCredit) => void;
    onFlashOrderChange: (id: string, order: FlashOrderOpts) => void;
    onSessionConfigChange: (id: string, patch: SessionConfigPatch) => void;
    onBroadcastCodesChange: (id: string, codes: string[]) => void;
    refreshTrading: () => void;
    /** bumps whenever a whole workspace is applied (layout / preset / reset / agent) */
    workspaceGen: number;
}) {
    if (contract?.security_type === 'IND' && indexBlockMessage(block.type)) {
        return <IndexBlockUnavailable type={block.type} />;
    }
    // 美股：已整合的面板照常顯示；其他跟著商品走的面板統一在這裡擋
    const usRoute = usBlockRoute(block.type, contract);
    if (usRoute?.kind === 'unsupported') {
        return <UsUnsupported />;
    }
    const quickOrderMessage = quickOrderBlockMessage(contract?.security_type, block.type);
    if (quickOrderMessage) {
        return <div className={styles.blockPlaceholder}>{quickOrderMessage}</div>;
    }
    if (contract?.combo && comboBlockMessage(block.type)) {
        return (
            <div className={styles.blockPlaceholder}>
                {comboBlockMessage(block.type)}
            </div>
        );
    }
    switch (block.type) {
        case 'watchlist':
            return <Watchlist {...watchlistProps} defaults={block.watchDefaults} />;
        case 'movers':
            return <ScannerPanel onPick={onSelectCode} />;
        case 'dock':
            return <BottomDock {...dockProps} />;
        case 'chart':
            return contract ? (
                <>
                    <QuoteBoard
                        contract={contract}
                        snapshot={snapshot}
                        sessionMode={block.chartSession}
                        fields={block.quoteBoard}
                        onFieldsChange={(quoteBoard) => onSessionConfigChange(block.id, { quoteBoard })}
                    />
                    <LiveCandleChart
                        startAlert={startAlert}
                        panelId={block.id}
                        contract={contract}
                        onOrdersChanged={dockProps.onTradesChanged}
                        sessionMode={block.chartSession}
                        onSessionModeChange={(chartSession) =>
                            onSessionConfigChange(block.id, { chartSession })
                        }
                        interval={block.chartInterval}
                        onIntervalChange={(chartInterval) =>
                            onSessionConfigChange(block.id, { chartInterval })
                        }
                        orderSettings={block.chartOrder}
                        onOrderSettingsChange={(chartOrder) =>
                            onSessionConfigChange(block.id, { chartOrder })
                        }
                        showOhlc={block.chartOhlc !== false}
                        onShowOhlcChange={(show) =>
                            onSessionConfigChange(block.id, { chartOhlc: show ? undefined : false })
                        }
                        showHighLow={block.chartHighLow !== false}
                        onShowHighLowChange={(show) =>
                            onSessionConfigChange(block.id, { chartHighLow: show ? undefined : false })
                        }
                        logScale={block.chartLogScale === true}
                        onLogScaleChange={(log) =>
                            onSessionConfigChange(block.id, { chartLogScale: log ? true : undefined })
                        }
                        fills={block.chartFills === 'off' ? 'off' : block.chartFills === false ? 'hidden' : 'on'}
                        onFillsChange={(state) =>
                            onSessionConfigChange(block.id, { chartFills: state === 'on' ? undefined : state === 'off' ? 'off' : false })
                        }
                    />
                </>
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'intraday':
            return contract ? (
                <IntradayChart
                    contract={contract}
                    sessionMode={block.intradaySession}
                    onSessionModeChange={(intradaySession) =>
                        onSessionConfigChange(block.id, { intradaySession })
                    }
                />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'intradaywall':
            return (
                <IntradayWallPanel
                    onPick={onSelectCode}
                    initialList={block.wallList}
                    initialCols={block.wallCols}
                    initialRows={block.wallRows}
                    onConfigChange={(list, cols, rows) =>
                        onWallConfigChange(block.id, list, cols, rows)
                    }
                />
            );
        case 'depth':
            return contract ? (
                <DepthLadder contract={contract} code={contract.code} snapshot={snapshot} onPickPrice={depthFlash(contract)} />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'ticket':
            return contract ? (
                <OrderTicket contract={contract} onPlaced={refreshTrading} />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'tape':
            return contract ? (
                <TickTape contract={contract} />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'flash':
            return contract ? (
                <FlashLinkHost
                    source={contract}
                    link={normalizeFlashLink(block.flashLink)}
                    group={blockLinkMode(block)}
                    onLinkChange={(link) => onFlashLinkChange(block.id, link)}
                    targetRef={flashTargetRef}
                    pending={groupPending}
                    // 一次只掛一種下單：切換＝卸載另一邊，閃電解除點價、確認中的單作廢，快捷鍵只到看得到的那一邊
                    render={(target, linkProps) => block.flashView === 'ticket' ? (
                linkProps.paused
                    ? <div className={styles.blockPlaceholder}>{linkProps.paused}</div>
                    : <SwitchedTicket key={workspaceGen} contract={target} onPlaced={refreshTrading} draft={ticketDraftRef} />
                    ) : (
                <LiveFlashOrder
                    // 套用版面（含同一個 block id）＝重新建立面板：數量依該版面
                    // 的記住數量還原（關閉則 1），點價下單一律解除
                    key={workspaceGen}
                    snapshot={snapshot}
                    contract={target}
                    {...linkProps}
                    trades={dockProps.trades}
                    positions={dockProps.positions}
                    onOrdersChanged={dockProps.onTradesChanged}
                    accountKeys={block.flashAccounts}
                    onAccountKeysChange={(keys) => onFlashAccountsChange(block.id, keys)}
                    lot={block.flashLot}
                    onLotChange={(flashLot) => onFlashLotChange(block.id, flashLot)}
                    qtyMemory={block.flashQty}
                    onQtyMemoryChange={(flashQty) => onFlashQtyChange(block.id, flashQty)}
                    credit={block.flashCredit}
                    onCreditChange={(flashCredit) => onFlashCreditChange(block.id, flashCredit)}
                    orderOpts={block.flashOrder}
                    onOrderOptsChange={(flashOrder) => onFlashOrderChange(block.id, flashOrder)}
                />
                    )}
                />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'oddspread':
            return contract ? (
                <OddSpread
                    snapshot={snapshot}
                    contract={contract}
                    trades={dockProps.trades}
                    positions={dockProps.positions}
                    onOrdersChanged={dockProps.onTradesChanged}
                />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'pnl':
            return <PnlPanel />;
        case 'chips':
            return contract ? (
                <ChipsCard contract={contract} />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'company':
            return contract ? (
                <CompanyPanel
                    contract={contract}
                    snapshot={snapshot?.code === contract.code ? snapshot : undefined}
                    onPick={onSelectCode}
                />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'volprofile':
            return contract ? (
                <VolProfile contract={contract} />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'optchain':
            return <OptionChain onPick={onSelectCode} />;
        case 'stockfutures':
            return (
                <StockFuturesPanel
                    onPick={onSelectCode}
                    contract={contract}
                    onAdd={watchlistProps.holdings ? undefined : (selectedContract) =>
                        watchlistProps.onAdd(
                            selectedContract.code,
                            selectedContract.security_type,
                            selectedContract,
                        )
                    }
                />
            );
        case 'warrants':
            return (
                <WarrantPanel
                    onPick={onSelectCode}
                    onAdd={watchlistProps.holdings ? undefined : (selectedContract) =>
                        watchlistProps.onAdd(
                            selectedContract.code,
                            selectedContract.security_type,
                            selectedContract,
                        )
                    }
                />
            );
        case 'combo':
            return <ComboTicket />;
        case 'combolist':
            return (
                <ComboListPanel contract={contract} onPick={onSelectCode} />
            );
        case 'notices':
            return <NoticeCenter />;
        case 'broadcast':
            return (
                <BroadcastPanel
                    codes={block.broadcastCodes ?? []}
                    onCodesChange={(codes) =>
                        onBroadcastCodesChange(block.id, codes)
                    }
                />
            );
        case 'debug':
            return <DebugPanel />;
        case 'grid':
            return contract ? (
                <GridTicket
                    panelId={block.id}
                    contract={contract}
                    trades={dockProps.trades}
                    onOrdersChanged={dockProps.onTradesChanged}
                />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'conditional':
            return <ConditionalPanel contract={contract} />;
        case 'heatmap':
            return (
                <SectorHeatmap
                    onPick={onSelectCode}
                    index={block.panoramaIndex}
                    onIndexChange={(index) =>
                        onPanoramaIndexChange(block.id, index)
                    }
                />
            );
        case 'chainmap':
            return (
                <ChainMap
                    contract={contract}
                    onPick={onSelectCode}
                    view={block.chainView}
                    kind={block.chainKind}
                    onViewChange={(chainView) => onSessionConfigChange(block.id, { chainView })}
                    onKindChange={(chainKind) => onSessionConfigChange(block.id, { chainKind })}
                />
            );
        case 'holdingmap':
            return (
                <PortfolioSectorPanel
                    onPick={onSelectCode}
                    form={block.holdingForm}
                    grouping={block.holdingGrouping}
                    onFormChange={(holdingForm) => onSessionConfigChange(block.id, { holdingForm })}
                    onGroupingChange={(holdingGrouping) => onSessionConfigChange(block.id, { holdingGrouping })}
                />
            );
        case 'pulse':
            return (
                <MarketPulsePanel
                    onPick={onSelectCode}
                    initialVisualization={block.pulseVisualization}
                    initialSections={block.pulseSections}
                    initialWeights={block.pulseWeights}
                    initialIndexCode={block.pulseIndex}
                    fixedIndex={Boolean(block.pulseIndex)}
                    fixedView="index"
                    onConfigChange={(sections, weights) =>
                        onPulseConfigChange(block.id, sections, weights)
                    }
                />
            );
        case 'signals':
            return <MarketSignalPanel onPick={onSelectCode} />;
        case 'backtest': {
            const BtPanel = backtestModule?.Panel;
            return (
                <FeatureGate feature='backtest'>
                    {BtPanel ? (
                        <BtPanel contract={contract} onPick={onSelectCode} panelId={block.id} />
                    ) : null}
                </FeatureGate>
            );
        }
        case 'optpnl':
            return <OptPayoff positions={dockProps.positions} />;
        case 'assistant': {
            const Panel = agentModule?.Panel;
            return (
                <FeatureGate feature='agent'>
                    {Panel ? <Panel /> : null}
                </FeatureGate>
            );
        }
        case 'replay':
            return contract ? (
                <ReplayPanel contract={contract} />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
        case 'depthmap':
            return contract ? (
                <DepthMap contract={contract} snapshot={snapshot} />
            ) : (
                <BlockPlaceholder phase={missingContractPhase} />
            );
    }
}

// 閃電下單的 FIFO 成本需要今日成交完整：委託或持倉待對帳時改顯示估算
function LiveFlashOrder(props: Omit<React.ComponentProps<typeof FlashOrder>, 'reconcilePending'>) {
    const { queries } = useTradingState();
    return (
        <FlashOrder
            {...props}
            reconcilePending={queries.orders.needsReconcile || queries.positions.needsReconcile}
        />
    );
}

function BlockPlaceholder({ phase = 'idle' }: { phase?: AsyncPhase }) {
    return <div className={styles.blockPlaceholder}>
        <AsyncStatus
            phase={phase}
            size={14}
            text={phase === 'loading' ? '載入商品…' : phase === 'error' ? '商品讀取失敗' : '等待商品…'}
        />
    </div>;
}

function indexBlockMessage(type: BlockType): string | null {
    if (type === 'depth' || type === 'depthmap') {
        return '指數 Quote 行情不含五檔委託資料';
    }
    if (type === 'tape' || type === 'volprofile') {
        return '指數沒有即時 Tick 串流，此面板不支援盤中更新';
    }
    if (type === 'flash' || type === 'grid' || type === 'oddspread') {
        return '指數商品不可下單';
    }
    return null;
}

function IndexBlockUnavailable({ type }: { type: BlockType }) {
    return (
        <div className={styles.blockPlaceholder}>
            {indexBlockMessage(type)}
        </div>
    );
}

// 美股面板走向見 lib/us-block-route.ts（主視窗與彈出視窗共用）
function UsUnsupported({ detail }: { detail?: string }) {
    return (
        <div className={styles.blockPlaceholder} data-testid='us-unsupported'>
            美股暫不支援{detail ? `（${detail}）` : ''}
        </div>
    );
}

// 組合商品是行情/圖表身分 — 下單類面板要導向組合單（整體 action ×
// 組合型別的展開語意，一般單腿下單面板無法表達）
function comboBlockMessage(type: BlockType): string | null {
    if (type === 'ticket' || type === 'grid' || type === 'flash' || type === 'oddspread') {
        return '組合商品請使用「組合單」面板下單';
    }
    return null;
}

// 設定「點價開閃電下單」開啟時，五檔點價也開這檔的閃電下單視窗（lib/flash-focus.ts 的 pickDepthPrice）；
// 預設關閉，只帶價（同原本）。組合商品不能用閃電下單，只帶價
function depthFlash(contract: ContractInfo): ((price: number) => void) | undefined {
    return contract.combo ? undefined : (price) => pickDepthPrice(contract.code, price);
}

interface BlockViewProps {
    onFlashViewChange: (id: string, view: Block['flashView']) => void;
    startAlert?: () => void;
    block: Block;
    selected: ContractInfo | null;
    /** 鎖定或群組代碼；null = 跟自選 */
    sourceCode: string | null;
    /** 群組正在查的新代碼 */
    groupPending?: string;
    linkGroups: ReturnType<typeof linkGroupSummary>;
    onLinkMode: (id: string, mode: LinkMode, currentCode: string | null) => void;
    onGroupCode: (group: LinkGroupId, code: string) => void;
    onPinChange: (id: string, pin: string | null) => void;
    onRemove: (id: string) => void;
    snapshot?: import('./lib/types/market').Snapshot;
    watchlistProps: React.ComponentProps<typeof Watchlist>;
    dockProps: React.ComponentProps<typeof BottomDock>;
    onSelectCode: (code: string) => void;
    onPulseConfigChange: (
        id: string,
        sections: PulseSection[],
        weights: PulseSectionWeights,
    ) => void;
    onPanoramaIndexChange: (id: string, index: PanoramaIndexCode) => void;
    onWallConfigChange: (
        id: string,
        list: string,
        cols: number,
        rows: number,
    ) => void;
    onFlashAccountsChange: (id: string, keys: FlashAccountKeys) => void;
    onFlashLotChange: (id: string, lot: FlashLot) => void;
    onFlashQtyChange: (id: string, qty: FlashQtySetting) => void;
    onFlashCreditChange: (id: string, credit: FlashCredit) => void;
    onFlashOrderChange: (id: string, order: FlashOrderOpts) => void;
    onFlashLinkChange: (id: string, link: FlashLink) => void;
    onSessionConfigChange: (id: string, patch: SessionConfigPatch) => void;
    onBroadcastCodesChange: (id: string, codes: string[]) => void;
    refreshTrading: () => void;
    /** bumps whenever a whole workspace is applied (layout / preset / reset / agent) */
    workspaceGen: number;
}

function BlockView(props: BlockViewProps) {
    const { block, selected, sourceCode, groupPending, linkGroups, onLinkMode, onGroupCode, onPinChange, onRemove, onFlashViewChange, ...bodyProps } = props;
    const { contract, pinFailed } = useBlockContract(block, selected, sourceCode);
    const flashTargetRef = useRef<string | null>(null);
    // 每次 render 先清空；只有實際畫出閃電時才填入（來源載入中或暫停時彈出不帶舊合約）
    flashTargetRef.current = null;
    const ticketDraftRef: TicketDraftRef = useRef(null);
    const showTicket = block.type === 'flash' && block.flashView === 'ticket';
    const orderSwitch = useOrderSwitch(showTicket ? 'ticket' : 'flash',
        (view) => onFlashViewChange(block.id, view === 'ticket' ? 'ticket' : undefined));
    const linkMode = blockLinkMode(block);
    const missingContractPhase: AsyncPhase = sourceCode
        ? pinFailed ? 'error' : 'loading'
        : bodyProps.watchlistProps.loading && bodyProps.watchlistProps.items.length === 0
            ? 'loading' : 'idle';
    const meta = BLOCK_META[block.type];
    const symbol = meta.pinnable && contract ? contract : null;
    // 閃電下單面板內的名稱列已有月份（#176），標題只加到期日
    const nameInBody = block.type === 'flash' || block.type === 'oddspread';
    const symbolTags = useFuturesTitleTag(symbol, { month: !nameInBody });
    const pulseMarket =
        block.type === 'pulse' && block.pulseIndex
            ? ` · ${block.pulseIndex === 'IX0001' ? '上市' : '上櫃'}`
            : '';
    // 同時開多個產業全景時，標題要標出各自的市場免得分不出哪個是哪個
    const panoramaMarket =
        block.type === 'heatmap' && block.panoramaIndex
            ? ` · ${PANORAMA_INDEX_LABELS[block.panoramaIndex]}`
            : '';

    const blockBody = (
        <BlockBody
            {...bodyProps}
            watchlistProps={block.type === 'watchlist'
                ? { ...bodyProps.watchlistProps, onClosePanel: () => onRemove(block.id) }
                : bodyProps.watchlistProps}
            block={block}
            contract={contract}
            missingContractPhase={missingContractPhase}
            flashTargetRef={flashTargetRef}
            ticketDraftRef={ticketDraftRef}
            groupPending={groupPending}
        />
    );

    return (
        <section className={panel.panel}>
            {block.type !== 'watchlist' && <PanelChrome
                title={`${meta.label}${pulseMarket}${panoramaMarket}`}
                toolbar={block.type !== 'flash' ? undefined : (
                    <OrderSwitchBar state={orderSwitch} code={linkMode === 'main' ? symbol?.code : undefined} />
                )}
                symbolCode={symbol?.code}
                // 閃電下單的商品名稱改在面板內的名稱列顯示（#176）
                symbolName={nameInBody ? undefined : symbol?.name}
                symbolTags={symbolTags}
                pinnable={meta.pinnable}
                pin={block.pin}
                currentCode={selected ? contractLinkKey(selected) : null}
                onPinChange={(pin) => onPinChange(block.id, pin)}
                actions={block.type === 'tape' && contract?.region === 'US' ? <UsTickDetailToggle /> : undefined}
                link={block.type !== 'flash' ? undefined : {
                    mode: linkMode,
                    groups: linkGroups,
                    // 目前的來源代碼：鎖定／群組用自己的代碼（即使合約還在載入），跟自選才用選取
                    onMode: (mode) => onLinkMode(block.id, mode, sourceCode ?? (contract ? contractLinkKey(contract) : null)),
                    onGroupCode,
                }}
                onRemove={() => {
                    // 整零價差執行在主視窗服務背景追蹤，關閉面板不會中斷；仍先提醒
                    if (block.type === 'oddspread' && hasLiveSpreadExecution()
                        && !window.confirm('整零價差單仍在執行中。關閉面板後仍會在背景追蹤並送出第二腳、完成或需要處理時通知；重新開啟面板可查看。確定關閉？')) return;
                    onRemove(block.id);
                }}
                onPopout={
                    POPOUT_TYPES.has(block.type)
                        ? () => {
                              // 彈出的是當下這一種，彈出視窗裡不能切換
                              if (showTicket) {
                                  void openPopout('ticket', flashTargetRef.current);
                                  return;
                              }
                              const global = mainFlashSelection();
                              // 彈出視窗沿用這個面板的單位（從沒選過＝設為預設的單位）
                              const flashSeed = { lot: block.flashLot ?? loadFlashOrderDefault('S').lot, qty: block.flashQty, credit: block.flashCredit ?? CASH_CREDIT, order: block.flashOrder ?? DEFAULT_ORDER_OPTS };
                              const flashParams = block.type === 'flash'
                                  ? flashPopoutParams(block.flashAccounts, global, `panel:${block.id}:${flashTargetRef.current ?? ''}`, flashSeed)
                                  : undefined;
                              void openPopout(
                                  block.type,
                                  // 閃電：彈出實際下單的合約（對應商品之後），固定不跟群組
                                  block.type === 'flash' ? flashTargetRef.current : contract ? contractLinkKey(contract) : null,
                                  // popout 開啟時固定帳戶：面板自己的選擇，跟隨主畫面的市場
                                  // 則取此刻主畫面的選擇（popout 不會即時跟隨）
                                  {
                                      ...popoutSessionParam(block),
                                      ...flashParams,
                                  },
                                  flashParams ? () => reseedPopoutFlashAccounts(flashParams.win, block.flashAccounts, global, { lot: flashSeed.lot, credit: flashSeed.credit, order: flashSeed.order }) : undefined,
                              );
                          }
                        : undefined
                }
            />}
            <PanelErrorBoundary label={meta.label}
                chrome={block.type === 'watchlist' ? <PanelChrome title={meta.label} onRemove={() => onRemove(block.id)} /> : undefined}>
                {block.type === 'flash' ? <OrderSwitchBody state={orderSwitch}>{blockBody}</OrderSwitchBody> : blockBody}
            </PanelErrorBoundary>
        </section>
    );
}

// 閃電下單 popout 的視窗 id（issue #139）— 帳戶選擇依此存在本機，URL 不帶帳號
const POPOUT_WINDOW_ID = popoutQuery.get('win') || null;
// 五檔點價新開的閃電視窗：網址帶點的價（price），價格梯對準它
const POPOUT_FOCUS = flashFocusFromUrl(POPOUT_CODE, popoutQuery.get('price'));

// 彈出視窗換了商品：網址的 code 跟著換，重新整理還是這一檔
function rememberPopoutCode(key: string) {
    try {
        window.history.replaceState(window.history.state, '', popoutUrlWithCode(window.location.href, key));
    } catch {
        // 網址換不了只影響重新整理後的商品，這次照常切換
    }
}

function PopoutView({
    type,
    code: initialCode,
}: {
    type: BlockType;
    code: string | null;
}) {
    // Some panels (notably the tick tape) subscribe to raw events without
    // useQuote; every popout must join the shared stream on its own.
    useEffect(ensureStream, []);
    // 閃電下單的彈出視窗不跟主視窗連動，在視窗裡用「換商品」自己換（components/flash-product-picker.tsx）
    const flashWin = type === 'flash' ? POPOUT_WINDOW_ID : null;
    const flashFocus = useFlashFocus(flashWin);
    const [{ code, turn, focus, applied }, setProduct] = useState(() => ({
        code: flashFocus?.code ?? initialCode, turn: 0, focus: flashFocus ?? POPOUT_FOCUS, applied: flashFocus,
    }));
    const contract = useContract(code);
    const popoutNameInBody = type === 'flash' || type === 'oddspread';
    const popoutTags = useFuturesTitleTag(contract, { month: !popoutNameInBody });
    // 查不到的商品（例：網址裡的合約已到期）：記下來，閃電下單的「換商品」才知道要改放標題列
    const [missingCode, setMissingCode] = useState<string | null>(null);
    useEffect(() => {
        if (code) ensureContract(code).catch(() => setMissingCode(code));
    }, [code]);
    const trading = useTradingState();
    // Tiles have no HUD header to fetch /info before the first confirmation.
    useEffect(() => {
        if (type === 'flash' || type === 'oddspread') void primeOrderConfirmSimulation();
    }, [type]);
    // popouts (incl. 閃電全開 tiles, web and desktop alike) have no dock or
    // settings dialog to trigger the account fetch — load it here (#139)
    useEffect(ensureAccounts, []);
    const tradesState = { data: trading.trades, refresh: tradingActionObserved };
    const popoutPositionsState = { data: trading.positions, refresh: tradingActionObserved };
    // popout 不在 workspace 裡 — 帳戶依視窗 id 存在本機（開啟時由開啟端固定並預先寫入）
    const [flashAccounts, setFlashAccounts] = useState(() => loadPopoutFlashAccounts(POPOUT_WINDOW_ID));
    // 單位同樣依視窗 id 存（開啟端預先寫入面板的單位），重新整理後保留
    const [flashLot, setFlashLot] = useState(() => loadPopoutFlashLot(POPOUT_WINDOW_ID));
    const [flashQty, setFlashQty] = useState(() => loadPopoutFlashQty(POPOUT_WINDOW_ID));
    // 信用條件也依視窗 id 存（開啟端預先寫入面板的條件），重新整理後保留
    const [flashCredit, setFlashCredit] = useState(() => loadPopoutFlashCredit(POPOUT_WINDOW_ID));
    const [flashOrder, setFlashOrder] = useState(() => loadPopoutFlashOrder(POPOUT_WINDOW_ID));
    // 查合約和顯示新面板分開計時，查詢超過防連點時間也要保護剛出現的按鈕。
    const { hold, locked, canSwitch, settling } = useOrderPanelGuard(contract ? turn : -turn);
    const switchCode = useCallback((key: string, nextFocus?: FlashFocus) => {
        if (!canSwitch()) return;
        setProduct(prev => ({ code: key, turn: prev.turn + 1, focus: nextFocus, applied: nextFocus ?? prev.applied }));
        rememberPopoutCode(key);
    }, [canSwitch]);
    // 跨窗要求已由梯子同步鎖住送單。同檔只移價，保留輸入和刪單；異檔等原操作完成，只取最新一筆。
    const pending = flashFocus === applied ? null : flashFocus;
    useLayoutEffect(() => {
        if (!pending) return;
        if (pending.code === code) {
            setProduct(prev => ({ ...prev, focus: pending, applied: pending }));
            rememberPopoutCode(code);
        } else if (!locked) switchCode(pending.code, pending);
    }, [pending, code, locked, switchCode]);
    // 原生視窗建立時已設定標題。只有換檔才需設定權限，同一視窗失敗只提醒一次。
    const titleCode = useRef(code);
    const titleWarned = useRef(false);
    useEffect(() => {
        if (type !== 'flash' || !code || titleCode.current === code) return;
        titleCode.current = code;
        const tile = isTauri ? currentWindowLabel()?.startsWith('popout-flashtile-') : window.name.startsWith('sj-flash-tile-');
        const title = tile ? flashTileTitle(code) : `Shioaji Pro — ${BLOCK_META.flash.label} · ${code}`;
        document.title = title;
        if (!isTauri) return;
        let current = true;
        void import('@tauri-apps/api/window')
            .then(({ getCurrentWindow }) => { if (current) return getCurrentWindow().setTitle(title); })
            .catch(() => {
                if (!current || titleWarned.current) return;
                titleWarned.current = true;
                notify({ kind: 'warn', title: '無法更新視窗標題', body: '請以閃電下單面板的商品為準' });
            });
        return () => { current = false; };
    }, [type, code]);
    // K 線的全盤／僅日盤放在這裡，報價欄的開高低才能跟著切（只在這個視窗內，不寫回面板）
    const [chartSession, setChartSession] = useState(popoutChartSession);
    const [holdingForm, setHoldingForm] = useState(popoutSession.holdingForm);
    const [holdingGrouping, setHoldingGrouping] = useState(popoutSession.holdingGrouping);
    // heartbeat: a long-open popout must not be evicted as "stale"
    useEffect(() => {
        if (type !== 'flash' || !POPOUT_WINDOW_ID) return;
        const t = setInterval(() => touchPopoutFlashAccounts(POPOUT_WINDOW_ID), 10 * 60_000);
        return () => clearInterval(t);
    }, [type]);
    const meta = BLOCK_META[type];
    const quickOrderMessage = quickOrderBlockMessage(contract?.security_type, type);
    // 閃電下單的「換商品」平常放在面板的商品列；面板沒畫出來（商品載入失敗、這類商品不能用閃電）時改放標題列，才換得走
    const flashPicker = type === 'flash' ? <FlashProductPicker key={turn} currentKey={code} onPick={switchCode} disabled={locked} /> : null;
    let flashPickerInBody = false;

    let body: React.ReactNode = <BlockPlaceholder />;
    // 美股：和主視窗 BlockBody 同一套分流與「美股暫不支援」防護
    const usRoute = usBlockRoute(type, contract);
    if (usRoute?.kind === 'unsupported') body = <UsUnsupported />;
    else if (type === 'pnl') body = <PnlPanel />;
    else if (type === 'holdingmap')
        // popout 點持股 → 切換主視窗的選取商品；呈現／分組從面板帶入，之後只在這個視窗內切換
        body = (
            <PortfolioSectorPanel
                onPick={broadcastSelectCode}
                form={holdingForm}
                grouping={holdingGrouping}
                onFormChange={setHoldingForm}
                onGroupingChange={setHoldingGrouping}
            />
        );
    else if (type === 'optchain')
        // popout T 字 click → switch the MAIN window's selected symbol so
        // 下單面板等連動面板跟著動（issue #1: T 字要同時連動下單面板）
        body = <OptionChain onPick={broadcastSelectCode} />;
    else if (type === 'combo') body = <ComboTicket />;
    else if (type === 'combolist')
        body = (
            <ComboListPanel
                contract={contract}
                onPick={broadcastSelectCode}
            />
        );
    else if (
        contract?.security_type === 'IND' &&
        indexBlockMessage(type)
    ) {
        body = <IndexBlockUnavailable type={type} />;
    } else if (quickOrderMessage) {
        body = <div className={styles.blockPlaceholder}>{quickOrderMessage}</div>;
    } else if (contract?.combo && comboBlockMessage(type)) {
        body = (
            <div className={styles.blockPlaceholder}>
                {comboBlockMessage(type)}
            </div>
        );
    } else if (contract) {
        switch (type) {
            case 'chart':
                body = (
                    <>
                        <QuoteBoard contract={contract} sessionMode={chartSession} fields={popoutSession.quoteBoard} />
                        <LiveCandleChart
                            contract={contract}
                            onOrdersChanged={tradesState.refresh}
                            sessionMode={chartSession}
                            onSessionModeChange={setChartSession}
                            interval={popoutChartInterval}
                        />
                    </>
                );
                break;
            case 'intraday':
                body = (
                    <IntradayChart
                        contract={contract}
                        sessionMode={popoutIntradaySession}
                    />
                );
                break;
            case 'depth':
                body = <DepthLadder contract={contract} code={contract.code} onPickPrice={depthFlash(contract)} />;
                break;
            case 'ticket':
                body = (
                    <OrderTicket
                        contract={contract}
                        onPlaced={tradesState.refresh}
                    />
                );
                break;
            case 'tape':
                body = <TickTape contract={contract} />;
                break;
            case 'flash':
                flashPickerInBody = true;
                body = (
                    <LiveFlashOrder
                        // 從選單主動重選同檔也重建、鎖定；跨窗同檔點價或重開則沿用原面板
                        key={turn}
                        contract={contract}
                        symbolExtra={flashPicker}
                        focusedPrice={focus}
                        focusWin={POPOUT_WINDOW_ID}
                        trades={tradesState.data ?? []}
                        positions={popoutPositionsState.data ?? []}
                        onOrdersChanged={() => {
                            tradesState.refresh();
                            popoutPositionsState.refresh();
                        }}
                        accountKeys={flashAccounts}
                        followMain={false}
                        onAccountKeysChange={(keys) => {
                            setFlashAccounts(keys);
                            savePopoutFlashAccounts(POPOUT_WINDOW_ID, keys);
                        }}
                        lot={flashLot}
                        onLotChange={(lot) => {
                            setFlashLot(lot);
                            savePopoutFlashLot(POPOUT_WINDOW_ID, lot);
                        }}
                        qtyMemory={flashQty}
                        onQtyMemoryChange={(qty) => {
                            setFlashQty(qty);
                            savePopoutFlashQty(POPOUT_WINDOW_ID, qty);
                        }}
                        credit={flashCredit}
                        onCreditChange={(credit) => {
                            setFlashCredit(credit);
                            savePopoutFlashCredit(POPOUT_WINDOW_ID, credit);
                        }}
                        orderOpts={flashOrder}
                        onOrderOptsChange={(order) => {
                            setFlashOrder(order);
                            savePopoutFlashOrder(POPOUT_WINDOW_ID, order);
                        }}
                        settingsRows={<SettingsInfoRow label='連動' text='彈出視窗不跟主視窗連動，用商品列的「換商品」切換；不支援群組' />}
                    />
                );
                break;
            case 'oddspread':
                body = (
                    <OddSpread
                        contract={contract}
                        trades={tradesState.data ?? []}
                        positions={popoutPositionsState.data ?? []}
                        onOrdersChanged={() => {
                            tradesState.refresh();
                            popoutPositionsState.refresh();
                        }}
                    />
                );
                break;
            case 'chips':
                body = <ChipsCard contract={contract} />;
                break;
            case 'company':
                body = <CompanyPanel contract={contract} />;
                break;
            case 'volprofile':
                body = <VolProfile contract={contract} />;
                break;
            case 'replay':
                body = <ReplayPanel contract={contract} />;
                break;
            case 'depthmap':
                body = <DepthMap contract={contract} />;
                break;
            default:
                break;
        }
    }

    return (
        <div className={styles.shell}>
            <EventToasts />
            <OrderConfirmHost />
            <ShortcutHelpHost popoutType={type} />
            <UsRepriceHost />
            <PendingTriggers compact />
            <PendingConfirmPanel compact />
            <section inert={settling} className={panel.panel} style={{ flex: 1, margin: 6 }}>
                <PanelChrome
                    title={meta.label}
                    symbolCode={contract?.code}
                    symbolName={popoutNameInBody ? undefined : contract?.name}
                    symbolTags={popoutTags}
                    actions={type === 'tape' && contract?.region === 'US'
                        ? <UsTickDetailToggle />
                        // 商品還在載入時兩處都不放，免得按鈕在標題列出現又跳回商品列
                        : flashPicker && !flashPickerInBody && (contract || !code || missingCode === code) ? flashPicker : undefined}
                >
                    {locked && pending && pending.code !== code && (
                        <span className={styles.flashSwitchNotice}>
                            <AsyncStatus phase="loading" size={10} text={`處理中 → ${pending.code}`} />
                        </span>
                    )}
                </PanelChrome>
                <PanelErrorBoundary label={meta.label}>
                    {type === 'flash' ? <OrderPanelHoldContext.Provider value={hold}>{body}</OrderPanelHoldContext.Provider> : body}
                </PanelErrorBoundary>
            </section>
        </div>
    );
}

export default function App() {
    // 設定「數字千分位」切換時整個版面（含彈出視窗）重畫；memo 列與圖表另外訂閱
    useNumberGrouping();
    // 美股交易狀態在 App 層啟動：有 H 帳戶就開始，不等美股面板打開
    useEffect(() => (POPOUT_TYPE === 'traypanel' ? undefined : watchUsTradingState()), []);
    if (POPOUT_TYPE === 'traypanel') return <TrayPanel />;
    if (POPOUT_TYPE && POPOUT_TYPES.has(POPOUT_TYPE)) {
        return <PopoutView type={POPOUT_TYPE as BlockType} code={POPOUT_CODE} />;
    }
    return <MainApp />;
}

const resolveInputContract = (code: string) => resolvePinInput(code, (key) => ensureContract(key));

function MainApp() {
    const trading = useTradingState();
    const source = useHoldingsSource(trading);
    const {
        items,
        holdings,
        loading,
        structureBusy,
        loadError,
        retryLoad,
        addSymbol,
        removeSymbol,
        reorderSymbol, moveToTop, transferSymbols,
        serverLists,
        activeListId,
        setActiveList,
        createList,
        renameCurrentList,
        deleteCurrentList,
        reloadFromServer,
        reloading: watchlistReloading,
        holdReload,
    } = useWatchlist(source);
    const [selected, setSelected] = useState<ContractInfo | null>(null);
    const [agentHarnessEnabled, setAgentHarnessEnabledState] = useState(
        isAgentHarnessEnabled,
    );
    const selectedKey = selected ? contractLinkKey(selected) : null;
    const cachedSelected = useContract(selectedKey);
    const [workspace, setWorkspace] = useState<Workspace>(() => initializeIndicatorPanels(loadWorkspace()));
    // 第一次啟動（沒有已存版面）：量到視窗高度後把預設版面排滿一次；已存的版面一律不動
    const [firstLayout] = useState(() => loadSavedWorkspace() === null);
    const [profiles, setProfiles] = useState<Profile[]>(loadProfiles);
    // 較新版本存的版面降版讀到：未知面板已在讀入時略過（資料仍保留），提示一次
    useEffect(() => {
        if (unsupportedNoticeShown) return;
        unsupportedNoticeShown = true;
        const body = unsupportedPanelsNotice(
            unsupportedPanelCount(workspace),
            profiles.reduce((n, p) => n + unsupportedPanelCount(p.workspace), 0),
        );
        if (body) notify({ kind: 'info', title: '有面板此版本不支援', body });
        if (takeRetiredPanelCount() > 0) notify({ kind: 'info', title: '美股下單已併入下單與閃電面板', body: RETIRED_US_PANEL_NOTICE });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const selectedRef = useRef(selected);
    selectedRef.current = selected;
    const workspaceRef = useRef(workspace);
    workspaceRef.current = workspace;
    const profilesRef = useRef(profiles);
    profilesRef.current = profiles;
    const itemsRef = useRef(items);
    itemsRef.current = items;
    const { width, containerRef, mounted } = useContainerWidth();
    const [gridHeight, setGridHeight] = useState<number>();
    useLayoutEffect(() => {
        const node = containerRef.current;
        if (!node) return;
        const read = () => setGridHeight(node.clientHeight);
        read();
        const observer = new ResizeObserver(read);
        observer.observe(node);
        return () => observer.disconnect();
    }, [containerRef, mounted]);

    useEffect(() => {
        if (mounted) markWorkspaceVisible();
    }, [mounted]);

    useEffect(
        () => subscribeAgentHarnessEnabled(setAgentHarnessEnabledState),
        [],
    );

    // first loaded watchlist item becomes the active symbol; an expired placeholder row never does (no panel can open it)
    useEffect(() => {
        const first = items.find((item) => !isExpiredMember(item.contract));
        if (!selected && first) {
            setSelected(first.contract);
            return;
        }
        if (selected) {
            const refreshed = items.find(
                (item) => contractLinkKey(item.contract) === contractLinkKey(selected) && !isExpiredMember(item.contract),
            );
            // 只在 items 的物件就是 contract cache 的最新物件時才採用 —
            // 若其他面板（權證/個股期/走勢牆）對同一檔 prime 了另一個物
            // 件，這裡採 items 版、下面的 cachedSelected effect 採 cache
            // 版，兩個 effect 會互相覆寫成無限 re-render（K 線/走勢圖
            // 每輪都重抓 kbars 的風暴）。cache 是唯一權威來源；自選清單
            // 載入時本來就會把自己的物件 prime 進 cache，不會漏更新
            if (
                refreshed &&
                refreshed.contract !== selected &&
                (getCachedContract(contractLinkKey(selected)) ?? refreshed.contract) ===
                    refreshed.contract
            ) {
                setSelected(refreshed.contract);
            }
        }
    }, [items, selected]);

    // Contract V2 info is refreshed after daily maintenance/update events.
    // Keep selections opened outside the active watchlist on the refreshed
    // cache object as well, so limits/reference never remain on yesterday.
    useEffect(() => {
        if (cachedSelected && cachedSelected !== selected) {
            setSelected(cachedSelected);
        }
    }, [cachedSelected, selected]);

    const positionsState = { data: trading.positions };
    const tradesState = { data: trading.trades };
    const balanceState = { data: trading.balance };
    const marginState = { data: trading.margin };
    const refreshTrading = tradingActionObserved;

    // feed risk engine: unrealized position P&L + futures settle P&L
    useEffect(() => {
        const unrealized = (positionsState.data ?? []).reduce(
            (sum, p) => sum + (p.pnl || 0),
            0,
        );
        const settle = marginState.data?.future_settle_profitloss ?? 0;
        // known only once positions and margin were actually read (before that it is a starting zero)
        reportDailyPnl(unrealized + settle, trading.queries.positions.updatedAt !== null && marginState.data !== undefined);
    }, [positionsState.data, marginState.data, trading.queries.positions.updatedAt]);

    // select & link a symbol WITHOUT adding it to the watchlist
    const selectByCode = useCallback(
        async (code: string) => {
            // code 是連動 key：台股裸代碼、美股 US:CODE
            const existing = items.find((i) => contractLinkKey(i.contract) === code && !isExpiredMember(i.contract));
            if (existing) {
                setSelected(existing.contract);
                return;
            }
            try {
                const c = await ensureContract(code);
                setSelected(c);
            } catch {
                notify({
                    kind: 'err',
                    title: '找不到商品',
                    body: `代碼 ${code} 無法解析`,
                });
            }
        },
        [items],
    );

    // tray-panel clicks link the symbol into the main window
    const selectByCodeRef = useRef(selectByCode);
    selectByCodeRef.current = selectByCode;
    useEffect(() => {
        if (!isTauri) return;
        let off: (() => void) | undefined;
        void import('@tauri-apps/api/event').then(({ listen }) =>
            listen<string>('tray-pick-code', (e) => {
                if (e.payload) void selectByCodeRef.current(e.payload);
            }).then((un) => {
                off = un;
            }),
        );
        return () => off?.();
    }, []);
    // popout windows (T 字等) ask the main window to switch symbols
    useEffect(
        () =>
            onBroadcastSelectCode((code) => {
                void selectByCodeRef.current(code);
            }),
        [],
    );
    // 原生版彈出的五檔點價：由主視窗開（或重用）閃電下單視窗（lib/flash-focus.ts）
    useEffect(() => {
        if (!isTauri) return;
        return onDepthFlashRequest((code, price) => {
            void openDepthFlash(code, price);
        });
    }, []);

    // 庫存/排行榜/指令面板等非自選清單來源選中的商品沒有清單快照 —
    // 收盤後（或訂閱後第一筆 tick 抵達前）報價板會整排「—」。補抓一次
    // 性快照當 fallback；盤中有 live tick 時 QuoteBoard 本來就以 live
    // 優先，快照僅墊底
    const [fallbackSnap, setFallbackSnap] = useState<{
        code: string;
        snap: import('./lib/types/market').Snapshot;
    } | null>(null);
    useEffect(() => {
        const c = selected;
        // 美股沒有快照：報價板只用即時逐筆與參考價
        if (!c || isUsContract(c)) return;
        // 只認 code 當依賴 — items 每輪快照輪詢都換 identity，跟著抖
        // 會變成重複抓
        if (
            items.some(
                (i) => contractLinkKey(i.contract) === contractLinkKey(c) && i.snapshot !== undefined,
            )
        ) {
            return;
        }
        let cancelled = false;
        void fetchSnapshots([c])
            .then((snaps) => {
                const s = snaps?.[0];
                if (!cancelled && s) {
                    setFallbackSnap({ code: c.code, snap: s });
                }
            })
            .catch(() => {
                // 快照拿不到就維持「—」— 不重試，選別檔再回來會再抓
            });
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedKey]);
    const selectedSnapshot = useMemo(
        () =>
            selected && isUsContract(selected) ? undefined :
            items.find((i) => contractLinkKey(i.contract) === selectedKey)?.snapshot ??
            (fallbackSnap && fallbackSnap.code === selected?.code
                ? fallbackSnap.snap
                : undefined),
        [items, selected, selectedKey, fallbackSnap],
    );

    // ambient observation: one effect catches every selection path
    // (watchlist / palette / scanner / heatmap / tray)
    useEffect(() => {
        if (selected) {
            trackActivity('選商品', `${selected.code} ${selected.name}`);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedKey]);

    // ---- workspace ops ----

    const updateWorkspace = useCallback((w: Workspace) => {
        w = initializeIndicatorPanels(w);
        workspaceRef.current = w;
        setWorkspace(w);
        saveWorkspace(w);
    }, []);
    // Applying a whole workspace (saved layout, preset, reset, agent command)
    // rebuilds the flash panels even when block ids repeat, so their quantity
    // and click-to-trade state come from the applied layout, never the old one.
    const [workspaceGen, setWorkspaceGen] = useState(0);
    const workspaceGenRef = useRef(workspaceGen);
    workspaceGenRef.current = workspaceGen;
    const replaceWorkspace = useCallback((w: Workspace) => {
        // ref 同步前進：套用前就發出的群組代碼查詢，晚回來時立刻知道已作廢
        const next = workspaceGenRef.current + 1;
        workspaceGenRef.current = next;
        setWorkspaceGen(next);
        updateWorkspace(w);
    }, [updateWorkspace]);

    const viewportRows = useCallback(
        () => gridViewportRows(containerRef.current?.clientHeight),
        [containerRef],
    );
    const firstLayoutPending = useRef(firstLayout);
    useLayoutEffect(() => {
        if (!mounted || !firstLayoutPending.current) return;
        const rows = viewportRows();
        if (rows === null) return;
        firstLayoutPending.current = false;
        replaceWorkspace(standardWorkspace(rows));
    }, [mounted, viewportRows, replaceWorkspace]);

    const indicatorService = useMemo(() => new IndicatorInstanceService({
        getWorkspace: () => workspaceRef.current,
        updateWorkspace,
    }), [updateWorkspace]);
    useEffect(() => { indicatorService.notify(); }, [indicatorService, workspace]);
    useEffect(() => subscribeCustoms(() => indicatorService.pruneMissingDefinitions()), [indicatorService]);
    useEffect(() => {
        if (!isTauri || !agentHarnessEnabled) return;
        return registerIndicatorCommandHost(window, indicatorService);
    }, [indicatorService, agentHarnessEnabled]);

    // ---- 版面密度（超寬螢幕支援）----
    // 儲存基準 288 欄；渲染依視窗寬選密度 k（cols=24k，每欄 ~40–55px）：
    // 欄寬與最小寬不再跟著螢幕等比放大，超寬幕上面板可以縮得更窄、
    // 拖拉步進更細。k 皆整除 12 → 同密度回存無損；跨密度僅一次舍入。
    const { renderLayout, renderCols, renderWidth, density, gridProps, rowHeight } = useWorkspaceGrid({
        workspace, workspaceRef, width, updateWorkspace, height: gridHeight });
    const densityRef = useRef(density);
    densityRef.current = density;

    const [alertChart, setAlertChart] = useState<string | null>(null);
    const [appearanceRequest, setAppearanceRequest] = useState(0);
    const addBlock = useCallback(
        (type: BlockType, pin: string | null = null) => {
            const meta = BLOCK_META[type];
            if (
                meta.singleton &&
                workspace.blocks.some((b) => b.type === type)
            ) {
                return;
            }
            trackActivity('開面板', meta.label);
            const id = newBlockId(type);
            const item: LayoutItem = {
                i: id,
                x: 0,
                // A finite bottom: the narrow display never writes RGL's placement back, and JSON stores Infinity as null.
                y: bottom(workspace.layout),
                // defaultSize 以 24 欄語意撰寫 → 存檔是 288 基準
                w: meta.defaultSize.w * GRID_LEGACY_SCALE,
                h: meta.defaultSize.h,
                minW: meta.defaultSize.minW * GRID_LEGACY_SCALE,
                minH: meta.defaultSize.minH,
            };
            updateWorkspace({
                ...workspace,
                blocks: [...workspace.blocks, { id, type, pin }],
                layout: [...workspace.layout, item],
            });
            return id;
        },
        [workspace, updateWorkspace],
    );

    const [panelLibraryOpen, setPanelLibraryOpen] = useState(false);

    // jump-to-existing-panel from the panel library: scroll the grid cell
    // into view and pulse its outline once
    const scrollToBlock = useCallback((id: string, behavior: ScrollBehavior) => {
        requestAnimationFrame(() => {
            const cell = document.querySelector(`[data-block-id="${id}"]`);
            if (!cell) return;
            cell.scrollIntoView({ behavior, block: 'center' });
            cell.classList.remove(libraryStyles.blockFlash);
            // restart the animation even when re-triggered back to back
            void (cell as HTMLElement).offsetWidth;
            cell.classList.add(libraryStyles.blockFlash);
            setTimeout(
                () => cell.classList.remove(libraryStyles.blockFlash),
                1300,
            );
        });
    }, []);
    const locateBlock = useCallback((id: string) => scrollToBlock(id, 'smooth'), [scrollToBlock]);
    // 快捷鍵切面板：直接跳過去。慢慢捲時，武裝中的閃電下單會在游標下移動，點下去的價格就不對
    const jumpToBlock = useCallback((id: string) => scrollToBlock(id, 'instant'), [scrollToBlock]);
    const openWatchChart = useCallback((key: string, alert: boolean) => {
        const id = addBlock('chart', key);
        if (!id) return;
        if (alert) setAlertChart(id);
        locateBlock(id);
    }, [addBlock, locateBlock]);

    // 「查看條件單管理」 from the order ticket's bracket cards: jump to the
    // panel, or open it (singleton) when the workspace has none
    const openConditionalRef = useRef<() => void>(() => undefined);
    openConditionalRef.current = () => {
        const existing = workspace.blocks.find((b) => b.type === 'conditional');
        if (existing) locateBlock(existing.id);
        else {
            const id = addBlock('conditional');
            if (id) locateBlock(id);
        }
    };
    useEffect(() => {
        const open = () => openConditionalRef.current();
        window.addEventListener(OPEN_CONDITIONAL_PANEL_EVENT, open);
        return () => window.removeEventListener(OPEN_CONDITIONAL_PANEL_EVENT, open);
    }, []);

    // Persistent research links are owned by the backtest panel. The App
    // only ensures that the panel exists and is visible on load or navigation.
    const addBacktestRef = useRef(addBlock);
    addBacktestRef.current = addBlock;
    const locateBacktestRef = useRef(locateBlock);
    locateBacktestRef.current = locateBlock;
    const initialBacktestLinkRef = useRef({
        runId: new URLSearchParams(window.location.search).get('backtest_run'),
        panelId: new URLSearchParams(window.location.search).get('backtest_panel'),
    });
    useEffect(() => {
        const openLinkedRun = (event?: Event) => {
            const runId = new URLSearchParams(window.location.search).get('backtest_run');
            if (!runId) return;
            const requested = requestedBacktestPanelId(
                (event as CustomEvent<{ panelId?: string }> | undefined)?.detail?.panelId,
                new URLSearchParams(window.location.search).get('backtest_panel'),
                initialBacktestLinkRef.current.runId === runId
                    ? initialBacktestLinkRef.current.panelId : null,
            );
            const blocks = workspaceRef.current.blocks;
            const existingId = selectBacktestPanelId(blocks, requested);
            const panelId = existingId ?? addBacktestRef.current('backtest');
            if (!panelId) return;
            if (existingId) locateBacktestRef.current(panelId);
            // Keep the target in the URL until a newly added panel mounts. The
            // selected panel removes this routing parameter after opening.
            const url = new URL(window.location.href);
            url.searchParams.set('backtest_panel', panelId);
            history.replaceState(history.state, '', url);
            window.dispatchEvent(new CustomEvent('shioaji:target-backtest-run', {
                detail: { runId, panelId },
            }));
        };
        window.addEventListener('shioaji:open-backtest-run', openLinkedRun);
        window.addEventListener('popstate', openLinkedRun);
        openLinkedRun();
        return () => {
            window.removeEventListener('shioaji:open-backtest-run', openLinkedRun);
            window.removeEventListener('popstate', openLinkedRun);
        };
    }, []);

    const removeBlock = useCallback(
        (id: string) => {
            const gone = workspace.blocks.find((b) => b.id === id);
            if (gone) trackActivity('關面板', gone.type);
            updateWorkspace({
                ...workspace,
                blocks: workspace.blocks.filter((b) => b.id !== id),
                layout: workspace.layout.filter((l) => l.i !== id),
            });
        },
        [workspace, updateWorkspace],
    );

    const storePin = useCallback((id: string, pin: string | null) => {
        const w = workspaceRef.current;
        updateWorkspace({
            ...w,
            blocks: w.blocks.map((b) => (b.id === id ? { ...b, pin } : b)),
        });
    }, [updateWorkspace]);
    const storePinRef = useRef(storePin);
    storePinRef.current = storePin;
    // 手打代碼可能改存 US:CODE；較晚回來的查詢不會蓋掉之後的鎖定／解除
    const [setBlockPin] = useState(() => createPinSetter({
        ensure: (key) => ensureContract(key),
        cached: getCachedContract,
        store: (id, pin) => storePinRef.current(id, pin),
    }));

    const setBlockBroadcastCodes = useCallback(
        (id: string, codes: string[]) => {
            updateWorkspace({
                ...workspace,
                blocks: workspace.blocks.map((block) =>
                    block.id === id ? { ...block, broadcastCodes: codes } : block,
                ),
            });
        },
        [workspace, updateWorkspace],
    );

    const setBlockWallConfig = useCallback(
        (id: string, wallList: string, wallCols: number, wallRows: number) => {
            updateWorkspace({
                ...workspace,
                blocks: workspace.blocks.map((block) =>
                    block.id === id
                        ? { ...block, wallList, wallCols, wallRows }
                        : block,
                ),
            });
        },
        [workspace, updateWorkspace],
    );

    // generic per-block field update (persisted with the workspace)
    const patchBlock = useCallback(
        (id: string, patch: Partial<Block>) => {
            // read the latest workspace: several panels may patch in one commit
            // (e.g. flash panels saving their initial unit on mount)
            updateWorkspace(withBlockPatch(workspaceRef.current, id, patch));
        },
        [updateWorkspace],
    );
    const setBlockFlashAccounts = useCallback(
        (id: string, flashAccounts: FlashAccountKeys) =>
            patchBlock(id, { flashAccounts }),
        [patchBlock],
    );
    const setBlockFlashLot = useCallback(
        (id: string, flashLot: FlashLot) => patchBlock(id, { flashLot }),
        [patchBlock],
    );
    const setBlockFlashView = useCallback(
        (id: string, flashView: Block['flashView']) => patchBlock(id, { flashView }),
        [patchBlock],
    );
    const setBlockFlashQty = useCallback(
        (id: string, flashQty: FlashQtySetting) => patchBlock(id, { flashQty }),
        [patchBlock],
    );
    const setBlockFlashCredit = useCallback(
        (id: string, flashCredit: FlashCredit) => patchBlock(id, { flashCredit }),
        [patchBlock],
    );
    const setBlockFlashOrder = useCallback(
        (id: string, flashOrder: FlashOrderOpts) => patchBlock(id, { flashOrder }),
        [patchBlock],
    );
    const setBlockFlashLink = useCallback(
        (id: string, flashLink: FlashLink) => patchBlock(id, { flashLink }),
        [patchBlock],
    );
    // 同一群組連續輸入時只套用最後一次（較早的查詢晚回來不能蓋掉）
    const groupCodeSeq = useRef<Partial<Record<LinkGroupId, number>>>({});
    // 群組正在查的新代碼：查詢期間全組閃電暫停（不能啟用、確認中的單作廢）
    // （記錄所屬版面 generation：套用別的版面後，舊查詢不會暫停新版面）
    const [groupPending, setGroupPending] = useState<Partial<Record<LinkGroupId, { code: string; seq: number; gen: number }>>>({});
    useEffect(() => {
        // 套用新版面：舊版面的群組查詢全部作廢
        for (const g of LINK_GROUPS) groupCodeSeq.current[g] = (groupCodeSeq.current[g] ?? 0) + 1;
        setGroupPending({});
    }, [workspaceGen]);
    const clearPending = useCallback((group: LinkGroupId, seq?: number) => setGroupPending((p) => {
        if (!p[group] || (seq !== undefined && p[group]!.seq !== seq)) return p;
        const { [group]: _gone, ...rest } = p;
        return rest;
    }), []);
    const setBlockLinkMode = useCallback(
        (id: string, mode: LinkMode, currentCode: string | null) => {
            const ws = workspaceRef.current;
            const prev = ws.blocks.find((b) => b.id === id);
            // 群組成員變動（離開、重新開始）時，該組還在查的代碼作廢，不能事後蓋掉
            for (const g of [prev ? blockLinkMode(prev) : null, mode]) {
                if (isLinkGroup(g)) { groupCodeSeq.current[g] = (groupCodeSeq.current[g] ?? 0) + 1; clearPending(g); }
            }
            updateWorkspace(withLinkMode(ws, id, mode, currentCode));
        },
        [updateWorkspace, clearPending],
    );
    // 群組換代碼：先確認代碼存在，再讓全組同一次一起換
    const setGroupCode = useCallback((group: LinkGroupId, code: string) => {
        const seq = (groupCodeSeq.current[group] ?? 0) + 1;
        groupCodeSeq.current[group] = seq;
        const gen = workspaceGenRef.current;
        setGroupPending((p) => ({ ...p, [group]: { code, seq, gen } }));
        resolveInputContract(code).then(
            (c) => {
                clearPending(group, seq);
                // 期間又輸入了新代碼或套用了別的版面：這次作廢
                if (groupCodeSeq.current[group] !== seq || workspaceGenRef.current !== gen) return;
                updateWorkspace(withGroupCode(workspaceRef.current, group, contractLinkKey(c)));
            },
            () => {
                clearPending(group, seq);
                if (groupCodeSeq.current[group] === seq) notify({ kind: 'err', title: '找不到商品', body: `代碼 ${code} 無法解析` });
            },
        );
    }, [updateWorkspace, clearPending]);
    const linkGroups = useMemo(() => linkGroupSummary(workspace), [workspace]);
    const setBlockSessionConfig = useCallback(
        (id: string, patch: SessionConfigPatch) => {
            updateWorkspace(withBlockSessionConfig(workspace, id, patch));
        },
        [workspace, updateWorkspace],
    );

    const setBlockPulseConfig = useCallback(
        (
            id: string,
            pulseSections: PulseSection[],
            pulseWeights: PulseSectionWeights,
        ) => {
            updateWorkspace({
                ...workspace,
                blocks: workspace.blocks.map((block) =>
                    block.id === id
                        ? { ...block, pulseSections, pulseWeights }
                        : block,
                ),
            });
        },
        [workspace, updateWorkspace],
    );

    const setBlockPanoramaIndex = useCallback(
        (id: string, panoramaIndex: PanoramaIndexCode) =>
            patchBlock(id, { panoramaIndex }),
        [patchBlock],
    );

    const resetWorkspace = useCallback(() => {
        replaceWorkspace(standardWorkspace(viewportRows()));
    }, [replaceWorkspace, viewportRows]);

    // 內建版面；標準看盤套用當下排滿視窗，其他照原本的列數
    const presetWorkspace = useCallback((name: string) => {
        if (name === STANDARD_PRESET_NAME) return standardWorkspace(viewportRows());
        const preset = LAYOUT_PRESETS.find((p) => p.name === name);
        return preset && structuredClone(preset.workspace);
    }, [viewportRows]);

    // Agent 套用版面規格（#331）的復原步驟：只在記憶體，一次套用＝一步。
    // 頁首「復原版面」與 Agent 的 undo_workspace_change 共用同一份紀錄與
    // 同一條防呆（面板組成被改過就不能復原）
    const workspaceHistory = useMemo(() => new WorkspaceUndoHistory(), []);
    useSyncExternalStore(workspaceHistory.subscribe, workspaceHistory.getVersion);
    useEffect(() => {
        workspaceHistory.settle(workspace);
    }, [workspaceHistory, workspace]);
    // 清單改名後 id 會變：目前版面、版面庫與復原紀錄裡綁著舊清單的走勢牆跟著改
    useEffect(() => onListRenamed(({ from, to }, elsewhere) => {
        const follow = (w: Workspace) => withWallListRenamed(w, from, to);
        workspaceHistory.rewrite(workspaceRef.current, follow);
        const current = follow(workspaceRef.current);
        if (current !== workspaceRef.current) {
            workspaceRef.current = current;
            setWorkspace(current);
            // 在另一個視窗改的名由那個視窗存檔，不拿這個視窗的版面去蓋
            if (!elsewhere) saveWorkspace(current);
        }
        const saved = profilesRef.current.map((p) => ({ ...p, workspace: follow(p.workspace) }));
        if (saved.some((p, i) => p.workspace !== profilesRef.current[i]!.workspace)) {
            profilesRef.current = saved;
            setProfiles(saved);
            if (!elsewhere) saveProfiles(saved);
        }
    }), [workspaceHistory]);
    const workspaceUndo = workspaceHistory.peek(workspace);
    const undoWorkspaceChange = useCallback(() => {
        const result = workspaceHistory.pop(workspaceRef.current);
        if (!result.ok) return;
        replaceWorkspace(structuredClone(result.entry.before));
        trackActivity('復原版面', result.entry.label);
        notify({
            kind: 'info',
            title: '版面已復原',
            body: `已還原「${result.entry.label}」之前的版面`,
        });
    }, [workspaceHistory, replaceWorkspace]);

    const loadPreset = useCallback(
        (name: string) => {
            const preset = presetWorkspace(name);
            if (preset) {
                replaceWorkspace(preset);
                trackActivity('套版面', name);
                notify({
                    kind: 'info',
                    title: '版面已套用',
                    body: `預設版面「${name}」`,
                });
            }
        },
        [replaceWorkspace, presetWorkspace],
    );

    // ---- profiles ----

    const saveProfileAs = useCallback(
        (name: string, icon?: string) => {
            const next = [
                ...profiles.filter((p) => p.name !== name),
                {
                    name,
                    workspace: structuredClone(workspace),
                    ...(icon ? { icon } : {}),
                },
            ];
            setProfiles(next);
            saveProfiles(next);
            trackActivity('存版面', name);
            notify({
                kind: 'ok',
                title: '版面已儲存',
                body: `「${name}」已加入版面列表`,
            });
        },
        [profiles, workspace],
    );

    const loadProfile = useCallback(
        (name: string) => {
            const p = profiles.find((x) => x.name === name);
            if (p) {
                replaceWorkspace(structuredClone(p.workspace));
                trackActivity('套版面', name);
                notify({
                    kind: 'info',
                    title: '版面已載入',
                    body: `已切換至「${name}」`,
                });
            }
        },
        [profiles, replaceWorkspace],
    );

    // App-state reads remain available during setup with Harness disabled.
    // Other commands require Harness through this semantic request/response boundary.
    // It deliberately exposes workspace intentions, never DOM coordinates or
    // keyboard automation, and every mutation flows through the same persisted
    // React state path as direct user interaction.
    useEffect(() => {
        if (!isTauri) return;
        return registerAgentAppCommandHost(window, {
                getWorkspace: () => workspaceRef.current,
                getProfiles: () => profilesRef.current,
                getSelectedContract: () => selectedRef.current,
                getPresetNames: () =>
                    LAYOUT_PRESETS.map((preset) => preset.name),
                getPreset: presetWorkspace,
                // 美股用 US:CODE（例 US:AAPL）；台股照舊裸代碼
                resolveContract: async (code) => {
                    const existing = itemsRef.current.find(
                        (item) => contractLinkKey(item.contract) === code && !isExpiredMember(item.contract),
                    );
                    return existing?.contract ?? ensureContract(code);
                },
                selectContract: (contract) => {
                    selectedRef.current = contract;
                    setSelected(contract);
                },
                updateWorkspace: replaceWorkspace,
                createPanelId: newBlockId,
                workspaceHistory,
                getGridDensity: () => densityRef.current,
                getViewportRows: viewportRows,
                onWorkspaceSpecChange: ({ kind, entry }) => {
                    trackActivity(
                        kind === 'applied' ? 'Agent 套版面' : '復原版面',
                        entry.label,
                    );
                    notify({
                        kind: 'info',
                        title: kind === 'applied' ? 'Agent 已調整版面' : '版面已復原',
                        body:
                            kind === 'applied'
                                ? `「${entry.label}」— 可按頁首「復原版面」還原`
                                : `已還原「${entry.label}」之前的版面`,
                    });
                },
        }, { readOnly: !agentHarnessEnabled });
    }, [agentHarnessEnabled, replaceWorkspace, workspaceHistory, viewportRows, presetWorkspace]);

    const deleteProfile = useCallback(
        (name: string) => {
            const next = profiles.filter((p) => p.name !== name);
            setProfiles(next);
            saveProfiles(next);
        },
        [profiles],
    );

    const renameProfile = useCallback(
        (oldName: string, newName: string) => {
            if (oldName === newName) return;
            if (profiles.some((p) => p.name === newName)) {
                // silent revert would look like data loss — say why
                notify({
                    kind: 'err',
                    title: '改名失敗',
                    body: `已有同名版面「${newName}」`,
                });
                return;
            }
            const next = profiles.map((p) =>
                p.name === oldName ? { ...p, name: newName } : p,
            );
            setProfiles(next);
            saveProfiles(next);
            trackActivity('版面改名', newName);
        },
        [profiles],
    );

    const [paletteOpen, setPaletteOpen] = useState(false);
    const openPalette = useCallback(() => setPaletteOpen(true), []);
    useHotkeys({
        onOpenPalette: openPalette,
        onAfterCancelAll: refreshTrading,
    });
    // 快捷鍵一覽把目前面板的按鍵排最前面
    useEffect(() => trackFocusedPanel(), []);
    usePanelShortcuts(jumpToBlock);

    const jumpToCode = useCallback(
        async (key: string, securityType?: SecurityType) => {
            const us = isUsKey(key);
            const existing = items.find((i) => contractLinkKey(i.contract) === key && !isExpiredMember(i.contract) &&
                (us || !securityType || i.contract.security_type === securityType));
            if (existing) {
                setSelected(existing.contract);
                return;
            }
            const c = await ensureContract(key, us ? undefined : securityType);
            setSelected(c);
        },
        [items],
    );

    const watchlistProps = {
        items,
        holdings,
        selectedCode: selectedKey,
        selectedType: selected?.security_type,
        onSelect: setSelected,
        onAdd: addSymbol,
        onRemove: removeSymbol,
        onRemoveMany: removeSymbol,
        onToTop: moveToTop,
        onTransfer: transferSymbols,
        onAppearance: () => setAppearanceRequest(n => n + 1),
        onChart: openWatchChart,
        onReorder: reorderSymbol,
        serverLists,
        activeListId,
        onSelectList: setActiveList,
        onCreateList: createList,
        onRenameList: renameCurrentList,
        onDeleteList: deleteCurrentList,
        loading,
        structureBusy,
        loadError,
        onRetryLoad: retryLoad,
        onReload: () => reloadFromServer({ source: 'user' }),
        reloading: watchlistReloading,
        onHoldReload: holdReload,
    };
    const dockProps = {
        positions: positionsState.data ?? [],
        trades: tradesState.data ?? [],
        balance: balanceState.data,
        margin: marginState.data,
        onTradesChanged: refreshTrading,
        onSelectCode: selectByCode,
    };

    return (
        <div className={styles.shell}>
            <IndicatorInstanceContext.Provider value={indicatorService}>
            <HudHeader
                appearanceRequest={appearanceRequest}
                accBalance={balanceState.data?.acc_balance}
                onOpenPanelLibrary={() => setPanelLibraryOpen(true)}
                profiles={profiles}
                currentWorkspace={workspace}
                onSaveProfile={saveProfileAs}
                onLoadProfile={loadProfile}
                onDeleteProfile={deleteProfile}
                onRenameProfile={renameProfile}
                onResetWorkspace={resetWorkspace}
                onLoadPreset={loadPreset}
                onFillHeightChange={(fill) => updateWorkspace({ ...workspaceRef.current, fillHeight: fill || undefined })}
                workspaceUndo={workspaceUndo}
                onUndoWorkspace={undoWorkspaceChange}
                flashCodes={items
                    .filter((i) => i.contract.security_type !== 'IND' && !isExpiredMember(i.contract))
                    .map((i) => i.contract.code)}
            />
<EventToasts />
            <ShortcutHelpHost />
            <OrderConfirmHost />
            <UsRepriceHost />
            <PendingTriggers />
            <PendingConfirmPanel />
            <CommandPalette
                open={paletteOpen}
                onClose={() => setPaletteOpen(false)}
                onJump={jumpToCode}
                onAddPanel={addBlock}
            />
            <PanelLibrary
                open={panelLibraryOpen}
                onClose={() => setPanelLibraryOpen(false)}
                blocks={workspace.blocks}
                onAdd={addBlock}
                onLocate={locateBlock}
                selectedCode={selectedKey ?? undefined}
            />

            <div className={grid.gridWrap} ref={containerRef}>
                {mounted && (
                    <GridLayout
                        layout={renderLayout}
                        width={renderWidth}
                        gridConfig={{
                            cols: renderCols,
                            rowHeight,
                            margin: [GRID_GAP, GRID_GAP],
                            containerPadding: [GRID_GAP, GRID_GAP],
                        }}
                        {...gridProps}
                    >
                        {workspace.blocks.map((block) => (
                            <div
                                key={block.id}
                                data-block-id={block.id}
                                data-block-type={block.type}
                                className={grid.cell}
                            >
                                <BlockView
                                    startAlert={alertChart === block.id ? () => setAlertChart(null) : undefined}
                                    block={block}
                                    selected={selected}
                                    sourceCode={blockSourceCode(block, workspace)}
                                    groupPending={(() => { const m = blockLinkMode(block); const p = isLinkGroup(m) ? groupPending[m] : undefined; return p && p.gen === workspaceGen ? p.code : undefined; })()}
                                    linkGroups={linkGroups}
                                    onLinkMode={setBlockLinkMode}
                                    onGroupCode={setGroupCode}
                                    onPinChange={setBlockPin}
                                    onRemove={removeBlock}
                                    snapshot={
                                        blockLinkMode(block) !== 'main'
                                            ? undefined
                                            : selectedSnapshot
                                    }
                                    watchlistProps={watchlistProps}
                                    dockProps={dockProps}
                                    onSelectCode={selectByCode}
                                    onPulseConfigChange={setBlockPulseConfig}
                                    onPanoramaIndexChange={setBlockPanoramaIndex}
                                    onWallConfigChange={setBlockWallConfig}
                                    onFlashAccountsChange={setBlockFlashAccounts}
                                    onFlashLotChange={setBlockFlashLot}
                                    onFlashQtyChange={setBlockFlashQty}
                                    onFlashViewChange={setBlockFlashView}
                                    onFlashCreditChange={setBlockFlashCredit}
                                    onFlashOrderChange={setBlockFlashOrder}
                                    onFlashLinkChange={setBlockFlashLink}
                                    onSessionConfigChange={setBlockSessionConfig}
                                    onBroadcastCodesChange={setBlockBroadcastCodes}
                                    refreshTrading={refreshTrading}
                                    workspaceGen={workspaceGen}
                                />
                            </div>
                        ))}
                    </GridLayout>
                )}
            </div>
            </IndicatorInstanceContext.Provider>
        </div>
    );
}
