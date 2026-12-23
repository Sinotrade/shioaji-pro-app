// src/lib/conditional/flatten-leftovers.ts — what 全平並取消 sent a close for
// but the account still holds when read back (#226; TXF/2330 QA 10/12: an
// IOC market sell of 8 張 filled 1, nothing told the user 7 remained).
// Listed under 需要你處理 until the user retries or checks them; this window
// only (not persisted: positions are read fresh on every retry).

import { useSyncExternalStore } from 'react';
import type { FlattenClose, FlattenOrder, RemainingOrder } from './flatten';

export interface FlattenLeftover {
    id: string;
    at: number;
    env: string | null;
    order: RemainingOrder;
    /** #661 the last close's answer is not known: it may stand, so 再平倉 leaves
     * this product out until the user has checked it */
    unknown?: boolean;
    /** the closing orders, until each is known to have ended (flatten-follow) */
    close?: FlattenClose;
}

let items: readonly FlattenLeftover[] = [];
/** Products whose closing orders are known to have closed all of it. */
let flat = new Set<string>();
const flatKey = (o: Pick<FlattenOrder, 'account' | 'code'>, env: string | null) => `${env}|${keyOf(o)}`;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());

const keyOf = (o: Pick<FlattenOrder, 'account' | 'code'>) => `${o.account.account_type}:${o.account.broker_id}:${o.account.account_id}:${o.code}`;

/** After a run: the products it sent for now hold exactly `remaining`
 * (older entries for those products are replaced or cleared). */
export function recordFlattenLeftovers(sentFor: readonly Pick<FlattenOrder, 'account' | 'code'>[],
    remaining: readonly FlattenLeftover['order'][], env: string | null, now = Date.now(),
    unsettled: readonly Pick<FlattenOrder, 'account' | 'code'>[] = [], closes: readonly FlattenClose[] = []): void {
    const unknown = new Set(unsettled.map(keyOf));
    const closeOf = new Map(closes.filter(c => !unknown.has(keyOf(c))).map(c => [keyOf(c), c]));
    // not read as held, but its order still waits for the 13:30 match: shown until that ended
    const resting = [...closeOf.values()].filter(c => c.auction && !remaining.some(o => keyOf(o) === keyOf(c)))
        .map(({ account, code, action, quantity, market }) => ({ account, code, action, quantity, market }));
    const touched = new Set([...sentFor, ...remaining].map(keyOf));
    items = [
        ...items.filter(i => !touched.has(keyOf(i.order))),
        ...[...remaining, ...resting].map(order => ({ id: `${keyOf(order)}@${now}`, at: now, env, order, ...(unknown.has(keyOf(order)) ? { unknown: true } : {}),
            ...(closeOf.has(keyOf(order)) ? { close: closeOf.get(keyOf(order))! } : {}) })),
    ];
    flat = new Set([...flat].filter(k => ![...touched].some(t => k === `${env}|${t}`)));
    emit();
}

/** #661 the last close of this product may stand and nobody checked it yet. */
export function isCloseUnknown(o: Pick<FlattenOrder, 'account' | 'code'>, env: string | null): boolean {
    return items.some(i => i.unknown && i.env === env && keyOf(i.order) === keyOf(o));
}

/** Its closing order is still in the market, or not known to have ended: a
 * second one is not sent. An order that does not rest is not waited for. */
export const leftoverWaits = (l: FlattenLeftover): boolean => !!l.close?.rests;
export function isCloseWaiting(o: Pick<FlattenOrder, 'account' | 'code'>, env: string | null): boolean {
    return items.some(i => leftoverWaits(i) && i.env === env && keyOf(i.order) === keyOf(o));
}

/** Every closing order of this row ended, `filled` (shares / contracts) in all:
 * the row goes when that was everything held, else it says what is left. The
 * positions are not asked: an empty or late answer must not remove it. */
export function settleFlattenLeftover(id: string, filled: number): void {
    const item = items.find(i => i.id === id);
    if (!item?.close) return;
    const { close, order } = item;
    const left = Math.max(close.quantity, order.unconfirmed ? 0 : order.quantity) - filled;
    const checked = !close.doubt;
    if (checked && left <= 0) {
        flat.add(flatKey(order, item.env));
        items = items.filter(i => i !== item);
    } else {
        items = items.map(i => i !== item ? i : { ...i, close: undefined, order: checked
            ? { account: order.account, code: order.code, action: order.action, market: order.market, quantity: left } : { ...order, unconfirmed: true } });
    }
    emit();
}

/** What a finished run left, as it is known now. */
export function currentRemaining(remaining: readonly RemainingOrder[], env: string | null): RemainingOrder[] {
    return remaining.filter(o => !flat.has(flatKey(o, env)))
        .map(o => items.find(i => i.env === env && keyOf(i.order) === keyOf(o))?.order ?? o);
}

export function dismissFlattenLeftover(id: string): void {
    items = items.filter(i => i.id !== id);
    emit();
}

export function getFlattenLeftovers(): readonly FlattenLeftover[] {
    return items;
}

export function subscribeFlattenLeftovers(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
}

export function useFlattenLeftovers(): readonly FlattenLeftover[] {
    return useSyncExternalStore(subscribeFlattenLeftovers, getFlattenLeftovers);
}

export function __resetFlattenLeftoversForTest(): void {
    items = [];
    flat = new Set();
}
