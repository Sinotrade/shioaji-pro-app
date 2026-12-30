// src/approval/main.tsx — Agent 交易核可視窗（獨立 Tauri window）
//
// 內容只來自 Rust state（agent_approval_pending，label 驗證），主 WebView
// 無法 script 或偽造本視窗。第一級可視化委託內容，技術細節收 detail
// 展開（docs/design/order-confirm-split.md）。
//
// 刪單／改價／減量是「對既有委託的操作」，payload 內的 order 是被操作的
// 原委託 — 絕不能把它的 action 當成新下單顯示成「買進 N 張」。

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { StrictMode, useEffect, useRef, useState, type HTMLAttributes, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { darkTwClass, themeClasses } from '../theme.css';
import { fmtNum, fmtPrice } from '../lib/utils/format';
import { contractMarket } from '../lib/contract-market';
import { hasOrderNo } from '../lib/order-status-label';
import * as styles from './approval.css';
import { exactPrice, readStationOrder, type StationOrder } from './station-order';
import { useNumberGrouping } from '../lib/number-format-prefs';

// public/approval-boot-guard.js（approval.html 先載入的一般 script）
interface ApprovalBootGuard {
    mounted(): void;
    fail(reason: string): void;
    isFailed(): boolean;
    onFail(callback: () => void): void;
}

// 視窗剛建好時 Rust 可能還沒標記就緒，第一次查詢會被拒；Rust 只在重用
// 視窗時才發 pending 事件，所以這裡自己重試幾次，不要停在「沒有待核可」。
const PENDING_RETRY_MS = 500;
const PENDING_RETRIES = 6;

function bootGuard(): ApprovalBootGuard | undefined {
    return typeof window === 'undefined'
        ? undefined
        : (window as { __sjApprovalBoot?: ApprovalBootGuard }).__sjApprovalBoot;
}

export interface ApprovalRequest {
    id: string;
    kind: string;
    runtimeId: string;
    operation: string;
    accountId: string;
    environment: string;
    payload: unknown;
    ttlMs: number;
    // 以下只有 Agent Station 的單才有；舊 AI Agent 面板的請求沒有這些欄位
    source?: ApprovalSource;
    stageToken?: string;
    queuePosition?: number;
    queueLength?: number;
}

// 由 Rust 產生（標題與 client 已去除控制字元並限長）
export interface ApprovalSource {
    surface: 'agent_station';
    sessionId: string;
    sessionTitle: string;
    provider: string;
    runtimeId: string;
    generation: number;
    role: string;
    origin: string;
    transport: string;
    client: string;
}

// Station 的單回報顯示後，Rust 在這段時間內不收核准；頁面也等到那時才開放，
// 另外還要滿足 ApproveButton 對所有核可的 700 ms。
const STATION_GUARD_MS = 600;
// Station 的倒數剩這麼多秒時改用警示色
const EXPIRING_SECONDS = 5;

const PROVIDER_LABEL: Record<string, string> = {
    claude: 'Claude',
    codex: 'Codex',
    antigravity: 'Antigravity',
};

function queueText(request: ApprovalRequest): string | null {
    const position = request.queuePosition ?? 1;
    const length = request.queueLength ?? 1;
    if (length > position) return `後面還有 ${length - position} 筆`;
    return position > 1 ? '最後一筆' : null;
}

// 標題是別人取的：加引號並把內文的引號換掉，看得出哪裡是標題
function quoted(title: string): string {
    return `「${title.replace(/「/g, '『').replace(/」/g, '』')}」`;
}

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Obj)
        : null;
}

