// src/lib/bracket-reports.ts — order/deal report feed for protection tracking
// (trigger exits + bracket entries, #102).
//
// Delivery dedup and sequence-gap tracking are NOT done here: stream.ts
// admits every report through the shared report ledger (report-ledger.ts,
// #128) and drops repeated deliveries before fan-out; gaps are observed with
// `reportLedger.onGap`. This module only keeps recent reports per order id
// (bounded), because a deal can arrive before the HTTP response that tells
// us the order id, or before an entry registered from another window
// reaches the main window, and flags reports whose event_id cannot be
// tracked (empty / unsupported, e.g. pre-1.7.6 servers).

import { createAccountQuery } from './account-query';
import { accountRefKey, type AccountRef } from './bracket-core';
import { readWithin } from './cancel-verification';
import { fetchTrades } from './shioaji';
import type { Trade } from './types/order';
import type { OrderEventReport } from './order-report';
import { parseEventId } from './report-ledger';
import { getApiBase } from './runtime';
import { onOrderEvent } from './stream';

export interface TrackedReportInfo {
    /** No supported v1 event_id: sequence continuity cannot be judged. */
    untrackable: boolean;
}

export type TrackedListener = (report: OrderEventReport, info: TrackedReportInfo, base: string) => void;

const listeners = new Set<TrackedListener>();
const recent = new Map<string, { at: number; reports: OrderEventReport[] }>();
const RECENT_ORDERS = 2000;
const RECENT_MS = 30 * 60 * 1000;
let stop: (() => void) | null = null;

function orderIdOf(report: OrderEventReport): string {
    return report.kind === 'deal' ? report.tradeId : report.id;
}

function remember(base: string, report: OrderEventReport, now: number) {
    const id = orderIdOf(report);
    if (!id) return;
    const key = `${base}\u0000${id}`;
    const entry = recent.get(key) ?? { at: now, reports: [] };
    entry.at = now;
    if (entry.reports.length < 200) entry.reports.push(report);
    recent.delete(key);
    recent.set(key, entry);
    while (recent.size > RECENT_ORDERS) {
        const oldest = recent.keys().next().value;
        if (oldest === undefined) break;
        recent.delete(oldest);
    }
}

/** Reports already received for an order on this API base (oldest first). */
export function recentReportsFor(base: string, orderId: string, now = Date.now()): OrderEventReport[] {
    const entry = recent.get(`${base}\u0000${orderId}`);
    if (!entry || now - entry.at > RECENT_MS) return [];
    return entry.reports.slice();
}

/** Reports reaching here were already de-duplicated by stream.ts. */
export function ingestReport(report: OrderEventReport, now = Date.now()) {
    // 美股不支援括號單／保護單：回報不進這裡
    if (report.market === 'us') return;
    const base = getApiBase();
    remember(base, report, now);
    const info = { untrackable: !parseEventId(report.eventId) };
    for (const listener of listeners) {
        try { listener(report, info, base); } catch { /* one consumer cannot break another */ }
    }
}

export function onTrackedReport(listener: TrackedListener): () => void {
    listeners.add(listener);
    if (!stop) stop = onOrderEvent(report => ingestReport(report));
    return () => { listeners.delete(listener); };
}

import.meta.hot?.dispose(() => { stop?.(); stop = null; });

// One authoritative listing for concurrent entry, exit and OCO checks.
const refreshing = new Map<string, { task: Promise<Trade[]>; from: number; at: number }>();
let changes = 0;
/** The order view changed by a report or an answer: a listing asked for before
 * it may lack it. */
export const noteOrderChange = () => { changes += 1; };
const listingKey = (env: string, version: number, account: AccountRef) => [env, version, accountRefKey(account)].join('|');
/** A running listing asked for before the latest change of the order view. */
export function staleListing(env: string, account: AccountRef): Promise<unknown> | null {
    const running = refreshing.get(listingKey(env, createAccountQuery().version, account));
    return running && running.from !== changes ? running.task : null;
}
/** When the listing a caller would get now was asked for (ms). */
export const listingStartedAt = (env: string, account: AccountRef): number =>
    refreshing.get(listingKey(env, createAccountQuery().version, account))?.at ?? Date.now();
/** `limitMs`: how long this caller waits. Others on the same read keep waiting
 * (a slow answer is still used); the next caller asks anew, so a read that
 * never answers is not joined again. */
export function refreshProtectionTrades(env: string, account: AccountRef, limitMs?: number): Promise<Trade[]> {
    const query = createAccountQuery();
    const key = listingKey(env, query.version, account);
    const forget = (read: Promise<Trade[]>) => { if (refreshing.get(key)?.task === read) refreshing.delete(key); };
    const limited = (read: Promise<Trade[]>) => limitMs
        ? readWithin(read, limitMs).catch((e: unknown) => { forget(read); throw e; }) : read;
    const running = refreshing.get(key);
    if (running) return limited(running.task);
    const task: Promise<Trade[]> = query.read(account.account_type, account, current =>
        fetchTrades(account.account_type, current, { refresh: true })).finally(() => forget(task));
    refreshing.set(key, { task, from: changes, at: Date.now() });
    return limited(task);
}
