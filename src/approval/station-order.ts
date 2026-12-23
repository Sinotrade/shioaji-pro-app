// src/approval/station-order.ts — Agent Station 的單能不能核准
//
// 核准的內容就是送出的內容，所以畫面必須把整筆委託說清楚。缺漏、不認得的
// 值、不認得的欄位，或這個版本還沒有完整畫面的操作，都回傳原因並停用核准
// （拒絕照常可按）。舊 AI Agent 面板不經過這裡。

import { contractMarket } from '../lib/contract-market';
import { LOT_LABEL, creditLabel, lotLabel } from '../lib/odd-lot';
import { fmtNum } from '../lib/utils/format';

type Obj = Record<string, unknown>;

export interface StationOrder {
    /** 不能核准的原因；null＝內容完整 */
    problem: string | null;
    /** 價別不是一般市價／限價時的說法 */
    priceText?: string;
    /** 價別、委託條件、交易單位與信用（或倉別） */
    conditions?: string;
    /** 近月等別名合約實際送出的商品 */
    target?: string;
}

const PRICE_TYPE: Record<string, string> = { LMT: '限價', MKT: '市價', MKP: '範圍市價' };
const ORDER_TYPES = ['ROD', 'IOC', 'FOK'];
const OCTYPE: Record<string, string> = { Auto: '自動', New: '新倉', Cover: '平倉', DayTrade: '當沖' };
// 興櫃的單這一版只能刪，不能新下、改價或減量
const EXCHANGES = { stock: ['TSE', 'OTC'], futures: ['TAIFEX'] };
const CONDS = ['Cash', 'MarginTrading', 'ShortSelling', 'SBLShort', 'SBLShortPriceExempt'];

const NEW_FIELDS = ['operation', 'contract', 'stock_order', 'futures_order'];
const MODIFY_FIELDS = ['operation', 'remaining_quantity', 'contract', 'order', 'status', 'request'];
// account 要和「帳戶」列的核可帳戶相同（readAccount 比對）；custom_field、ca 不影響
// 委託內容，技術細節看得到
const ORDER_FIELDS = [
    'action', 'price', 'quantity', 'price_type', 'time_in_force', 'order_type', 'custom_field', 'account', 'ca',
];
// 2330、00679B、TXFL6、TXFR1、TXO23000L6，以及價差的 TXFL6/A7；不收空白與其他文字
const CODE = /^[A-Z0-9]{3,12}(\/[A-Z0-9]{2,12})?$/;
const STOCK_FIELDS = [...ORDER_FIELDS, 'order_lot', 'order_cond', 'daytrade_short'];
const FUTURES_FIELDS = [...ORDER_FIELDS, 'octype'];

const obj = (value: unknown): Obj | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
const known = (value: unknown, allowed: readonly string[]): value is string =>
    typeof value === 'string' && allowed.includes(value);
const isCode = (value: unknown): value is string => typeof value === 'string' && CODE.test(value);
// 太大或太小、只能寫成 1e-9 的數字不當成價格
const isPrice = (value: unknown): value is number =>
    typeof value === 'number' && /^-?\d+(\.\d+)?$/.test(String(value));
const isCount = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

class Incomplete extends Error {}
function need(ok: boolean, what: string): asserts ok {
    if (!ok) throw new Incomplete(`${what}缺漏或不認得`);
}
function onlyFields(value: Obj, allowed: readonly string[]) {
    const other = Object.keys(value).find(
        (key) => !allowed.includes(key) && value[key] !== null && value[key] !== undefined,
    );
    if (other) throw new Incomplete(`有不認得的欄位 ${other.slice(0, 40)}`);
}

/** 完整的價格：小數有幾位就寫幾位，不四捨五入 */
export function exactPrice(value: number): string {
    const decimals = String(value).split('.')[1]?.length ?? 0;
    const min = Math.abs(value) >= 500 ? 0 : 2;
    return fmtNum(value, { min: decimals ? Math.max(2, min) : min, max: Math.max(2, decimals) });
}

function readContract(payload: Obj, cancelling = false): { stock: boolean; target?: string } {
    const contract = obj(payload.contract);
    const market = contractMarket(contract?.security_type as string | undefined);
    need(!!contract && isCode(contract.code) && !!market, '商品');
    const { code, region, exchange, target_code: target } = contract;
    const stock = market === 'S';
    // 只看 region 不夠：美股可能沒帶，或寫成 TW。美股的單位、時效與欄位都不同，這一版的畫面沒有
    const exchanges = stock ? EXCHANGES.stock : EXCHANGES.futures;
    const listed = known(exchange, exchanges) || (cancelling && stock && exchange === 'OES');
    if (!listed || (region && region !== 'TW')) throw new Incomplete('尚未支援此市場');
    need(target == null || target === '' || isCode(target), '商品');
    return { stock, target: target && target !== code ? (target as string) : undefined };
}

function readAccount(order: Obj, accountId: string) {
    const account = obj(order.account);
    const own = account && [account.account_type, account.broker_id, account.account_id].join(':');
    if (own !== accountId) throw new Incomplete('委託裡的帳戶和核可的帳戶不同');
}