function num(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function unitOf(contract: Obj | null, order: Obj | null): string {
    if (contractMarket(contract?.security_type as string | undefined) !== 'S') return '口';
    return ['Odd', 'IntradayOdd'].includes(String(order?.order_lot)) ? '股' : '張';
}

export interface NewOrderSummary {
    kind: 'new';
    action: 'Buy' | 'Sell';
    code: string;
    market: boolean;
    price: number | null;
    quantity: number;
    unit: string;
    orderType: string;
    effect: string;
}

export interface ModifySummary {
    kind: 'modify';
    operation: 'cancel_order' | 'update_price' | 'update_qty';
    code: string | null;
    name: string | null;
    original: {
        action: 'Buy' | 'Sell' | null;
        market: boolean;
        price: number | null;
        quantity: number | null;
    };
    remaining: number | null;
    unit: string;
    orderNo: string | null;
    /** 還沒有書號時才有 */
    seqno: string | null;
    newPrice: number | null;
    reduceBy: number | null;
}

const MODIFY_OPERATIONS = new Set(['cancel_order', 'update_price', 'update_qty']);

// place_order payload 的可視化摘要
function parseNewOrder(payload: unknown): NewOrderSummary | null {
    const p = obj(payload);
    if (!p) return null;
    const contract = obj(p.contract);
    const order = obj(p.order ?? p.stock_order ?? p.futures_order);
    const code = contract?.code;
    if (
        typeof code !== 'string' ||
        !order ||
        (order.action !== 'Buy' && order.action !== 'Sell')
    ) {
        return null;
    }
    const quantity = Number(order.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) return null;
    const market = order.price_type === 'MKT' || order.price_type === 'MKP';
    return {
        kind: 'new',
        action: order.action,
        code,
        market,
        price: market ? null : num(order.price),
        quantity,
        unit: unitOf(contract, order),
        orderType: String(order.order_type ?? '—'),
        effect: String(order.octype ?? order.order_lot ?? '—'),
    };
}

// 刪改單 payload：{operation, remaining_quantity, contract, order, status,
// request}。舊版 native 只送後四欄，剩餘量改由 status 推算；沒有
// status 就無從得知成交／取消量，顯示 — 而不是原委託量。
function parseModification(operation: string, payload: unknown): ModifySummary {
    const p = obj(payload);
    const contract = obj(p?.contract);
    const order = obj(p?.order);
    const status = obj(p?.status);
    const request = obj(p?.request);
    const ordered = status
        ? (num(status.order_quantity) ?? num(order?.quantity))
        : null;
    const derived =
        ordered === null
            ? null
            : ordered -
              (num(status?.deal_quantity) ?? 0) -
              (num(status?.cancel_quantity) ?? 0);
    const remaining =
        num(p?.remaining_quantity) ?? (derived !== null && derived >= 0 ? derived : null);
    const action =
        order?.action === 'Buy' || order?.action === 'Sell' ? order.action : null;
    const market = order?.price_type === 'MKT' || order?.price_type === 'MKP';
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    // 預約單放單前沒有書號（空白、全 0 或填委託 id）：改用序號，全 0 的序號不顯示
    const orderNo = hasOrderNo(text(order?.ordno), text(order?.id)) ? text(order?.ordno) : null;
    const seqno = !orderNo && hasOrderNo(text(order?.seqno)) ? text(order?.seqno) : null;
    return {
        kind: 'modify',
        operation: operation as ModifySummary['operation'],
        code: typeof contract?.code === 'string' && contract.code ? contract.code : null,
        name: typeof contract?.name === 'string' && contract.name ? contract.name : null,
        original: {
            action,
            market,
            price: market ? null : num(order?.price),
            quantity: num(order?.quantity),
        },
        remaining,
        unit: unitOf(contract, order),
        orderNo,
        seqno,
        newPrice: operation === 'update_price' ? num(request?.price) : null,
        reduceBy: operation === 'update_qty' ? num(request?.quantity) : null,
    };
}

/**
 * 依操作類型解析核可內容。外層 request.operation（Rust 核可狀態）是唯一
 * 依據；payload.operation 只是摘要附註，若與外層不一致就不解析內容，
 * 只顯示操作名稱 — 絕不在「核准刪單」上方畫出新單卡。
 */
export function summarizeApproval(
    request: Pick<ApprovalRequest, 'operation' | 'payload'>,
): NewOrderSummary | ModifySummary | null {
    const operation = request.operation;
    const declared = obj(request.payload)?.operation;
    if (declared !== undefined && declared !== operation) return null;
    if (MODIFY_OPERATIONS.has(operation)) {
        return parseModification(operation, request.payload);
    }
    return operation === 'place_order' ? parseNewOrder(request.payload) : null;
}

const OPERATION_LABEL: Record<string, string> = {
    place_order: '下單',
    cancel_order: '刪單',
    update_price: '改價',
    update_qty: '減量',
    place_comboorder: '組合下單',
    cancel_comboorder: '組合刪單',
    reserve_stock: '預約券',
    reserve_earmarking: '預收款券',
};

const APPROVE_LABEL: Record<string, string> = {
    cancel_order: '核准刪單',
    update_price: '核准改價',
    update_qty: '核准減量',
};

function maskAccount(id: string): string {
    if (id.length <= 4) return id;
    return `****${id.slice(-4)}`;
}

function qty(value: number | null, unit: string): string {
    return value === null ? '—' : `${fmtNum(value)} ${unit}`;
}

// 市價只由 price_type 決定；限價卻缺價格時顯示 —，不猜成市價。
function priceLabel(market: boolean, price: number | null, format: (price: number) => string = fmtPrice): string {
    if (market) return '市價';
    return price === null ? '—' : format(price);
}

function sideLabel(action: 'Buy' | 'Sell' | null): string {
    return action === 'Buy' ? '買進' : action === 'Sell' ? '賣出' : '—';
}

function Row({ label, value }: { label: string; value: string }) {
    return (
        <div className={styles.row}>
            <span>{label}</span>
            <span className={styles.value}>{value}</span>
        </div>
    );
}

// Station：換筆後焦點移到這裡（不放在核准鈕），螢幕閱讀器會念出新的一筆
type TitleProps = HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> };

