// src/approval/station-order.ts — Agent Station 的單能不能核准
//
// 核准的內容就是送出的內容，所以畫面必須把整筆委託說清楚。缺漏、不認得的
// 值、不認得的欄位，或這個版本還沒有完整畫面的操作，都回傳原因並停用核准
// （拒絕照常可按）。舊 AI Agent 面板不經過這裡。

import { contractMarket } from '../lib/contract-market';
import { LOT_LABEL, creditLabel, lotLabel } from '../lib/odd-lot';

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
const CONDS = ['Cash', 'MarginTrading', 'ShortSelling', 'SBLShort', 'SBLShortPriceExempt'];

const NEW_FIELDS = ['operation', 'contract', 'stock_order', 'futures_order'];
const MODIFY_FIELDS = ['operation', 'remaining_quantity', 'contract', 'order', 'status', 'request'];
// account 顯示在「帳戶」列；custom_field、ca 不影響委託內容，技術細節看得到
const ORDER_FIELDS = ['action', 'price', 'quantity', 'price_type', 'order_type', 'custom_field', 'account', 'ca'];
const STOCK_FIELDS = [...ORDER_FIELDS, 'order_lot', 'order_cond', 'daytrade_short'];
const FUTURES_FIELDS = [...ORDER_FIELDS, 'octype'];

const obj = (value: unknown): Obj | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
const known = (value: unknown, allowed: readonly string[]): value is string =>
    typeof value === 'string' && allowed.includes(value);
const isPrice = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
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

function readContract(payload: Obj): { contract: Obj; stock: boolean; target?: string } {
    const contract = obj(payload.contract);
    const market = contractMarket(contract?.security_type as string | undefined);
    need(!!contract && typeof contract.code === 'string' && contract.code.trim() !== '' && !!market, '商品');
    const { code, region, target_code: target } = contract;
    // 美股的單位、時效與欄位都不同，這一版的畫面沒有
    if (region && region !== 'TW') throw new Incomplete('尚未支援此市場');
    need(target == null || typeof target === 'string', '商品');
    return { contract, stock: market === 'S', target: target && target !== code ? target : undefined };
}

/** 新單與刪改單的原委託都要有的條件；回傳中文說明 */
function readConditions(order: Obj, stock: boolean): Pick<StationOrder, 'priceText' | 'conditions'> {
    need(known(order.action, ['Buy', 'Sell']), '買賣');
    need(known(order.price_type, stock ? ['LMT', 'MKT'] : Object.keys(PRICE_TYPE)), '價別');
    need(order.price_type !== 'LMT' || isPrice(order.price), '價格');
    need(isCount(order.quantity), '數量');
    need(known(order.order_type, ORDER_TYPES), '委託條件');
    const parts = [PRICE_TYPE[order.price_type]!, order.order_type];
    if (stock) {
        need(known(order.order_lot, Object.keys(LOT_LABEL)), '交易單位');
        need(known(order.order_cond, CONDS), '信用');
        const dayTrade = order.daytrade_short;
        need(dayTrade == null || typeof dayTrade === 'boolean', '當沖');
        const credit = creditLabel(order.action as 'Buy' | 'Sell', order.order_cond, dayTrade === true);
        // 先賣當沖只有賣出現股說得清楚
        need(!dayTrade || (order.action === 'Sell' && order.order_cond === 'Cash'), '當沖');
        parts.push(lotLabel(order.order_lot), credit ?? '現股');
    } else {
        need(known(order.octype, Object.keys(OCTYPE)), '倉別');
        parts.push(OCTYPE[order.octype]!);
    }
    return {
        priceText: order.price_type === 'MKP' ? PRICE_TYPE.MKP : undefined,
        conditions: parts.join(' · '),
    };
}

function readNewOrder(payload: Obj): StationOrder {
    onlyFields(payload, NEW_FIELDS);
    const { stock, target } = readContract(payload);
    const order = obj(stock ? payload.stock_order : payload.futures_order);
    need(!!order && (stock ? payload.futures_order : payload.stock_order) == null, '委託');
    onlyFields(order, stock ? STOCK_FIELDS : FUTURES_FIELDS);
    return { problem: null, target, ...readConditions(order, stock) };
}

function readModification(operation: string, payload: Obj): StationOrder {
    onlyFields(payload, MODIFY_FIELDS);
    const { stock, target } = readContract(payload);
    const order = obj(payload.order);
    const request = obj(payload.request);
    need(!!order, '原委託');
    const conditions = readConditions(order, stock);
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
                return readNewOrder(payload);
            case 'cancel_order':
            case 'update_price':
            case 'update_qty':
                return readModification(request.operation, payload);
            default:
                throw new Incomplete('尚未支援此類委託');
        }
    } catch (error) {
        if (error instanceof Incomplete) return { problem: error.message };
        throw error;
    }
}