/** 效期：CLI 兩個欄位都送，舊的 client 只送 order_type；都有就要相同 */
function readTimeInForce(order: Obj): string {
    const value = order.time_in_force ?? order.order_type;
    need(known(value, ORDER_TYPES) && (order.order_type ?? value) === value, '委託條件');
    return value;
}

type Source = 'new' | 'original' | 'cancel';

/** 倉別或交易單位、信用。新單省略時寫明會用的預設；原委託沒帶則是不知道，不猜 */
function readOptions(order: Obj, stock: boolean, source: Source): string[] {
    const omitted = (value: unknown) => source === 'new' && value == null;
    if (!stock) {
        if (omitted(order.octype)) return ['未指定（自動）'];
        if (source === 'cancel' && order.octype == null) return ['未提供倉別'];
        need(known(order.octype, Object.keys(OCTYPE)), '倉別');
        return [OCTYPE[order.octype]!];
    }
    const { order_lot: lot, order_cond: cond, daytrade_short: dayTrade } = order;
    need(omitted(lot) || known(lot, Object.keys(LOT_LABEL)), '交易單位');
    const emerging = source === 'cancel' && cond === 'Emerging';
    need(omitted(cond) || emerging || known(cond, CONDS), '信用');
    // 先賣當沖只有賣出現股說得清楚
    need(
        dayTrade == null || dayTrade === false ||
            (dayTrade === true && order.action === 'Sell' && (cond ?? 'Cash') === 'Cash'),
        '當沖',
    );
    const credit = emerging
        ? '興櫃'
        : creditLabel(order.action as 'Buy' | 'Sell', cond as string | undefined, dayTrade === true);
    return [
        lot == null ? '未指定（整股）' : lotLabel(lot as string),
        credit ?? (cond == null ? '未指定（現股）' : '現股'),
    ];
}

/** 新單與刪改單的原委託都要有的條件；回傳中文說明 */
function readConditions(order: Obj, stock: boolean, source: Source): Pick<StationOrder, 'priceText' | 'conditions'> {
    need(known(order.action, ['Buy', 'Sell']), '買賣');
    need(known(order.price_type, stock ? ['LMT', 'MKT'] : Object.keys(PRICE_TYPE)), '價別');
    need(order.price_type !== 'LMT' || isPrice(order.price), '價格');
    need(isCount(order.quantity), '數量');
    const parts = [PRICE_TYPE[order.price_type]!, readTimeInForce(order), ...readOptions(order, stock, source)];
    return {
        priceText: order.price_type === 'MKP' ? PRICE_TYPE.MKP : undefined,
        conditions: parts.join(' · '),
    };
}

function readNewOrder(payload: Obj, accountId: string): StationOrder {
    onlyFields(payload, NEW_FIELDS);
    const { stock, target } = readContract(payload);
    const order = obj(stock ? payload.stock_order : payload.futures_order);
    need(!!order && (stock ? payload.futures_order : payload.stock_order) == null, '委託');
    onlyFields(order, stock ? STOCK_FIELDS : FUTURES_FIELDS);
    readAccount(order, accountId);
    return { problem: null, target, ...readConditions(order, stock, 'new') };
}

function readModification(operation: string, payload: Obj, accountId: string): StationOrder {
    onlyFields(payload, MODIFY_FIELDS);
    // 刪單是降低風險：興櫃，以及沒帶倉別的期貨，也要刪得掉
    const cancelling = operation === 'cancel_order';
    const { stock, target } = readContract(payload, cancelling);
    const order = obj(payload.order);
    const request = obj(payload.request);
    need(!!order, '原委託');
    readAccount(order, accountId);
    const conditions = readConditions(order, stock, cancelling ? 'cancel' : 'original');
    const remaining = payload.remaining_quantity;
    need(isCount(remaining), '剩餘未成交數量');
    need(!!request && typeof request.trade_id === 'string' && request.trade_id !== '', '委託編號');
    if (operation === 'update_price') {
        onlyFields(request, ['trade_id', 'price']);
        need(isPrice(request.price), '新價格');
    } else if (operation === 'update_qty') {
        onlyFields(request, ['trade_id', 'quantity']);
        need(isCount(request.quantity) && request.quantity <= remaining, '減少數量');
    } else {
        onlyFields(request, ['trade_id']);
    }
    return { problem: null, target, ...conditions };
}

export function readStationOrder(request: {
    operation: string;
    accountId: string;
    environment: string;
    payload: unknown;
}): StationOrder {
    try {
        need(typeof request.accountId === 'string' && request.accountId.trim() !== '', '帳戶');
        need(known(request.environment, ['production', 'simulation']), '環境');
        const payload = obj(request.payload);
        need(!!payload, '委託');
        need(payload.operation === undefined || payload.operation === request.operation, '操作');
        switch (request.operation) {
            case 'place_order':
                return readNewOrder(payload, request.accountId);
            case 'cancel_order':
            case 'update_price':
            case 'update_qty':
                return readModification(request.operation, payload, request.accountId);
            default:
                throw new Incomplete('尚未支援此類委託');
        }
    } catch (error) {
        if (error instanceof Incomplete) return { problem: error.message };
        throw error;
    }
}