// Station 的委託條件可能很長（零股、信用、未指定），欄名不斷行、內容靠右換行
function ConditionsRow({ value }: { value: string }) {
    return (
        <div className={styles.row}>
            <span className={styles.rowLabel}>委託條件／倉別或交易單位</span>
            <span className={styles.conditions}>{value}</span>
        </div>
    );
}

function ModifyDetails({ summary, station, title }: {
    summary: ModifySummary;
    station: StationOrder | null;
    title: TitleProps;
}) {
    const { original, unit, remaining } = summary;
    // Station 的單顯示完整數值；舊面板的寫法不變
    const format = station ? exactPrice : fmtPrice;
    const originalPrice = station?.priceText ?? priceLabel(original.market, original.price, format);
    return (
        <>
            <div className={styles.opLine} {...title}>
                {OPERATION_LABEL[summary.operation]}
                {summary.code && <span className={styles.code}> {summary.code}</span>}
            </div>
            <Row
                label="商品"
                value={
                    summary.code
                        ? [summary.code, summary.name].filter(Boolean).join(' ')
                        : '—'
                }
            />
            <Row
                label="原委託"
                value={`${sideLabel(original.action)} ${originalPrice} × ${qty(original.quantity, unit)}`}
            />
            {station?.conditions && <ConditionsRow value={station.conditions} />}
            {summary.orderNo && <Row label="委託書號" value={summary.orderNo} />}
            {summary.seqno && <Row label="委託序號" value={summary.seqno} />}
            {summary.operation === 'cancel_order' ? (
                <Row label="刪除剩餘未成交" value={qty(remaining, unit)} />
            ) : (
                <Row label="剩餘未成交" value={qty(remaining, unit)} />
            )}
            {summary.operation === 'update_price' && (
                <Row
                    label="改價"
                    value={`${originalPrice} → ${summary.newPrice === null ? '—' : format(summary.newPrice)}`}
                />
            )}
            {summary.operation === 'update_qty' && (
                <>
                    <Row label="減少" value={qty(summary.reduceBy, unit)} />
                    <Row
                        label="減量後剩餘"
                        value={
                            remaining === null || summary.reduceBy === null
                                ? '—'
                                : qty(Math.max(0, remaining - summary.reduceBy), unit)
                        }
                    />
                </>
            )}
        </>
    );
}

function NewOrderDetails({ summary, station, title }: {
    summary: NewOrderSummary;
    station: StationOrder | null;
    title: TitleProps;
}) {
    const dir = summary.action === 'Buy' ? ('up' as const) : ('down' as const);
    return (
        <>
            <div className={styles.actionLine[dir]} {...title}>
                {summary.action === 'Buy' ? '買進' : '賣出'}
                <span className={styles.code}>
                    {station?.target ? `${summary.code} → ${station.target}` : summary.code}
                </span>
            </div>
            <Row
                label="價格"
                value={station?.priceText ?? priceLabel(summary.market, summary.price, station ? exactPrice : fmtPrice)}
            />
            <Row label="數量" value={qty(summary.quantity, summary.unit)} />
            {station?.conditions ? (
                <ConditionsRow value={station.conditions} />
            ) : (
                <Row
                    label="委託條件／倉別或交易單位"
                    value={`${summary.orderType} · ${summary.effect}`}
                />
            )}
        </>
    );
}

export interface ApprovalViewProps {
    request: ApprovalRequest;
    remaining: number | null;
    busy: boolean;
    // Station：這一筆已回報顯示滿 600 ms，Rust 會收核准
    approveReady?: boolean;
    error: string | null;
    detailOpen: boolean;
    onToggleDetail: () => void;
    onRespond: (approved: boolean) => void;
}

const APPROVE_GUARD_MS = 700;
const MAX_GUARD_MS = 2_000;

// 以 request.id 重新掛載，換筆時同步清掉上一筆的焦點與可按狀態。
function ApproveButton({
    request, busy, blocked, remaining, onRespond,
}: Pick<ApprovalViewProps, 'request' | 'busy' | 'remaining' | 'onRespond'> & { blocked: boolean }) {
    const ref = useRef<HTMLButtonElement>(null);
    const [ready, setReady] = useState(false);

    useEffect(() => {
        const button = ref.current!;
        let timer: number;
        let rect: DOMRect | undefined;
        let lastMove = 0;
        let deadline = 0;

        const guard = () => {
            const next = button.getBoundingClientRect();
            if (rect && next.left === rect.left && next.top === rect.top) return;
            const now = performance.now();
            // 位置穩定後才算新一輪，連續縮放不能一直延後解鎖。
            if (!rect || now - lastMove >= APPROVE_GUARD_MS) deadline = now + MAX_GUARD_MS;
            rect = next;
            lastMove = now;
            if (now >= deadline) return;
            setReady(false);
            window.clearTimeout(timer);
            const delay = Math.min(APPROVE_GUARD_MS, deadline - now);
            timer = window.setTimeout(() => setReady(true), delay);
        };
        // 第一個 frame 在繪製前，等下一個 frame 再開始計時。
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {
                guard();
                window.addEventListener('resize', guard);
            });
        });
        return () => {
            cancelAnimationFrame(frame);
            window.clearTimeout(timer);
            window.removeEventListener('resize', guard);
        };
    }, []);

    const disabled = !ready || blocked || busy || remaining === 0;
    return (
        <button
            ref={ref}
            className={styles.approveBtn}
            disabled={disabled}
            aria-disabled={disabled}
            onKeyDown={(event) => {
                if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
            }}
            onClick={() => onRespond(true)}
        >
            {request.kind === 'auto_session'
                ? '授權本次 Auto 並送出'
                : (APPROVE_LABEL[request.operation] ?? '核准')}
        </button>
    );
}

export function ApprovalView({
    request,
    remaining,
    busy,
    approveReady = true,
    error,
    detailOpen,
    onToggleDetail,
    onRespond,
}: ApprovalViewProps) {
    const summary = summarizeApproval(request);
    const opLabel = OPERATION_LABEL[request.operation] ?? request.operation;
    const production = request.environment === 'production';
    const { source } = request;
    const queue = source ? queueText(request) : null;
    const station = source ? readStationOrder(request) : null;
    const titleRef = useRef<HTMLDivElement>(null);
    const title: TitleProps = source ? { ref: titleRef, tabIndex: -1 } : {};
    const titledStage = useRef(request.stageToken);
    useEffect(() => {
        if (titledStage.current === request.stageToken) return;
        titledStage.current = request.stageToken;
        titleRef.current?.focus();
    }, [request.stageToken]);

    return (
        <div className={styles.shell}>
            {error && (
                <div className={styles.error} role="alert">
                    核可未送出：{error}
                </div>
            )}
            <div className={styles.header}>
                Agent 交易核可
                {source && <span className={styles.queue} aria-live='polite'>{queue}</span>}
                <span className={styles.envBadge[production ? 'prod' : 'sim']}>
                    {production ? '正式環境' : source && request.environment === 'simulation' ? '模擬環境' : request.environment}
                </span>
            </div>
            <div className={styles.card}>
                {request.kind === 'auto_session' && (
                    <div className={styles.hint}>
                        授權正式 Auto：送出本筆後，這個 Agent 在目前帳戶可依風控自動下單／刪單，不再逐筆詢問。Agent 停止、連線中斷、切換環境或帳戶、重新啟動後，要再授權一次。
                    </div>
                )}
                {summary?.kind === 'modify' ? (
                    <ModifyDetails summary={summary} station={station} title={title} />
                ) : summary?.kind === 'new' ? (
                    <NewOrderDetails summary={summary} station={station} title={title} />
                ) : (
                    <div className={styles.opLine} {...title}>{opLabel}</div>
                )}
                <Row label="操作" value={opLabel} />
                <Row label="帳戶" value={maskAccount(request.accountId)} />
                {source ? (
                    <>
                        <Row
                            label="發起"
                            value={`Agent Station · ${PROVIDER_LABEL[source.provider] ?? source.provider}`}
                        />
                        <div className={styles.row}>
                            <span className={styles.rowLabel}>對話</span>
                            <span className={styles.sessionTitle}>
                                {source.sessionTitle ? quoted(source.sessionTitle) : '—'}
                            </span>
                        </div>
                    </>
                ) : (
                    <Row label="發起" value={request.runtimeId} />
                )}
                {station?.problem && (
                    <div className={styles.blocked} role='alert'>
                        這筆委託無法完整顯示，不能核准：{station.problem}
                    </div>
                )}
                {source && production && !station?.problem && request.operation === 'place_order' && (
                    <div className={styles.hint}>
                        核准時的報價須與顯示時完全相同。報價若已跳動，本筆不會送出，請讓 Agent 依最新報價重新提案。
                    </div>
                )}
                {!source && production && request.operation === 'place_order' && (
                    <div className={styles.hint}>
                        正式環境逐筆確認：核准時的報價須與提案時完全相同，且須在 15 秒內完成。報價若已跳動，本筆會退回並顯示「報價已變動，請重新確認」，請讓 Agent 依最新報價重新提案。
                    </div>
                )}
                {remaining !== null && (
                    <div
                        className={
                            source && remaining <= EXPIRING_SECONDS ? styles.ttlExpiring : styles.ttl
                        }
                    >
                        {remaining > 0
                            ? `未回應將於 ${remaining} 秒後自動拒絕`
                            : '已逾時 — 本請求將被拒絕'}
                    </div>
                )}
            </div>
            <button className={styles.detailToggle} onClick={onToggleDetail}>
                {detailOpen ? '收合技術細節' : '顯示技術細節'}
            </button>
            {detailOpen && (
                <pre className={styles.detail}>
                    {JSON.stringify(
                        {
                            id: request.id,
                            kind: request.kind,
                            operation: request.operation,
                            runtimeId: request.runtimeId,
                            accountId: request.accountId,
                            environment: request.environment,
                            ttlMs: request.ttlMs,
                            ...(source && { source }),
                            payload: request.payload,
                        },
                        null,
                        2,
                    )}
                </pre>
            )}
            {/* 換一筆就換一組按鈕：焦點、按住的鍵、跨筆的 keyup 都不會帶到下一筆 */}
            <div className={styles.footer} key={request.stageToken}>
                <button
                    className={styles.denyBtn}
                    disabled={busy}
                    onClick={() => onRespond(false)}
                >
                    拒絕
                </button>
                <ApproveButton
                    key={request.id}
                    request={request}
                    busy={busy}
                    blocked={!approveReady || !!station?.problem}
                    remaining={remaining}
                    onRespond={onRespond}
                />
            </div>
            <div className={styles.hint}>
                只有你現在確實要讓這個 Agent 送出上述交易時才核准。
            </div>
        </div>
    );
}

// 瀏覽器設計檢視與測試用樣本（去識別化）。?preview 或 ?preview=<key>
// 只在非 Tauri 環境生效：沒有 invoke 就沒有真核可流程，永遠到不了 Rust state。
const FIXTURE_CONTRACT = {
    security_type: 'STK',
    exchange: 'TSE',
    code: '2330',
    name: '台積電',
};
const FIXTURE_ORDER = {
    id: 'a1b2c3d4',
    seqno: '000123',
    ordno: 'W0001',
    action: 'Buy',
    price: 1000,
    quantity: 5,
    price_type: 'LMT',
    order_type: 'ROD',
    order_lot: 'Common',
    order_cond: 'Cash',
    account: { account_type: 'S', broker_id: '9A95', account_id: '0021234567' },
};
const FIXTURE_FUTURES_ORDER = {
    action: 'Buy',
    price: 130.5,
    quantity: 2,
    price_type: 'LMT',
    order_type: 'ROD',
    octype: 'Auto',
};
// Agent Station 的核可會核對單裡的帳戶
const FIXTURE_ACCOUNT = { account_type: 'F', broker_id: 'F002000', account_id: '0021234567' };
const FIXTURE_STATUS = {
    id: 'a1b2c3d4',
    status: 'PartFilled',
    order_quantity: 5,
    deal_quantity: 2,
    cancel_quantity: 1,
};

function fixture(operation: string, payload: unknown): ApprovalRequest {
    return {
        id: `approval-preview-${operation}`,
        kind: 'exact_mutation',
        runtimeId: 'codex-a1b2c3',
        operation,
        accountId: 'S:9A95:0021234567',
        environment: 'production',
        payload,
        ttlMs: 15_000,
    };
}

const modification = (operation: string, request: Obj) => ({
    operation,
    remaining_quantity: 2,
    contract: FIXTURE_CONTRACT,
    order: FIXTURE_ORDER,
    status: FIXTURE_STATUS,
    request: { trade_id: 'a1b2c3d4', ...request },
});

export const APPROVAL_FIXTURES: Record<string, ApprovalRequest> = {
    place: fixture('place_order', {
        contract: { code: 'CCFI6', security_type: 'FUT', exchange: 'TAIFEX' },
        futures_order: FIXTURE_FUTURES_ORDER,
    }),
    cancel: fixture('cancel_order', modification('cancel_order', {})),
    // 舊版 native payload（無 operation／remaining_quantity）也不得顯示成新單
    'cancel-legacy': fixture('cancel_order', {
        contract: FIXTURE_CONTRACT,
        order: FIXTURE_ORDER,
        status: FIXTURE_STATUS,
        request: { trade_id: 'a1b2c3d4' },
    }),
    update_price: fixture('update_price', modification('update_price', { price: 995 })),
    update_qty: fixture('update_qty', modification('update_qty', { quantity: 1 })),
};

const station = (position: number, length: number, over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
    ...APPROVAL_FIXTURES.place!,
    id: 'approval-preview-station',
    runtimeId: 'station-a1b2c3',
    environment: 'simulation',
    accountId: 'F:F002000:0021234567',
    payload: {
        contract: { code: 'CCFI6', security_type: 'FUT', exchange: 'TAIFEX' },
        futures_order: { ...FIXTURE_FUTURES_ORDER, account: FIXTURE_ACCOUNT },
    },
    source: {
        surface: 'agent_station',
        sessionId: 'session-preview',
        sessionTitle: '台指期盤中觀察',
        provider: 'claude',
        runtimeId: 'station-a1b2c3',
        generation: 1,
        role: 'main',
        origin: 'desktop',
        transport: 'broker_uds',
        client: 'shioaji-cli',
    },
    stageToken: 'preview',
    queuePosition: position,
    queueLength: length,
    ...over,
});
APPROVAL_FIXTURES.station = station(1, 1);
APPROVAL_FIXTURES['station-queue'] = station(2, 5, { ttlMs: 30_000 });
APPROVAL_FIXTURES['station-expiring'] = station(1, 3, { ttlMs: 5_000 });
APPROVAL_FIXTURES['station-last'] = station(5, 5, { ttlMs: 30_000 });
APPROVAL_FIXTURES['station-last'].source!.sessionTitle = '台指期夜盤與美股科技股連動觀察，含每日早上整理的重點與後續追蹤事項';
APPROVAL_FIXTURES['station-incomplete'] = station(1, 3, { operation: 'place_comboorder', payload: {} });
// CLI 沒填選項時的股票新單
APPROVAL_FIXTURES['station-default'] = station(1, 1, {
    accountId: 'S:9A95:0021234567',
    payload: {
        contract: FIXTURE_CONTRACT,
        stock_order: {
            action: 'Buy',
            price: 1000,
            quantity: 1,
            price_type: 'LMT',
            time_in_force: 'ROD',
            order_type: 'ROD',
            account: FIXTURE_ORDER.account,
        },
    },
});
APPROVAL_FIXTURES['station-production'] = station(1, 1, { environment: 'production' });

function previewRequest(): ApprovalRequest | null {
    if ('__TAURI_INTERNALS__' in window) return null;
    const params = new URLSearchParams(window.location.search);
    if (!params.has('preview')) return null;
    return APPROVAL_FIXTURES[params.get('preview') || 'place'] ?? APPROVAL_FIXTURES.place!;
}

function ApprovalApp({ preview }: { preview: ApprovalRequest | null }) {
    // 主視窗改「數字千分位」時靠 storage 事件同步重畫
    useNumberGrouping();
    const [request, setRequest] = useState<ApprovalRequest | null>(preview);
    const [detailOpen, setDetailOpen] = useState(false);
    const [remaining, setRemaining] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Station：已回報「畫出來了」、開始倒數的那一筆，與已過防連點時間的那一筆
    const [shownToken, setShownToken] = useState<string | null>(null);
    const [readyToken, setReadyToken] = useState<string | null>(null);
    const currentId = useRef<string | null>(null);
    const stageToken = request?.stageToken;
    const counting = remaining !== null && (!stageToken || shownToken === stageToken);

    const refresh = (retries = PENDING_RETRIES): Promise<void> =>
        invoke<ApprovalRequest | null>('agent_approval_pending')
            .then((next) => {
                setError(null);
                setRequest(next);
                // Station 排隊數變動時會重查同一筆：展開的細節不要被收起
                if (!next?.stageToken || next.id !== currentId.current) setDetailOpen(false);
                currentId.current = next?.id ?? null;
                setRemaining(
                    next
                        ? Math.ceil(Math.min(300_000, Math.max(0, next.ttlMs)) / 1000)
                        : null,
                );
            })
            .catch((cause) => {
                setError(cause instanceof Error ? cause.message : String(cause));
                setRequest(preview);
                if (retries > 0) {
                    setTimeout(() => void refresh(retries - 1), PENDING_RETRY_MS);
                }
            });

    // 第一次完成渲染：告訴開機守門頁面已正常掛載
    useEffect(() => {
        bootGuard()?.mounted();
    }, []);

    useEffect(() => {
        if (preview) {
            setRemaining(Math.round(preview.ttlMs / 1000));
            return;
        }
        void refresh();
        const unlisten = listen('agent-approval:pending', () => {
            void refresh();
        });
        return () => {
            void unlisten.then((fn) => fn());
        };
    }, []);

    // Station：這一筆畫出來後才回報，Rust 收到才起算核可秒數。沒回報成功
    // 就不開放核准，8 秒後由 Rust 自動拒絕。
    useEffect(() => {
        if (!stageToken) return;
        let current = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const report = preview
            ? Promise.resolve()
            : invoke('agent_approval_shown', { stageToken });
        report
            .then(() => {
                if (!current) return;
                setShownToken(stageToken);
                timer = setTimeout(() => setReadyToken(stageToken), STATION_GUARD_MS);
            })
            .catch(() => {
                if (current) void refresh(0);
            });
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [stageToken]);

    // TTL 倒數（顯示用 — 逾時由 Rust 端強制拒絕）
    useEffect(() => {
        if (!counting) return;
        const timer = setInterval(() => {
            setRemaining((r) => (r === null || r <= 0 ? r : r - 1));
        }, 1000);
        return () => clearInterval(timer);
    }, [counting, stageToken]);

    const respond = (approved: boolean) => {
        if (!request || busy) return;
        setBusy(true);
        setError(null);
        invoke(
            'agent_approval_respond',
            stageToken
                ? { stageToken, decision: approved ? 'approved' : 'denied' }
                : { id: request.id, approved },
        )
            .catch((cause) => {
                setError(cause instanceof Error ? cause.message : String(cause));
            })
            .finally(() => {
                setBusy(false);
                void refresh();
            });
    };

    if (!request) {
        return (
            <div className={styles.shell}>
                <div className={styles.empty}>沒有待核可的 Agent 交易請求</div>
            </div>
        );
    }

    return (
        <ApprovalView
            request={request}
            remaining={remaining}
            busy={busy}
            approveReady={!stageToken || readyToken === stageToken}
            error={error}
            detailOpen={detailOpen}
            onToggleDetail={() => setDetailOpen((open) => !open)}
            onRespond={respond}
        />
    );
}

// 測試（node 環境）只 import 元件與解析函式，不掛載整頁。
const rootElement =
    typeof document === 'undefined' ? null : document.getElementById('root');
// 開機守門已判定失敗（例如逾時）就不再渲染，保留它顯示的原因
if (rootElement && !bootGuard()?.isFailed()) {
    // 核可頁固定深色；?preview&theme=light 只供瀏覽器檢視
    const preview = previewRequest();
    const light = preview && new URLSearchParams(window.location.search).get('theme') === 'light';
    document.documentElement.classList.add(light ? themeClasses['light-tw']! : darkTwClass);
    const root = createRoot(rootElement, {
        // 渲染崩潰會卸載整棵樹、留下白畫面：交給開機守門顯示並拒絕
        onUncaughtError: (error) => {
            bootGuard()?.fail(error instanceof Error ? error.message : String(error));
        },
    });
    // 守門判定失敗時卸載，避免 React 稍後 commit 蓋掉錯誤說明、又露出核准鈕。
    // 排到 microtask：可能正在 React 的 onUncaughtError 裡，不能同步卸載；
    // 仍早於下一次 commit（commit 排在之後的 task）。
    bootGuard()?.onFail(() => queueMicrotask(() => root.unmount()));
    root.render(
        <StrictMode>
            <ApprovalApp preview={preview} />
        </StrictMode>,
    );
}
